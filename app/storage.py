from __future__ import annotations

import csv
import json
from pathlib import Path
from datetime import datetime, timezone

FIELDS = [
    "title", "url", "category", "year", "duration", "thumbnail",
    "source_page", "first_seen_utc", "last_seen_utc"
]

def now_utc() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()

def load_records(json_path: Path) -> dict[str, dict]:
    if not json_path.exists():
        return {}
    try:
        data = json.loads(json_path.read_text(encoding="utf-8"))
        return {item["url"]: item for item in data if item.get("url")}
    except (json.JSONDecodeError, OSError, TypeError):
        raise RuntimeError(f"Could not read existing data file: {json_path}")

def save_records(records: dict[str, dict], data_dir: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    ordered = sorted(records.values(), key=lambda x: (x.get("title") or "").casefold())
    json_path = data_dir / "titles.json"
    csv_path = data_dir / "titles.csv"

    json_path.write_text(
        json.dumps(ordered, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8"
    )
    with csv_path.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.DictWriter(handle, fieldnames=FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(ordered)
