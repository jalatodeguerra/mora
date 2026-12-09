"""An Agent Client Protocol test client: drives `mora acp` over stdio against the mock provider.

    python3 -I -X utf8 acp_client.py COLIBRI ROOT [--base-url URL] [scenario ...]

Each scenario starts its own `colibri run ROOT -- ... acp` process (so it can pick the mock
model), speaks newline-delimited JSON-RPC 2.0 to it, answers the agent's requests
(session/request_permission, fs/*) and asserts on the session/update sequence. Without
--base-url a private mock server (tests/e2e/mock_server.py) is started. Prints `  ok   name` /
`  FAIL name: why` per check; exit status 0 when everything passed.
"""
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time

ROOT = None
COLIBRI = None
PASS = 0
FAIL = 0


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {name}", flush=True)
    else:
        FAIL += 1
        print(f"  FAIL {name}: {detail}", flush=True)
    return cond


class Client:
    """One `mora acp` process."""

    def __init__(self, base_url, model, work, home, extra=(), caps=None, handler=None, trust=False):
        self.updates = []          # (sessionId, update) in arrival order
        self.agent_requests = []   # requests the agent sent us
        self.handler = handler or (lambda m, p: None)
        self.q = queue.Queue()
        self.next_id = 0
        env = dict(os.environ)
        env.update({"MORA_HOME": home, "HOME": home, "USERPROFILE": home, "MOCK_KEY": "k"})
        for k in ("OPENCODE_API_KEY", "MORA_SHELL", "MORA_TRUST_ALL"):
            env.pop(k, None)
        if trust:
            env["MORA_TRUST_ALL"] = "1"
        cmd = [COLIBRI, "run", ROOT, "--", "--base-url", base_url, "--api-key-env", "MOCK_KEY",
               "--model", model, "--edit-mode", "replace", "--no-skills", *extra, "acp"]
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, cwd=work, env=env)
        self.stderr = []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._read_err, daemon=True).start()
        self.caps = caps or {}

    def _read(self):
        for raw in self.p.stdout:
            line = raw.decode("utf-8").strip()
            if line:
                self.q.put(json.loads(line))
        self.q.put(None)

    def _read_err(self):
        for raw in self.p.stderr:
            self.stderr.append(raw.decode("utf-8", "replace"))

    def send(self, obj):
        obj = {"jsonrpc": "2.0", **obj}
        self.p.stdin.write((json.dumps(obj) + "\n").encode("utf-8"))
        self.p.stdin.flush()

    def notify(self, method, params):
        self.send({"method": method, "params": params})

    def _handle(self, msg):
        """Agent -> client traffic: notifications are recorded, requests answered."""
        if "method" in msg and "id" in msg:
            self.agent_requests.append(msg)
            res = self.handler(msg["method"], msg["params"])
            if isinstance(res, dict) and "__error__" in res:
                self.send({"id": msg["id"], "error": {"code": res.get("__code__", -32603), "message": res["__error__"]}})
            else:
                self.send({"id": msg["id"], "result": res if res is not None else {}})
        elif msg.get("method") == "session/update":
            self.updates.append((msg["params"]["sessionId"], msg["params"]["update"]))

    def pump(self, until, timeout=30.0):
        """Reads messages until `until()` is true."""
        deadline = time.time() + timeout
        while not until():
            left = deadline - time.time()
            if left <= 0:
                raise TimeoutError("timed out; stderr: " + "".join(self.stderr[-5:]))
            try:
                msg = self.q.get(timeout=min(left, 0.5))
            except queue.Empty:
                continue
            if msg is None:
                raise EOFError("agent closed stdout; stderr: " + "".join(self.stderr[-5:]))
            self._handle(msg)

    def request_async(self, method, params):
        self.next_id += 1
        rid = self.next_id
        self.send({"id": rid, "method": method, "params": params})
        box = {}

        def done():
            return "resp" in box

        orig = self._handle

        def handle(msg):
            if "id" in msg and "method" not in msg and msg["id"] == rid:
                box["resp"] = msg
            else:
                orig(msg)

        self._handle = handle
        box["restore"] = lambda: setattr(self, "_handle", orig)
        return box, done

    def request(self, method, params, timeout=30.0):
        box, done = self.request_async(method, params)
        try:
            self.pump(done, timeout)
        finally:
            box["restore"]()
        return box["resp"]

    def close(self):
        try:
            self.p.stdin.close()
        except Exception:
            pass
        try:
            self.p.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.p.kill()
        return self.p.returncode

    def kinds(self, sid=None):
        return [u["sessionUpdate"] for s, u in self.updates if sid is None or s == sid]


def init(c, fs=False, terminal=False):
    caps = {"fs": {"readTextFile": fs, "writeTextFile": fs}} if fs else {}
    if terminal:
        caps["terminal"] = True
    return c.request("initialize", {"protocolVersion": 1, "clientCapabilities": caps,
                                    "clientInfo": {"name": "acp-test", "version": "0"}})


def new_session(c, cwd, mcp=()):
    r = c.request("session/new", {"cwd": cwd, "mcpServers": list(mcp)})
    return r["result"]["sessionId"]


def text_of(c, kind, sid=None):
    return "".join(u["content"]["text"] for s, u in c.updates
                   if u["sessionUpdate"] == kind and (sid is None or s == sid))


class Env:
    def __init__(self, base_url):
        self.base_url = base_url
        self.tmp = tempfile.mkdtemp(prefix="mora-acp-")
        self.home = os.path.join(self.tmp, "home")
        self.work = os.path.join(self.tmp, "proj")
        os.makedirs(self.home)
        os.makedirs(self.work)
        with open(os.path.join(self.work, "hello.txt"), "w", encoding="utf-8") as f:
            f.write("hello from mora\n")

    def client(self, model, **kw):
        return Client(self.base_url, model, self.work, self.home, **kw)

    def cleanup(self):
        shutil.rmtree(self.tmp, ignore_errors=True)


def scenario_basic(env):
    print("== acp: initialize, session/new, a prompt turn")
    c = env.client("mock/default")
    try:
        r = init(c)["result"]
        check("initialize: protocolVersion 1", r["protocolVersion"] == 1, r)
        caps = r["agentCapabilities"]
        check("initialize: loadSession and embeddedContext",
              caps["loadSession"] is True and caps["promptCapabilities"]["embeddedContext"] is True, caps)
        check("initialize: agentInfo names mora", r["agentInfo"]["name"] == "mora", r)
        check("authenticate is a no-op", c.request("authenticate", {"methodId": "x"}).get("result") == {})
        nr = c.request("session/new", {"cwd": env.work, "mcpServers": []})["result"]
        sid = nr["sessionId"]
        check("session/new gives an id and modes", bool(sid) and nr["modes"]["currentModeId"] == "default", nr)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [
            {"type": "text", "text": "Read hello.txt and tell me what it says"}]})
        check("prompt ends with end_turn", resp.get("result") == {"stopReason": "end_turn"}, resp)
        ks = [k for k in c.kinds(sid) if k != "usage_update"]
        check("thought, message, tool call, updates, message in order",
              ks[0] == "agent_thought_chunk" and "tool_call" in ks and ks.count("tool_call_update") >= 2
              and ks.index("agent_message_chunk") < ks.index("tool_call") < len(ks) - 1
              and ks[-1] == "agent_message_chunk", ks)
        check("thought text", text_of(c, "agent_thought_chunk") == "I should read the file.")
        tc = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call"][0]
        check("tool_call: kind read, status pending, title, location",
              tc["kind"] == "read" and tc["status"] == "pending" and tc["title"] == "Read hello.txt"
              and tc["locations"][0]["path"].endswith("hello.txt") and tc["rawInput"] == {"path": "hello.txt"}, tc)
        ups = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call_update"]
        check("tool_call_update: in_progress then completed with content",
              ups[0]["status"] == "in_progress" and ups[-1]["status"] == "completed"
              and "hello from mora" in ups[-1]["content"][0]["content"]["text"], ups)
        check("final message text", "The file says: hello from mora" in text_of(c, "agent_message_chunk"))
        check("no permission asked for read", not c.agent_requests, c.agent_requests)
        bad = c.request("session/prompt", {"sessionId": "nope", "prompt": [{"type": "text", "text": "x"}]})
        check("unknown session is an error", bad.get("error", {}).get("code") == -32002, bad)
        unk = c.request("nope/nothing", {})
        check("unknown method is -32601", unk.get("error", {}).get("code") == -32601, unk)
        rel = c.request("session/new", {"cwd": "relative", "mcpServers": []})
        check("relative cwd is -32602", rel.get("error", {}).get("code") == -32602, rel)
    finally:
        rc = c.close()
    check("agent exits 0 when stdin closes", rc == 0, rc)


def scenario_list(env):
    print("== acp: session/list, usage, slash commands")
    cmd_dir = os.path.join(env.work, ".claude", "commands")
    os.makedirs(cmd_dir)
    with open(os.path.join(cmd_dir, "greet.md"), "w", encoding="utf-8") as f:
        f.write("---\ndescription: Say hello\n---\nGreet $ARGUMENTS\n")
    # project templates are text sent as the prompt: an untrusted project does not offer them
    u = env.client("mock/default")
    try:
        init(u)
        usid = new_session(u, env.work)
        u.request("session/list", {"cwd": env.work})  # an answer after the update would have come
        ucmds = [x for _, y in u.updates if y["sessionUpdate"] == "available_commands_update"
                 for x in y["availableCommands"]]
        check("an untrusted project's templates are not offered", all(x["name"] != "greet" for x in ucmds), ucmds)
    finally:
        u.close()
    c = env.client("mock/default", trust=True)
    try:
        caps = init(c)["result"]["agentCapabilities"]
        check("initialize: sessionCapabilities.list", caps["sessionCapabilities"].get("list") == {}, caps)
        check("initialize: audio is not advertised", caps["promptCapabilities"]["audio"] is False, caps)
        sid = new_session(c, env.work)
        c.pump(lambda: "available_commands_update" in c.kinds(sid), 10)
        cmds = [u for _, u in c.updates if u["sessionUpdate"] == "available_commands_update"]
        names = [x["name"] for x in cmds[0]["availableCommands"]] if cmds else []
        check("available_commands_update after session/new lists the template", "greet" in names, cmds)
        greet = [x for x in cmds[0]["availableCommands"] if x["name"] == "greet"][0] if cmds else {}
        check("the command has its description and an input hint",
              greet.get("description") == "Say hello" and "hint" in greet.get("input", {}), greet)
        empty = c.request("session/list", {"cwd": env.work})["result"]
        check("a session without messages is not listed", empty["sessions"] == [], empty)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "/greet world"}]})
        check("a slash command turn ends with end_turn", resp.get("result", {}).get("stopReason") == "end_turn", resp)
        uu = [u for _, u in c.updates if u["sessionUpdate"] == "usage_update"]
        check("the turn reports usage_update with used and size",
              bool(uu) and uu[-1]["used"] > 0 and uu[-1]["size"] > uu[-1]["used"], uu)
        listed = c.request("session/list", {"cwd": env.work})["result"]
        one = listed["sessions"][0] if listed["sessions"] else {}
        check("session/list returns the session with title and updatedAt",
              one.get("sessionId") == sid and one.get("cwd") == env.work
              and one.get("title") == "Greet world" and one.get("updatedAt"), listed)
        other = c.request("session/list", {"cwd": os.path.join(env.tmp, "elsewhere")})["result"]
        check("session/list filters by cwd", other["sessions"] == [], other)
        rel = c.request("session/list", {"cwd": "relative"})
        check("session/list rejects a relative cwd", rel.get("error", {}).get("code") == -32602, rel)
    finally:
        c.close()


def scenario_terminal(env):
    print("== acp: client terminals")
    terms = {}
    seen = []

    def handler(method, params):
        seen.append(method)
        if method == "terminal/create":
            r = subprocess.run([params["command"], *params["args"]], cwd=params["cwd"],
                               capture_output=True, text=True)
            tid = f"term{len(terms) + 1}"
            terms[tid] = {"output": r.stdout + r.stderr, "code": r.returncode, "params": params}
            return {"terminalId": tid}
        if method == "terminal/output":
            t = terms[params["terminalId"]]
            return {"output": t["output"], "truncated": False, "exitStatus": {"exitCode": t["code"]}}
        if method == "terminal/wait_for_exit":
            return {"exitCode": terms[params["terminalId"]]["code"]}
        if method in ("terminal/kill", "terminal/release"):
            return {}
        if method == "session/request_permission":
            return {"outcome": {"outcome": "selected", "optionId": "allow_once"}}

    c = env.client("mock/bashrun", handler=handler)
    try:
        init(c, terminal=True)
        sid = new_session(c, env.work)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "run it"}]})
        check("the turn ends with end_turn", resp.get("result", {}).get("stopReason") == "end_turn", resp)
        order = [m for m in seen if m.startswith("terminal/")]
        check("create, wait_for_exit, output, release in order",
              order == ["terminal/create", "terminal/wait_for_exit", "terminal/output", "terminal/release"], order)
        embedded = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call_update"
                    and any(x.get("type") == "terminal" for x in u.get("content", []))]
        check("the terminal is embedded in the tool call (before and after the end)",
              len(embedded) >= 2 and embedded[0]["content"][0]["terminalId"] == "term1"
              and embedded[-1]["status"] == "completed", embedded)
        check("the model saw the terminal's output", "bash said: flora-bash-ok" in text_of(c, "agent_message_chunk"),
              text_of(c, "agent_message_chunk"))
    finally:
        c.close()
    # a client without the capability keeps the local path
    seen.clear()
    c = env.client("mock/bashrun", handler=handler)
    try:
        init(c)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "run it"}]})
        check("no terminal request without the capability",
              not [m for m in seen if m.startswith("terminal/")], seen)
        check("the command still ran locally", "bash said: flora-bash-ok" in text_of(c, "agent_message_chunk"))
    finally:
        c.close()


def scenario_permission(env):
    print("== acp: session/request_permission")
    decisions = []

    def handler(method, params):
        if method == "session/request_permission":
            decisions.append(params)
            pick = env.pick.pop(0)
            if pick == "cancelled":
                return {"outcome": {"outcome": "cancelled"}}
            return {"outcome": {"outcome": "selected", "optionId": pick}}

    env.pick = ["allow_always"]
    c = env.client("mock/acpwrite", handler=handler)
    out = os.path.join(env.work, "acp_out.txt")
    try:
        init(c)
        sid = new_session(c, env.work)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
        check("write turn ends", resp.get("result") == {"stopReason": "end_turn"}, resp)
        check("one permission request", len(decisions) == 1, decisions)
        d = decisions[0]
        check("request names the tool call, kind and four options",
              d["toolCall"]["kind"] == "edit" and d["toolCall"]["title"] == "Write acp_out.txt"
              and [o["kind"] for o in d["options"]] == ["allow_once", "allow_always", "reject_once", "reject_always"]
              and d["sessionId"] == sid, d)
        check("request carries a diff", d["toolCall"]["content"][0]["type"] == "diff"
              and d["toolCall"]["content"][0]["newText"] == "from acp\n", d["toolCall"])
        check("allowed write happened", os.path.exists(out) and open(out, encoding="utf-8").read() == "from acp\n")
        ups = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call_update"]
        check("tool call completed", ups[-1]["status"] == "completed", ups)
        # allow_always: the next write is not asked about
        os.remove(out)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "again"}]})
        check("second turn ends", resp.get("result") == {"stopReason": "end_turn"}, resp)
        check("allow_always is remembered for the session", len(decisions) == 1 and os.path.exists(out), decisions)
    finally:
        c.close()

    print("== acp: rejecting and cancelling a permission request")
    for pick, label in (("reject_once", "reject_once"), ("cancelled", "cancelled outcome")):
        env.pick = [pick]
        decisions.clear()
        if os.path.exists(out):
            os.remove(out)
        c = env.client("mock/acpwrite", handler=handler)
        try:
            init(c)
            sid = new_session(c, env.work)
            resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
            check(f"{label}: turn still ends", "result" in resp, resp)
            check(f"{label}: file not written", not os.path.exists(out))
            ups = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call_update"]
            check(f"{label}: tool call failed", ups[-1]["status"] == "failed", ups)
            check(f"{label}: model told it was denied", "denied" in ups[-1]["content"][-1]["content"]["text"], ups[-1])
        finally:
            c.close()

    print("== acp: reject_always, and auto mode")
    env.pick = ["reject_always"]
    decisions.clear()
    c = env.client("mock/acpwrite", handler=handler)
    try:
        init(c)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "again"}]})
        check("reject_always is remembered", len(decisions) == 1 and not os.path.exists(out), decisions)
        r = c.request("session/set_mode", {"sessionId": sid, "modeId": "auto"})
        check("set_mode accepted", r.get("result") == {}, r)
    finally:
        c.close()
    c = env.client("mock/acpwrite", handler=handler)
    try:
        init(c)
        sid = new_session(c, env.work)
        c.request("session/set_mode", {"sessionId": sid, "modeId": "auto"})
        decisions.clear()
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
        check("auto mode asks nothing and writes", not decisions and os.path.exists(out), decisions)
    finally:
        c.close()

    print("== acp: permission modes")
    for mode, asks, writes in [("accept_edits", False, True), ("bypass", False, True), ("plan", False, False), ("default", True, False)]:
        env.pick = ["reject_once"]
        decisions.clear()
        if os.path.exists(out):
            os.remove(out)
        c = env.client("mock/acpwrite", handler=handler)
        try:
            init(c)
            sid = new_session(c, env.work)
            r = c.request("session/set_mode", {"sessionId": sid, "modeId": mode})
            check(f"set_mode {mode} accepted", r.get("result") == {}, r)
            modes = [u for _, u in c.updates if u.get("sessionUpdate") == "current_mode_update"]
            check(f"{mode}: current_mode_update names it", modes and modes[-1]["currentModeId"] == mode, modes)
            c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
            check(f"{mode}: asked={asks}, written={writes}", bool(decisions) == asks and os.path.exists(out) == writes, decisions)
        finally:
            c.close()


def scenario_cancel(env):
    print("== acp: session/cancel mid-run")
    c = env.client("mock/hang")
    try:
        init(c)
        sid = new_session(c, env.work)
        box, done = c.request_async("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "hang"}]})
        c.pump(lambda: "agent_message_chunk" in c.kinds(sid), 30)
        t0 = time.time()
        c.notify("session/cancel", {"sessionId": sid})
        c.pump(done, 20)
        box["restore"]()
        check("cancel gives stopReason cancelled", box["resp"].get("result") == {"stopReason": "cancelled"}, box["resp"])
        check("cancel is prompt (the hanging stream was closed)", time.time() - t0 < 10, time.time() - t0)
        check("the agent is still alive", c.p.poll() is None)
    finally:
        c.close()


def scenario_load(env):
    print("== acp: session/load replays the history")
    c = env.client("mock/default")
    try:
        init(c)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "Read hello.txt please"}]})
    finally:
        c.close()
    c2 = env.client("mock/default")
    try:
        init(c2)
        r = c2.request("session/load", {"sessionId": sid, "cwd": env.work, "mcpServers": []})
        check("session/load succeeds", "result" in r, r)
        ks = c2.kinds(sid)
        check("replay: user, thought, message, tool call, result, message",
              ks[0] == "user_message_chunk" and "agent_thought_chunk" in ks and "tool_call" in ks
              and ks.count("tool_call_update") == 1 and ks[-1] == "agent_message_chunk", ks)
        check("replay: user text", "Read hello.txt please" in text_of(c2, "user_message_chunk"))
        check("replay: tool call already completed",
              [u for _, u in c2.updates if u["sessionUpdate"] == "tool_call_update"][0]["status"] == "completed")
        # the loaded session continues with its context
        resp = c2.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "and again"}]})
        check("a loaded session accepts prompts", resp.get("result") == {"stopReason": "end_turn"}, resp)
        miss = c2.request("session/load", {"sessionId": "deadbeef", "cwd": env.work, "mcpServers": []})
        check("loading an unknown session is an error", miss.get("error", {}).get("code") == -32002, miss)
    finally:
        c2.close()


def scenario_config_resume(env):
    print("== acp: session/set_config_option (model) and session/resume")
    c = env.client("mock/plain")
    try:
        r = init(c)["result"]
        sc = r["agentCapabilities"]["sessionCapabilities"]
        check("initialize advertises session resume", "resume" in sc, sc)
        nr = c.request("session/new", {"cwd": env.work, "mcpServers": []})["result"]
        sid = nr["sessionId"]
        opt = nr["configOptions"][0]
        check("session/new lists the model option", opt["id"] == "model" and opt["category"] == "model"
              and opt["type"] == "select" and opt["currentValue"] == "mock/plain", opt)
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "hi"}]})
        check("first prompt uses the startup model", "plain answers (user messages: 1)" in text_of(c, "agent_message_chunk"),
              text_of(c, "agent_message_chunk"))
        sr = c.request("session/set_config_option", {"sessionId": sid, "configId": "model", "value": "mock/plain2"})
        check("set_config_option returns the options with the new value",
              sr["result"]["configOptions"][0]["currentValue"] == "mock/plain2", sr)
        c.updates.clear()
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "again"}]})
        check("the next prompt uses the chosen model", "plain2 answers (user messages: 2)" in text_of(c, "agent_message_chunk"),
              text_of(c, "agent_message_chunk"))
        bad = c.request("session/set_config_option", {"sessionId": sid, "configId": "temperature", "value": "1"})
        check("an unknown config option is -32602", bad.get("error", {}).get("code") == -32602, bad)
        bad = c.request("session/set_config_option", {"sessionId": sid, "configId": "model", "value": "nomodel"})
        check("a malformed model is -32602", bad.get("error", {}).get("code") == -32602, bad)
        bad = c.request("session/set_config_option", {"sessionId": sid, "configId": "model", "value": "nosuch/x"})
        check("a model of an unknown provider is -32602", bad.get("error", {}).get("code") == -32602, bad)
    finally:
        c.close()
    c2 = env.client("mock/plain")
    try:
        init(c2)
        rr = c2.request("session/resume", {"sessionId": sid, "cwd": env.work, "mcpServers": []})
        check("session/resume succeeds with modes and config options",
              "modes" in rr.get("result", {}) and "configOptions" in rr.get("result", {}), rr)
        check("session/resume does not replay the history", not c2.updates, c2.updates)
        c2.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "third"}]})
        check("a resumed session keeps its context", "plain answers (user messages: 3)" in text_of(c2, "agent_message_chunk"),
              text_of(c2, "agent_message_chunk"))
        miss = c2.request("session/resume", {"sessionId": "deadbeef", "cwd": env.work, "mcpServers": []})
        check("resuming an unknown session is an error", miss.get("error", {}).get("code") == -32002, miss)
    finally:
        c2.close()


def scenario_fs(env):
    print("== acp: client file system")
    seen = []

    def handler(method, params):
        seen.append((method, params))
        if method == "fs/read_text_file":
            return {"content": "from the editor buffer\n"}
        if method == "fs/write_text_file":
            with open(params["path"], "w", encoding="utf-8") as f:
                f.write(params["content"] + "<client>")
            return {}
        if method == "session/request_permission":
            return {"outcome": {"outcome": "selected", "optionId": "allow_once"}}

    c = env.client("mock/default", handler=handler)
    try:
        init(c, fs=True)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "read hello.txt"}]})
        reads = [p for m, p in seen if m == "fs/read_text_file"]
        check("read goes through fs/read_text_file", len(reads) == 1 and reads[0]["path"].endswith("hello.txt")
              and reads[0]["sessionId"] == sid, seen)
        check("the model saw the client's buffer", "from the editor buffer" in text_of(c, "agent_message_chunk"),
              text_of(c, "agent_message_chunk"))
    finally:
        c.close()
    seen.clear()
    out = os.path.join(env.work, "acp_out.txt")
    if os.path.exists(out):
        os.remove(out)
    c = env.client("mock/acpwrite", handler=handler)
    try:
        init(c, fs=True)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "write it"}]})
        writes = [p for m, p in seen if m == "fs/write_text_file"]
        check("write goes through fs/write_text_file", len(writes) == 1 and writes[0]["content"] == "from acp\n", seen)
        check("the client did the writing", os.path.exists(out) and open(out, encoding="utf-8").read().endswith("<client>"))
    finally:
        c.close()
    # a client that refuses a read is reported, not bypassed with the local file
    seen.clear()

    def failing(method, params):
        if method == "fs/read_text_file":
            return {"__error__": "outside the workspace", "__code__": -32000}

    c = env.client("mock/default", handler=failing)
    try:
        init(c, fs=True)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "read hello.txt"}]})
        msg = text_of(c, "agent_message_chunk")
        check("a client refusal reaches the model, not the local file",
              "outside the workspace" in msg and "hello from mora" not in msg, msg)
    finally:
        c.close()
    # a client without the method falls back to the local file
    seen.clear()

    def missing(method, params):
        if method == "fs/read_text_file":
            return {"__error__": "Method not found", "__code__": -32601}

    c = env.client("mock/default", handler=missing)
    try:
        init(c, fs=True)
        sid = new_session(c, env.work)
        c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "read hello.txt"}]})
        check("a client without fs/read_text_file falls back to the local file",
              "hello from mora" in text_of(c, "agent_message_chunk"), text_of(c, "agent_message_chunk"))
    finally:
        c.close()


def scenario_ask(env):
    print("== acp: ask_user (request_permission opt-in, elicitation, _mora/ask_user)")
    seen = []

    def handler(method, params):
        seen.append((method, params))
        if method == "session/request_permission":
            return {"outcome": {"outcome": "selected", "optionId": "1"}}
        if method == "elicitation/create":
            return {"action": "accept", "content": {"answer": "fruit-fly"}}
        if method == "_mora/ask_user":
            return {"outcome": "answered", "answer": ["Postgres", "Redis"]}

    def run(model, caps, meta=None):
        seen.clear()
        c = env.client(model, handler=handler)
        try:
            p = {"protocolVersion": 1, "clientCapabilities": caps,
                 "clientInfo": {"name": "acp-test", "version": "0"}}
            if meta:
                p["_meta"] = meta
            c.request("initialize", p)
            sid = new_session(c, env.work)
            resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "ask me"}]})
            return c, sid, resp
        except Exception:
            c.close()
            raise

    c, sid, resp = run("mock/ask-single", {})
    try:
        check("plain ACP single choice without opt-in is not asked as a permission",
              not seen and "Ask the user in your reply text" in text_of(c, "agent_message_chunk"), (seen, text_of(c, "agent_message_chunk")))
    finally:
        c.close()

    c, sid, resp = run("mock/ask-single", {}, meta={"mora.askUserViaPermission": True})
    try:
        check("opted-in single choice: turn ends", resp.get("result") == {"stopReason": "end_turn"}, resp)
        req = [p for m, p in seen if m == "session/request_permission"]
        check("opted-in single choice goes through request_permission with index ids",
              len(req) == 1 and req[0]["toolCall"]["title"] == "Which database?"
              and [(o["optionId"], o["name"]) for o in req[0]["options"]] == [("0", "Postgres"), ("1", "SQLite"), ("2", "Redis")], req)
        check("the model got the chosen label", "ask said: SQLite" in text_of(c, "agent_message_chunk"), text_of(c, "agent_message_chunk"))
    finally:
        c.close()

    c, sid, resp = run("mock/ask-multi", {})
    try:
        check("plain ACP multi choice is not asked; the model is told to ask in text",
              not seen and "Ask the user in your reply text" in text_of(c, "agent_message_chunk"), (seen, text_of(c, "agent_message_chunk")))
    finally:
        c.close()

    c, sid, resp = run("mock/ask-text", {"elicitation": {"form": {}}})
    try:
        req = [p for m, p in seen if m == "elicitation/create"]
        check("text question uses elicitation/create in form mode",
              len(req) == 1 and req[0]["mode"] == "form" and req[0]["sessionId"] == sid
              and req[0]["requestedSchema"]["properties"]["answer"]["type"] == "string", req)
        check("the elicited text reached the model", "ask said: fruit-fly" in text_of(c, "agent_message_chunk"), text_of(c, "agent_message_chunk"))
    finally:
        c.close()

    c, sid, resp = run("mock/ask-multi", {"elicitation": {"form": {}}}, meta={"mora.askUser": True})
    try:
        req = [p for m, p in seen if m == "_mora/ask_user"]
        check("the _mora/ask_user extension wins when the client opted in",
              len(req) == 1 and req[0]["kind"] == "multi" and req[0]["allowOther"] is False
              and [o["label"] for o in req[0]["options"]] == ["Postgres", "SQLite", "Redis"]
              and not [m for m, _ in seen if m == "elicitation/create"], seen)
        check("the extension's answers reached the model", "ask said: Postgres|Redis" in text_of(c, "agent_message_chunk"), text_of(c, "agent_message_chunk"))
    finally:
        c.close()


def scenario_mcp(env, fixture):
    print("== acp: mcpServers of session/new")
    c = env.client("mock/mcp")
    try:
        init(c)
        sid = new_session(c, env.work, [{"name": "fx", "command": "python3",
                                         "args": ["-I", fixture, "stdio"], "env": []}])
        resp = c.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": "use mcp"}]}, timeout=60)
        check("prompt with an MCP tool ends", resp.get("result") == {"stopReason": "end_turn"}, resp)
        tc = [u for _, u in c.updates if u["sessionUpdate"] == "tool_call"]
        check("the MCP tool is announced as other", tc and tc[0]["kind"] == "other" and tc[0]["title"] == "mcp__fx__echo", tc)
        check("the MCP result reached the model", "mcp said: " in text_of(c, "agent_message_chunk"),
              text_of(c, "agent_message_chunk"))
    finally:
        c.close()


def main():
    global ROOT, COLIBRI
    argv = sys.argv[1:]
    COLIBRI, ROOT = argv[0], argv[1]
    argv = argv[2:]
    base = None
    if argv[:1] == ["--base-url"]:
        base, argv = argv[1], argv[2:]
    mock = None
    tmp = None
    if base is None:
        tmp = tempfile.mkdtemp(prefix="mora-acp-mock-")
        portfile, log = os.path.join(tmp, "port"), os.path.join(tmp, "log")
        mock = subprocess.Popen([sys.executable, "-I", "-X", "utf8",
                                 os.path.join(ROOT, "tests", "e2e", "mock_server.py"), portfile, log])
        for _ in range(100):
            if os.path.exists(portfile) and os.path.getsize(portfile) > 0:
                break
            time.sleep(0.1)
        base = f"http://127.0.0.1:{open(portfile).read().strip()}/v1"
    fixture = os.path.join(ROOT, "tests", "fixtures", "mcp_server.py")
    scenarios = {
        "basic": scenario_basic, "permission": scenario_permission, "cancel": scenario_cancel,
        "load": scenario_load, "config": scenario_config_resume, "fs": scenario_fs, "list": scenario_list, "terminal": scenario_terminal, "mcp": lambda e: scenario_mcp(e, fixture), "ask": scenario_ask,
    }
    names = argv or list(scenarios)
    try:
        for n in names:
            env = Env(base)
            try:
                scenarios[n](env)
            except Exception as e:  # a crashed scenario is a failure, not a hang
                check(f"scenario {n} ran to the end", False, repr(e))
            finally:
                env.cleanup()
    finally:
        if mock:
            mock.kill()
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    print(f"acp client: {PASS} passed, {FAIL} failed", flush=True)
    sys.exit(0 if FAIL == 0 else 1)


main()
