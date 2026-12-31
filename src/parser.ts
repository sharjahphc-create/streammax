import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import type { TitleItem } from "./types.js";

const SKIP_TEXT = new Set([
  "home",
  "next",
  "previous",
  "prev",
  "read more",
  "watch now",
  "vivamax",
  "categories",
  "genres",
  "years",
  "all casts",
  "•",
]);

export function cleanText(value?: string | null): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || null;
}

export function canonicalUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";
  let path = parsed.pathname || "/";
  if (path !== "/" && !path.endsWith("/")) {
    path += "/";
  }
  parsed.pathname = path;
  return parsed.toString();
}

function sameSite(url: string, baseUrl: string): boolean {
  try {
    return (
      new URL(url).hostname.toLowerCase() ===
      new URL(baseUrl).hostname.toLowerCase()
    );
  } catch {
    return false;
  }
}

function resolveUrl(baseUrl: string, href: string): string | null {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return null;
  }
}

function findCardContainer(
  $: cheerio.CheerioAPI,
  link: cheerio.Cheerio<AnyNode>
): cheerio.Cheerio<AnyNode> {
  const explicitCard = link.closest("article, .movie-card");
  if (explicitCard.length > 0) {
    return explicitCard.first();
  }

  let node = link;
  for (let i = 0; i < 6; i++) {
    const parent = node.parent();
    if (!parent.length || parent[0].type !== "tag") {
      break;
    }
    const text = cleanText(parent.text()) || "";
    if (text.length > 700) {
      break;
    }
    const hasHeading = parent.find("h2, h3, h4").length > 0;
    const hasImg = parent.find("img").length > 0;
    if (hasHeading && hasImg) {
      node = parent;
      if (text.length > 20) {
        break;
      }
    } else {
      node = parent;
    }
  }
  return node;
}

function extractYear(text: string): string | null {
  const match = text.match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : null;
}

function extractDuration(text: string): string | null {
  const match = text.match(
    /\b\d+\s*h(?:\s*\d+\s*(?:min|m))?\b|\b\d+\s*(?:min|m)\b/i
  );
  return match ? match[0].replace(/\s+/g, " ") : null;
}

function categoryFromContainer(
  $: cheerio.CheerioAPI,
  container: cheerio.Cheerio<AnyNode>,
  title: string
): string | null {
  const badge = container
    .find(".movie-genre-badge, a[href*='/genre/'], a[href*='/category/']")
    .first();
  if (badge.length > 0) {
    const badgeText = cleanText(badge.text());
    if (badgeText && !SKIP_TEXT.has(badgeText.toLowerCase())) {
      return badgeText;
    }
  }

  const titleLower = title.toLowerCase();
  const candidates = container.find("a, span, div").slice(0, 12);
  for (let i = 0; i < candidates.length; i++) {
    const txt = cleanText($(candidates[i]).text());
    if (
      txt &&
      txt.length <= 35 &&
      !SKIP_TEXT.has(txt.toLowerCase()) &&
      txt.toLowerCase() !== titleLower &&
      !/\b(19\d{2}|20\d{2})\b/.test(txt) &&
      !/^\d+\s*(?:h|min|m)\b/i.test(txt)
    ) {
      return txt;
    }
  }
  return null;
}

function extractThumbnail(
  container: cheerio.Cheerio<AnyNode>,
  pageUrl: string
): string | null {
  const image = container.find("img").first();
  if (image.length === 0) return null;

  const candidates = [
    image.attr("data-src"),
    image.attr("data-lazy-src"),
    image.attr("data-original"),
    image.attr("src"),
  ];

  for (const raw of candidates) {
    if (raw && !raw.startsWith("data:image/")) {
      const resolved = resolveUrl(pageUrl, raw);
      if (resolved) return resolved;
    }
  }

  const srcset = image.attr("srcset") || image.attr("data-srcset");
  if (srcset) {
    const firstEntry = srcset.split(",")[0]?.trim().split(/\s+/)[0];
    if (firstEntry && !firstEntry.startsWith("data:image/")) {
      return resolveUrl(pageUrl, firstEntry);
    }
  }

  return null;
}

export function extractTitles(html: string, pageUrl: string): TitleItem[] {
  const $ = cheerio.load(html);
  const results: TitleItem[] = [];
  const seen = new Set<string>();

  const titleLinks: cheerio.Cheerio<AnyNode>[] = [];
  $("h2, h3, h4").each((_, heading) => {
    const headingEl = $(heading);
    let link: cheerio.Cheerio<AnyNode> = headingEl.find("a[href]").first();
    if (link.length === 0) {
      const parentAnchor = headingEl.closest("a[href]");
      if (parentAnchor.length > 0) {
        link = parentAnchor;
      }
    }
    if (link.length > 0) {
      titleLinks.push(link);
    }
  });

  if (titleLinks.length === 0) {
    $("a[href]").each((_, el) => {
      const link = $(el);
      const label = cleanText(link.text());
      if (!label || SKIP_TEXT.has(label.toLowerCase()) || label.length < 2) {
        return;
      }
      const rawHref = link.attr("href");
      if (!rawHref) return;
      const resolved = resolveUrl(pageUrl, rawHref);
      if (!resolved) return;
      const pathname = new URL(resolved).pathname.toLowerCase();
      if (
        pathname.includes("/category/") ||
        pathname.includes("/tag/") ||
        pathname.includes("/genre/")
      ) {
        return;
      }
      if (pathname === "/" || pathname === "" || !sameSite(resolved, pageUrl)) {
        return;
      }
      titleLinks.push(link);
    });
  }

  for (const link of titleLinks) {
    const title = cleanText(link.text());
    const rawHref = link.attr("href") || "";
    const resolved = resolveUrl(pageUrl, rawHref);
    if (!resolved) continue;

    const href = canonicalUrl(resolved);
    if (
      !title ||
      SKIP_TEXT.has(title.toLowerCase()) ||
      !sameSite(href, pageUrl)
    ) {
      continue;
    }

    const pathname = new URL(href).pathname.toLowerCase();
    if (
      pathname.includes("/category/") ||
      pathname.includes("/tag/") ||
      pathname.includes("/genre/") ||
      pathname.includes("/page/")
    ) {
      continue;
    }
    if (seen.has(href)) {
      continue;
    }

    const container = findCardContainer($, link);
    let cardText = cleanText(container.text()) || title;
    if (cardText.length > 700) {
      cardText = title;
    }

    const thumbnail = extractThumbnail(container, pageUrl);
    const runtimeEl = cleanText(container.find(".movie-runtime").first().text());
    const yearEl = cleanText(container.find(".movie-year").first().text());

    seen.add(href);
    results.push({
      title,
      url: href,
      category: categoryFromContainer($, container, title),
      year: (yearEl && extractYear(yearEl)) || extractYear(cardText),
      duration:
        (runtimeEl && extractDuration(runtimeEl)) || extractDuration(cardText),
      thumbnail,
      source_page: canonicalUrl(pageUrl),
    });
  }

  return results;
}

export function findNextPage(html: string, pageUrl: string): string | null {
  const $ = cheerio.load(html);

  const relNext = $("a[href][rel]")
    .filter((_, el) => {
      const rel = ($(el).attr("rel") || "").split(/\s+/);
      return rel.includes("next");
    })
    .first();

  if (relNext.length > 0) {
    const rawHref = relNext.attr("href");
    if (rawHref) {
      const resolved = resolveUrl(pageUrl, rawHref);
      if (resolved) {
        const candidate = canonicalUrl(resolved);
        if (sameSite(candidate, pageUrl)) {
          return candidate;
        }
      }
    }
  }

  const selectors = [
    "a.next",
    "a.next.page-numbers",
    ".pagination a.next",
    ".nav-links a.next",
    "a[aria-label*='Next']",
    "a[aria-label*='next']",
  ];

  for (const selector of selectors) {
    const link = $(selector).first();
    const rawHref = link.attr("href");
    if (link.length > 0 && rawHref) {
      const resolved = resolveUrl(pageUrl, rawHref);
      if (resolved) {
        const candidate = canonicalUrl(resolved);
        if (sameSite(candidate, pageUrl)) {
          return candidate;
        }
      }
    }
  }

  const explicitLabels = new Set(["next", "next page", "older posts", "›", "»", "→"]);
  const allLinks = $("a[href]");
  for (let i = 0; i < allLinks.length; i++) {
    const link = $(allLinks[i]);
    const label = cleanText(link.text()) || "";
    const aria = cleanText(link.attr("aria-label")) || "";
    const rel = cleanText(link.attr("rel")) || "";
    if (
      explicitLabels.has(label.toLowerCase()) ||
      aria.toLowerCase().includes("next") ||
      rel.toLowerCase().includes("next")
    ) {
      const rawHref = link.attr("href");
      if (!rawHref) continue;
      const resolved = resolveUrl(pageUrl, rawHref);
      if (resolved) {
        const candidate = canonicalUrl(resolved);
        if (sameSite(candidate, pageUrl)) {
          return candidate;
        }
      }
    }
  }

  return null;
}
