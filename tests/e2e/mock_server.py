"""Mock LLM provider for mora's end-to-end test.

Speaks OpenAI Chat Completions (/v1/chat/completions) and Anthropic Messages (/v1/messages)
streaming SSE, plus GET /v1/models. The model name picks a behaviour:

  default  first call -> `read hello.txt` tool call (arguments split over several chunks),
           after a tool result -> final text that quotes the file content
  flaky    first request per server run answers 503, then behaves like `default`
  badkey   always 401
  hang     streams one word, then stalls for 60 s (to test abort)
  overflowy  first normal request answers 400 "prompt is too long", then behaves like `default`

  mcp      (openai wire) calls the MCP tool mcp__fx__echo, then quotes its result
  lspedit  (openai wire) writes sample.fx (a line containing BAD), then quotes the tool result
           (which carries the LSP diagnostics when a language server is configured for .fx)
  acpwrite (openai wire) calls `write` (acp_out.txt), then quotes the tool result
  bashrun  (openai wire) calls `bash` (`echo flora-bash-ok`), then quotes the first line of the result
  bashprintf (openai wire) like bashrun, with `printf flora-bash-ok` (not a read-only command, so smart mode reviews it)
  bashself (openai wire) like bashprintf; asked to review an action (no tools, BEGIN-ACTION in the prompt) it answers ALLOW
  envdump  (openai wire) calls `bash` to print three environment variables, then quotes the result
  leak     (openai wire) calls `bash` to print the provider key and a GitHub-token-shaped string
  plain-noeffort  like plain*, but answers 400 "Unrecognized request argument ... reasoning_effort" to a request that has the field
  plain*   (openai wire) one text answer without tools: "<model> answers (user messages: N)"; N counts
           the user messages of the request, so a test can tell whether a session kept its history
  wtwrite  (openai wire) like delegate, but the task runs with isolation "worktree" and the
           subagent writes child_file.txt
  slowtask (openai wire) calls the `task` tool (description "slow research"); the subagent streams one word and
           then stalls for 60 s (to kill it from /agents); the parent then says "task said: <first result line>"
  delegate (openai wire) calls the `task` tool; the subagent (a request whose system prompt says "You are a subagent")
           answers "child report"; the parent then quotes the task result

  schema-retry  (openai wire) answers prose first; after a "did not match the required JSON Schema" follow-up
           it answers a fenced {"answer": 42}
  schema-bad    (openai wire) always answers prose
  commitmock    (openai wire) plans commits: one per changed file listed in the prompt ("feat: change <path>"),
           or {"message": "chore: update things"} when the system prompt is the single-commit one;
           answers an invalid plan first when the prompt says "FAIL FIRST"
  reviewmock    (openai wire) a reviewer: first answers an invalid review, after the follow-up a valid one

  rule     streams "FORBIDDEN" in the text, slowly; once a request carries a stream-rule reminder
           it answers "Followed the rule." (logs an ABORT line when the client closed the stream)
  advised  calls `read`; once a request carries an "Advisor:" reminder it answers "Heeded advice."
  judge    an approval model (smart mode): answers "ALLOW" at stage 1
  judgecrit an approval model: stage 1 "BLOCK", stage 2 (the request ends with the VERDICT instruction)
           "VERDICT: critical: sends secrets out"
  judgedeny an approval model: stage 1 "BLOCK", stage 2 "VERDICT: high: not now" (asks the person)
  reviewer an advisor model: guidance "Run the tests." unless it sees the final "Heeded advice." answer (then "OK")
  remember calls `memory_save`, then answers "Saved."
  ask-single / ask-multi / ask-text / ask-other  (openai wire) call `ask_user` (single choice with
           options Postgres/SQLite/Redis; multi choice; free text; single choice with allow_other),
           then answer "ask said: <tool result, newlines as |>"

Any model answers a memory reflection request (system prompt "You maintain the long-term memory ...") with
a JSON proposal: one project note "E2E learned fact" and a skill draft "e2e-skill".

Any model answers a compaction request (system prompt "You compress the transcript ...") with the
text "E2E SUMMARY".

Every request is appended as one JSON line to the log file (argv[2]) so the test can assert on
headers and bodies. The chosen port is written to the file argv[1].
"""
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT_FILE, LOG_FILE = sys.argv[1], sys.argv[2]
seen = {}
lock = threading.Lock()


def log(entry):
    with lock:
        with open(LOG_FILE, "a") as f:
            f.write(json.dumps(entry) + "\n")


def last_tool_text(messages, wire):
    """Content of the newest tool result, or None when the last turn is not a tool result."""
    last = messages[-1]
    if wire == "openai":
        # tool-result images follow the tool messages in one user message of parts
        if last.get("role") == "user" and isinstance(last.get("content"), list) and len(messages) > 1:
            if any(p.get("type") == "image_url" for p in last["content"]) and messages[-2].get("role") == "tool":
                last = messages[-2]
        if last.get("role") == "tool":
            return last["content"] if isinstance(last["content"], str) else last["content"][0]["text"]
        return None
    content = last.get("content")
    if last.get("role") == "user" and isinstance(content, list):
        for b in content:
            if b.get("type") == "tool_result":
                c = b["content"]
                return c if isinstance(c, str) else c[0]["text"]
    return None


def final_text(tool_text):
    body = tool_text.split("\t", 1)[-1].strip()
    return ["The file says: ", body, ". Done."]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send_json(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def sse_start(self):
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()

    def sse(self, data, event=None):
        text = (f"event: {event}\n" if event else "") + "data: " + (data if isinstance(data, str) else json.dumps(data)) + "\n\n"
        raw = text.encode()
        self.wfile.write(f"{len(raw):x}\r\n".encode() + raw + b"\r\n")
        self.wfile.flush()

    def sse_end(self):
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()

    def do_GET(self):
        log({"method": "GET", "path": self.path, "headers": dict(self.headers)})
        if self.path.endswith("/models"):
            # a key containing "slowkey" gets its catalog after 15 s (tests that quit meanwhile)
            if "slowkey" in (self.headers.get("authorization", "") + self.headers.get("x-api-key", "")):
                time.sleep(15)
            # a key containing "rejectme" is refused (401), whatever the endpoint
            if "rejectme" in (self.headers.get("authorization", "") + self.headers.get("x-api-key", "")):
                return self.send_json(401, {"error": {"message": "invalid api key"}})
            data = [
                {"id": "mock-a", "context_length": 1000, "supported_endpoints": ["/chat/completions"]},
                {"id": "mock-b", "supported_endpoints": ["/messages"]},
            ]
            # a key containing "longkey" gets a catalog long enough to scroll a picker
            if "longkey" in (self.headers.get("authorization", "") + self.headers.get("x-api-key", "")):
                data += [{"id": "bulk-%02d" % i, "context_length": 8000} for i in range(60)]
            self.send_json(200, {"data": data})
        else:
            self.send_json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        n = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(n))
        wire = "anthropic" if self.path.endswith("/messages") else "openai"
        log({"method": "POST", "path": self.path, "headers": dict(self.headers), "body": body})
        model = body.get("model", "")
        if "You compress the transcript" in json.dumps(body):
            self.sse_start()
            self.emit_text(wire, ["E2E SUMMARY"], usage=True)
            return self.sse_end()
        if "You maintain the long-term memory" in json.dumps(body):
            proposal = {
                "add": [{"scope": "project", "text": "E2E learned fact", "why": "e2e"}],
                "update": [],
                "forget": [],
                "skill": {"name": "e2e-skill", "description": "An e2e skill", "body": "1. do it"},
            }
            self.sse_start()
            self.emit_text(wire, [json.dumps(proposal)], usage=True)
            return self.sse_end()
        with lock:
            seen[model] = seen.get(model, 0) + 1
            count = seen[model]
        if model == "badkey":
            return self.send_json(401, {"error": {"message": "invalid api key"}})
        if model == "overflowy" and count == 1:
            return self.send_json(400, {"error": {"message": "prompt is too long: 999999 tokens"}})
        if model == "flaky" and count == 1:
            return self.send_json(503, {"error": {"message": "upstream busy"}})
        tool_text = last_tool_text(body["messages"], wire)
        dump = json.dumps(body["messages"])
        if model == "reviewer":
            self.sse_start()
            self.emit_text(wire, ["OK" if "Heeded advice." in dump else "Run the tests."], usage=True)
            return self.sse_end()
        if model == "bashself" and not body.get("tools") and "BEGIN-ACTION" in dump:
            self.sse_start()
            self.emit_text(wire, ["ALLOW"], usage=True)
            return self.sse_end()
        if model in ("judge", "judgecrit", "judgedeny"):
            # the stage is told by the final instruction of the request
            last = body["messages"][-1].get("content", "") if body.get("messages") else ""
            if not isinstance(last, str):
                last = json.dumps(last)
            stage2 = "VERDICT: <low|medium|high|critical>" in last
            self.sse_start()
            if model == "judge":
                text = "ALLOW"
            elif not stage2:
                text = "BLOCK"
            elif model == "judgecrit":
                text = "It sends data out.\nVERDICT: critical: sends secrets out"
            else:
                text = "VERDICT: high: not now"
            self.emit_text(wire, [text], usage=True)
            return self.sse_end()
        if model == "advised":
            self.sse_start()
            if "Advisor:" in dump:
                self.emit_text(wire, ["Heeded advice."], usage=True)
            else:
                self.emit_tool_call(wire)
            return self.sse_end()
        if model.startswith("ask-") and wire == "openai":
            self.sse_start()
            if tool_text is None:
                opts = [{"label": "Postgres", "description": "relational"}, {"label": "SQLite"}, {"label": "Redis"}]
                spec = {
                    "ask-single": {"question": "Which database?", "header": "Storage", "options": opts},
                    "ask-multi": {"question": "Which extras?", "kind": "multi", "options": opts},
                    "ask-text": {"question": "What should the project be called?", "kind": "text"},
                    "ask-other": {"question": "Which database?", "options": opts, "allow_other": True},
                }[model]
                self.emit_named_call("ask_user", json.dumps(spec))
            else:
                self.emit_text(wire, ["ask said: " + tool_text.replace("\n", "|")], usage=True)
            return self.sse_end()
        if model == "remember":
            self.sse_start()
            if tool_text is None:
                self.emit_named_call("memory_save", '{"content": "E2E fact", "tags": "e2e", "pinned": true}')
            else:
                self.emit_text(wire, ["Saved."], usage=True)
            return self.sse_end()
        if model == "rule":
            self.sse_start()
            if "<system-reminder>Rule" in dump:
                self.emit_text(wire, ["Followed the rule."], usage=True)
                return self.sse_end()
            try:
                for piece in ["I will use ", "FORBIDDEN", " and ", "keep ", "going ", "for ", "a ", "while ", "longer"]:
                    self.sse({"choices": [{"delta": {"content": piece}}]})
                    time.sleep(0.2)
                self.sse({"choices": [{"delta": {}, "finish_reason": "stop"}]})
                self.sse("[DONE]")
                self.sse_end()
                log({"method": "COMPLETE"})
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                log({"method": "ABORT"})
            return
        if model == "commitmock" and wire == "openai":
            self.sse_start()
            system = body["messages"][0].get("content", "")
            user = body["messages"][-1].get("content", "")
            if isinstance(user, list):
                user = " ".join(p.get("text", "") for p in user)
            if system.startswith("You write the commit message"):
                self.emit_text(wire, [json.dumps({"message": "chore: update things"})], usage=True)
                return self.sse_end()
            files = []
            for line in user.split("Changed files:")[1].split("Diff:")[0].splitlines():
                if line.startswith("- "):
                    files.append(line[4:].split(" (")[0].split(",")[0].strip())
            retried = "was rejected" in user
            if "FAIL FIRST" in user and not retried:
                plan = {"commits": [{"message": "feat: partial", "files": files[:1]}]}
            else:
                plan = {"commits": [{"message": "feat: change " + f, "files": [f]} for f in files]}
            self.emit_text(wire, [json.dumps(plan)], usage=True)
            return self.sse_end()
        if model in ("schema-retry", "schema-bad", "reviewmock") and wire == "openai":
            self.sse_start()
            retried = "did not match the required JSON Schema" in dump
            if model == "schema-retry":
                self.emit_text(wire, ['```json\n{"answer": 42}\n```' if retried else "Forty-two, I think."], usage=True)
            elif model == "schema-bad":
                self.emit_text(wire, ["Still prose."], usage=True)
            else:
                good = {"findings": [
                    {"priority": "P2", "title": "Minor thing", "file": "calc.py", "line": 3, "body": "A smaller problem."},
                    {"priority": "P0", "title": "Division by zero", "file": "calc.py", "line": 2, "body": "div() crashes\nwhen b is 0."}],
                    "verdict": "needs changes", "summary": "One crash."}
                self.emit_text(wire, [json.dumps(good) if retried else '{"verdict": "maybe"}'], usage=True)
            return self.sse_end()
        if model == "plain-noeffort" and "reasoning_effort" in body:
            return self.send_json(400, {"error": {"message": "Unrecognized request argument supplied: reasoning_effort"}})
        if model.startswith("plain") and wire == "openai":
            users = sum(1 for m in body["messages"] if m.get("role") == "user")
            self.sse_start()
            self.emit_text(wire, [f"{model} answers (user messages: {users})"], usage=True)
            return self.sse_end()
        if model == "multicall" and wire == "openai":
            # one message with a short update and three parallel calls (the last one fails)
            self.sse_start()
            if tool_text is None:
                self.sse({"choices": [{"delta": {"content": "Checking. "}}]})
                for i, path in enumerate(["hello.txt", "hello.txt", "missing-file.txt"]):
                    self.sse({"choices": [{"delta": {"tool_calls": [{"index": i, "id": f"call_m{i}", "type": "function", "function": {"name": "read", "arguments": json.dumps({"path": path})}}]}}]})
                self.sse({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})
                self.sse({"choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 3}})
                self.sse("[DONE]")
            else:
                self.emit_text(wire, ["multi done"], usage=True)
            return self.sse_end()
        if model in ("pystate", "pybridge", "pyrefuse") and wire == "openai":
            # python tool: state across two cells; a bridged read; a bridged read refused by a deny rule
            n = dump.count('"role": "tool"')
            self.sse_start()
            codes = {
                "pystate": ["x = 20\nx", "x + 22"],
                "pybridge": ["print(mora.read('hello.txt').strip())"],
                "pyrefuse": ["try:\n    mora.read('hello.txt')\nexcept mora.ToolError as e:\n    print('refused:', e)"],
            }[model]
            if n < len(codes):
                self.emit_named_call("python", json.dumps({"code": codes[n]}))
            else:
                self.emit_text(wire, [model + " said: " + (tool_text or "").replace("\n", "|")], usage=True)
            return self.sse_end()
        if model in ("mcp", "delegate", "lspedit", "acpwrite", "wtwrite", "slowtask", "bashrun", "bashprintf", "bashself", "readimg", "envwrite", "rmroot", "gitpush", "envdump", "leak"):
            return self.scripted(body, wire, model, tool_text)
        self.sse_start()
        if model == "hang":
            if wire == "openai":
                self.sse({"choices": [{"delta": {"content": "partial "}}]})
            time.sleep(60)
            return
        if tool_text is None:
            self.emit_tool_call(wire)
        else:
            self.emit_text(wire, final_text(tool_text), usage=True)
        self.sse_end()

    def scripted(self, body, wire, model, tool_text):
        names = [t["function"]["name"] for t in body.get("tools", [])]
        # a subagent has the same tools as its parent (`task` included); its first user message says so
        if "You are a subagent" in json.dumps(body.get("messages", [])[:2]):
            names = [n for n in names if n != "task"]
        self.sse_start()
        if model == "lspedit":
            if tool_text is not None:
                self.emit_text(wire, ["lsp said: " + tool_text])
            else:
                self.emit_named_call("write", json.dumps({"path": "sample.fx", "content": "ok line\nBAD line\n"}))
        elif tool_text is not None:
            prefix = {"mcp": "mcp said: ", "acpwrite": "write finished: ", "bashrun": "bash said: ", "bashprintf": "bash said: ", "bashself": "bash said: ", "envdump": "bash said: ", "leak": "bash said: ", "rmroot": "bash said: ", "gitpush": "bash said: ", "envwrite": "write finished: ", "readimg": "image said: ", "slowtask": "task said: "}.get(model, "delegate finished: ")
            if model == "wtwrite" and "task" not in names:
                self.emit_text(wire, ["child report"])
            else:
                self.emit_text(wire, [prefix + tool_text.split("\n")[0]])
        elif model == "wtwrite":
            # parent: task with a worktree; child: writes a file in its own checkout
            if "task" in names:
                self.emit_named_call("task", '{"prompt": "make a file", "description": "make file", "isolation": "worktree"}')
            else:
                self.emit_named_call("write", '{"path": "child_file.txt", "content": "from the child\\n"}')
        elif model == "slowtask":
            if "task" in names:
                self.emit_named_call("task", '{"prompt": "research the thing slowly", "description": "slow research"}')
            else:
                self.sse({"choices": [{"delta": {"content": "digging "}}]})
                time.sleep(60)
                return
        elif model == "readimg":
            self.emit_named_call("read", '{"path": "pic.png"}')
        elif model == "bashrun":
            self.emit_named_call("bash", '{"command": "echo flora-bash-ok"}')
        elif model in ("bashprintf", "bashself"):
            self.emit_named_call("bash", '{"command": "printf flora-bash-ok"}')
        elif model == "envdump":
            self.emit_named_call("bash", '{"command": "echo \\"[${MOCK_KEY}][${E2E_PLAIN}][${E2E_API_KEY}]\\""}')
        elif model == "leak":
            self.emit_named_call("bash", '{"command": "echo key=secret-key gh=ghp_abcdefghijklmnopqrstuvwxyz0123456789"}')
        elif model == "acpwrite":
            self.emit_named_call("write", '{"path": "acp_out.txt", "content": "from acp\\n"}')
        elif model == "envwrite":
            self.emit_named_call("write", '{"path": ".env", "content": "KEY=1\\n"}')
        elif model == "rmroot":
            self.emit_named_call("bash", '{"command": "echo start && rm -rf /"}')
        elif model == "gitpush":
            self.emit_named_call("bash", '{"command": "git push origin main"}')
        elif model == "mcp":
            self.emit_named_call("mcp__fx__echo", '{"text": "via mcp"}')
        elif "task" in names:
            self.emit_named_call("task", '{"prompt": "say hi", "description": "greet"}')
        else:
            self.emit_text(wire, ["child report"])
        self.sse_end()

    def emit_named_call(self, name, args):
        self.sse({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_x", "type": "function", "function": {"name": name, "arguments": args}}]}}]})
        self.sse({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})
        self.sse({"choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 3}})
        self.sse("[DONE]")

    # --- OpenAI -----------------------------------------------------------------------
    def emit_tool_call(self, wire):
        args = ['{"pa', 'th": "hel', 'lo.txt"}']
        if wire == "openai":
            self.sse({"choices": [{"delta": {"role": "assistant", "reasoning_content": "I should read the file."}}]})
            self.sse({"choices": [{"delta": {"content": "Let me look. "}}]})
            self.sse({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "read", "arguments": ""}}]}}]})
            for a in args:
                self.sse({"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": a}}]}}]})
            self.sse({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]})
            self.sse({"choices": [], "usage": {"prompt_tokens": 100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 40}}})
            self.sse("[DONE]")
        else:
            self.sse({"type": "message_start", "message": {"id": "m", "usage": {"input_tokens": 60, "cache_read_input_tokens": 40, "output_tokens": 1}}}, "message_start")
            self.sse({"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}}, "content_block_start")
            self.sse({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "I should read the file."}}, "content_block_delta")
            self.sse({"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}, "content_block_start")
            self.sse({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "Let me look. "}}, "content_block_delta")
            self.sse({"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "toolu_1", "name": "read", "input": {}}}, "content_block_start")
            for a in args:
                self.sse({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": a}}, "content_block_delta")
            self.sse({"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 20}}, "message_delta")
            self.sse({"type": "message_stop"}, "message_stop")

    def emit_text(self, wire, pieces, usage=False):
        if wire == "openai":
            for p in pieces:
                self.sse({"choices": [{"delta": {"content": p}}]})
            self.sse({"choices": [{"delta": {}, "finish_reason": "stop"}]})
            if usage:
                self.sse({"choices": [], "usage": {"prompt_tokens": 150, "completion_tokens": 9}})
            self.sse("[DONE]")
        else:
            self.sse({"type": "message_start", "message": {"id": "m", "usage": {"input_tokens": 90, "output_tokens": 1}}}, "message_start")
            self.sse({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}, "content_block_start")
            for p in pieces:
                self.sse({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": p}}, "content_block_delta")
            self.sse({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 9}}, "message_delta")
            self.sse({"type": "message_stop"}, "message_stop")


srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
srv.daemon_threads = True
with open(PORT_FILE, "w") as f:
    f.write(str(srv.server_address[1]))
srv.serve_forever()
