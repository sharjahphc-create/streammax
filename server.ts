import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  DATA_DIR,
  DEFAULT_START_URLS,
  MAX_PAGES,
  PORT,
  REQUEST_TIMEOUT,
} from "./src/config.js";
import { canonicalUrl } from "./src/parser.js";
import { crawl, CrawlError, mergeRecords } from "./src/scraper.js";
import {
  loadRecords,
  loadSources,
  nowUtc,
  saveRecords,
  saveSources,
} from "./src/storage.js";
import type { ScanState, TitleRecord } from "./src/types.js";

const app = express();
app.use(express.json());

const dataDir = path.resolve(DATA_DIR);
const jsonPath = path.join(dataDir, "titles.json");
const csvPath = path.join(dataDir, "titles.csv");

const scanState: ScanState = {
  running: false,
  started_at_utc: null,
  last_message: null,
  last_error: null,
  last_summary: null,
};

function getCatalog(): TitleRecord[] {
  const records = loadRecords(jsonPath);
  return Object.values(records).sort((a, b) =>
    (a.title || "").toLowerCase().localeCompare((b.title || "").toLowerCase())
  );
}

function sourceSlugFromPage(sourcePage?: string): string {
  if (!sourcePage) return "";
  try {
    const pathname = new URL(sourcePage).pathname;
    const match = pathname.match(/\/category\/([^/]+)/i);
    if (match) return match[1].toLowerCase();
    return new URL(sourcePage).hostname.toLowerCase();
  } catch {
    return "";
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/sources", (_req, res) => {
  const sources = loadSources(dataDir);
  res.json({ sources });
});

app.post("/api/sources", (req, res) => {
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (!rawUrl) {
    return res.status(400).json({ error: "Please provide a category URL." });
  }

  let normalized: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return res
        .status(400)
        .json({ error: "URL must start with http:// or https://" });
    }
    normalized = canonicalUrl(rawUrl);
  } catch {
    return res.status(400).json({ error: "Invalid URL format." });
  }

  const current = loadSources(dataDir);
  const updated = saveSources([...current, normalized], dataDir);
  return res.json({ sources: updated, added: normalized });
});

app.delete("/api/sources", (req, res) => {
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (!rawUrl) {
    return res.status(400).json({ error: "Please provide a URL to remove." });
  }

  let normalized: string;
  try {
    normalized = canonicalUrl(rawUrl);
  } catch {
    return res.status(400).json({ error: "Invalid URL format." });
  }

  const defaultSet = new Set(DEFAULT_START_URLS.map((u) => canonicalUrl(u)));
  if (defaultSet.has(normalized)) {
    return res
      .status(400)
      .json({ error: "Built-in category websites cannot be deleted." });
  }

  const current = loadSources(dataDir);
  const updated = saveSources(
    current.filter((u) => u !== normalized),
    dataDir
  );
  return res.json({ sources: updated });
});

app.get("/api/status", (_req, res) => {
  let totalStored = 0;
  try {
    totalStored = Object.keys(loadRecords(jsonPath)).length;
  } catch {
    totalStored = 0;
  }
  const sources = loadSources(dataDir);
  res.json({
    ...scanState,
    total_stored: totalStored,
    config: {
      start_urls: sources,
      max_pages: MAX_PAGES,
      request_timeout: REQUEST_TIMEOUT,
    },
  });
});

app.get("/api/titles", (req, res) => {
  try {
    const allTitles = getCatalog();
    const q = String(req.query.q || "").trim().toLowerCase();
    const year = String(req.query.year || "").trim();
    const category = String(req.query.category || "").trim().toLowerCase();
    const source = String(req.query.source || "").trim().toLowerCase();

    const yearsSet = new Set<string>();
    const categoriesSet = new Set<string>();
    const sourcesSet = new Set<string>();

    for (const item of allTitles) {
      if (item.year) yearsSet.add(item.year);
      if (item.category && item.category !== "•") {
        categoriesSet.add(item.category);
      }
      const slug = sourceSlugFromPage(item.source_page);
      if (slug) sourcesSet.add(slug);
    }

    const filtered = allTitles.filter((item) => {
      if (q && !(item.title || "").toLowerCase().includes(q)) {
        return false;
      }
      if (year && item.year !== year) {
        return false;
      }
      if (category && (item.category || "").toLowerCase() !== category) {
        return false;
      }
      if (source && sourceSlugFromPage(item.source_page) !== source) {
        return false;
      }
      return true;
    });

    res.json({
      total: allTitles.length,
      filtered: filtered.length,
      years: Array.from(yearsSet).sort((a, b) => b.localeCompare(a)),
      categories: Array.from(categoriesSet).sort((a, b) => a.localeCompare(b)),
      sources: Array.from(sourcesSet).sort((a, b) => a.localeCompare(b)),
      titles: filtered,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to load titles";
    res.status(500).json({ error: message });
  }
});

app.get("/api/titles.json", (_req, res) => {
  if (!fs.existsSync(jsonPath)) {
    return res.status(404).json({ error: "titles.json not found" });
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.sendFile(jsonPath);
});

app.get("/api/titles.csv", (_req, res) => {
  if (!fs.existsSync(csvPath)) {
    return res.status(404).json({ error: "titles.csv not found" });
  }
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="titles.csv"');
  return res.sendFile(csvPath);
});

app.post("/api/scan", async (req, res) => {
  if (scanState.running) {
    return res.status(409).json({
      error: "A catalog scan is already running.",
      status: scanState,
    });
  }

  const requestedUrls = Array.isArray(req.body?.urls)
    ? req.body.urls
        .filter((u: unknown): u is string => typeof u === "string")
        .map((u: string) => u.trim())
        .filter(Boolean)
    : loadSources(dataDir);

  if (requestedUrls.length === 0) {
    return res.status(400).json({
      error: "Select at least one category website URL to scan.",
    });
  }

  scanState.running = true;
  scanState.started_at_utc = nowUtc();
  scanState.last_error = null;
  scanState.last_message = `Starting catalog metadata scan across ${requestedUrls.length} website(s)`;

  try {
    const { items, pages, sources } = await crawl(requestedUrls, (msg) => {
      scanState.last_message = msg;
    });
    const existing = loadRecords(jsonPath);
    const merged = mergeRecords(items, existing);
    const newCount = Object.keys(merged).filter((k) => !(k in existing)).length;
    saveRecords(merged, dataDir);

    const summary = {
      pages_scanned: pages,
      titles_found: items.length,
      new_titles: newCount,
      total_stored: Object.keys(merged).length,
      completed_at_utc: nowUtc(),
      sources,
    };
    scanState.last_summary = summary;
    scanState.last_message = "Scan completed";
    scanState.running = false;
    return res.json(summary);
  } catch (err) {
    const message =
      err instanceof CrawlError || err instanceof Error
        ? err.message
        : "Unknown scan failure";
    scanState.last_error = message;
    scanState.last_message = "Scan failed";
    scanState.running = false;
    return res.status(502).json({ error: message });
  }
});

app.get("/", (_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>VivaMax Title Collector</title>
  <meta name="description" content="Catalog metadata collector and browser for public VivaMax category listings." />
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0f1115;
      --surface: #171a21;
      --border: #282c37;
      --text: #e6e9ef;
      --muted: #9aa3b2;
      --accent: #e11d48;
      --accent-hover: #be123c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container {
      max-width: 1120px;
      margin: 0 auto;
      padding: 24px 16px 48px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
      margin-bottom: 20px;
    }
    h1 {
      margin: 0 0 4px;
      font-size: 1.5rem;
    }
    .subtitle {
      margin: 0;
      color: var(--muted);
      font-size: 0.9rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    button, .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 0.875rem;
      font-weight: 500;
      text-decoration: none;
      cursor: pointer;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button.primary:hover:not(:disabled) {
      background: var(--accent-hover);
    }
    button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px 16px;
      margin-bottom: 16px;
    }
    .panel-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 10px;
      flex-wrap: wrap;
    }
    .panel-title {
      font-size: 0.85rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--muted);
      margin: 0;
    }
    .source-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
      gap: 8px;
      margin-bottom: 12px;
    }
    .source-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      font-size: 0.85rem;
      background: var(--bg);
    }
    .source-item input[type="checkbox"] {
      margin: 0;
      width: 16px;
      height: 16px;
      accent-color: var(--accent);
    }
    .source-url {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
    }
    .add-source-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .add-source-row input {
      flex: 1;
      min-width: 240px;
    }
    .controls {
      display: grid;
      grid-template-columns: 1fr auto auto auto;
      gap: 10px;
      margin-bottom: 16px;
    }
    @media (max-width: 820px) {
      .controls { grid-template-columns: 1fr; }
    }
    input[type="search"], input[type="url"], select {
      padding: 8px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 0.9rem;
    }
    .banner {
      padding: 10px 14px;
      border-radius: 6px;
      background: var(--surface);
      border: 1px solid var(--border);
      margin-bottom: 16px;
      font-size: 0.875rem;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .banner.error {
      border-color: #991b1b;
      color: #fca5a5;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
      font-size: 0.9rem;
    }
    th, td {
      padding: 10px 12px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th {
      font-weight: 600;
      color: var(--muted);
      font-size: 0.8rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    tr:last-child td { border-bottom: none; }
    a { color: #60a5fa; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .thumb {
      width: 44px;
      height: 60px;
      object-fit: cover;
      border-radius: 4px;
      background: #232732;
      display: block;
    }
    .muted { color: var(--muted); }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>VivaMax Title Collector</h1>
        <p class="subtitle">Catalog metadata collected from public category listings</p>
      </div>
      <div class="actions">
        <button id="scanBtn" class="primary">Scan Selected Websites</button>
        <a class="btn" href="/api/titles.json" target="_blank" rel="noopener">titles.json</a>
        <a class="btn" href="/api/titles.csv" download="titles.csv">titles.csv</a>
      </div>
    </header>

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">Websites to Scan</h2>
        <span id="sourcesCount" class="muted" style="font-size: 0.82rem;">Loading sources...</span>
      </div>
      <div id="sourceList" class="source-list"></div>
      <form id="addSourceForm" class="add-source-row">
        <input id="newSourceInput" type="url" placeholder="https://vivamaxstream.com/category/..." required />
        <button type="submit">Add Website</button>
      </form>
    </section>

    <div id="statusBanner" class="banner">
      <span id="countText">Loading catalog...</span>
      <span id="scanText" class="muted"></span>
    </div>

    <div class="controls">
      <input id="searchInput" type="search" placeholder="Search titles..." />
      <select id="sourceFilter">
        <option value="">All websites</option>
      </select>
      <select id="yearFilter">
        <option value="">All years</option>
      </select>
      <select id="categoryFilter">
        <option value="">All categories</option>
      </select>
    </div>

    <table>
      <thead>
        <tr>
          <th>Poster</th>
          <th>Title</th>
          <th>Category</th>
          <th>Year</th>
          <th>Duration</th>
          <th>Source</th>
        </tr>
      </thead>
      <tbody id="catalogBody">
        <tr><td colspan="6" class="muted">Loading titles...</td></tr>
      </tbody>
    </table>
  </div>

  <script>
    const searchInput = document.getElementById("searchInput");
    const sourceFilter = document.getElementById("sourceFilter");
    const yearFilter = document.getElementById("yearFilter");
    const categoryFilter = document.getElementById("categoryFilter");
    const catalogBody = document.getElementById("catalogBody");
    const countText = document.getElementById("countText");
    const scanText = document.getElementById("scanText");
    const statusBanner = document.getElementById("statusBanner");
    const scanBtn = document.getElementById("scanBtn");
    const sourceList = document.getElementById("sourceList");
    const sourcesCount = document.getElementById("sourcesCount");
    const addSourceForm = document.getElementById("addSourceForm");
    const newSourceInput = document.getElementById("newSourceInput");

    let filtersPopulated = false;
    let configuredSources = [];

    function escapeHtml(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function renderSources() {
      sourcesCount.textContent = configuredSources.length + " website(s) configured";
      sourceList.innerHTML = configuredSources.map((url, idx) => {
        const id = "src_" + idx;
        return (
          '<label class="source-item" for="' + id + '">' +
            '<input type="checkbox" id="' + id + '" class="source-checkbox" value="' + escapeHtml(url) + '" checked />' +
            '<span class="source-url" title="' + escapeHtml(url) + '">' + escapeHtml(url.replace(/^https?:\\/\\//, "")) + "</span>" +
          "</label>"
        );
      }).join("");
    }

    async function loadSources() {
      const res = await fetch("/api/sources");
      const data = await res.json();
      configuredSources = Array.isArray(data.sources) ? data.sources : [];
      renderSources();
    }

    addSourceForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = newSourceInput.value.trim();
      if (!url) return;
      statusBanner.classList.remove("error");

      const res = await fetch("/api/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) {
        statusBanner.classList.add("error");
        scanText.textContent = data.error || "Could not add website";
        return;
      }
      configuredSources = data.sources || [];
      renderSources();
      newSourceInput.value = "";
      scanText.textContent = "Added website: " + data.added;
    });

    async function loadTitles() {
      const params = new URLSearchParams();
      if (searchInput.value.trim()) params.set("q", searchInput.value.trim());
      if (sourceFilter.value) params.set("source", sourceFilter.value);
      if (yearFilter.value) params.set("year", yearFilter.value);
      if (categoryFilter.value) params.set("category", categoryFilter.value);

      const res = await fetch("/api/titles?" + params.toString());
      const data = await res.json();

      if (!filtersPopulated && Array.isArray(data.years)) {
        for (const s of (data.sources || [])) {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = s;
          sourceFilter.appendChild(opt);
        }
        for (const y of data.years) {
          const opt = document.createElement("option");
          opt.value = y;
          opt.textContent = y;
          yearFilter.appendChild(opt);
        }
        for (const c of data.categories) {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = c;
          categoryFilter.appendChild(opt);
        }
        filtersPopulated = true;
      }

      countText.textContent = "Showing " + data.filtered + " of " + data.total + " stored titles";

      if (!data.titles || data.titles.length === 0) {
        catalogBody.innerHTML = '<tr><td colspan="6" class="muted">No matching titles found.</td></tr>';
        return;
      }

      catalogBody.innerHTML = data.titles.map(item => {
        const thumb = item.thumbnail
          ? '<img class="thumb" loading="lazy" src="' + escapeHtml(item.thumbnail) + '" alt="" />'
          : '<div class="thumb"></div>';
        const pageLabel = (item.source_page || "").replace("https://vivamaxstream.com", "") || "/";
        return (
          "<tr>" +
            "<td>" + thumb + "</td>" +
            '<td><a href="' + escapeHtml(item.url) + '" target="_blank" rel="noopener">' + escapeHtml(item.title) + "</a></td>" +
            "<td>" + escapeHtml(item.category || "—") + "</td>" +
            "<td>" + escapeHtml(item.year || "—") + "</td>" +
            "<td>" + escapeHtml(item.duration || "—") + "</td>" +
            '<td class="muted">' + escapeHtml(pageLabel) + "</td>" +
          "</tr>"
        );
      }).join("");
    }

    scanBtn.addEventListener("click", async () => {
      const selectedUrls = Array.from(document.querySelectorAll(".source-checkbox:checked"))
        .map(el => el.value);

      if (selectedUrls.length === 0) {
        statusBanner.classList.add("error");
        scanText.textContent = "Select at least one website to scan.";
        return;
      }

      scanBtn.disabled = true;
      statusBanner.classList.remove("error");
      scanText.textContent = "Scanning " + selectedUrls.length + " website(s)...";

      try {
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ urls: selectedUrls }),
        });
        const data = await res.json();
        if (!res.ok) {
          statusBanner.classList.add("error");
          scanText.textContent = data.error || "Scan failed";
        } else {
          scanText.textContent =
            "Scanned " + data.pages_scanned + " pages across " + data.sources.length +
            " website(s) (" + data.titles_found + " found, " + data.new_titles + " new)";
          filtersPopulated = false;
          sourceFilter.innerHTML = '<option value="">All websites</option>';
          yearFilter.innerHTML = '<option value="">All years</option>';
          categoryFilter.innerHTML = '<option value="">All categories</option>';
          await loadTitles();
        }
      } catch (err) {
        statusBanner.classList.add("error");
        scanText.textContent = err.message || "Request error";
      } finally {
        scanBtn.disabled = false;
      }
    });

    searchInput.addEventListener("input", loadTitles);
    sourceFilter.addEventListener("change", loadTitles);
    yearFilter.addEventListener("change", loadTitles);
    categoryFilter.addEventListener("change", loadTitles);

    loadSources();
    loadTitles();
  </script>
</body>
</html>`);
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VivaMax Title Collector running at http://0.0.0.0:${PORT}`);
});
