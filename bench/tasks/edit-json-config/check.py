import json
import os

d = json.load(open("settings.json"))
o = json.load(open(os.path.join(os.environ["TASK_DIR"], "orig.json")))
assert d["debug"] is False
assert d["timeout_seconds"] == 60
assert d["workers"] == 4
assert d["regions"] == o["regions"] + ["eu-west"]
for key in ("name", "retries", "features"):
    assert d[key] == o[key], key
assert set(d) == set(o) | {"workers"}
