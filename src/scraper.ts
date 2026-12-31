import {
  START_URLS,
  REQUEST_TIMEOUT,
  REQUEST_DELAY_SECONDS,
  MAX_PAGES,
  USER_AGENT,
} from "./config.js";
import { canonicalUrl, extractTitles, findNextPage } from "./parser.js";
import { nowUtc } from "./storage.js";
import type { SourceScanResult, TitleItem, TitleRecord } from "./types.js";

export class CrawlError extends Error {
  public readonly accessBlocked: boolean;

  constructor(message: string, accessBlocked = false) {
    super(message);
    this.name = "CrawlError";
    this.accessBlocked = accessBlocked;
  }
}

function sleep(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

async function fetchHtml(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.8",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT * 1000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CrawlError(`Request failed for ${url}: ${message}`);
  }

  if (response.status === 403 || response.status === 429) {
    throw new CrawlError(
      `Access denied/rate limited (HTTP ${response.status}) at ${url}. The collector will not bypass access controls.`,
      true
    );
  }
  if (response.status >= 400) {
    throw new CrawlError(`HTTP ${response.status} at ${url}`);
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) {
    throw new CrawlError(
      `Expected HTML but received ${JSON.stringify(contentType)} at ${url}`
    );
  }

  const text = await response.text();
  const lowered = text.slice(0, 10000).toLowerCase();
  const challengeMarkers = [
    "cf-chl-",
    "just a moment",
    "checking your browser",
    "verify you are human",
    "attention required! | cloudflare",
  ];
  if (challengeMarkers.some((marker) => lowered.includes(marker))) {
    throw new CrawlError(
      `Anti-bot challenge detected at ${url}. No bypass will be attempted.`,
      true
    );
  }

  return text;
}

async function crawlSingleSource(
  startUrl: string,
  visited: Set<string>,
  collected: Record<string, TitleItem>,
  onProgress?: (msg: string) => void
): Promise<SourceScanResult> {
  let current: string | null = canonicalUrl(startUrl);
  let pages = 0;
  let sourceTitles = 0;

  while (current && !visited.has(current) && pages < MAX_PAGES) {
    const parsed = new URL(current);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new CrawlError(`Unexpected URL scheme: ${current}`);
    }

    visited.add(current);
    const progressMsg = `[${pages + 1}/${MAX_PAGES}] Fetching ${current}`;
    console.log(progressMsg);
    onProgress?.(progressMsg);

    const html = await fetchHtml(current);
    const pageItems = extractTitles(html, current);
    console.log(`  Found ${pageItems.length} candidate titles`);
    sourceTitles += pageItems.length;

    for (const item of pageItems) {
      collected[item.url] = item;
    }

    pages += 1;
    const nextUrl = findNextPage(html, current);
    if (nextUrl && visited.has(nextUrl)) {
      console.log(`  Pagination loop detected; already visited ${nextUrl}`);
      break;
    }
    current = nextUrl;
    if (current && pages < MAX_PAGES) {
      await sleep(REQUEST_DELAY_SECONDS);
    }
  }

  if (pages >= MAX_PAGES && current) {
    throw new CrawlError(
      `Reached MAX_PAGES=${MAX_PAGES} on ${startUrl}; increase the safety cap if pagination is legitimate.`
    );
  }

  return {
    start_url: canonicalUrl(startUrl),
    pages_scanned: pages,
    titles_found: sourceTitles,
  };
}

export async function crawl(
  startUrls: string[] = START_URLS,
  onProgress?: (msg: string) => void
): Promise<{
  items: TitleItem[];
  pages: number;
  sources: SourceScanResult[];
}> {
  const targets = startUrls.map((u) => u.trim()).filter(Boolean);
  if (targets.length === 0) {
    throw new CrawlError("No category URLs configured to scan.");
  }

  const visited = new Set<string>();
  const collected: Record<string, TitleItem> = {};
  const sourceResults: SourceScanResult[] = [];
  let totalPages = 0;

  for (let i = 0; i < targets.length; i++) {
    const startUrl = targets[i];
    try {
      const result = await crawlSingleSource(
        startUrl,
        visited,
        collected,
        onProgress
      );
      totalPages += result.pages_scanned;
      sourceResults.push(result);
    } catch (err) {
      if (err instanceof CrawlError && err.accessBlocked) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      sourceResults.push({
        start_url: startUrl,
        pages_scanned: 0,
        titles_found: 0,
        error: message,
      });
    }

    if (i < targets.length - 1) {
      await sleep(REQUEST_DELAY_SECONDS);
    }
  }

  if (totalPages === 0) {
    const firstErr = sourceResults.find((s) => s.error)?.error;
    throw new CrawlError(firstErr || "No pages were scanned.");
  }
  if (Object.keys(collected).length === 0) {
    throw new CrawlError(
      "Zero titles extracted across all configured sites. The site's HTML may have changed; inspect parser selectors."
    );
  }

  return {
    items: Object.values(collected),
    pages: totalPages,
    sources: sourceResults,
  };
}

export function mergeRecords(
  newItems: TitleItem[],
  existing: Record<string, TitleRecord>
): Record<string, TitleRecord> {
  const timestamp = nowUtc();
  const merged: Record<string, TitleRecord> = { ...existing };

  for (const item of newItems) {
    const old: Partial<TitleRecord> = merged[item.url] || {};
    const record: TitleRecord = {
      ...old,
      title: item.title,
      url: item.url,
      first_seen_utc: old.first_seen_utc || timestamp,
      last_seen_utc: timestamp,
    };
    if (item.category !== null && item.category !== undefined) {
      record.category = item.category;
    }
    if (item.year !== null && item.year !== undefined) {
      record.year = item.year;
    }
    if (item.duration !== null && item.duration !== undefined) {
      record.duration = item.duration;
    }
    if (item.thumbnail !== null && item.thumbnail !== undefined) {
      record.thumbnail = item.thumbnail;
    }
    if (item.source_page) {
      record.source_page = item.source_page;
    }
    merged[item.url] = record;
  }

  return merged;
}
