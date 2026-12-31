import fs from "node:fs";
import path from "node:path";
import { START_URLS } from "./config.js";
import { canonicalUrl } from "./parser.js";
import type { TitleRecord } from "./types.js";

export const FIELDS: (keyof TitleRecord)[] = [
  "title",
  "url",
  "category",
  "year",
  "duration",
  "thumbnail",
  "source_page",
  "first_seen_utc",
  "last_seen_utc",
];

export function nowUtc(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export function loadRecords(jsonPath: string): Record<string, TitleRecord> {
  if (!fs.existsSync(jsonPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(jsonPath, "utf-8");
    const data = JSON.parse(raw) as TitleRecord[];
    if (!Array.isArray(data)) {
      throw new Error("Expected array in JSON file");
    }
    const records: Record<string, TitleRecord> = {};
    for (const item of data) {
      if (item && item.url) {
        records[item.url] = item;
      }
    }
    return records;
  } catch {
    throw new Error(`Could not read existing data file: ${jsonPath}`);
  }
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function saveRecords(
  records: Record<string, TitleRecord>,
  dataDir: string
): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const ordered = Object.values(records).sort((a, b) =>
    (a.title || "").toLowerCase().localeCompare((b.title || "").toLowerCase())
  );

  const jsonPath = path.join(dataDir, "titles.json");
  const csvPath = path.join(dataDir, "titles.csv");

  fs.writeFileSync(jsonPath, JSON.stringify(ordered, null, 2) + "\n", "utf-8");

  const headerLine = FIELDS.join(",");
  const rows = ordered.map((row) =>
    FIELDS.map((field) => escapeCsvCell(row[field])).join(",")
  );
  const csvContent = "\uFEFF" + [headerLine, ...rows].join("\r\n") + "\r\n";
  fs.writeFileSync(csvPath, csvContent, "utf-8");
}

export function loadSources(dataDir: string): string[] {
  const sourcesPath = path.join(dataDir, "sources.json");
  const normalizedDefaults = START_URLS.map((u) => canonicalUrl(u));
  if (!fs.existsSync(sourcesPath)) {
    return normalizedDefaults;
  }
  try {
    const raw = fs.readFileSync(sourcesPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return normalizedDefaults;
    }
    const merged = new Set<string>(normalizedDefaults);
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) {
        try {
          merged.add(canonicalUrl(item.trim()));
        } catch {
          // ignore malformed stored URL
        }
      }
    }
    return Array.from(merged);
  } catch {
    return normalizedDefaults;
  }
}

export function saveSources(sources: string[], dataDir: string): string[] {
  fs.mkdirSync(dataDir, { recursive: true });
  const unique = Array.from(
    new Set(
      sources
        .map((u) => u.trim())
        .filter(Boolean)
        .map((u) => canonicalUrl(u))
    )
  );
  const sourcesPath = path.join(dataDir, "sources.json");
  fs.writeFileSync(sourcesPath, JSON.stringify(unique, null, 2) + "\n", "utf-8");
  return unique;
}
