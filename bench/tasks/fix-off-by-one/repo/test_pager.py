import unittest

from pager import page_count, paginate


class PagerTest(unittest.TestCase):
    def setUp(self):
        self.items = list(range(1, 11))

    def test_first_page(self):
        self.assertEqual(paginate(self.items, 1, 4), [1, 2, 3, 4])

    def test_middle_page(self):
        self.assertEqual(paginate(self.items, 2, 4), [5, 6, 7, 8])

    def test_last_partial_page(self):
        self.assertEqual(paginate(self.items, 3, 4), [9, 10])

    def test_past_the_end(self):
        self.assertEqual(paginate(self.items, 4, 4), [])

    def test_bad_arguments(self):
        with self.assertRaises(ValueError):
            paginate(self.items, 0, 4)

    def test_page_count(self):
        self.assertEqual(page_count(10, 4), 3)
        self.assertEqual(page_count(8, 4), 2)


if __name__ == "__main__":
    unittest.main()
