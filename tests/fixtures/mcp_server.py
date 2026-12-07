"""A tiny MCP server for mora's tests. Run with `python3 -I mcp_server.py stdio`
or `python3 -I mcp_server.py http PORTFILE`.

Tools: echo(text), add(a, b), fail(), image(), slow(seconds), notify(text).
tools/list is paginated with a page size of 2 so the client's cursor handling is tested.
"""
import json
import sys
import time

TOOLS = [
    {"name": "echo", "description": "Echo the text back",
     "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}},
    {"name": "add", "description": "Add two integers",
     "inputSchema": {"type": "object", "properties": {"a": {"type": "integer"}, "b": {"type": "integer"}}}},
    {"name": "fail", "description": "Always reports an error",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "image", "description": "Returns text and an image",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "slow", "description": "Sleeps, then answers",
     "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number"}}}},
]
PAGE = 2
SESSION = "sess-123"


def call_tool(name, args):
    if name == "echo":
        return {"content": [{"type": "text", "text": "echo: " + args.get("text", "")}]}
    if name == "add":
        return {"content": [{"type": "text", "text": str(args.get("a", 0) + args.get("b", 0))}]}
    if name == "fail":
        return {"isError": True, "content": [{"type": "text", "text": "something broke"}]}
    if name == "image":
        return {"content": [{"type": "text", "text": "here"},
                            {"type": "image", "data": "AAAA", "mimeType": "image/png"}]}
    if name == "slow":
        time.sleep(float(args.get("seconds", 1)))
        return {"content": [{"type": "text", "text": "slept"}]}
    return None


def handle(msg):
    """Returns a response dict for a request, or None for a notification."""
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": "2025-03-26", "capabilities": {"tools": {}},
            "serverInfo": {"name": "fixture", "version": "1"}}}
    if method == "tools/list":
        start = int((msg.get("params") or {}).get("cursor") or 0)
        page = TOOLS[start:start + PAGE]
        res = {"tools": page}
        if start + PAGE < len(TOOLS):
            res["nextCursor"] = str(start + PAGE)
        return {"jsonrpc": "2.0", "id": mid, "result": res}
    if method == "tools/call":
        p = msg.get("params") or {}
        res = call_tool(p.get("name"), p.get("arguments") or {})
        if res is None:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool " + str(p.get("name"))}}
        return {"jsonrpc": "2.0", "id": mid, "result": res}
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found: " + str(method)}}


def stdio():
    import threading
    lock = threading.Lock()

    def out(obj):
        with lock:
            sys.stdout.write(json.dumps(obj) + "\n")
            sys.stdout.flush()

    def serve(msg):
        if msg.get("method") == "tools/call":
            # an unrelated notification before the answer: the client must route around it
            out({"jsonrpc": "2.0", "method": "notifications/message",
                 "params": {"level": "info", "data": "working"}})
        resp = handle(msg)
        if resp is not None:
            out(resp)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        sys.stderr.write("handled " + str(msg.get("method")) + "\n")
        sys.stderr.flush()
        # one thread per request so a slow tool does not block the others
        threading.Thread(target=serve, args=(msg,), daemon=True).start()


def http(portfile):
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            msg = json.loads(self.rfile.read(n))
            method = msg.get("method")
            sid = self.headers.get("Mcp-Session-Id")
            if method != "initialize" and sid != SESSION:
                body = b'{"error":"bad session"}'
                self.send_response(400)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.headers.get("X-Test") != "yes":
                body = b'{"error":"missing X-Test header"}'
                self.send_response(401)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            resp = handle(msg)
            if resp is None:
                self.send_response(202)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if method == "tools/call":
                # answer as an SSE stream with a log notification first
                note = {"jsonrpc": "2.0", "method": "notifications/message", "params": {"data": "x"}}
                body = ("event: message\ndata: " + json.dumps(note) + "\n\n"
                        "event: message\ndata: " + json.dumps(resp) + "\n\n").encode()
                ctype = "text/event-stream"
            else:
                body = json.dumps(resp).encode()
                ctype = "application/json"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            if method == "initialize":
                self.send_header("Mcp-Session-Id", SESSION)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = HTTPServer(("127.0.0.1", 0), H)
    with open(portfile, "w") as f:
        f.write(str(srv.server_address[1]))
    srv.serve_forever()


if __name__ == "__main__":
    if sys.argv[1] == "stdio":
        stdio()
    else:
        http(sys.argv[2])
