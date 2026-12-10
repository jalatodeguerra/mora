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


def start(extra_args, env_extra=None, memory=False):
    pid, fd = pty.fork()
    if pid == 0:
        env = dict(os.environ, MOCK_KEY="secret-key", TERM="xterm-256color")
        env.update(env_extra or {})
        argv = [colibri, "run", root, "--", "--cwd", proj, "--base-url", base,
                "--api-key-env", "MOCK_KEY", "--edit-mode", "replace", "--no-lsp",
                ] + ([] if memory else ["--no-memory"]) + extra_args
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
                    if fin == "H":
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


import json, tempfile
shome = tempfile.mkdtemp(prefix="mora-set-")
def wait_plain(t, needle, timeout=40):
    end = time.time() + timeout
    while time.time() < end:
        if needle in plain(t.buf):
            return True
        if not t.pump(0.1):
            break
    return needle in plain(t.buf)
def tail(t, n=2500):
    return plain(t.buf[-n:])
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


sys.exit(0 if all(RESULTS) else 1)
