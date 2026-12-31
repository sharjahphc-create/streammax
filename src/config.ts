export const DEFAULT_START_URLS = [
  "https://vivamaxstream.com/category/vivamax/",
  "https://vivamaxstream.com/category/tbonx/",
  "https://vivamaxstream.com/category/sinemax/",
  "https://vivamaxstream.com/category/cinepop/",
  "https://vivamaxstream.com/category/pinoy-movies/",
];

function parseStartUrls(): string[] {
  const multi = process.env.START_URLS;
  if (multi && multi.trim()) {
    const parsed = multi
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length > 0) {
      return parsed;
    }
  }
  const single = process.env.START_URL;
  if (single && single.trim()) {
    return [single.trim()];
  }
  return [...DEFAULT_START_URLS];
}

export const START_URLS = parseStartUrls();
export const START_URL = START_URLS[0];

export const REQUEST_TIMEOUT = Number.parseInt(
  process.env.REQUEST_TIMEOUT || "25",
  10
);

export const REQUEST_DELAY_SECONDS = Number.parseFloat(
  process.env.REQUEST_DELAY_SECONDS || "2.0"
);

export const MAX_PAGES = Number.parseInt(
  process.env.MAX_PAGES || "100",
  10
);

export const USER_AGENT =
  process.env.USER_AGENT ||
  "VivaMaxCatalogMetadataCollector/1.0 (+https://github.com/)";

export const DATA_DIR = process.env.DATA_DIR || "data";

export const PORT = Number.parseInt(process.env.PORT || "3000", 10);
