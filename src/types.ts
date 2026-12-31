export interface TitleItem {
  title: string;
  url: string;
  category: string | null;
  year: string | null;
  duration: string | null;
  thumbnail: string | null;
  source_page: string;
}

export interface TitleRecord {
  title: string;
  url: string;
  category?: string | null;
  year?: string | null;
  duration?: string | null;
  thumbnail?: string | null;
  source_page?: string;
  first_seen_utc: string;
  last_seen_utc: string;
}

export interface SourceScanResult {
  start_url: string;
  pages_scanned: number;
  titles_found: number;
  error?: string;
}

export interface ScanSummary {
  pages_scanned: number;
  titles_found: number;
  new_titles: number;
  total_stored: number;
  completed_at_utc: string;
  sources: SourceScanResult[];
}

export interface ScanState {
  running: boolean;
  started_at_utc: string | null;
  last_message: string | null;
  last_error: string | null;
  last_summary: ScanSummary | null;
}
