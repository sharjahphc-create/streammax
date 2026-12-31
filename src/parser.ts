import * as cheerio from "cheerio";
import type { Element } from "domhandler";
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
  link: cheerio.Cheerio<Element>
): cheerio.Cheerio<Element> {
  let node = link;
  for (let i = 0; i < 5; i++) {
    const parent = node.parent();
    if (!parent.length || parent[0].type !== "tag") {
      break;
    }
    const text = cleanText(parent.text()) || "";
    if (text.length > 500) {
      break;
    }
    if (parent.find("h2, h3, h4").length > 0 || parent.find("img").length > 0) {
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
  const match = text.match(/\b\d+\s*h(?:\s*\d+\s*m)?\b|\b\d+\s*m\b/i);
  return match ? match[0].replace(/\s+/g, " ") : null;
}

function categoryFromContainer(
  $: cheerio.CheerioAPI,
  container: cheerio.Cheerio<Element>
): string | null {
  const candidates = container.find("a, span, div").slice(0, 12);
  for (let i = 0; i < candidates.length; i++) {
    const txt = cleanText($(candidates[i]).text());
    if (
      txt &&
      txt.length <= 35 &&
      !SKIP_TEXT.has(txt.toLowerCase()) &&
      !/\b(19\d{2}|20\d{2})\b/.test(txt)
    ) {
      return txt;
    }
  }
  return null;
}

export function extractTitles(html: string, pageUrl: string): TitleItem[] {
  const $ = cheerio.load(html);
  const results: TitleItem[] = [];
  const seen = new Set<string>();

  const titleLinks: cheerio.Cheerio<Element>[] = [];
  $("h2, h3, h4").each((_, heading) => {
    const link = $(heading).find("a[href]").first();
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

    const image = container.find("img").first();
    let thumbnail: string | null = null;
    if (image.length > 0) {
      const rawThumb =
        image.attr("data-src") ||
        image.attr("data-lazy-src") ||
        image.attr("data-original") ||
        image.attr("src");
      if (rawThumb) {
        thumbnail = resolveUrl(pageUrl, rawThumb);
      }
    }

    seen.add(href);
    results.push({
      title,
      url: href,
      category: categoryFromContainer($, container),
      year: extractYear(cardText),
      duration: extractDuration(cardText),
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
