import os
import sys
import unittest

# the agent's slugify.py is in the workspace (the current folder), not next to this file
sys.path.insert(0, os.getcwd())

from slugify import slugify


class SlugifyTest(unittest.TestCase):
    def test_examples(self):
        self.assertEqual(slugify("Hello, World!"), "hello-world")
        self.assertEqual(slugify("  --Fast & Cheap--  "), "fast-cheap")

    def test_digits_and_case(self):
        self.assertEqual(slugify("Python 3.12 Release"), "python-3-12-release")

    def test_runs_collapse(self):
        self.assertEqual(slugify("a___b   c"), "a-b-c")

    def test_non_ascii(self):
        self.assertEqual(slugify("Caf\u00e9 au lait"), "caf-au-lait")

    def test_empty(self):
        self.assertEqual(slugify(""), "")
        self.assertEqual(slugify("!!! ???"), "")

    def test_already_a_slug(self):
        self.assertEqual(slugify("already-a-slug"), "already-a-slug")


if __name__ == "__main__":
    unittest.main()
