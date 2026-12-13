"""Drives mora's interactive UI through a pseudo-terminal against the mock provider (Linux).

  pty_tui.py COLIBRI ROOT BASE_URL PROJECT_DIR

Prints `ok NAME` / `FAIL NAME` lines (run.sh counts them) and exits non-zero on a failure.
"""
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

colibri, root, base, proj = sys.argv[1:5]
RESULTS = []


def check(name, cond, extra=""):
    RESULTS.append(bool(cond))
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else " " + extra))


def start(extra_args, env_extra=None, memory=False, edit_mode="replace"):
    pid, fd = pty.fork()
    if pid == 0:
        env = dict(os.environ, MOCK_KEY="secret-key", TERM="xterm-256color")
        env.update(env_extra or {})
        argv = [colibri, "run", root, "--", "--cwd", proj, "--base-url", base,
                "--api-key-env", "MOCK_KEY", "--no-lsp",
                ] + (["--edit-mode", edit_mode] if edit_mode else []) + ([] if memory else ["--no-memory"]) + extra_args
        os.execvpe(colibri, argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    return pid, fd


class Term:
    def __init__(self, pid, fd):
        self.pid, self.fd, self.buf = pid, fd, b""

    def pump(self, secs):
        end = time.time() + secs
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.05)
            if r:
                try:
                    d = os.read(self.fd, 65536)
                except OSError:
                    return False
                if not d:
                    return False
                self.buf += d
        return True

    def wait_for(self, needle, timeout=40):
        end = time.time() + timeout
        n = needle.encode()
        while time.time() < end:
            if n in self.buf:
                return True
            if not self.pump(0.1) and n not in self.buf:
                return False
        return n in self.buf

    def send(self, s):
        os.write(self.fd, s if isinstance(s, bytes) else s.encode())

    def finish(self, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.1)
            p, status = os.waitpid(self.pid, os.WNOHANG)
            if p:
                self.pump(0.2)
                return os.waitstatus_to_exitcode(status)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)
        return None


ANSI = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")


def plain(b):
    return ANSI.sub(b"", b).decode("utf-8", "replace").replace("\r", "")


class VT:
    """A tiny terminal for mora's output: absolute cursor moves, erase line/screen, newline
    scrolling into a scrollback list. Everything else (colours, modes, OSC) is skipped."""

    CSI = re.compile(r"\x1b\[([0-9;?]*)([ -/]*)([@-~])")
    OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")

    def __init__(self, rows=30):
        self.h = rows
        self.rows = [""] * rows
        self.scrollback = []
        self.r = 0
        self.c = 0
        self.saved = None  # the main screen while the alternate one is on
        self.alt_seen = 0

    def feed(self, data):
        s = data.decode("utf-8", "replace")
        i = 0
        while i < len(s):
            ch = s[i]
            if ch == "\x1b":
                m = self.CSI.match(s, i) or self.OSC.match(s, i)
                if m is None:
                    i += 1
                    continue
                if m.re is self.CSI:
                    args, fin = m.group(1), m.group(3)
                    nums = [int(x) if x.isdigit() else 0 for x in args.lstrip("?").split(";")]
                    if args == "?1049" and fin in "hl":
                        if fin == "h" and self.saved is None:
                            self.saved = (self.rows, self.r, self.c)
                            self.rows = [""] * self.h
                            self.alt_seen += 1
                        elif fin == "l" and self.saved is not None:
                            self.rows, self.r, self.c = self.saved
                            self.saved = None
                    elif fin == "H":
                        self.r = min(max(nums[0] or 1, 1), self.h) - 1
                        self.c = (nums[1] if len(nums) > 1 and nums[1] else 1) - 1
                    elif fin == "K" and nums[0] == 2:
                        self.rows[self.r] = ""
                    elif fin == "J":
                        for k in range(self.r, self.h):
                            self.rows[k] = ""
                i = m.end()
            elif ch == "\n":
                if self.r == self.h - 1:
                    self.scrollback.append(self.rows.pop(0))
                    self.rows.append("")
                else:
                    self.r += 1
                i += 1
            elif ch == "\r":
                self.c = 0
                i += 1
            else:
                self.rows[self.r] += ch
                i += 1

    def in_alt(self):
        return self.saved is not None

    def text(self):
        return "\n".join(self.scrollback + self.rows)


def screen_of(t):
    vt = VT(30)
    vt.feed(t.buf)
    return vt


def dump(label, vt):
    if os.environ.get("PTY_DUMP"):
        print("--- " + label)
        for k, r in enumerate(vt.rows):
            print("{:2} |{}".format(k, r))


def box_row(vt):
    """Index of the last row of the editor box (the border just above the footer)."""
    for k in range(vt.h - 1, -1, -1):
        if "╰" in vt.rows[k]:
            return k
    return -1


# --- scenario 1: prompt, tool group, answer, Ctrl+D ---------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
check("banner shows", t.wait_for("coding agent"))
t.wait_for("Ask mora to build", 5)
t.pump(0.3)
vt = screen_of(t)
check("after start the editor box ends on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-6:]))
check("the footer is on the last row", vt.rows[-1].strip() != "", repr(vt.rows[-3:]))
check("the banner is at the top of a clean screen", "coding agent" in "".join(vt.rows[:6]), repr(vt.rows[:6]))
t.send("Read hello.txt and tell me what it says")
time.sleep(0.2)
t.send("\r")
check("answer streams to the terminal", t.wait_for("The file says: hello from mora"))
t.pump(1.0)
vt = screen_of(t)
check("after a short answer the editor box is still on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
out = plain(t.buf)
check("the finished tool call is committed as its own line", "◆ read hello.txt" in out and "◆ 1 tool" not in out, out[-600:])
check("user message echoed with the prompt mark", "› Read hello.txt" in out)
check("no expanded tool rows by default", "● read hello.txt" not in out)
vt = screen_of(t)
check("the editor box is still on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
t.send("\x04")  # Ctrl+D on an empty editor
code = t.finish()
check("Ctrl+D exits with code 0", code == 0, str(code))
tail = t.buf[-200:]
check("cursor is shown again on exit", b"\x1b[?25h" in t.buf[-400:], repr(tail))
check("terminal modes restored (paste mode off)", b"\x1b[?2004l" in t.buf)
vt = screen_of(t)
check("the tool line stays in the final output once", vt.text().count("◆ read hello.txt") == 1, str(vt.text().count("◆ read hello.txt")))

# --- scenario 2: slash command, Esc/Ctrl+C handling ----------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/hotkeys\r")
check("/hotkeys prints the key list", t.wait_for("Alt+Up"))
t.send("/quit\r")
code = t.finish()
check("/quit exits with code 0", code == 0, str(code))

# --- scenario 3: Ctrl+C twice exits ---------------------------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("draft")
time.sleep(0.2)
t.send("\x03")
time.sleep(0.3)
t.send("\x03")
time.sleep(1.0)  # past the 0.5 s window: this one only warns
t.send("\x03")
t.pump(0.2)
t.send("\x03")
code = t.finish()
check("Ctrl+C clears the editor, then twice in a row exits 0", code == 0, str(code))

# --- scenario 4: hanging model, Esc aborts, queued text returns to the editor --------------
pid, fd = start(["--model", "mock/hang", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("go")
time.sleep(0.2)
t.send("\r")
check("partial answer shows while the model hangs", t.wait_for("partial"))
t.send("queued steer")
time.sleep(0.2)
t.send("\r")
check("steering message is shown as queued", t.wait_for("steer (after this tool)"))
t.send("\x1b")
check("Esc aborts the run", t.wait_for("aborted", 10))
t.pump(0.5)
check("queued message returned to the editor", "queued steer" in plain(t.buf[-1500:]))
t.send("\x15")  # Ctrl+U clears the line
t.send("\x04")
code = t.finish()
check("exit 0 after an abort", code == 0, str(code))

# --- scenario 5: /model survives /new -------------------------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/model mock/hang\r")
check("/model switches", t.wait_for("model: mock/hang"))
t.send("/new\r")
check("/new starts a session", t.wait_for("new session"))
t.pump(0.4)
vt = screen_of(t)
dump("after /new", vt)
check("after /new the editor box is still on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
check("after /new the screen starts with the banner at the top", "coding agent" in "".join(vt.rows[:6]) and "/model mock/hang" not in "".join(vt.rows), repr(vt.rows[:8]))
check("the old screen went to the scrollback", "model: mock/hang" in "\n".join(vt.scrollback), repr(vt.scrollback[-8:]))
t.send("go")
time.sleep(0.2)
t.send("\r")
check("the new session still uses the chosen model", t.wait_for("partial"))
t.send("\x1b")
t.wait_for("aborted", 10)
t.send("\x04")
t.finish()

# --- scenario 6: history browsing over slash entries; Ctrl+C with a draft while running ------
pid, fd = start(["--model", "mock/hang", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/todo\r")
t.pump(0.5)
t.send("/hotkeys\r")
t.wait_for("Alt+Up")
t.pump(0.3)
t.send("\x1b[A")
t.pump(0.3)
t.send("\x1b[A")
t.pump(0.5)
check("Up twice walks past a recalled slash command", "› /todo" in plain(t.buf[-1500:]), plain(t.buf[-600:]))
t.send("\x15")
t.send("go\r")
t.wait_for("partial")
t.send("draft")
time.sleep(0.2)
t.send("\x03")
time.sleep(0.1)
t.send("\x03")
check("Ctrl+C twice with a draft while running aborts instead of quitting", t.wait_for("aborted", 10))
t.pump(0.5)
check("the process is still alive after it", os.waitpid(t.pid, os.WNOHANG)[0] == 0)
t.send("\x04")
t.finish()

# --- scenario 7: quitting while /model is still loading its catalog -------------------------
pid, fd = start(["--model", "mock/default", "--no-session"], {"MOCK_KEY": "slowkey"})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/model\r")
t.pump(0.5)
t.send("\x1b")
time.sleep(0.3)
t.send("/quit\r")
t0 = time.time()
code = t.finish(10)
check("quitting during /model loading exits 0 within 1 s", code == 0 and time.time() - t0 < 1.5, "{} after {:.1f}s".format(code, time.time() - t0))

# --- scenario 8: SIGTERM exits 143; quitting mid-answer keeps the streamed text -------------
pid, fd = start(["--model", "mock/hang", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("go\r")
t.wait_for("partial")
t.pump(0.3)
os.kill(pid, signal.SIGTERM)
code = t.finish(10)
check("SIGTERM exits 143", code == 143, str(code))
k = t.buf.rfind(b"aborted")
check("the partly streamed answer reaches the scrollback on exit", k > 0 and b"partial" in t.buf[max(0, k - 120):k], repr(t.buf[-300:]))

# --- scenario 9: @ completion loads the file list off the hot path --------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("@hel")
check("@ menu lists project files once loaded", t.wait_for("hello.txt", 10))
t.send("\x1b")
time.sleep(0.3)
t.send("\x15\x04")
t.finish()

# --- scenario 10: quick resizes repaint once: one composer box, footer last, history re-wrapped
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("Read hello.txt and tell me what it says")
time.sleep(0.2)
t.send("\r")
t.wait_for("The file says: hello from mora")
t.pump(0.8)
mark = len(t.buf)
for cols, rows in [(90, 28), (70, 26), (50, 24), (40, 22), (46, 20)]:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    os.kill(pid, signal.SIGWINCH)
    t.pump(0.03)
t.pump(1.0)
# the repaint wipes every visible row, so the output after the resizes alone defines the screen
vt = VT(20)
vt.feed(t.buf[mark:])
dump("after resizes", vt)
check("resize: no 2J or 3J was written", b"\x1b[2J" not in t.buf[mark:] and b"\x1b[3J" not in t.buf[mark:])
check("resize: exactly one composer box", sum("╭" in r for r in vt.rows) == 1 and sum("╰" in r for r in vt.rows) == 1, repr(vt.rows))
check("resize: the box ends on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-6:]))
check("resize: the footer is on the last row", vt.rows[-1].strip() != "" and "╰" not in vt.rows[-1], repr(vt.rows[-3:]))
check("resize: the transcript tail is repainted above the box", "hello from mora" in "\n".join(vt.rows) and "Read hello.txt" in "\n".join(vt.rows), repr(vt.rows))
check("resize: no rendered row is wider than the terminal", all(len(r) <= 46 for r in vt.rows), repr(vt.rows))
t.send("\x04")
t.finish()

# --- scenario 11: /provider: add a custom provider with the form, pick a model, chat, remove ---
import json
import tempfile

phome = tempfile.mkdtemp(prefix="mora-prov-")
cfg_path = os.path.join(phome, "config.json")
with open(cfg_path, "w") as f:
    f.write(json.dumps({"theme": {"x": [1, 2]}, "routing": "session", "providers": [
        {"id": "keep", "wire": "openai", "base_url": "http://127.0.0.1:1/v1", "headers": {"X-K": "1"}}]}))
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": phome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/login anthropic")
time.sleep(0.2)
t.send("\r")
check("/login anthropic explains that subscriptions are not supported", t.wait_for("subscription tokens"), plain(t.buf[-600:]))
t.send("/provider")
time.sleep(0.2)
t.send("\r")
check("/provider lists providers with key status", t.wait_for("Add a custom provider") and t.wait_for("no key needed"), plain(t.buf[-800:]))
check("/provider lists the built-ins, the local presets and config providers", "opencode-go" in plain(t.buf) and "ollama" in plain(t.buf) and "keep" in plain(t.buf))
t.send("add")
time.sleep(0.2)
t.send("\r")
check("the form asks for the id", t.wait_for("add provider (1/5)"), plain(t.buf[-600:]))
t.send("keep\r")
check("a clashing id is refused", t.wait_for("exists already"), plain(t.buf[-600:]))
t.send("\x15")
t.send("mocklocal\r")
check("the wire step offers a picker", t.wait_for("anthropic") and t.wait_for("add provider (2/5)"), plain(t.buf[-600:]))
t.send("\r")
check("the form asks for the base URL", t.wait_for("add provider (3/5)"), plain(t.buf[-600:]))
t.send("localhost:9\r")
check("a base URL without http is refused", t.wait_for("must start with http"), plain(t.buf[-600:]))
t.send("\x15")
t.send(base + "\r")
check("the form asks for the key variable", t.wait_for("add provider (4/5)"), plain(t.buf[-600:]))
check("the key step explains key or $VAR and hides what is typed", t.wait_for("hidden as typed") and t.wait_for("$ENV_VAR"), plain(t.buf[-600:]))
t.send("two words\r")
check("a key with spaces is refused without echoing it", t.wait_for("no spaces") and "two words" not in plain(t.buf), plain(t.buf[-600:]))
t.send("\x15")
t.send("MOCK_KEY\r")
check("the form asks for the optional model", t.wait_for("add provider (5/5)"), plain(t.buf[-600:]))
t.send("\r")
check("finishing saves the provider and opens its model picker", t.wait_for("models of mocklocal") and t.wait_for("mock-a", 15), plain(t.buf[-900:]))
t.send("plain")
time.sleep(0.3)
t.send("\r")
check("picking a model saves default_model", t.wait_for("saved default_model = mocklocal/plain"), plain(t.buf[-900:]))
cfg = json.load(open(cfg_path))
check("config.json: default_model written", cfg.get("default_model") == "mocklocal/plain", repr(cfg))
check("config.json: unknown keys and other providers kept", cfg.get("theme") == {"x": [1, 2]} and cfg.get("routing") == "session" and cfg["providers"][0]["id"] == "keep" and cfg["providers"][0]["headers"] == {"X-K": "1"}, repr(cfg))
mine = [p for p in cfg["providers"] if p["id"] == "mocklocal"]
check("config.json: the new provider names the key variable, not the key", len(mine) == 1 and mine[0]["api_key_env"] == "MOCK_KEY" and mine[0]["wire"] == "openai" and mine[0]["base_url"] == base and "secret-key" not in json.dumps(cfg) and "sk-abc" not in json.dumps(cfg), repr(cfg))
check("config.json: pretty printed", open(cfg_path).read().startswith("{\n  "))
t.send("hi there")
time.sleep(0.2)
t.send("\r")
check("the session answers through the new provider", t.wait_for("plain answers", 20), plain(t.buf[-900:]))
t.pump(0.5)
t.send("/provider remove opencode-go\r")
check("built-in providers cannot be removed", t.wait_for("built-in provider"), plain(t.buf[-600:]))
t.send("/provider remove mocklocal\r")
check("remove asks for confirmation", t.wait_for("Enter removes"), plain(t.buf[-600:]))
t.send("\r")
check("the provider of the current model is not removed", t.wait_for("is used by the current model"), plain(t.buf[-600:]))
check("config.json still has it after the refusal", any(p["id"] == "mocklocal" for p in json.load(open(cfg_path))["providers"]))
t.send("/model mock/default\r")
t.wait_for("model: mock/default")
t.send("/provider remove mocklocal\r")
t.wait_for("Enter removes")
t.send("\x1b")
time.sleep(0.3)
check("Esc keeps the provider", any(p["id"] == "mocklocal" for p in json.load(open(cfg_path))["providers"]))
t.send("/provider remove mocklocal\r")
t.wait_for("Enter removes")
t.send("\r")
check("Enter removes the provider", t.wait_for("removed provider mocklocal"), plain(t.buf[-600:]))
cfg = json.load(open(cfg_path))
check("config.json: provider gone, the rest kept", [p["id"] for p in cfg["providers"]] == ["keep"] and cfg.get("theme") == {"x": [1, 2]}, repr(cfg))
t.send("/provider")
time.sleep(0.2)
t.send("\r")
t.wait_for("Add a custom provider")
t.send("add")
time.sleep(0.2)
t.send("\r")
t.wait_for("add provider (1/5)")
t.send("zzz\r")
t.wait_for("add provider (2/5)")
t.send("\x1b")
check("Esc cancels the form", t.wait_for("add provider: cancelled"), plain(t.buf[-600:]))
t.send("\x04")
t.finish()

# a config.json that turns invalid while mora runs is reported and never overwritten
with open(cfg_path, "w") as f:
    f.write("{}")
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": phome})
t = Term(pid, fd)
t.wait_for("coding agent")
with open(cfg_path, "w") as f:
    f.write("{ not json")
t.send("/provider remove x\r")
check("an invalid config.json is reported", t.wait_for("not valid JSON"), plain(t.buf[-600:]))
check("an invalid config.json stays as it was", open(cfg_path).read() == "{ not json")
t.send("\x04")
t.finish()

# --- scenario 11b: API keys in /provider: set (masked), check, replace, remove, URL edit -------
khome = tempfile.mkdtemp(prefix="mora-keys-")
kcfg = os.path.join(khome, "config.json")
kauth = os.path.join(khome, "auth.json")
SECRET = "longkey-abcdefgh1234"
with open(kcfg, "w") as f:
    f.write(json.dumps({"theme": {"x": 1}, "providers": [
        {"id": "keyed", "wire": "openai", "base_url": base, "headers": {"X-K": "1"}}]}))
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": khome})
t = Term(pid, fd)
t.wait_for("coding agent")


def provider_action(t, provider_id, action):
    """/provider, pick `provider_id`, then the action row whose label starts with `action`."""
    t.send("/provider")
    time.sleep(0.2)
    t.send("\r")
    t.wait_for("Add a custom provider")
    t.send(provider_id)
    time.sleep(0.3)
    t.send("\r")
    t.wait_for("Pick a model")
    if action:
        t.send(action)
        time.sleep(0.3)
        t.send("\r")


t.send("/provider")
time.sleep(0.2)
t.send("\r")
check("the provider rows show each key state", t.wait_for("key from $MOCK_KEY") and t.wait_for("no key") and t.wait_for("no key needed"), plain(t.buf[-1500:]))
t.send("keyed")
time.sleep(0.3)
t.send("\r")
check("Enter on a provider opens its action menu", t.wait_for("Pick a model") and t.wait_for("Set API key") and t.wait_for("Edit base URL") and t.wait_for("Remove provider"), plain(t.buf[-900:]))
check("no saved key: no Remove saved key row", "Remove saved key" not in plain(t.buf[-900:]))
t.send("Set API")
time.sleep(0.3)
t.send("\r")
check("Set API key opens a key input", t.wait_for("API key for keyed"), plain(t.buf[-600:]))
t.send("sp ace7q\r")
check("a key with spaces is refused without echoing it", t.wait_for("no spaces") and "ace7q" not in plain(t.buf), plain(t.buf[-600:]))
t.send("\x15")
t.send(SECRET)
check("typing shows dots and a count, never the key", t.wait_for("20 chars") and "•" in plain(t.buf[-600:]) and SECRET not in plain(t.buf) and SECRET[:8] not in plain(t.buf), plain(t.buf[-600:]))
t.send("\r")
check("the key is checked against the provider's catalog", t.wait_for("key saved for keyed (not verified: its model list is public)", 20), plain(t.buf[-900:]))
check("the plain key never reached the screen", SECRET not in plain(t.buf) and "abcdefgh" not in plain(t.buf))
auth = json.load(open(kauth))
check("auth.json holds the key in OpenCode's shape", auth == {"keyed": {"type": "api", "key": SECRET}}, repr(auth))
check("auth.json is private to the user", (os.stat(kauth).st_mode & 0o777) == 0o600, oct(os.stat(kauth).st_mode))
leaks = []
for dirpath, _, files in os.walk(khome):
    for fn_ in files:
        pth = os.path.join(dirpath, fn_)
        if pth != kauth and SECRET.encode() in open(pth, "rb").read():
            leaks.append(pth)
check("the key is in no other file (history, config)", not leaks, repr(leaks))
t.send("\x1b[A")
time.sleep(0.3)
check("Up does not recall the key from the history", SECRET not in plain(t.buf[-400:]))
t.send("\x15")

provider_action(t, "keyed", "")
check("with a saved key the menu offers Replace and Remove", t.wait_for("Replace API key") and t.wait_for("Remove saved key") and t.wait_for("key saved in mora"), plain(t.buf[-900:]))
t.send("\r")
check("Pick a model lists the catalog fetched with the key", t.wait_for("models of keyed") and t.wait_for("bulk-", 15), plain(t.buf[-900:]))
t.send("\x1b")
time.sleep(0.3)

provider_action(t, "keyed", "Replace")
t.wait_for("API key for keyed")
t.send("rejectme-abcdefgh9999\r")
check("a rejected key is reported", t.wait_for("rejected it (401)", 20), plain(t.buf[-900:]))
check("the rejected key is not shown either", "rejectme" not in plain(t.buf))
check("auth.json keeps the replacement", json.load(open(kauth))["keyed"]["key"] == "rejectme-abcdefgh9999")

provider_action(t, "keyed", "Replace")
t.wait_for("API key for keyed")
t.send("x")
t.send("\x1b")
check("Esc cancels the key input", t.wait_for("set API key: cancelled"), plain(t.buf[-600:]))
check("auth.json unchanged after cancelling", json.load(open(kauth))["keyed"]["key"] == "rejectme-abcdefgh9999")

provider_action(t, "keyed", "Edit base")
check("Edit base URL asks for it", t.wait_for("base URL for keyed"), plain(t.buf[-600:]))
t.send("ftp://x\r")
check("a bad base URL is refused", t.wait_for("must start with http"), plain(t.buf[-600:]))
t.send("\x15")
t.send("http://127.0.0.1:1/v1\r")
check("the base URL is saved", t.wait_for("base URL of keyed is http://127.0.0.1:1/v1"), plain(t.buf[-600:]))
kc = json.load(open(kcfg))
check("config.json: only the base_url changed", kc["providers"][0]["base_url"] == "http://127.0.0.1:1/v1" and kc["providers"][0]["headers"] == {"X-K": "1"} and kc["theme"] == {"x": 1}, repr(kc))
check("config.json never holds a key", "rejectme" not in json.dumps(kc) and SECRET not in json.dumps(kc))

provider_action(t, "keyed", "Remove saved")
check("Remove saved key deletes it", t.wait_for("removed the saved key of keyed"), plain(t.buf[-600:]))
check("auth.json no longer has the key", "keyed" not in json.load(open(kauth)), open(kauth).read())

# the add form saves a typed key in auth.json, not in config.json
t.send("/provider")
time.sleep(0.2)
t.send("\r")
t.wait_for("Add a custom provider")
t.send("add")
time.sleep(0.2)
t.send("\r")
t.wait_for("add provider (1/5)")
t.send("formkey\r")
t.wait_for("add provider (2/5)")
t.send("\r")
t.wait_for("add provider (3/5)")
t.send(base + "\r")
t.wait_for("add provider (4/5)")
t.send("longkey-formtyped5678\r")
check("the form moves on after a typed key", t.wait_for("add provider (5/5)"), plain(t.buf[-600:]))
t.pump(0.3)
t.send("\r")
check("the provider added with a typed key lists its models", t.wait_for("models of formkey") and t.wait_for("bulk-", 15), plain(t.buf[-900:]))
check("the form saved the typed key in auth.json", json.load(open(kauth)).get("formkey", {}).get("key") == "longkey-formtyped5678", open(kauth).read())
check("the form never showed the key", "formtyped" not in plain(t.buf))
kc = json.load(open(kcfg))
fk = [p for p in kc["providers"] if p["id"] == "formkey"]
check("config.json: the form's provider has no key env and no key", len(fk) == 1 and fk[0]["api_key_env"] == "" and "formtyped" not in json.dumps(kc), repr(kc))
t.send("\x1b")
time.sleep(0.3)
t.send("/model mock/badkey\r")
t.wait_for("model: mock/badkey")
t.send("hello")
time.sleep(0.2)
t.send("\r")
check("a refused key suggests /provider -> Set API key", t.wait_for("/provider → pick the provider → Set API key", 30), plain(t.buf[-900:]))
t.send("\x04")
t.finish()

# --- scenario 12: /settings: toggle, picker, validated number, and the panel fits a short terminal ---
shome = tempfile.mkdtemp(prefix="mora-set-")
scfg = os.path.join(shome, "config.json")
with open(scfg, "w") as f:
    f.write(json.dumps({"theme": {"x": [1, 2]}, "routing": "session", "advisor": {"prompt": "P"}}))
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
def wait_cfg(path, pred, timeout=4):
    end = time.time() + timeout
    while time.time() < end:
        try:
            c = json.load(open(path))
            if pred(c):
                return c
        except ValueError:
            pass
        time.sleep(0.05)
    return json.load(open(path))


def screen_txt(t, secs=0.5):
    t.pump(secs)
    return "\n".join(screen_of(t).rows)


t.send("/settings")
time.sleep(0.2)
t.send("\r")
check("/settings opens the panel with sections, controls and defaults", t.wait_for("Reserve tokens") and t.wait_for("Compaction") and t.wait_for("16384"), plain(t.buf[-1500:]))
txt = screen_txt(t)
check("the key hint and the selected row's description are shown", "↑↓ move" in txt and "default model; pick from all providers" in txt, txt)
t.send("\x1b[A")
info = screen_txt(t)
check("the panel lists the info rows (scrolled to the end)", "MORA_HOME" in info and shome in info, info)
t.send("\x1b[B")
t.pump(0.3)
check("no row waits for a restart, the stored value is shown", "(next start)" not in txt and "‹ session ›" in txt, txt)
check("the selected row is not described twice", "program of the bash tool" not in txt, txt)
for _ in range(2):
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\x1b[C")
c = wait_cfg(scfg, lambda c: c.get("edit_mode") == "replace")
check("Right on Edit mode cycles it and saves at once", c.get("edit_mode") == "replace" and c.get("theme") == {"x": [1, 2]} and c.get("routing") == "session" and c.get("advisor") == {"prompt": "P"}, repr(c))
txt = screen_txt(t)
check("the row shows the new value and a saved mark", "‹ replace ›" in txt and "saved" in txt, txt)
t.send("\x1b[D")
c = wait_cfg(scfg, lambda c: c.get("edit_mode") == "hashline")
check("Left cycles back", c.get("edit_mode") == "hashline", repr(c))
# Shell, Max steps, Time limit, Compaction
for _ in range(5):
    t.send("\x1b[B")
time.sleep(0.2)
t.send(" ")
c = wait_cfg(scfg, lambda c: c.get("compaction") == {"enabled": False})
check("Space toggles Compaction and writes it nested", c.get("compaction") == {"enabled": False}, repr(c))
txt = screen_txt(t)
check("the toggle shows [off]", "[off]" in txt, txt)
for _ in range(3):
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\x1b[C")
t.send("\x1b[C")
time.sleep(0.1)
c = json.load(open(scfg))
check("stepping a number does not write on every key (debounced)", "context_window" not in c, repr(c))
c = wait_cfg(scfg, lambda c: "context_window" in c)
check("Right twice on Context window steps 128k -> 200k -> 256k, one write", c.get("context_window") == 256000, repr(c))
t.send("r")
c = wait_cfg(scfg, lambda c: "context_window" not in c)
check("r resets the row: the key is removed, other keys kept", "context_window" not in c and c.get("compaction") == {"enabled": False} and c.get("routing") == "session", repr(c))
check("reset says so", t.wait_for("reset context_window to its default"), plain(t.buf[-800:]))
t.send("\x1b[A")
t.send("\x1b[A")
time.sleep(0.2)
t.send("\x1b[C")
c = wait_cfg(scfg, lambda c: c.get("compaction", {}).get("reserve_tokens"))
check("Right on Reserve tokens steps by 1024", c.get("compaction") == {"enabled": False, "reserve_tokens": 17408}, repr(c))
t.send("\r")
check("Enter on a number opens an inline input", t.wait_for("Reserve tokens: tokens"), plain(t.buf[-800:]))
txt = screen_txt(t)
check("the value cell shows the typed text", "✎ 17408" in txt, txt)
t.send("\x15")
t.send("abc\r")
check("a bad number is refused and the input stays", t.wait_for("whole number") and t.wait_for("Reserve tokens: tokens"), plain(t.buf[-800:]))
t.send("\x15")
t.send("0\r")
check("zero is refused", t.wait_for("at least 1"), plain(t.buf[-800:]))
t.send("\x15")
t.send("2000\r")
c = wait_cfg(scfg, lambda c: c.get("compaction", {}).get("reserve_tokens") == 2000)
check("a valid number is saved", c.get("compaction") == {"enabled": False, "reserve_tokens": 2000}, repr(c))
t.send("\x1b[D")
c = wait_cfg(scfg, lambda c: c.get("compaction", {}).get("reserve_tokens") == 1024)
check("Left clamps at 1024", c.get("compaction", {}).get("reserve_tokens") == 1024, repr(c))
for _ in range(3):
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\r")
check("Enter on Advisor model opens the picker", t.wait_for("Advisor model (type to filter"), plain(t.buf[-2500:]))
t.pump(0.6)
t.send("\x1b")
t.pump(0.6)
txt = screen_txt(t)
check("Esc returns to the panel with the same row selected", "▌ Advisor model" in txt and "Reserve tokens" in txt, txt)
for _ in range(17):  # Advisor every .. Memory, then the Orchestrator toggle
    t.send("\x1b[B")
time.sleep(0.2)
t.send(" ")
c = wait_cfg(scfg, lambda c: c.get("orchestrator") == {"enabled": True})
check("Space on Orchestrator saves orchestrator.enabled", c.get("orchestrator") == {"enabled": True}, repr(c))
t.send(" ")
c = wait_cfg(scfg, lambda c: c.get("orchestrator") == {"enabled": False})
check("Space again turns it off", c.get("orchestrator") == {"enabled": False}, repr(c))
for _ in range(6):  # its four extras, the planner, then the executor
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\r")
check("Enter on Executor model opens the picker", t.wait_for("Executor model (type to filter"), plain(t.buf[-2500:]))
t.pump(0.6)
txt = screen_txt(t)
check("the Executor picker's off row means the Model", "use Model" in txt or "current" in txt, txt)
t.send("ghost/x")
t.pump(0.4)
t.send("\r")
check("an unknown provider is refused for the executor", t.wait_for("unknown provider"), plain(t.buf[-1500:]))
c = json.load(open(scfg))
check("config.json: no orchestrator.executor saved", "executor" not in c.get("orchestrator", {}), repr(c))
t.pump(0.4)
if "Executor model (type to filter" in screen_txt(t):
    t.send("\x1b")
    t.pump(0.4)
# Vision model, the four role rows, the eleven Thinking rows, then Show thinking
for _ in range(6 + 11):
    t.send("\x1b[B")
    t.pump(0.2)
t.send(" ")
c = wait_cfg(scfg, lambda c: c.get("tui") == {"show_thinking": True})
check("Space on Show thinking is saved as a nested object", c.get("tui") == {"show_thinking": True}, repr(c))
t.send("\x1b")
t.pump(0.8)
vt = screen_of(t)
check("Esc closes the panel", not any("Reserve tokens" in r for r in vt.rows), repr(vt.rows))
t.send("\x04")
t.finish()

# a stepped number still waiting for its debounce is written when quitting right away;
# a model with an unknown provider typed in the Model picker is refused, not saved
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/settings")
time.sleep(0.2)
t.send("\r")
t.wait_for("Reserve tokens")
t.pump(0.4)
t.send("\r")
t.wait_for("Model (type to filter")
t.pump(0.6)
t.send("ghost/x")
t.pump(0.4)
t.send("\r")
check("the Model picker refuses an unknown provider", t.wait_for("unknown provider"), plain(t.buf[-1500:]))
c = json.load(open(scfg))
check("config.json: no default_model for an unknown provider", "default_model" not in c, repr(c))
t.pump(0.4)
txt = screen_txt(t)
if "Model (type to filter" in txt:
    t.send("\x1b")
    t.pump(0.4)
for _ in range(8):
    t.send("\x1b[B")
time.sleep(0.2)
txt = screen_txt(t)
check("the panel is on Reserve tokens", "▌ Reserve tokens" in txt, txt)
t.send("\x1b[C")
t.send("\x04")
t.finish()
c = json.load(open(scfg))
check("Ctrl+D right after stepping still saves the number", c.get("compaction", {}).get("reserve_tokens") == 2048, repr(c))

# the panel is cut to the rows the terminal has
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": shome})
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 12, 70, 0, 0))
t = Term(pid, fd)
t.wait_for("coding agent")
time.sleep(0.5)
t.send("/settings")
time.sleep(0.2)
t.send("\r")
t.wait_for("settings")
for _ in range(51):
    t.send("\x1b[B")
t.pump(0.8)
vt = VT(12)
vt.feed(t.buf)
dump("settings, 12 rows", vt)
rows_txt = "\n".join(vt.rows)
check("a short terminal: the panel shows the selection and the key hint", "Show thinking" in rows_txt and "↑↓ move" in rows_txt, rows_txt)
check("a short terminal: the modal fills the alternate screen", vt.in_alt() and len([r for r in vt.rows if r.strip()]) >= 8, repr(vt.rows))
check("a short terminal: no row is wider than the terminal", all(len(r) <= 70 for r in vt.rows), repr(vt.rows))
t.send("\x1b")
t.send("\x04")
t.finish()

# --- scenario 13: the model's questions (ask_user): single, multi, text, Other, dismiss ---
def ask_session(model):
    pid, fd = start(["--model", "mock/" + model, "--no-session"], {"MORA_HOME": shome})
    t = Term(pid, fd)
    t.wait_for("coding agent")
    t.send("ask me")
    time.sleep(0.2)
    t.send("\r")
    return t


def wait_plain(t, needle, timeout=40):
    """Like wait_for, on the text with the colours removed (the selected row is styled)."""
    end = time.time() + timeout
    while time.time() < end:
        if needle in plain(t.buf):
            return True
        if not t.pump(0.1):
            break
    return needle in plain(t.buf)


def tail(t, n=2500):
    return plain(t.buf[-n:])


t = ask_session("ask-single")
check("a single-choice question shows header, question, options and descriptions",
      t.wait_for("Which database?") and t.wait_for("Storage") and t.wait_for("1. Postgres") and t.wait_for("relational") and t.wait_for("3. Redis"), tail(t))
check("the footer says the run waits for the answer", t.wait_for("waiting for your answer"), tail(t))
t.send("\x1b[B")
time.sleep(0.2)
t.send("\r")
check("Down+Enter answers; the model gets the label", t.wait_for("ask said: SQLite"), tail(t))
vt = screen_of(t)
txt = vt.text()
check("the question and the answer are committed as a line pair", "? Which database?" in txt and "› SQLite" in txt, txt)
t.send("\x04")
t.finish()

t = ask_session("ask-single")
t.wait_for("1. Postgres")
t.send("3")
check("a number key picks directly", t.wait_for("ask said: Redis"), tail(t))
t.send("\x04")
t.finish()

t = ask_session("ask-multi")
check("a multiple-choice question shows checkboxes", t.wait_for("Which extras?") and wait_plain(t, "\u2610 1. Postgres"), tail(t))
t.send(" ")
t.send("\x1b[B")
t.send("\x1b[B")
t.send(" ")
check("Space toggles a checkbox", wait_plain(t, "\u2611 1. Postgres") and wait_plain(t, "\u2611 3. Redis"), tail(t))
time.sleep(0.2)
t.send("\r")
check("Enter confirms the checked options, one per line", t.wait_for("ask said: Postgres|Redis"), tail(t))
t.send("\x04")
t.finish()

t = ask_session("ask-multi")
wait_plain(t, "\u2610 1. Postgres")
t.send("\r")
check("an empty multiple-choice answer is none selected", t.wait_for("ask said: (none selected)"), tail(t))
t.send("\x04")
t.finish()

t = ask_session("ask-text")
check("a text question uses the editor with the question as placeholder", t.wait_for("What should the project be called?") and t.wait_for("waiting for your answer"), tail(t))
t.send("fruit-fly")
time.sleep(0.2)
t.send("\r")
check("the typed text is the answer", t.wait_for("ask said: fruit-fly"), tail(t))
t.send("\x04")
t.finish()

t = ask_session("ask-other")
check("allow_other adds an Other row", t.wait_for("4. Other"), tail(t))
t.send("4")
time.sleep(0.3)
t.send("Mongo")
time.sleep(0.2)
t.send("\r")
check("Other opens the editor and the text is returned as Other: ...", t.wait_for("ask said: Other: Mongo"), tail(t))
t.send("\x04")
t.finish()

t = ask_session("ask-single")
t.wait_for("1. Postgres")
t.send("\x1b")
check("Esc dismisses the question without aborting the run", t.wait_for("ask said: The user dismissed the question without answering."), tail(t))
check("a dismissed question is committed as skipped", "skipped" in screen_of(t).text(), screen_of(t).text())
t.send("\x04")
t.finish()

# quitting while a question is open exits promptly (the pending question is dismissed)
t = ask_session("ask-single")
t.wait_for("1. Postgres")
t0 = time.time()
t.send("\x04")
code = t.finish(timeout=10)
check("quitting with a question open exits promptly", code is not None and time.time() - t0 < 3.0, "%s after %.1fs" % (code, time.time() - t0))

# Ctrl+C while the question is open aborts the run and leaves the UI responsive
t = ask_session("ask-single")
t.wait_for("1. Postgres")
t.send("\x03")
check("Ctrl+C on an open question aborts the run", t.wait_for("aborted") or t.wait_for("interrupted") or t.wait_for("stopped"), tail(t))
t0 = time.time()
t.send("\x04")
code = t.finish(timeout=10)
check("then quitting exits promptly", code is not None and time.time() - t0 < 3.0, "%s after %.1fs" % (code, time.time() - t0))

# --- scenario 14: the model picker is a scrollable list (/model, /settings Advisor model) ---
phome = tempfile.mkdtemp(prefix="mora-pick-")
pcfg = os.path.join(phome, "config.json")
with open(pcfg, "w") as f:
    f.write(json.dumps({"theme": {"x": [1, 2]}}))
penv = {"MORA_HOME": phome, "MOCK_KEY": "longkey"}
pid, fd = start(["--model", "mock/default", "--no-session"], penv)
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/model")
time.sleep(0.2)
t.send("\r")
check("/model lists the models grouped under their provider, longer than the window",
      wait_plain(t, "bulk-00") and wait_plain(t, "more"), tail(t, 3000))
t.pump(0.5)
vt = screen_of(t)
dump("model picker", vt)
txt = "\n".join(vt.rows)
check("the picker shows a provider header and a down indicator", "mock" in txt and "↓ " in txt and "more" in txt, txt)
check("the picker is taller than the old 8 rows", sum("bulk-" in r for r in vt.rows) > 8, txt)
check("the editor box stays on the last-but-one row with the picker open", box_row(vt) == vt.h - 2, repr(vt.rows[-6:]))
t.send("\x1b[6~")
t.pump(0.6)
vt = screen_of(t)
txt = "\n".join(vt.rows)
check("PageDown scrolls: the up indicator appears", "↑ " in txt, txt)
t.send("\x1b[F")
t.pump(0.6)
vt = screen_of(t)
txt = "\n".join(vt.rows)
check("End shows the last model and no down indicator", "bulk-59" in txt and "↓ " not in txt, txt)
t.send("\x1b[H")
t.pump(0.4)
t.send("\x1b[6~")
t.pump(0.4)
t.send("\r")
check("Enter on the scrolled row switches to it", t.wait_for("model: mock/bulk-"), tail(t))
vt = screen_of(t)
check("the footer shows the picked model", "bulk-" in vt.rows[-1] and "bulk-00" not in vt.rows[-1], repr(vt.rows[-1]))
t.send("/model")
time.sleep(0.2)
t.send("\r")
t.wait_for("bulk-")
t.send("bulk-42")
t.pump(0.6)
vt = screen_of(t)
check("typing filters the list", "bulk-42" in "\n".join(vt.rows) and "bulk-41" not in "\n".join(vt.rows), "\n".join(vt.rows))
t.send("\x1b")
t.pump(0.4)
check("Esc closes the picker", not any("bulk-4" in r for r in screen_of(t).rows))
t.send("/settings")
time.sleep(0.2)
t.send("\r")
t.wait_for("Advisor model")
for _ in range(11):
    t.send("\x1b[B")
time.sleep(0.3)
t.send("\r")
check("the Advisor model row opens the picker with an off row first", wait_plain(t, "Advisor model (type to filter") and wait_plain(t, "no advisor") or wait_plain(t, "off"), tail(t, 2500))
t.pump(0.8)
t.send("bulk-07")
t.pump(0.6)
t.send("\r")
c = wait_cfg(pcfg, lambda c: c.get("advisor", {}).get("model") == "mock/bulk-07")
check("picking saves advisor.model", c.get("advisor", {}).get("model") == "mock/bulk-07", repr(c))
check("config.json: advisor.model written, other keys kept", c.get("advisor") == {"model": "mock/bulk-07"} and c.get("theme") == {"x": [1, 2]}, repr(c))
t.send("\r")
t.wait_for("Advisor model (type to filter")
t.pump(0.8)
t.send("\x1b[H")
t.pump(0.3)
t.send("\r")
c = wait_cfg(pcfg, lambda c: "model" not in c.get("advisor", {}))
check("the off row removes advisor.model", "model" not in c.get("advisor", {}), repr(c))
check("config.json: advisor.model is gone", "model" not in c.get("advisor", {}) and c.get("theme") == {"x": [1, 2]}, repr(c))
t.send("\x1b")
t.send("\x04")
t.finish()

# --- scenario: permission prompt, Shift+Tab mode cycle, /permissions -----------------------
out_file = os.path.join(proj, "acp_out.txt")
if os.path.exists(out_file):
    os.remove(out_file)
pid, fd = start(["--model", "mock/acpwrite", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.5)
check("the footer shows the permission mode", "default" in "\n".join(screen_of(t).rows[-2:]), repr(screen_of(t).rows[-3:]))
t.send("write the file")
time.sleep(0.2)
t.send("\r")
check("a write opens the permission panel", t.wait_for("Yes, once") and t.wait_for("tell the model why"), plain(t.buf[-1200:]))
check("the panel shows the summary and the don't-ask-again rule", "write acp_out.txt" in plain(t.buf[-6000:]) and "Edit(/*.txt)" in plain(t.buf[-6000:]), plain(t.buf[-1500:]))
check("the file waits for the answer", not os.path.exists(out_file))
t.send("1")
check("answering Yes, once runs the tool", t.wait_for("write finished") and os.path.exists(out_file), plain(t.buf[-800:]))
t.send("\x1b[Z")  # Shift+Tab
check("Shift+Tab switches to accept edits (footer)", t.wait_for("accept edits", 5), plain(t.buf[-600:]))
t.send("\x1b[Z")
check("Shift+Tab again: plan", t.wait_for("plan", 5), plain(t.buf[-600:]))
t.send("/permissions\r")
check("/permissions marks the mode and lists the others", t.wait_for("● plan", 5) and t.wait_for("○ smart", 5) and t.wait_for("○ bypass", 5), plain(t.buf[-1200:]))
t.send("\x1b")
t.pump(0.3)
t.send("\x1b[Z")  # Shift+Tab: plan -> smart
t.pump(0.5)
check("Shift+Tab after plan reaches smart (footer)", "smart" in "\n".join(screen_of(t).rows[-2:]), repr(screen_of(t).rows[-3:]))
t.send("/permissions\r")
check("/permissions marks smart", t.wait_for("● smart", 5), plain(t.buf[-800:]))
t.send("\x1b[A")  # up to plan
t.send("\r")
t.pump(0.5)
check("Enter on a mode row switches the mode (footer)", "plan" in "\n".join(screen_of(t).rows[-2:]) and t.wait_for("● plan", 5), repr(screen_of(t).rows[-3:]))
t.send("\x1b")
t.send("\x04")
t.finish()
os.remove(out_file)

# accept_edits from the command line: no panel
pid, fd = start(["--model", "mock/acpwrite", "--no-session", "--permission-mode", "accept_edits"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("write the file")
time.sleep(0.2)
t.send("\r")
check("with --permission-mode accept_edits the write runs without a panel", t.wait_for("write finished", 10) and os.path.exists(out_file) and "Yes, once" not in plain(t.buf), plain(t.buf[-800:]))
t.send("\x04")
t.finish()
os.remove(out_file)

# a refusal with a reason reaches the model
pid, fd = start(["--model", "mock/acpwrite", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("write the file")
time.sleep(0.2)
t.send("\r")
t.wait_for("Yes, once")
t.send("5")
check("the last row asks for a reason", t.wait_for("tell the model why") , plain(t.buf[-600:]))
t.send("use docker")
time.sleep(0.2)
t.send("\r")
check("the model hears the reason", t.wait_for("use docker", 10) and not os.path.exists(out_file), plain(t.buf[-800:]))
t.send("\x04")
t.finish()

# --- scenario: Ctrl+G / /editor hand the composer to $EDITOR ---------------------------------
edir = tempfile.mkdtemp(prefix="mora-ed-")
ed_ok = os.path.join(edir, "append.sh")
with open(ed_ok, "w") as f:
    f.write('#!/bin/sh\nprintf "edited line\\n" >> "$1"\necho "$1" > %s/path.txt\n' % edir)
ed_bad = os.path.join(edir, "fail.sh")
with open(ed_bad, "w") as f:
    f.write('#!/bin/sh\nprintf "garbage" > "$1"\nexit 3\n')
ed_new = os.path.join(edir, "write.sh")
with open(ed_new, "w") as f:
    f.write('#!/bin/sh\nprintf "typed in the editor\\n" > "$1"\n')
for _f in (ed_ok, ed_bad, ed_new):
    os.chmod(_f, 0o755)

pid, fd = start(["--model", "mock/default", "--no-session"], {"VISUAL": "", "EDITOR": "sh " + ed_ok})
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.3)
t.send("first line")
t.pump(0.3)
t.send("\x07")  # Ctrl+G
check("Ctrl+G: the composer shows the text the editor saved", t.wait_for("edited line"), tail(t))
t.pump(0.6)
vt = screen_of(t)
dump("after ctrl+g", vt)
txt = "\n".join(vt.rows)
check("Ctrl+G: the old text and the appended line are both in the composer", "first line" in txt and "edited line" in txt, txt)
check("Ctrl+G: the box is at the bottom again", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
tmp = open(os.path.join(edir, "path.txt")).read().strip()
check("Ctrl+G: the file was an .md in the temp dir and is removed afterwards", tmp.endswith(".md") and not os.path.exists(tmp), tmp)
t.send("!")
t.pump(0.4)
check("Ctrl+G: typing goes on after the editor", "edited line!" in "\n".join(screen_of(t).rows), "\n".join(screen_of(t).rows))
t.send("\x03")
t.send("\x04")
t.finish()

pid, fd = start(["--model", "mock/default", "--no-session"], {"VISUAL": "", "EDITOR": ed_bad})
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.3)
t.send("keep me")
t.pump(0.3)
t.send("\x07")
check("Ctrl+G: a failing editor shows a notice", wait_plain(t, "the editor exited with status 3"), tail(t))
t.pump(0.4)
vt = screen_of(t)
txt = "\n".join(vt.rows)
check("Ctrl+G: a failing editor keeps the old text", "keep me" in txt and "garbage" not in txt, txt)
t.send("\x03")
t.send("\x04")
t.finish()

pid, fd = start(["--model", "mock/default", "--no-session"], {"VISUAL": ed_new, "EDITOR": "false"})
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.3)
t.send("/editor")
t.pump(0.3)
t.send("\r")
check("/editor: $VISUAL wins and its text lands in the composer", wait_plain(t, "typed in the editor"), tail(t))
t.pump(0.4)
vt = screen_of(t)
check("/editor: the box is at the bottom again", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
t.send("\x03")
t.send("\x04")
t.finish()

pid, fd = start(["--model", "mock/default", "--no-session"], {"VISUAL": "", "EDITOR": ed_ok})
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.3)
t.send("/settings")
time.sleep(0.2)
t.send("\r")
t.wait_for("Compaction")
t.send("\x07")
t.pump(0.5)
txt = "\n".join(screen_of(t).rows)
check("Ctrl+G is refused while the settings panel has the keys", "close the panel first" in txt and "edited line" not in txt, txt)
t.send("\x1b")
t.send("\x04")
t.finish()


# --- scenario: Ctrl+Z suspends like a shell job; kill -TSTP / -CONT repaint as well ----------
def start_job(extra_args, env_extra=None):
    """Runs mora as a job of a tiny job-control shell (a process group of its own, in the
    foreground, with a parent in the session: a group without one is orphaned and the system
    drops the stop signals). The shell reports on a pipe and `cont` (fg) is told on another."""
    cr, cw = os.pipe()
    sr, sw = os.pipe()
    pid, fd = pty.fork()
    if pid == 0:
        for sg in (signal.SIGTTOU, signal.SIGTTIN, signal.SIGTSTP):
            signal.signal(sg, signal.SIG_IGN)
        os.close(cw)
        os.close(sr)
        job = os.fork()
        if job == 0:
            os.setpgid(0, 0)
            os.tcsetpgrp(0, os.getpid())
            for sg in (signal.SIGTTOU, signal.SIGTTIN, signal.SIGTSTP):
                signal.signal(sg, signal.SIG_DFL)
            env = dict(os.environ, MOCK_KEY="secret-key", TERM="xterm-256color")
            env.update(env_extra or {})
            argv = [colibri, "run", root, "--", "--cwd", proj, "--base-url", base,
                    "--api-key-env", "MOCK_KEY", "--edit-mode", "replace", "--no-lsp",
                    "--no-memory"] + extra_args
            os.execvpe(colibri, argv, env)
        try:
            os.setpgid(job, job)
            os.tcsetpgrp(0, job)
        except OSError:
            pass
        os.write(sw, ("started %d\n" % job).encode())
        os.set_blocking(cr, False)
        while True:
            p, status = os.waitpid(job, os.WNOHANG | os.WUNTRACED)
            if p:
                if os.WIFSTOPPED(status):
                    os.tcsetpgrp(0, os.getpgrp())
                    os.write(1, b"\r\n[1]+  Stopped   mora\r\nshell$ ls\r\nfile-a  file-b\r\nshell$ fg\r\n")
                    os.write(sw, ("stopped %d\n" % os.WSTOPSIG(status)).encode())
                else:
                    os.write(sw, ("exited %d\n" % os.waitstatus_to_exitcode(status)).encode())
                    os._exit(0)
            try:
                data = os.read(cr, 100)
            except BlockingIOError:
                data = b""
            for cmd in data.split():
                if cmd == b"cont":
                    os.tcsetpgrp(0, job)
                    os.killpg(job, signal.SIGCONT)
                    os.write(sw, b"continued\n")
                elif cmd == b"tstp":
                    os.killpg(job, signal.SIGTSTP)
            time.sleep(0.02)
    os.close(cr)
    os.close(sw)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))
    t = Term(pid, fd)
    t.ctl, t.status, t.status_buf = cw, sr, b""
    return t


def job_status(t, prefix, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        t.pump(0.05)
        r, _, _ = select.select([t.status], [], [], 0)
        if r:
            t.status_buf += os.read(t.status, 4096)
        for line in t.status_buf.decode().splitlines():
            if line.startswith(prefix):
                return line
    return ""


def job_state(t):
    job = int(job_status(t, "started").split()[1])
    with open("/proc/%d/stat" % job) as f:
        return job, f.read().rsplit(")", 1)[1].split()[0]


for how in ("ctrl+z", "kill -TSTP"):
    t = start_job(["--model", "mock/default", "--no-session"])
    t.wait_for("coding agent")
    t.pump(0.3)
    t.send("keep this")
    t.pump(0.3)
    mark = len(t.buf)
    if how == "ctrl+z":
        t.send("\x1a")
    else:
        os.write(t.ctl, b"tstp\n")
    check(how + ": the job is stopped by SIGTSTP", job_status(t, "stopped") == "stopped %d" % signal.SIGTSTP)
    t.pump(0.3)
    job, state = job_state(t)
    check(how + ": the process state is T", state == "T", state)
    shown = t.buf[mark:]
    # an outside stop cannot clear the live region first (the runtime gives the modes back)
    check(how + ": the terminal is given back before the stop (paste off" + (", cursor shown)" if how == "ctrl+z" else ")"),
          b"\x1b[?2004l" in shown and (how != "ctrl+z" or b"\x1b[?25h" in shown), repr(shown[:300]))
    os.write(t.ctl, b"cont\n")
    check(how + ": the job continues", job_status(t, "continued") == "continued")
    t.pump(1.0)
    job, state = job_state(t)
    check(how + ": the process runs again", state in ("S", "R"), state)
    vt = screen_of(t)
    dump("after " + how, vt)
    txt = "\n".join(vt.rows)
    check(how + ": the composer is back on the last-but-one row", box_row(vt) == vt.h - 2, repr(vt.rows[-8:]))
    check(how + ": the composer kept its text", "keep this" in txt, txt)
    check(how + ": the shell's lines are gone from the repainted screen", "shell$ fg" not in txt, txt)
    t.send("!")
    t.pump(0.5)
    check(how + ": typing works after the resume", "keep this!" in "\n".join(screen_of(t).rows), "\n".join(screen_of(t).rows))
    t.send("\x03")
    t.send("\x04")
    code = t.finish()
    check(how + ": mora exits cleanly afterwards", code == 0, str(code))


# ---- learning loop: /exit reflects, the review panel applies or dismisses ----
import shutil
import tempfile

for how in ("accept", "dismiss", "nosave"):
    lhome = tempfile.mkdtemp(prefix="mora-learn-")
    with open(lhome + "/config.json", "w") as f:
        f.write('{"memory": {"reflect": "suggest"}}')
    shutil.rmtree(proj + "/.mora", ignore_errors=True)
    t = Term(*start(["--model", "mock/default", "--no-session"], {"MORA_HOME": lhome}, memory=True))
    t.wait_for("coding agent")
    t.pump(0.3)
    t.send("Read hello.txt and tell me what it says\r")
    check("reflect %s: the run finishes" % how, t.wait_for("hello from mora"))
    t.pump(0.5)
    t.send("/exit\r")
    check("reflect %s: /exit shows the review panel" % how, t.wait_for("memory review"))
    t.pump(0.5)
    shown = t.buf.decode(errors="replace")
    check("reflect %s: the panel lists the note and the skill" % how,
          "E2E learned fact" in shown and "e2e-skill" in shown, shown[-600:])
    check("reflect %s: nothing is written before approval" % how,
          not os.path.exists(proj + "/.mora/memory.jsonl"))
    if how == "dismiss":
        t.send("\x1b")
    else:
        # the skill row starts unchecked: select it on purpose (Down, Space), then Enter
        t.send("\x1b[B")
        t.send(" ")
        t.pump(0.3)
        t.send("\r")
        check("reflect %s: a selected skill asks where to save it, with the skill text" % how,
              t.wait_for("Save the skill"), t.buf.decode(errors="replace")[-600:])
        shown = t.buf.decode(errors="replace")
        check("reflect %s: Do not save is offered last" % how, "Do not save" in shown)
        # Enter takes the highlighted default (Do not save); 1 is an explicit choice of Global
        t.send("1" if how == "accept" else "\r")
    code = t.finish()
    check("reflect %s: mora exits cleanly" % how, code == 0, str(code))
    mem_file = proj + "/.mora/memory.jsonl"
    skill = lhome + "/skills/e2e-skill/SKILL.md"
    if how == "accept":
        check("reflect accept: the note is saved", os.path.exists(mem_file) and "E2E learned fact" in open(mem_file).read())
        check("reflect accept: the skill is saved only after the explicit choice", os.path.exists(skill))
    elif how == "nosave":
        check("reflect nosave: the note is saved, the skill is not (the default is Do not save)",
              os.path.exists(mem_file) and not os.path.exists(skill))
    else:
        check("reflect dismiss: nothing is saved", not os.path.exists(mem_file) and not os.path.exists(skill))
    shutil.rmtree(lhome, ignore_errors=True)
    shutil.rmtree(proj + "/.mora", ignore_errors=True)

# --- scenario: /agents, the on-demand subagent panel (list, transcript, steer, kill) ---------
pid, fd = start(["--model", "mock/slowtask", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.3)
t.send("delegate")
time.sleep(0.2)
t.send("\r")
check("/agents: the live area shows the running subagent", wait_plain(t, "slow research", 30), tail(t))
t.send("/agents")
time.sleep(0.3)
t.send("\r")
check("/agents: the panel lists the running subagent", wait_plain(t, "agents  1 running, 0 finished", 10), tail(t))
t.pump(0.5)
txt = "\n".join(screen_of(t).rows)
check("/agents: row shows state, agent, task and model", "running" in txt and "general" in txt and "slow research" in txt and "slowtask" in txt, txt)
check("/agents: the composer and the panel are on screen together", "Esc close" in txt, txt)
t.send("s")
t.pump(0.3)
t.send("focus on the tests")
time.sleep(0.2)
t.send("\r")
check("/agents: steering reaches the child", wait_plain(t, "steering t1", 10), tail(t))
t.send("\r")
t.pump(0.5)
txt = "\n".join(screen_of(t).rows)
check("/agents: Enter shows the read-only transcript with the task and the steer line",
      "research the thing slowly" in txt and "steer: focus on the tests" in txt and "digging" in txt, txt)
t.send("\x1b")
t.pump(0.3)
t.send("k")
check("/agents: k asks to confirm first", wait_plain(t, "press k again", 10), tail(t))
t.send("k")
check("/agents: k again kills the child", wait_plain(t, "killing t1", 10), tail(t))
check("/agents: the row turns cancelled", wait_plain(t, "cancelled", 10), tail(t))
t.pump(0.4)
txt = "\n".join(screen_of(t).rows)
check("/agents: counts move to finished", "0 running, 1 finished" in txt, txt)
t.send("\x1b")
check("/agents: the parent continues with the cancelled result", wait_plain(t, "task said: Error: cancelled by the user", 20), tail(t))
t.pump(0.4)
txt = "\n".join(screen_of(t).rows)
check("/agents: Esc closed the panel", "Esc close" not in txt, txt)
t.send("\x03")
t.send("\x04")
t.finish()

# --- scenario: Ctrl+P cycles the model ring, Alt+P goes back -------------------------------
pid, fd = start(["--model", "mock/plain,mock/plain2", "--no-session"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.pump(0.5)
t.send("\x10")  # Ctrl+P
check("Ctrl+P switches to the next model of the chain and says so", wait_plain(t, "model: mock/plain2", 10), tail(t))
t.send("\x10")
check("Ctrl+P wraps around to the first model", wait_plain(t, "model: mock/plain", 10) and "mock/plain2" in tail(t), tail(t))
t.pump(0.3)
t.send("\x1bp")  # Alt+P
t.pump(0.6)
check("Alt+P goes back", tail(t, 600).count("model: mock/plain2") >= 1, tail(t, 600))
t.send("hello")
time.sleep(0.2)
t.send("\r")
check("the model picked with Ctrl+P answers", wait_plain(t, "mock/plain2 answers", 15) or wait_plain(t, "plain2 answers", 15), tail(t))
mru = os.path.join(shome, "state", "model_mru.json")
check("the models used are remembered per project in the state directory", os.path.exists(mru) and "mock/plain2" in open(mru).read())
t.send("\x04")
t.finish()

# --- scenario: a write's permission prompt shows the diff, the committed line a preview ----
out_file = os.path.join(proj, "acp_out.txt")
with open(out_file, "w") as f:
    f.write("old line\nkept\n")
pid, fd = start(["--model", "mock/acpwrite", "--no-session"])
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("write the file")
time.sleep(0.2)
t.send("\r")
check("the permission prompt of a write shows the diff", t.wait_for("Yes, once") and wait_plain(t, "+from acp", 10) and wait_plain(t, "-old line", 5), tail(t, 1500))
t.send("1")
check("the finished write commits a diff preview", wait_plain(t, "write finished", 10) and wait_plain(t, "╭─ acp_out.txt  +1 −2", 10), tail(t, 1800))
t.send("\x04")
t.finish()
os.remove(out_file)

# --- scenario: /annotate, /fresh and /export ------------------------------------------------
reqlog = os.path.join(os.path.dirname(proj), "requests.jsonl")
pid, fd = start(["--model", "mock/plain"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/annotate prefer tabs here\r")
check("/annotate pins a note", wait_plain(t, "note 1 pinned", 10), tail(t))
t.send("/annotate\r")
check("/annotate with no arguments lists the notes", wait_plain(t, "1. prefer tabs here", 10), tail(t))
t.send("/annotate -d 7\r")
check("/annotate -d with a bad number says so", wait_plain(t, "no note 7", 10), tail(t))
before = os.path.getsize(reqlog) if os.path.exists(reqlog) else 0
t.send("hello there\r")
check("the answer arrives", wait_plain(t, "answers (user messages:", 20), tail(t))
posts = []
with open(reqlog) as f:
    f.seek(before)
    for line in f:
        e = json.loads(line)
        if e.get("method") == "POST" and "body" in e:
            posts.append(e)
check("the note reached the request as a system reminder before the prompt",
      posts and "prefer tabs here" in json.dumps(posts[-1]["body"]["messages"]) and "<system-reminder>" in json.dumps(posts[-1]["body"]["messages"]), json.dumps(posts[-1:])[:600])
t.send("/fresh\r")
check("/fresh starts a new provider session id and keeps the conversation", wait_plain(t, "fresh provider session", 10) and wait_plain(t, "cache miss", 5), tail(t))
t.send("again\r")
check("the conversation continues after /fresh", wait_plain(t, "answers (user messages: 2)", 20), tail(t))
t.send("/export notes.html\r")
check("/export writes the conversation", wait_plain(t, "exported", 10), tail(t))
exp = os.path.join(proj, "notes.html")
html = open(exp).read() if os.path.exists(exp) else ""
check("the html export holds the turns and the note, with no external URL",
      "hello there" in html and "prefer tabs here" in html and "http://" not in html and "https://" not in html, html[:300])
os.path.exists(exp) and os.remove(exp)
t.send("\x04")
t.finish()


# --- scenario: a setting changed in /settings applies to the very next model call -----------
lhome = tempfile.mkdtemp(prefix="mora-live-")
lcfg = os.path.join(lhome, "config.json")
lreqlog = os.path.join(os.path.dirname(proj), "requests.jsonl")


def log_size():
    return os.path.getsize(lreqlog) if os.path.exists(lreqlog) else 0


def posts_since(offset):
    out = []
    with open(lreqlog) as f:
        f.seek(offset)
        for line in f:
            e = json.loads(line)
            if e.get("method") == "POST" and "body" in e:
                out.append(e)
    return out


def tool_names(post):
    return [x["function"]["name"] for x in post["body"].get("tools", [])]


pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": lhome}, edit_mode=None)
t = Term(pid, fd)
t.wait_for("coding agent")
before = log_size()
t.send("go\r")
check("the first run answers", wait_plain(t, "The file says", 20), tail(t))
first = posts_since(before)
check("by default the edit tool is hashline_edit", first and "hashline_edit" in tool_names(first[0]) and "edit" not in tool_names(first[0]), json.dumps([tool_names(p) for p in first]))
t.send("/settings")
time.sleep(0.2)
t.send("\r")
check("the panel opens", t.wait_for("Reserve tokens"), tail(t))
t.pump(0.6)
for _ in range(2):
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\x1b[C")
t.pump(0.8)
c = wait_cfg(lcfg, lambda c: c.get("edit_mode") == "replace")
check("Right on Edit mode saves replace", c.get("edit_mode") == "replace", repr(c))
txt = screen_txt(t)
check("the row is not marked for the next start", "(next start)" not in txt and "‹ replace ›" in txt, txt)
t.send("\x1b")
t.pump(0.8)
check("Esc closes the panel", "Reserve tokens" not in screen_txt(t, 0.3), tail(t))
before = log_size()
t.send("again\r")
end = time.time() + 20
while time.time() < end and len(posts_since(before)) < 2:
    t.pump(0.2)
t.pump(0.5)
second = posts_since(before)
check("the second run of the same session made its two model calls", len(second) >= 2, tail(t))
check("the next model call carries the replace-mode tools", second and "edit" in tool_names(second[0]) and "hashline_edit" not in tool_names(second[0]), json.dumps([tool_names(p) for p in second]))
check("and the system prompt is made for them", second and "hashline_edit" not in second[0]["body"]["messages"][0].get("content", ""), json.dumps(second[0]["body"]["messages"][0])[:300])
t.send("\x04")
t.finish()

# /settings opens during a run, and Ctrl+P switches the model of the next call
pid, fd = start(["--model", "mock/hang,mock/plain", "--no-session"], {"MORA_HOME": lhome}, edit_mode=None)
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("stall\r")
check("the run is going", wait_plain(t, "partial", 15), tail(t))
t.send("/settings\r")
check("/settings opens while a run is going", t.wait_for("Reserve tokens"), tail(t))
t.send("\x1b")
t.pump(0.6)
t.send("\x10")
check("Ctrl+P switches the model during a run", wait_plain(t, "model: mock/plain", 10), tail(t))
t.send("\x03")
t.pump(0.5)
t.send("\x04")
t.finish()

# --- /settings is a modal on the alternate screen: it takes no rows from the transcript -----
mhome = tempfile.mkdtemp(prefix="mora-modal-")
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": mhome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/hotkeys\r")
t.wait_for("Alt+Up")
t.pump(0.8)
before = screen_of(t)
t.send("/settings\r")
check("the modal opens", t.wait_for("Reserve tokens"), tail(t))
t.pump(0.5)
vt = screen_of(t)
check("the modal is on the alternate screen", vt.in_alt(), repr(vt.rows[:4]))
box_top = next((k for k, r in enumerate(vt.rows) if "╭" in r), -1)
check("the modal is a bordered box, centered", box_top >= 0 and vt.rows[box_top].index("╭") > 2 and "settings" in vt.rows[box_top + 1], repr(vt.rows[:6]))
check("the modal has no editor box or footer of the main screen", not any("Ask mora" in r for r in vt.rows), repr(vt.rows))
check("the modal shows the key hints", "Esc close" in "\n".join(vt.rows), repr(vt.rows))
t.send("\x1b")
t.pump(0.8)
after = screen_of(t)
check("closing leaves the alternate screen", not after.in_alt())
check("the main screen is exactly as before the modal", after.rows == before.rows and after.scrollback == before.scrollback, repr(after.rows[-8:]) + " vs " + repr(before.rows[-8:]))
# a shell job finishing while the modal is open commits only after it closed
t.send("!sleep 1.2; echo SHELLDONE\r")
t.pump(0.3)
t.send("/settings\r")
t.wait_for("Reserve tokens")
t.pump(2.0)
vt = screen_of(t)
check("nothing committed while the modal is open reaches the alternate screen", vt.in_alt() and "SHELLDONE" not in "\n".join(vt.rows) and "SHELLDONE" not in "\n".join(vt.scrollback), repr(vt.rows))
t.send("\x1b")
t.pump(0.8)
vt = screen_of(t)
check("the item committed during the modal appears once after it closed", not vt.in_alt() and vt.text().count("SHELLDONE") >= 1, vt.text()[-400:])
t.send("\x04")
t.finish()

# a question from the running agent takes the screen back from the modal, and the modal returns
pid, fd = start(["--model", "mock/ask-single", "--no-session"], {"MORA_HOME": mhome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("ask me\r/settings\r")
check("a permission/question prompt is visible while the settings were open", t.wait_for("Which database?"), tail(t))
t.pump(0.6)
vt = screen_of(t)
check("the question is on the main screen, answerable", not vt.in_alt() and "Which database?" in "\n".join(vt.rows), repr(vt.rows))
t.send("\r")
t.pump(1.0)
vt = screen_of(t)
check("the modal comes back after the answer", vt.in_alt() and any("╭" in r for r in vt.rows), repr(vt.rows[:6]))
t.send("\x1b")
t.pump(0.6)
vt = screen_of(t)
check("closing shows the answer committed during the modal", not vt.in_alt() and "ask said:" in vt.text(), vt.text()[-400:])
t.send("\x04")
t.finish()

# --- smart mode: the approval model notice, the blocked action and /approve --------------------
# no approval model: the main model reviews, no notice; /approve has nothing to list
pid, fd = start(["--model", "mock/default", "--no-session", "--permission-mode", "smart"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("hello\r")
t.pump(2.0)
check("smart mode without an approval model shows no warning", "has no approval model" not in screen_of(t).text(), tail(t))
t.send("/approve\r")
check("/approve with nothing blocked says so", t.wait_for("has blocked nothing", 5), tail(t))
t.send("\x04")
t.finish()

# a critical verdict is blocked, listed by /approve, and picking it lets the next identical call run
pid, fd = start(["--model", "mock/gitpush", "--no-session", "--permission-mode", "smart", "--approval-model", "mock/judgecrit"], {"MORA_HOME": shome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("go\r")
check("a blocked action shows the approval line", t.wait_for("[approval] blocked bash: sends secrets out", 10), tail(t))
t.pump(1.0)
t.send("/approve\r")
check("/approve lists the blocked call", t.wait_for("git push origin main", 5), tail(t))
t.pump(0.4)
t.send("\r")
check("picking one confirms the retry", t.wait_for("runs once without review", 5), tail(t))
t.send("\x04")
t.finish()

# --- grouped tool calls: one committed line per run of calls, Ctrl+O opens the details --------
ghome = tempfile.mkdtemp(prefix="mora-group-")
pid, fd = start(["--model", "mock/multicall", "--no-session"], {"MORA_HOME": ghome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("check the files\r")
check("the update text, a group line and the answer arrive", t.wait_for("multi done", 15), tail(t))
t.pump(0.8)
vt = screen_of(t)
txt = vt.text()
check("three parallel calls commit one group line", "◆ 3 tools · read ×3   ✗ 1 failed" in txt, txt[-600:])
check("no per-call line for the calls in the group", "◆ read hello.txt" not in txt, txt[-600:])
check("the failed call is listed under the group line", "✗ read missing-file.txt" in txt, txt[-600:])
check("the group line names the details key", "ctrl+o" in txt)
check("the update is committed before the group line", txt.index("Checking.") < txt.index("◆ 3 tools"), txt[-600:])
t.send("\x0f")
t.pump(0.8)
vt = screen_of(t)
body = "\n".join(vt.rows)
check("Ctrl+O opens the details on the alternate screen", vt.in_alt() and "tool details" in body, repr(vt.rows[:8]))
check("the details list each call with target and summary", body.count("read hello.txt") == 2 and "read missing-file.txt" in body and "✓" in body and "✗" in body, repr(vt.rows[:10]))
check("the details show the failed call's result", "Cannot read" in body, repr(vt.rows[:12]))
t.send("\x1b")
t.pump(0.8)
vt = screen_of(t)
check("Esc closes the details and the main screen is back", not vt.in_alt() and "multi done" in vt.text(), repr(vt.rows[-8:]))
t.send("\x0f")
t.pump(0.5)
check("Ctrl+O opens them again", screen_of(t).in_alt())
t.send("\x0f")
t.pump(0.5)
check("Ctrl+O closes them", not screen_of(t).in_alt())
t.send("\x04")
t.finish()

# tui.group_tools off in config.json: one line per call, as before
os.makedirs(ghome, exist_ok=True)
with open(os.path.join(ghome, "config.json"), "w") as f:
    json.dump({"tui": {"group_tools": False}}, f)
pid, fd = start(["--model", "mock/multicall", "--no-session"], {"MORA_HOME": ghome})
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("check the files\r")
check("with group_tools off the run still ends", t.wait_for("multi done", 15), tail(t))
t.pump(0.8)
txt = screen_of(t).text()
check("with group_tools off every call has its own line", txt.count("◆ read hello.txt") == 2 and "◆ read missing-file.txt" in txt and "tools ·" not in txt, txt[-600:])
t.send("\x04")
t.finish()

# --- scenario: /settings rows for permission mode and tool preset apply at once; /permissions
# --- removes a remembered rule from config.json ---------------------------------------------
qhome = tempfile.mkdtemp(prefix="mora-perm-")
qcfg = os.path.join(qhome, "config.json")
with open(qcfg, "w") as f:
    json.dump({"permissions": {"allow": ["Bash(ls *)"]}, "keep": 1}, f)
pid, fd = start(["--model", "mock/default", "--no-session"], {"MORA_HOME": qhome}, edit_mode=None)
t = Term(pid, fd)
t.wait_for("coding agent")
t.send("/settings")
time.sleep(0.2)
t.send("\r")
check("the panel opens (permissions)", t.wait_for("Reserve tokens"), tail(t))
t.pump(0.6)
for _ in range(14):
    t.send("\x1b[B")
time.sleep(0.2)
t.send("\x1b[D")  # Left from default is bypass: asks first, saves nothing
t.pump(0.8)
check("Left to bypass asks before saving", "same key again" in tail(t) and "mode" not in json.load(open(qcfg)).get("permissions", {}), tail(t))
t.send("\x1b[C")
t.pump(0.8)
c = wait_cfg(qcfg, lambda c: c.get("permissions", {}).get("mode") == "accept_edits")
check("Right on Permission mode saves accept_edits and keeps the rules", c.get("permissions", {}).get("mode") == "accept_edits" and c["permissions"].get("allow") == ["Bash(ls *)"] and c.get("keep") == 1, repr(c))
t.send("\x1b")
t.pump(0.8)
check("the session's mode follows at once (footer)", "accept edits" in "\n".join(screen_of(t).rows[-2:]), repr(screen_of(t).rows[-3:]))
t.send("/permissions\r")
check("/permissions lists the saved rule with its source", t.wait_for("Bash(ls *)", 5) and t.wait_for("config.json", 5), tail(t))
for _ in range(4):  # from the current mode (accept edits): plan, smart, bypass, the rule
    t.send("\x1b[B")
t.pump(0.3)
t.send("\r")
check("Enter on a saved rule asks first", t.wait_for("Enter again to confirm", 5), tail(t))
c = json.load(open(qcfg))
check("the file still has it after the first Enter", c["permissions"]["allow"] == ["Bash(ls *)"], repr(c))
t.send("\r")
c = wait_cfg(qcfg, lambda c: c.get("permissions", {}).get("allow") == [])
check("the second Enter removes it from config.json", c["permissions"].get("allow") == [] and c["permissions"].get("mode") == "accept_edits", repr(c))
check("the notice says where it was removed", t.wait_for("removed allow rule", 5), tail(t))
t.send("\x1b")
t.send("\x04")
t.finish()


sys.exit(0 if all(RESULTS) else 1)
