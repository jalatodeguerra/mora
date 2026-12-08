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


def start(extra_args, env_extra=None):
    pid, fd = pty.fork()
    if pid == 0:
        env = dict(os.environ, MOCK_KEY="secret-key", TERM="xterm-256color")
        env.update(env_extra or {})
        argv = [colibri, "run", root, "--", "--cwd", proj, "--base-url", base,
                "--api-key-env", "MOCK_KEY", "--edit-mode", "replace", "--no-lsp",
                "--no-memory"] + extra_args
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


# --- scenario 1: prompt, tool group, answer, Ctrl+D ---------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
check("banner shows", t.wait_for("for commands"))
t.wait_for("Message mora", 5)
t.send("Read hello.txt and tell me what it says")
time.sleep(0.2)
t.send("\r")
check("answer streams to the terminal", t.wait_for("The file says: hello from mora"))
t.pump(1.0)
out = plain(t.buf)
check("tool calls are one collapsed group line", "▸ read hello.txt" in out or "▸ 1 tool" in out, out[-600:])
check("user message echoed with the prompt mark", "> Read hello.txt" in out)
check("no expanded tool rows by default", "● read" not in out)
t.send("\x0f")  # Ctrl+O prints the last group expanded
check("Ctrl+O expands the last group", t.wait_for("▾"))
t.send("\x04")  # Ctrl+D on an empty editor
code = t.finish()
check("Ctrl+D exits with code 0", code == 0, str(code))
tail = t.buf[-200:]
check("cursor is shown again on exit", b"\x1b[?25h" in t.buf[-400:], repr(tail))
check("terminal modes restored (paste mode off)", b"\x1b[?2004l" in t.buf)

# --- scenario 2: slash command, Esc/Ctrl+C handling ----------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("for commands")
t.send("/hotkeys\r")
check("/hotkeys prints the key list", t.wait_for("Alt+Up"))
t.send("/quit\r")
code = t.finish()
check("/quit exits with code 0", code == 0, str(code))

# --- scenario 3: Ctrl+C twice exits ---------------------------------------------------------
pid, fd = start(["--model", "mock/default", "--no-session"])
t = Term(pid, fd)
t.wait_for("for commands")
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
t.wait_for("for commands")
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
t.wait_for("for commands")
t.send("/model mock/hang\r")
check("/model switches", t.wait_for("model: mock/hang"))
t.send("/new\r")
check("/new starts a session", t.wait_for("new session"))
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
t.wait_for("for commands")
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
t.wait_for("for commands")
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
t.wait_for("for commands")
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
t.wait_for("for commands")
t.send("@hel")
check("@ menu lists project files once loaded", t.wait_for("hello.txt", 10))
t.send("\x1b")
time.sleep(0.3)
t.send("\x15\x04")
t.finish()

sys.exit(0 if all(RESULTS) else 1)
