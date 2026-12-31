from pathlib import Path
from .config import DATA_DIR
from .scraper import crawl, merge_records
from .storage import load_records, save_records

def main() -> None:
    data_dir = Path(DATA_DIR)
    json_path = data_dir / "titles.json"

    print("Starting VivaMax category metadata scan")
    items, pages = crawl()
    existing = load_records(json_path)
    merged = merge_records(items, existing)
    new_count = len(set(merged) - set(existing))
    save_records(merged, data_dir)

    print("\nScan completed")
    print(f"Pages scanned: {pages}")
    print(f"Titles found this scan: {len(items)}")
    print(f"New titles: {new_count}")
    print(f"Total unique titles stored: {len(merged)}")
    print(f"Output: {json_path} and {data_dir / 'titles.csv'}")

if __name__ == "__main__":
    main()
