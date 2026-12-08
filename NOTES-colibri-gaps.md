# Colibri gaps found while building mora

Tested against `colibri 0.1.0` (`/home/claude/colibri/target/release/colibri`). No GitHub issues were
opened; this is the list to triage. Already-known issues that mora also runs into are marked **known**.

## Status: fixed in Colibri 97d26fd

All issues mora filed are fixed upstream. This file was written against `colibri 0.1.0`; the items
below are kept for the history, each marked with what mora did once the fix landed. Verified against
the binary built from Colibri main at 97d26fd (`colibri test` and `tests/e2e/run.sh` both green).

| Item | Upstream | Fixed in 97d26fd | What mora changed |
|---|---|---|---|
| 1 flush stdout | #213 | `io.flush()` | `cli/render` flushes after every text delta in print mode: tokens appear one by one |
| 2, 17 wait for a child | #214 | `Child.join` suspends only its coroutine; `Child.wait` | `tools/bash` has no 20 ms poll loop: it `join`s, with a timer coroutine and the abort callback calling `kill` (process group, partial output and `[aborted]`/timeout results unchanged). MCP and LSP shutdown wait through `util/proc.wait_exit` (`Child.wait` + `task.select`) instead of `try_wait` + `wait(0.01)` |
| 4 `json.schema[T]` | #212 | `json.schema[T]()`, `@describe` | not adopted, see below |
| 5 stdin and terminal | #210, #209 | `io.read_line` is coroutine-friendly; `term` module | see 21; `term` is not used yet (no TUI), see below |
| 11 display width | #211 | `str.display_width/graphemes/strip_ansi/truncate_width` | not used yet, see below |
| 18 Windows backslash paths | #216 | `path` reads `\` on Windows, `from_native`/`to_native` | `tools/support.model_path` kept on purpose, comment updated, see 18 |
| 21 stdin in tasks and `/dev/stdin` workaround | #219, #210 | `io.read_line` works in tasks and on Windows | `mora acp` reads stdin with plain `io.read_line` on every platform; the sequential (blocking transport) mode of `acp/server` is removed |
| defers that wait (worktree wrap-up) | #218 | cancelled coroutines run their `defer`s to the end | `subagent/task_tool` wraps the worktree up in a `defer` too when its coroutine is cancelled (tested); the grace period of the agent loop stays, because a task that is not cancelled returns its worktree report in the result |

Not adopted, and why:

- **`json.schema[T]` for tool parameter schemas.** Tried on a typical tool: it writes
  `additionalProperties: false`, an optional `T?` as `anyOf [T, null]` (the hand-written schemas say
  plainly "string", and models should omit an argument, not send `null`), and enum variants by their
  Colibri names (`"Set"`, not `"set"`). It also needs a second, typed arguments struct per tool next to
  the tolerant hand parsing in `run` (numbers sent as strings are accepted). The result is not at least as
  good as `support.object_schema` (and would change the tools part of every request), so the schemas stay
  hand-written.
- **`tools/support.model_path` and `util/platform.normalize_for`.** `path` now understands `C:\dir\f` and
  `\\host\share` on Windows, so the backslash conversion is redundant there, but it is harmless, the
  helpers are unit-tested with an explicit `windows` flag, and they also cover `~\x`, the drive-relative
  `E:f` (which `path` treats as relative on purpose) and trailing separators of `%USERPROFILE%`. Windows
  cannot be tested here, so nothing was removed.
- **Polling of flags** (`wait(0.01)` while a reader notices a dead server, the worktree gate, a starting
  LSP server) is not about child processes or stdin and stays.
- **The agent loop's `ABORT_GRACE`**, see the table.

What `term` and display width make possible (not built): an interactive mode in one process: raw mode with
`term.raw()`, a coroutine reading `term.read_event()` (keys, pastes, resizes) while the model streams, a
prompt line editor with cursor movement and history, Ctrl-C as a key that aborts the run, the bottom status
line (`display_width`/`truncate_width` fit tool summaries and `[usage]` lines to `term.size()`, ANSI-aware
through `strip_ansi`), live re-layout on `Event.Resize`, wide-character safe cursor math with `graphemes`,
and `term.is_tty` to pick the TUI or plain print mode. #210 means a read of stdin no longer stops the stream.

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

## 9. Assigning to a list element inside `for ... in xs.iter().enumerate()` panics

- **What:** `xs[i] = v` while iterating the same list panics with `list modified during iteration`,
  even when the loop returns right after the assignment.
- **Repro:**
  ```colibri
  fn bump(xs: List[int]) -> bool {
      for (i, x) in xs.iter().enumerate() {
          if x == 2 {
              xs[i] = 20      // panic: list modified during iteration
              return true
          }
      }
      return false
  }
  ```
- **Workaround:** find the index first (`xs.find_index(...)`), assign after the loop (`agent/todo.colibri`).
  Replacing an element is not a structural change, so allowing it (or at least when the loop is left
  immediately) would be friendlier.

## 10. Two imported modules with the same last segment clash

- **What:** `import agent.todo` and `import tools.todo` in one file give "the name `todo` is ambiguous".
  The `as` rename in the message works (`import tools.todo as todotool`) but a package that mirrors
  names across directories (`agent/todo`, `tools/todo`) hits it in every file that needs both.
- **Workaround:** `import ... as` in the test file. Papercut; maybe document `import a.b as c` in the tour.

## 11. Package directories cannot import each other in a circle, which also binds `*_test` files

- **What:** `session` imports `agent` (for `store.SessionStore`), so a test in `agent/` that wants the real
  `session.jsonl` store gives "import cycle between packages `agent` -> `session` -> `agent`".
- **Workaround:** put such a test in the upper package (`session/jsonl_test.colibri` exercises the
  compaction round trip through the JSONL store). Understandable, but surprising for tests.

## 12. `Set[T]` has no `to_list()`; `Iter` has `to_list()` but not `collect()`

- **What:** getting the sorted members of a `Set[str]` needs `set.iter().to_list()`; the obvious
  `set.to_list()` and `iter.collect()` do not exist. Likewise `List` has no `+`/concat (`extend` exists,
  which I found only after writing loops).
- **Workaround:** `iter().to_list()`, `extend`. Docs papercut.

## 13. String literals: a lone `{` in a normal string is an interpolation error

- Same family as item 3; hit again writing HTML/CSS/Rust-like text in tests (`"fn main() {{"`).
  `r#"..."#` avoids it but cannot hold `\n` escapes, so a test string with both braces and newlines needs
  `{{`/`}}` or string concatenation.

## 14. No way to wait for "any of these coroutines" or for the first of several to finish

- **What:** to run tool calls concurrently and abort them all, mora keeps a list of `Coroutine`s, cancels
  each from an `Abort` callback and `join_result()`s them in order. That works, but a `CoGroup` cannot return
  the results of its members (only `join_all()` with nothing back) so a `CoGroup` was no use for "run these N and
  give me their results in order".
- **Workaround:** `let cos = calls.map(fn(c) => go run(c))` then `join_result()` each.

## 15. A literal `{` in a normal string literal needs escaping (papercut)

- **What:** `"fn main() {"` and even `parse("{}")` fail with "unterminated/empty interpolation". Test
  fixtures that contain braces (code, JSON) trip over it, as in #3.
- **Workaround:** `"\{"` for a single brace, `r#"..."#` for JSON. Not a bug; the error message already
  suggests `{{`, but `\{` is what works here (the `{{` hint from the compiler was not tried in a
  multi-quote context). Mentioned only because it cost a round trip in two files.

## 16. `Bytes`/hash of a `str` needs `.to_bytes()` and hex slicing by byte index

- Nothing missing, but `hash.sha256_hex(line.to_bytes())[0..3]` is the whole API for a short content
  hash; a `str.hash`-style helper is not needed. Listed so the next reader does not look for one.

## 17. Small API papercuts met while writing the MCP client and subagents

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

## 18. `path.is_absolute` on Windows ignores backslash paths (bug, upstream #216)

On Windows, Colibri's `path` module only recognizes `C:/...` and `//host/share` as absolute, so
`path.is_absolute("E:\\dir\\x")` is false and `path.join(cwd, ...)` glues the drive path onto the
working directory. Models send backslash paths on Windows all the time. Filed upstream as
jalatodeguerra/Colibri#216. Workaround: `tools/support.colibri` `model_path(p, windows)` converts
`\` to `/` (and `E:f` to `E:/f`) before `resolve` checks or joins; it is a pure function with an
explicit `windows` flag so it is unit-tested on any platform. Once `is_absolute`/`normalize` accept
backslashes natively the helper can go.

## 19. Found while writing the LSP client (`lsp/`)

Papercuts, each with a workaround; nothing blocked.

- **`wait_for(signal)` only works in a coroutine started with `go`**, not in `main` or a test body, so a
  `Signal` cannot be the "diagnostics arrived" notification of a library that may be called from either.
  `Connection.check_document` polls a publication counter with `wait(0.01)` instead.
- **No `Child.wait()` again** (see 2 and 17): `Connection.close` polls `try_wait` for the server's exit.
- **Closures cannot call themselves** (no way to name the closure inside its own body, and passing it to itself
  fails the type check), so the recursive symbol outline is a top-level function plus a small class holding the
  state it would have captured.
- **`Iter` has no `rev()`, and `fn(_) => ..` is not a valid closure parameter** (use a name). Undoing already
  written files in reverse order is an index loop.
- **No `which`/PATH lookup in `os` or `process`**: `lsp/servers.colibri` splits `PATH` itself (`;` on Windows,
  with `.exe/.cmd/.bat/.com` candidates) and checks `fs.is_file`. A `process.find("name")` would remove ~40 lines
  and the Windows guesswork.
- **No `Bytes` concatenation operator**: `lsp/frame.colibri` joins chunks with a `BytesBuilder`. The framing
  `Decoder` reads with `Stream.read(n)` and parses itself rather than `read_until` + `read_exact`, because that
  makes it testable without a process.
- `url.encode_path` leaves characters such as `:`, `@` and `+` alone, which is right for URL paths but not what
  some language servers expect in a `file://` URI, so `lsp/uri.colibri` has its own percent-encoder (keeps only
  `A-Za-z0-9-._~/`).

## 20. Stream rules, advisor and memory: small things met

- **No per-call cancellation under a run-wide abort.** To cut one model call short (a stream rule matched)
  without ending the run, `agent/loop.colibri` makes a child `Abort` per call and links it to the run's
  with `on_abort`; the same hand-rolled plumbing as gap 7.
- **The frontmatter reader had no lists.** `resources/frontmatter.colibri` now also exposes `key:` + `- item`
  lines and inline `["a", "b"]` as `Parsed.lists` (needed for `match:` regex lists). A std YAML subset parser
  would remove the hand-written one.
- **Mid-stream abort and a server that is still writing**: `Body.close()` is enough for the client; a Python
  mock only learns about it on a later write (`BrokenPipeError`), so the e2e test polls the mock's log.
- **Regex has no look-around, no back-references** (documented, linear time). Rules written by users may
  expect them; mora reports a bad pattern as a skipped rule with a warning.

## 21. Reading stdin concurrently (ACP server)

- **`io.read_line` in a thread task sees an empty stdin.** `task.run(fn() => io.read_line())` gives
  `none` at once even when the process has input waiting (workers get an empty input, not the
  process's stdin), so the documented workaround for #210 (read stdin in a task, feed a `Channel`) does
  not work. Repro: `echo a | colibri run .` with that one-liner.
- **Workaround that does work on Unix:** `fs.open("/dev/stdin")` and `File.read_line()`, which suspends
  only the calling coroutine (verified: other coroutines tick while it waits). `mora acp` uses it.
- **Windows has no `/dev/stdin`**, so there the fallback is the blocking `io.read_line`: the ACP server
  then handles requests one at a time and reads the client's answers inline while it waits for them
  (`session/cancel` is only seen at those points). A real fix is `io.read_line` that suspends only its
  coroutine (#210) or a stdin `File` (`fs.stdin()`).
- **A `Channel` cannot carry a `json.Value`** ("cannot be sent to another thread"), even between
  coroutines of one thread. The reply channel of the server's requests to the client therefore carries
  the JSON as text and parses it again.
- **`wait_for` is a builtin** (a `Signal` wait); defining a function of that name is an error, which is
  a surprise next to the otherwise free namespace. Renamed in the tests.
