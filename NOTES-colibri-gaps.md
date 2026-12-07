# Colibri gaps found while building mora

Tested against `colibri 0.1.0` (`/home/claude/colibri/target/release/colibri`). No GitHub issues were
opened; this is the list to triage. Already-known issues that mora also runs into are marked **known**.

## 1. No way to flush stdout (partial lines are held back)

- **What:** `io.write` / `print` output only reaches a pipe or terminal when a newline is written
  (or at exit). There is no `io.flush()`. mora streams model tokens, so output appears line by line,
  not token by token.
- **Repro:**
  ```colibri
  import io
  fn main() {
      io.write("partial ")   // never shows while we wait
      wait(5.0)
  }
  ```
  `python3 -c` with `subprocess.Popen(..., stdout=PIPE)` and `select` on the pipe: not readable for 5 s,
  also when stdout is a pty. `io.write("x\n")` is readable at once.
- **Workaround:** none for partial lines; mora writes the deltas as they come and lets line buffering
  do its work. (Stderr is not affected: `io.eprint` is immediate.) A real fix is `io.flush()` or
  flushing a short while after the last write.

## 2. `process.Child` has no coroutine-friendly "wait for exit"

- **What:** `Child.join()` blocks every other coroutine ("Other coroutines do not run meanwhile");
  the doc recommends `try_wait` with `wait(...)` in between.
- **Impact:** the `bash` tool polls `try_wait()` every 20 ms so that the model stream, the Ctrl-C
  watcher and the timeout keep running. Works, but costs a wake-up per 20 ms and adds up to 20 ms
  latency to every command.
- **Workaround:** polling loop in `tools/bash.colibri`. Something like `Child.wait()` (suspends only the
  calling coroutine, like `process.run` does) would remove it. `process.run_with` cannot be used because
  mora needs to kill the process group on abort/timeout and to return partial output.

## 3. Multi-line `"""` strings interpolate, so JSON test fixtures need `r#"..."#`

- **What:** `"""..."""` strings interpolate `{...}`, so JSON inside them fails with "unmatched `}`".
  `r#"..."#` works and also spans lines, but it is easy to miss that it is the right tool.
- **Workaround:** `r#"..."#` for SSE and JSON fixtures; `\{` / `\}` for the occasional short literal.
- Not a bug, a papercut: a one-line mention in the testing or strings docs would help.

## 4. No `json.schema[T]` (**known**, #212)

- Tool schemas are written by hand with a small helper (`tools/support.colibri`: `object_schema`).

## 5. `io.read_line` blocks coroutines (**known**, #210) and no terminal API (**known**, #209)

- mora has no interactive mode in this first version (print mode only). An interactive REPL that
  reads input while a run streams would need both of these fixed (or a thread task that feeds a
  `Channel`).

## 6. `Error` has no public constructor on the type

- **What:** `Error.new("msg")` does not exist; the builtin function `error("msg")` is the way, which is
  easy to miss (it is listed in the builtins table, not on the `Error` type).
- **Workaround:** `error("...")`. Documentation papercut only.

## 7. `Child` / `http.Body` abort needs hand-rolled plumbing

- **What:** there is no cancellation token. To abort an in-flight request or process from another
  coroutine, mora has its own `util.abort.Abort` (a flag plus callbacks that call `Body.close()` or
  `Child.kill()`). It works well (Ctrl-C ends a hanging stream in milliseconds, verified in the e2e test),
  but every library that wants to be abortable would reinvent it. A std-level `Abort`/cancel token that
  `request_stream`, `Body.read_line` and `process` accept would help.
  (Cancelling the *coroutine* that waits also works for `process.run`, but then the partial output and the
  half-parsed stream are lost.)

## 8. `colibri test` cannot exercise `os.interrupted()`

- The channel never receives anything under `colibri test`, so the Ctrl-C path is covered by the shell e2e
  test (`tests/e2e/run.sh`, "Ctrl-C aborts a hanging stream") rather than a `test` block. By design per
  the docs; listed here only so it is not mistaken for an untested path.

## 9. Small API papercuts met while writing the MCP client and subagents

None of these blocked anything; each has a one-line workaround.

- **`Result` has no `expect_err`.** To assert that something failed with a given message, write
  `r.err().expect("..").message()`. A test-oriented `expect_err` would read better.
- **`char` has no `is_ascii_alphanumeric`** (only the Unicode-aware `is_alphanumeric`). To restrict a
  tool name to `[A-Za-z0-9_-]`, `mcp/tools.colibri` checks `c.is_alphanumeric() && c.to_str().len() == 1`.
- **`path.dirname` does not exist**; it is `path.parent`. (`fs.create_dir_all` does not exist either:
  `fs.create_dir` already creates missing parents, which is not obvious from the name.)
- **`${` in an ordinary string literal starts an interpolation hole**, so `s.contains("${")` is a
  syntax error. Write `"$\{"` (or `"${{"`). Found while parsing `${VAR}` in `mcp.json`.
- **`go` in a `map` closure works** (`servers.map(fn(s) => go connect(s))` gives a list of handles that
  `join_result()` later), which is how MCP servers are connected in parallel; worth a line in the
  coroutine docs because the handle type has no name one can write in a signature.
- **Waiting on a child with a timeout** (stdio MCP shutdown: close stdin, give the server 0.5 s to
  exit, then kill) again needs a `try_wait` + `wait(0.01)` polling loop, same as gap 2.
- **A coroutine blocked in `Stream.read_line` keeps nothing alive after `close()`/`kill`**, which
  worked as documented; the MCP reader coroutine is cancelled through a `CoGroup` on shutdown.
