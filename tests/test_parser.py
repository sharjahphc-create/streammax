import unittest
from app.parser import extract_titles, find_next_page, canonical_url

SAMPLE = """
<html><body>
<div class="movie-card">
  <a href="/movie/sample-film/"><h3>Sample Film</h3></a>
  <a href="/category/drama/">Drama</a>
  <span>2026 • 1h 20m</span>
  <img src="/images/sample.jpg">
</div>
<nav class="pagination"><a class="next" href="/category/vivamax/page/2/">Next</a></nav>
</body></html>
"""

class ParserTests(unittest.TestCase):
    def test_extract_title_and_metadata(self):
        items = extract_titles(SAMPLE, "https://vivamaxstream.com/category/vivamax/")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "Sample Film")
        self.assertEqual(items[0]["year"], "2026")
        self.assertEqual(items[0]["duration"], "1h 20m")
        self.assertEqual(items[0]["thumbnail"], "https://vivamaxstream.com/images/sample.jpg")

    def test_next_page(self):
        self.assertEqual(
            find_next_page(SAMPLE, "https://vivamaxstream.com/category/vivamax/"),
            "https://vivamaxstream.com/category/vivamax/page/2/"
        )

    def test_canonical_trailing_slash(self):
        self.assertEqual(
            canonical_url("https://example.com/movie/test"),
            "https://example.com/movie/test/"
        )

if __name__ == "__main__":
    unittest.main()
