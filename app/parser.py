from __future__ import annotations

import re
from urllib.parse import urljoin, urlparse, urldefrag
from bs4 import BeautifulSoup, Tag

SKIP_TEXT = {
    "home", "next", "previous", "prev", "read more", "watch now",
    "vivamax", "categories", "genres", "years", "all casts",
}

def clean_text(value: str | None) -> str | None:
    if not value:
        return None
    value = re.sub(r"\s+", " ", value).strip()
    return value or None

def canonical_url(url: str) -> str:
    url, _ = urldefrag(url)
    parsed = urlparse(url)
    # Normalize trailing slash, preserve query parameters used by pagination.
    path = parsed.path or "/"
    if path != "/" and not path.endswith("/"):
        path += "/"
    return parsed._replace(path=path, fragment="").geturl()

def _same_site(url: str, base_url: str) -> bool:
    return urlparse(url).netloc.lower() == urlparse(base_url).netloc.lower()

def _find_card_container(link: Tag) -> Tag:
    node = link
    # Prefer a compact ancestor that contains a heading and metadata.
    for _ in range(5):
        parent = node.parent
        if not isinstance(parent, Tag):
            break
        text = clean_text(parent.get_text(" ", strip=True)) or ""
        if len(text) > 500:
            break
        if parent.find(["h2", "h3", "h4"]) or parent.find("img"):
            node = parent
            if len(text) > 20:
                break
        else:
            node = parent
    return node

def _extract_year(text: str) -> str | None:
    match = re.search(r"\b(19\d{2}|20\d{2})\b", text)
    return match.group(1) if match else None

def _extract_duration(text: str) -> str | None:
    match = re.search(r"\b\d+\s*h(?:\s*\d+\s*m)?\b|\b\d+\s*m\b", text, re.I)
    return re.sub(r"\s+", " ", match.group(0)) if match else None

def _category_from_container(container: Tag) -> str | None:
    # Category labels are often linked separately from the title.
    for candidate in container.find_all(["a", "span", "div"], limit=12):
        txt = clean_text(candidate.get_text(" ", strip=True))
        if txt and len(txt) <= 35 and txt.lower() not in SKIP_TEXT:
            if not re.search(r"\b(19\d{2}|20\d{2})\b", txt):
                return txt
    return None

def extract_titles(html: str, page_url: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    results: list[dict] = []
    seen: set[str] = set()

    # Heading-linked titles are the most reliable generic pattern.
    title_links = []
    for heading in soup.find_all(["h2", "h3", "h4"]):
        link = heading.find("a", href=True)
        if link:
            title_links.append(link)

    # Fallback: links with card-like ancestors and non-navigation labels.
    if not title_links:
        for link in soup.find_all("a", href=True):
            label = clean_text(link.get_text(" ", strip=True))
            if not label or label.lower() in SKIP_TEXT or len(label) < 2:
                continue
            href = urljoin(page_url, link["href"])
            path = urlparse(href).path.lower()
            if "/category/" in path or "/tag/" in path or "/genre/" in path:
                continue
            if path in ("/", "") or not _same_site(href, page_url):
                continue
            title_links.append(link)

    for link in title_links:
        title = clean_text(link.get_text(" ", strip=True))
        href = canonical_url(urljoin(page_url, link.get("href", "")))
        if not title or title.lower() in SKIP_TEXT or not _same_site(href, page_url):
            continue
        path = urlparse(href).path.lower()
        if any(part in path for part in ("/category/", "/tag/", "/genre/", "/page/")):
            continue
        if href in seen:
            continue

        container = _find_card_container(link)
        card_text = clean_text(container.get_text(" ", strip=True)) or title
        # Reject broad navigation/footer containers.
        if len(card_text) > 700:
            card_text = title

        image = container.find("img")
        thumbnail = None
        if image:
            thumbnail = (
                image.get("data-src")
                or image.get("data-lazy-src")
                or image.get("data-original")
                or image.get("src")
            )
            if thumbnail:
                thumbnail = urljoin(page_url, thumbnail)

        seen.add(href)
        results.append({
            "title": title,
            "url": href,
            "category": _category_from_container(container),
            "year": _extract_year(card_text),
            "duration": _extract_duration(card_text),
            "thumbnail": thumbnail,
            "source_page": canonical_url(page_url),
        })

    return results

def find_next_page(html: str, page_url: str) -> str | None:
    soup = BeautifulSoup(html, "html.parser")

    # Standard rel=next.
    rel_next = soup.find("a", rel=lambda value: value and "next" in (
        value if isinstance(value, list) else str(value).split()
    ), href=True)
    if rel_next:
        candidate = canonical_url(urljoin(page_url, rel_next["href"]))
        if _same_site(candidate, page_url):
            return candidate

    # Common WordPress and theme pagination patterns.
    selectors = [
        "a.next", "a.next.page-numbers", ".pagination a.next",
        ".nav-links a.next", "a[aria-label*='Next']",
        "a[aria-label*='next']",
    ]
    for selector in selectors:
        link = soup.select_one(selector)
        if link and link.get("href"):
            candidate = canonical_url(urljoin(page_url, link["href"]))
            if _same_site(candidate, page_url):
                return candidate

    # Text fallback. Only follow explicit next controls.
    for link in soup.find_all("a", href=True):
        label = clean_text(link.get_text(" ", strip=True)) or ""
        aria = clean_text(link.get("aria-label")) or ""
        rel = link.get("rel") or []
        rel_text = " ".join(rel) if isinstance(rel, list) else str(rel)
        if (
            label.lower() in {"next", "next page", "older posts", "›", "»", "→"}
            or "next" in aria.lower()
            or "next" in rel_text.lower()
        ):
            candidate = canonical_url(urljoin(page_url, link["href"]))
            if _same_site(candidate, page_url):
                return candidate

    return None
