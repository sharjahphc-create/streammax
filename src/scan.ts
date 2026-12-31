import path from "node:path";
import { DATA_DIR, START_URLS } from "./config.js";
import { crawl, CrawlError, mergeRecords } from "./scraper.js";
import { loadRecords, loadSources, saveRecords } from "./storage.js";

async function main(): Promise<void> {
  const dataDir = path.resolve(DATA_DIR);
  const jsonPath = path.join(dataDir, "titles.json");

  const targetUrls =
    process.env.START_URLS || process.env.START_URL
      ? START_URLS
      : loadSources(dataDir);

  console.log(
    `Starting catalog metadata scan across ${targetUrls.length} website(s)`
  );
  const { items, pages, sources } = await crawl(targetUrls);
  const existing = loadRecords(jsonPath);
  const merged = mergeRecords(items, existing);
  const newCount = Object.keys(merged).filter((k) => !(k in existing)).length;
  saveRecords(merged, dataDir);

  console.log("\nScan completed");
  console.log(`Pages scanned: ${pages}`);
  console.log(`Titles found this scan: ${items.length}`);
  console.log(`New titles: ${newCount}`);
  console.log(`Total unique titles stored: ${Object.keys(merged).length}`);
  for (const src of sources) {
    const status = src.error
      ? `error: ${src.error}`
      : `${src.pages_scanned} pages, ${src.titles_found} titles`;
    console.log(`  - ${src.start_url}: ${status}`);
  }
  console.log(`Output: ${jsonPath} and ${path.join(dataDir, "titles.csv")}`);
}

main().catch((err) => {
  if (err instanceof CrawlError || err instanceof Error) {
    console.error(`Scan failed: ${err.message}`);
  } else {
    console.error("Scan failed:", err);
  }
  process.exit(1);
});
