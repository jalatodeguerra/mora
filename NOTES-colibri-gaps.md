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

## 9. A literal `{` in a normal string literal needs escaping (papercut)

- **What:** `"fn main() {"` and even `parse("{}")` fail with "unterminated/empty interpolation". Test
  fixtures that contain braces (code, JSON) trip over it, as in #3.
- **Workaround:** `"\{"` for a single brace, `r#"..."#` for JSON. Not a bug; the error message already
  suggests `{{`, but `\{` is what works here (the `{{` hint from the compiler was not tried in a
  multi-quote context). Mentioned only because it cost a round trip in two files.

## 10. `Bytes`/hash of a `str` needs `.to_bytes()` and hex slicing by byte index

- Nothing missing, but `hash.sha256_hex(line.to_bytes())[0..3]` is the whole API for a short content
  hash; a `str.hash`-style helper is not needed. Listed so the next reader does not look for one.
