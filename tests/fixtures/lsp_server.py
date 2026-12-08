"""A tiny language server for mora's tests: `python3 -I -X utf8 lsp_server.py [key=value ...]`.

Speaks Content-Length framed JSON-RPC on stdin/stdout. Options (all optional):
  log=PATH     append one line per message received after `initialize` (method, or "response <id>")
  delay=SECS   wait this long before publishing diagnostics (default 0)
  nodiag=1     never publish diagnostics
  stalefirst=SECS  on didChange, first publish the OLD text's diagnostics with the old version,
               then after SECS the real ones
  stalelate=SECS   on didChange, publish the real diagnostics, then after SECS a late stale
                   publication (old version, old text)
  alturi=1     publish diagnostics under another spelling of the URI (`-`, `.` and `_` as %XX)
  nover=1      omit `version` from publications
  twice=1      publish diagnostics twice per change (an empty list first, then the real one)

Behaviour, on plain text "documents":
  diagnostics   a line containing BAD is an error at that column, WARN a warning
  definition    the line `def NAME` (any indent) of the word under the cursor
  references    every occurrence of the word in the open documents
  hover         "**word** at LINE:COL" as markdown
  documentSymbol  `class X` / `def f` lines (functions indented under a class are children)
  rename        replaces the word everywhere; new names starting with `c_` answer with the
                `changes` form of WorkspaceEdit, others with `documentChanges`
Before answering `initialize` it sends three requests to the client (workDoneProgress/create,
client/registerCapability, workspace/configuration) and logs their responses.
"""
import json
import re
import sys
import time

OPTS = dict(a.split("=", 1) for a in sys.argv[1:] if "=" in a)
LOG = OPTS.get("log")
DELAY = float(OPTS.get("delay", "0"))
DOCS = {}
WORD = re.compile(r"\w+")


def log(text):
    if LOG:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(text + "\n")


def send(msg):
    data = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    out = sys.stdout.buffer
    out.write(b"Content-Length: %d\r\n\r\n" % len(data))
    out.write(data)
    out.flush()


def read_message():
    headers = {}
    stream = sys.stdin.buffer
    while True:
        line = stream.readline()
        if not line:
            return None
        line = line.decode("ascii").strip()
        if not line:
            break
        k, _, v = line.partition(":")
        headers[k.strip().lower()] = v.strip()
    body = stream.read(int(headers["content-length"]))
    return json.loads(body.decode("utf-8"))


def u16(s):
    return len(s.encode("utf-16-le")) // 2


def from_u16(line, units):
    """Index (in characters) of the UTF-16 column `units` of `line`."""
    n = 0
    for i, ch in enumerate(line):
        if n >= units:
            return i
        n += 2 if ord(ch) > 0xFFFF else 1
    return len(line)


def rng(line, a, b, text):
    return {"start": {"line": line, "character": u16(text[:a])},
            "end": {"line": line, "character": u16(text[:b])}}


def diagnostics(text):
    out = []
    for n, line in enumerate(text.split("\n")):
        for word, sev in (("BAD", 1), ("WARN", 2)):
            at = line.find(word)
            if at >= 0:
                out.append({"range": rng(n, at, at + len(word), line), "severity": sev,
                            "source": "fake", "message": "found " + word})
    return out


def spell(uri):
    if not OPTS.get("alturi"):
        return uri
    return "".join("%%%02X" % ord(c) if c in "-._" else c for c in uri)


def send_diags(uri, text, version):
    params = {"uri": spell(uri), "diagnostics": diagnostics(text)}
    if version is not None and not OPTS.get("nover"):
        params["version"] = version
    send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": params})


def publish(uri, old=None):
    if OPTS.get("nodiag"):
        return
    if DELAY:
        time.sleep(DELAY)
    text, version = DOCS[uri]
    if OPTS.get("twice"):
        send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics",
              "params": {"uri": spell(uri), "diagnostics": []}})
    if old and OPTS.get("stalefirst"):
        send_diags(uri, old[0], old[1])
        time.sleep(float(OPTS["stalefirst"]))
    send_diags(uri, text, version)
    if old and OPTS.get("stalelate"):
        time.sleep(float(OPTS["stalelate"]))
        send_diags(uri, old[0], old[1])


def word_at(uri, pos):
    lines = DOCS[uri][0].split("\n")
    if pos["line"] >= len(lines):
        return None
    line = lines[pos["line"]]
    col = from_u16(line, pos["character"])
    for m in WORD.finditer(line):
        if m.start() <= col <= m.end():
            return m.group(0)
    return None


def occurrences(word):
    for uri, (text, _) in DOCS.items():
        for n, line in enumerate(text.split("\n")):
            for m in re.finditer(r"\b" + re.escape(word) + r"\b", line):
                yield uri, n, m.start(), m.end(), line


def symbols(uri):
    out = []
    cls = None
    for n, line in enumerate(DOCS[uri][0].split("\n")):
        m = re.match(r"(\s*)(class|def) (\w+)", line)
        if not m:
            continue
        r = rng(n, 0, len(line), line)
        sym = {"name": m.group(3), "kind": 5 if m.group(2) == "class" else 12,
               "range": r, "selectionRange": rng(n, m.start(3), m.end(3), line), "children": []}
        if m.group(1) and cls is not None:
            cls["children"].append(sym)
        else:
            out.append(sym)
            cls = sym if m.group(2) == "class" else None
    return out


def handle(msg):
    method, mid, p = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if method == "initialize":
        for req in ({"jsonrpc": "2.0", "id": "wd-1", "method": "window/workDoneProgress/create",
                     "params": {"token": "t"}},
                    {"jsonrpc": "2.0", "id": 90, "method": "client/registerCapability",
                     "params": {"registrations": []}},
                    {"jsonrpc": "2.0", "id": 91, "method": "workspace/configuration",
                     "params": {"items": [{"section": "a"}, {"section": "b"}]}}):
            send(req)
        log("root " + str(p.get("rootUri")))
        log("folders " + json.dumps(p.get("workspaceFolders")))
        return {"capabilities": {"textDocumentSync": 1, "definitionProvider": True,
                                 "referencesProvider": True, "hoverProvider": True,
                                 "documentSymbolProvider": True, "renameProvider": True},
                "serverInfo": {"name": "fake-lsp"}}
    if method == "shutdown":
        return None
    if method == "textDocument/didOpen":
        d = p["textDocument"]
        DOCS[d["uri"]] = (d["text"], d["version"])
        publish(d["uri"])
    elif method == "textDocument/didChange":
        d = p["textDocument"]
        old = DOCS.get(d["uri"])
        DOCS[d["uri"]] = (p["contentChanges"][-1]["text"], d["version"])
        publish(d["uri"], old)
    elif method == "textDocument/didClose":
        uri = p["textDocument"]["uri"]
        DOCS.pop(uri, None)
        send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics",
              "params": {"uri": uri, "diagnostics": []}})
    elif method == "textDocument/definition":
        uri = p["textDocument"]["uri"]
        word = word_at(uri, p["position"])
        for n, line in enumerate(DOCS[uri][0].split("\n")):
            m = re.search(r"def (" + re.escape(word or "\0") + r")\b", line)
            if m:
                return {"uri": uri, "range": rng(n, m.start(1), m.end(1), line)}
        return None
    elif method == "textDocument/references":
        word = word_at(p["textDocument"]["uri"], p["position"])
        if not word:
            return []
        return [{"uri": u, "range": rng(n, a, b, line)} for u, n, a, b, line in occurrences(word)]
    elif method == "textDocument/hover":
        word = word_at(p["textDocument"]["uri"], p["position"])
        if not word:
            return None
        pos = p["position"]
        return {"contents": {"kind": "markdown",
                             "value": "**%s** at %d:%d" % (word, pos["line"], pos["character"])}}
    elif method == "textDocument/documentSymbol":
        return symbols(p["textDocument"]["uri"])
    elif method == "textDocument/rename":
        word = word_at(p["textDocument"]["uri"], p["position"])
        if not word:
            return {"error": {"code": -32602, "message": "nothing to rename here"}}
        per_uri = {}
        for u, n, a, b, line in occurrences(word):
            per_uri.setdefault(u, []).append({"range": rng(n, a, b, line), "newText": p["newName"]})
        if p["newName"].startswith("c_"):
            return {"changes": per_uri}
        return {"documentChanges": [
            {"textDocument": {"uri": u, "version": DOCS[u][1]}, "edits": edits}
            for u, edits in per_uri.items()]}
    return {"__unknown": True}


def main():
    while True:
        msg = read_message()
        if msg is None:
            return
        method, mid = msg.get("method"), msg.get("id")
        if method is None:
            log("response %s %s" % (mid, json.dumps(msg.get("result"))))
            continue
        if method != "initialize" or True:
            log(method)
        if method == "exit":
            return
        res = handle(msg)
        if mid is None:
            continue
        if isinstance(res, dict) and res.get("__unknown"):
            send({"jsonrpc": "2.0", "id": mid,
                  "error": {"code": -32601, "message": "method not found: " + str(method)}})
        elif isinstance(res, dict) and "error" in res and len(res) == 1:
            send({"jsonrpc": "2.0", "id": mid, "error": res["error"]})
        else:
            send({"jsonrpc": "2.0", "id": mid, "result": res})


main()
