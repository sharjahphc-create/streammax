from __future__ import annotations

import time
import requests
from urllib.parse import urlparse
from .config import (
    START_URL, REQUEST_TIMEOUT, REQUEST_DELAY_SECONDS, MAX_PAGES, USER_AGENT
)
from .parser import extract_titles, find_next_page, canonical_url
from .storage import now_utc

class CrawlError(RuntimeError):
    pass

def fetch(session: requests.Session, url: str) -> str:
    try:
        response = session.get(url, timeout=REQUEST_TIMEOUT)
    except requests.RequestException as exc:
        raise CrawlError(f"Request failed for {url}: {exc}") from exc

    if response.status_code in (403, 429):
        raise CrawlError(
            f"Access denied/rate limited (HTTP {response.status_code}) at {url}. "
            "The collector will not bypass access controls."
        )
    if response.status_code >= 400:
        raise CrawlError(f"HTTP {response.status_code} at {url}")
    content_type = response.headers.get("Content-Type", "").lower()
    if "text/html" not in content_type:
        raise CrawlError(f"Expected HTML but received {content_type!r} at {url}")

    lowered = response.text[:10000].lower()
    challenge_markers = (
        "cf-chl-", "just a moment", "checking your browser",
        "verify you are human", "attention required! | cloudflare"
    )
    if any(marker in lowered for marker in challenge_markers):
        raise CrawlError(
            f"Anti-bot challenge detected at {url}. No bypass will be attempted."
        )
    return response.text

def crawl() -> tuple[list[dict], int]:
    session = requests.Session()
    session.headers.update({
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.8",
    })

    current = canonical_url(START_URL)
    visited: set[str] = set()
    collected: dict[str, dict] = {}
    pages = 0

    while current and current not in visited and pages < MAX_PAGES:
        if urlparse(current).scheme not in ("http", "https"):
            raise CrawlError(f"Unexpected URL scheme: {current}")
        visited.add(current)
        print(f"[{pages + 1}/{MAX_PAGES}] Fetching {current}")
        html = fetch(session, current)
        page_items = extract_titles(html, current)
        print(f"  Found {len(page_items)} candidate titles")

        for item in page_items:
            collected[item["url"]] = item

        pages += 1
        next_url = find_next_page(html, current)
        if next_url and next_url in visited:
            print(f"  Pagination loop detected; already visited {next_url}")
            break
        current = next_url
        if current and pages < MAX_PAGES:
            time.sleep(REQUEST_DELAY_SECONDS)

    if pages >= MAX_PAGES and current:
        raise CrawlError(
            f"Reached MAX_PAGES={MAX_PAGES}; increase the safety cap if pagination is legitimate."
        )
    if pages == 0:
        raise CrawlError("No pages were scanned.")
    if not collected:
        raise CrawlError(
            "Zero titles extracted. The site's HTML may have changed; inspect parser selectors."
        )

    return list(collected.values()), pages

def merge_records(new_items: list[dict], existing: dict[str, dict]) -> dict[str, dict]:
    timestamp = now_utc()
    merged = dict(existing)
    for item in new_items:
        old = merged.get(item["url"], {})
        record = dict(old)
        record.update({k: v for k, v in item.items() if v is not None})
        record["first_seen_utc"] = old.get("first_seen_utc", timestamp)
        record["last_seen_utc"] = timestamp
        merged[item["url"]] = record
    return merged
