import os
import sys

sys.path.insert(0, os.getcwd())
import plugins

assert any(getattr(p, "NAME", None) == "wordcount" for p in plugins.REGISTRY), "not registered"
assert os.path.exists(os.path.join("plugins", "plugin_wordcount.py")), "wrong file name"
assert plugins.run("wordcount", "one two  three\nfour") == "4"
assert plugins.run("wordcount", "") == "0"
assert plugins.run("upper", "x") == "X"
log = open("CHANGELOG.md").read()
assert "- plugin: wordcount" in log, "changelog line missing"
assert log.index("- plugin: wordcount") > log.index("Unreleased"), "changelog entry in the wrong place"
