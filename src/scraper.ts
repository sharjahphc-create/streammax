import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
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

function updateCookies(
  cookieJar: Map<string, string>,
  setCookieHeader?: string | string[]
): void {
  if (!setCookieHeader) return;
  const entries = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : [setCookieHeader];
  for (const entry of entries) {
    const firstPart = entry.split(";")[0]?.trim();
    if (!firstPart) continue;
    const eqIndex = firstPart.indexOf("=");
    if (eqIndex > 0) {
      const name = firstPart.slice(0, eqIndex).trim();
      const value = firstPart.slice(eqIndex + 1).trim();
      cookieJar.set(name, value);
    }
  }
}

function formatCookieHeader(cookieJar: Map<string, string>): string | undefined {
  if (cookieJar.size === 0) return undefined;
  return Array.from(cookieJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function httpGetRaw(
  url: string,
  cookieJar: Map<string, string>,
  redirectsRemaining = 5
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === "https:" ? https : http;
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.8",
      "Accept-Encoding": "gzip, deflate",
    };
    const cookieHeader = formatCookieHeader(cookieJar);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const req = client.get(
      parsed,
      {
        headers,
        timeout: REQUEST_TIMEOUT * 1000,
      },
      (res) => {
        updateCookies(cookieJar, res.headers["set-cookie"]);
        const statusCode = res.statusCode ?? 0;

        if (
          statusCode >= 300 &&
          statusCode < 400 &&
          res.headers.location &&
          redirectsRemaining > 0
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          httpGetRaw(nextUrl, cookieJar, redirectsRemaining - 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        const encoding = String(
          res.headers["content-encoding"] || ""
        ).toLowerCase();
        let stream: NodeJS.ReadableStream = res;
        if (encoding === "gzip") {
          stream = res.pipe(zlib.createGunzip());
        } else if (encoding === "deflate") {
          stream = res.pipe(zlib.createInflate());
        }

        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => {
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
        stream.on("error", reject);
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Timed out after ${REQUEST_TIMEOUT}s`));
    });
    req.on("error", reject);
  });
}

async function fetchHtml(
  url: string,
  cookieJar: Map<string, string>
): Promise<string> {
  let result: {
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    body: string;
  };
  try {
    result = await httpGetRaw(url, cookieJar);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CrawlError(`Request failed for ${url}: ${message}`);
  }

  if (result.statusCode === 403 || result.statusCode === 429) {
    throw new CrawlError(
      `Access denied/rate limited (HTTP ${result.statusCode}) at ${url}. The collector will not bypass access controls.`,
      true
    );
  }
  if (result.statusCode >= 400) {
    throw new CrawlError(`HTTP ${result.statusCode} at ${url}`);
  }

  const contentType = String(
    result.headers["content-type"] || ""
  ).toLowerCase();
  if (!contentType.includes("text/html")) {
    throw new CrawlError(
      `Expected HTML but received ${JSON.stringify(contentType)} at ${url}`
    );
  }

  const lowered = result.body.slice(0, 10000).toLowerCase();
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

  return result.body;
}

async function crawlSingleSource(
  startUrl: string,
  visited: Set<string>,
  collected: Record<string, TitleItem>,
  cookieJar: Map<string, string>,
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

    const html = await fetchHtml(current, cookieJar);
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
  const cookieJar = new Map<string, string>();
  let totalPages = 0;

  for (let i = 0; i < targets.length; i++) {
    const startUrl = targets[i];
    try {
      const result = await crawlSingleSource(
        startUrl,
        visited,
        collected,
        cookieJar,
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
      category: item.category ?? null,
      year: item.year ?? old.year ?? null,
      duration: item.duration ?? old.duration ?? null,
      thumbnail: item.thumbnail ?? old.thumbnail ?? null,
      source_page: item.source_page || old.source_page,
      first_seen_utc: old.first_seen_utc || timestamp,
      last_seen_utc: timestamp,
    };
    merged[item.url] = record;
  }

  return merged;
}
