import os

START_URL = os.getenv(
    "START_URL",
    "https://vivamaxstream.com/category/vivamax/"
)
REQUEST_TIMEOUT = int(os.getenv("REQUEST_TIMEOUT", "25"))
REQUEST_DELAY_SECONDS = float(os.getenv("REQUEST_DELAY_SECONDS", "2.0"))
MAX_PAGES = int(os.getenv("MAX_PAGES", "100"))
USER_AGENT = os.getenv(
    "USER_AGENT",
    "VivaMaxCatalogMetadataCollector/1.0 (+https://github.com/)"
)
DATA_DIR = os.getenv("DATA_DIR", "data")
