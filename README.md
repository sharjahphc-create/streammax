# VivaMax Title Collector

A small, scheduled catalog metadata collector for the public VivaMax category page.

- Starts at `https://vivamaxstream.com/category/vivamax/`
- Follows discovered pagination links until no next page is found
- Extracts title, detail URL, category, year, duration, thumbnail (when present), and discovery/update timestamps
- Deduplicates by normalized detail URL
- Writes `data/titles.json` and `data/titles.csv`
- Runs every 12 hours with GitHub Actions

This project collects catalog metadata only. It does not download, proxy, or host video content and does not bypass Cloudflare, CAPTCHAs, login walls, or other access controls.

## 1. Create the GitHub repository

Create a repository, for example `vivamax-title-collector`, then upload the contents of this ZIP to the repository root.

## 2. Enable Actions write permission

In GitHub:
1. Open **Settings → Actions → General**.
2. Under **Workflow permissions**, select **Read and write permissions**.
3. Save.

The workflow commits updated `data/titles.json` and `data/titles.csv` after a successful scan.

## 3. Run it

- Scheduled scan: every 12 hours at 00:17 and 12:17 UTC.
- Manual scan: **Actions → VivaMax Catalog Scan → Run workflow**.
- The first run may take longer because it discovers every page.

GitHub scheduled workflows can start late during busy periods. They are not an exact-time scheduler.

## 4. Read the collected data

After a successful run:
- `data/titles.json` — complete structured catalog
- `data/titles.csv` — spreadsheet-friendly export

You can access the JSON directly through GitHub's raw-file URL:
`https://raw.githubusercontent.com/OWNER/REPOSITORY/main/data/titles.json`

Replace `OWNER` and `REPOSITORY` with your GitHub details. Keep the repository public if you want an unauthenticated app to fetch the raw JSON. For private repositories, use an authenticated backend or a suitable deployment.

## 5. Configuration

Set repository Actions variables (Settings → Secrets and variables → Actions → Variables), or edit the defaults in `app/config.py`.

| Variable | Default | Meaning |
|---|---|---|
| `START_URL` | category URL | First page to scan |
| `REQUEST_TIMEOUT` | `25` | HTTP timeout in seconds |
| `REQUEST_DELAY_SECONDS` | `2.0` | Delay between pages |
| `MAX_PAGES` | `100` | Safety cap against pagination loops |
| `USER_AGENT` | project user agent | Identifies the collector |

## 6. Cloudflare / access failures

If the site returns a Cloudflare challenge, CAPTCHA, HTTP 403/429, or another access-denied response, the collector records a clear error and stops. It intentionally does not attempt to evade the protection. Use a permitted feed/API or obtain permission from the site operator if automated access is blocked.

## 7. Local test (optional)

Requires Python 3.11+.

```bash
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
source .venv/bin/activate

pip install -r requirements.txt
python -m app.main
```

The local run writes to `data/` and prints a summary. You can override settings with environment variables.

## Notes about the site's HTML

The scraper uses several generic selectors and a link-based fallback because category themes differ. The live page's exact card markup can change. If a run reports zero extracted titles, inspect the saved GitHub Actions log and update `app/parser.py` selectors to match the current markup. Do not treat a successful HTTP response with zero cards as a successful complete scan: the program exits with an error in that case.
