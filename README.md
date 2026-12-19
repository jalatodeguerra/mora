# mora

A minimal coding-agent harness in pure Colibri, inspired by
[Pi](https://github.com/badlogic/pi-mono). It streams a model's answer, runs the tools the model
asks for (read, write, edit, bash, bash_output, bash_kill, grep, find, ls, todo, web_fetch, web_search, github, plus MCP tools and subagents), feeds the results back, and repeats until the
model is done.

**Status: early (0.1.0).** Print mode (one prompt in, the assistant's text on stdout) and an
interactive terminal UI (below). Tested against a local mock provider and with scripted fake providers; it has
**not** been run against the real OpenCode Go or Command Code APIs (no keys were available while
building it).

Everything is Colibri: HTTP streaming (`http.Client.request_stream` + `Body.read_line` for SSE),
subprocesses (`process.spawn_with` with process groups), coroutines for the concurrent parts. No
Rust shim.

## Usage

```console
$ export OPENCODE_API_KEY=...
$ colibri run . -- -p "Summarise what src/ does"                # default model
$ colibri run . -- -p "Fix the failing test" --model opencode-go/deepseek-v4.1-flash
$ colibri run . -- -p "..." --model command-code/deepseek-v4.1-flash,opencode-go/glm-5.4   # fallbacks after the first
$ colibri run . -- -p "And now add docs" --continue              # resume the latest session of this directory
$ colibri run . -- -p "..." --json                               # events as JSON lines
$ colibri run . -- models opencode-go                            # list a provider's models (--all adds embedding models, -v names)
$ colibri run . -- models command-code                          # ids differ per provider: check before using one
$ colibri run . -- -p "..." --model ollama/qwen2.5-coder:14b      # a local server (see Local models)
$ colibri run . -- login openrouter                              # sign in with the browser (see Login); `logout PROVIDER` removes a key
$ colibri run . -- usage --since 7d                             # tokens and estimated cost by model and by day (--json for JSON)
$ colibri build . -o mora && ./mora -p "..."                      # one executable
```

| Option | Meaning |
| --- | --- |
| `-p, --prompt TEXT` | the prompt (or give it as positional words) |
| `-m, --model P/M[,P/M...]` | model, then fallbacks. Default: `$MORA_MODEL`, `config.json`, then `opencode-go/deepseek-v4.1-flash` |
| `-c, --continue` | resume the newest session for the working directory |
| `--fork` | with `--continue`: copy the latest session into a new session file and continue there |
| `--no-session` | do not write a session file |
| `--sandbox`, `--no-sandbox` | run `bash` commands in an OS sandbox / without one (overrides `config.json`; see [Sandbox](#sandbox)) |
| `--json` | print agent events as JSONL on stdout |
| `-v, --verbose` | show thinking, token usage and the session path on stderr |
| `--cwd DIR` | working directory for tools (default: current) |
| `--image FILE` | attach an image (PNG, JPEG, GIF, WebP; max 3.75 MB) to the prompt; repeatable (see Images) |
| `--edit-mode hashline\|replace` | file editing style (default `hashline`, see below; also `$MORA_EDIT_MODE`, `edit_mode` in `config.json`) |
| `--tools lean\|full` | tool preset (default `lean`; `tools.preset` in `config.json`, `/settings` > Tool preset): `lean` drops `grep`, `find` and `ls`, `full` keeps every built-in tool (see [Lean tool preset](#lean-tool-preset)) |
| `--no-skills` | do not discover or list skills |
| `--list-resources` | list discovered context files, skills and prompt templates, then exit (same as `mora config`) |
| `--max-steps N` | model calls per run (default 200; `limits.turns`, `/settings` > Max steps); a hard stop the model is not told about |
| `--max-turns N` | like `--max-steps`, and the model is told the limit and how much is used (`limits.turns`) |
| `--thinking LEVEL` | thinking effort of the main model: `default` (send nothing), `off`, `low`, `medium`, `high` (`thinking.model`; see [Thinking effort](#thinking-effort)) |
| `--time-limit DUR` | wall-clock limit of a run: seconds or `90s`, `15m`, `1h`, `1h30m`; the model is told, the run stops at it (`limits.time`) |
| `--context-window N` | the model's context window in tokens (default: `config.json`, then 128000) |
| `--reserve-tokens N` | compact when the context exceeds window minus N (default 16384) |
| `--keep-recent-tokens N` | recent tokens kept verbatim when compacting (default 20000) |
| `--no-compact` | never compact |
| `--no-mcp` | do not connect to MCP servers |
| `--since SPAN` | with `usage`: only turns of the last span (`7d`, `12h`, `30m`, `2w`) |
| `--trust-project` | trust the project (its MCP servers load; remembered, like `mora trust`) |
| `--no-lsp` | no language servers: no `lsp` tool, no diagnostics after edits |
| `--no-python` | do not offer the `python` tool (see [Python kernel](#python-kernel-python-tool)) |
| `--no-rules` | do not load stream rules (`.mora/rules`) |
| `--no-hooks` | do not run lifecycle hooks (see Lifecycle hooks) |
| `--permission-mode MODE` | `default`, `accept_edits`, `plan`, `bypass` or `smart` (see [Permissions](#permissions); also `permissions.mode` in `config.json`) |
| `--allow RULE`, `--deny RULE` | add a permission rule, e.g. `--allow 'Bash(npm test *)'`; repeatable |
| `--no-memory` | no memory tools, no Memories hint, no saved notes, no reflection (see [Learning loop](#learning-loop)) |
| `--advisor P/M`, `--advisor-every final\|turn\|tool_batch` | second model that reviews turns and injects guidance (also `advisor` in `config.json`) |
| `--approval-model P/M` | model that reviews risky actions in `smart` permission mode (also `approval.model` in `config.json`; default: the `smol` role, else the main model; never the advisor) |
| `--vision-model P/M` | model that describes images for models that cannot see them (also `vision.model` in `config.json`; see Images) |
| `--orchestrator`, `--planner P/M[,..]`, `--executor P/M[,..]`, `--no-orchestrator` | planner/executor mode: a strong model plans and reviews, a cheap one edits (also `orchestrator` in `config.json`; `--planner`/`--executor` imply `--orchestrator`; a missing one is `--model`) |
| `--output-schema FILE` | print mode: the final answer must be one JSON value matching this JSON Schema file (see [Structured results](#structured-results)) |
| `--review-model P/M[,..]` | model of `mora review` and `/review` (see [Review](#review); also `review.model` in `config.json`) |
| `--subagent-depth N` | levels of subagents the `task` tool allows (default 1; 0 removes the tool) |
| `--base-url URL --wire openai\|anthropic --api-key-env VAR` | define the `--model` provider as any compatible endpoint (local servers, mocks) |

**Print mode does not ask.** A call that needs approval (an edit, a command that no rule allows) is
refused: the model is told, and stderr names the rule to add or the mode to pass. Run with `--allow`
rules, `--permission-mode accept_edits` or `--permission-mode bypass` for tools to work unattended
(see [Permissions](#permissions)). The process still exits 0 when a call was refused for that reason (as
Claude Code does); read stderr or use a mode that allows the work.

Tool activity goes to stderr (`[read] src/main.colibri`, `  ok: ...`), assistant text to stdout. Exit
code: 0 normal, 1 error, 2 usage, 130 aborted (Ctrl-C aborts the stream and kills a running command
instead of killing mora).

The system prompt is a short role + tool list + guidelines, followed by the skills list and the project
context files (below). It contains no clock, so provider prompt caches stay valid.

### Hashline edits (default)

In `hashline` mode `read` shows every line with a content-hash anchor and the model edits by pointing at
anchors instead of retyping old text (an idea from [oh-my-pi](https://github.com/can1357/oh-my-pi)):

```text
12:a3f|    let x = compute(y)
```

The anchor is `LINE:HASH`, HASH being the first 3 hex digits of the line's SHA-256 (line ending
excluded). The `hashline_edit` tool takes `path` and `edits`:

```json
{"path": "src/a.txt", "edits": [
  {"op": "replace", "start": "12:a3f", "end": "14:9c1", "text": "new\nlines"},
  {"op": "delete", "start": "20:0be"},
  {"op": "insert_after", "anchor": "end", "text": "appended"}
]}
```

Ops: `replace` (range `start..end`, `end` optional), `delete`, `insert_after`, `insert_before`; inserts
also accept `start` / `end` as anchor for the file's ends. Every anchor is verified against the file as
it is now; one stale anchor rejects the whole patch and the error shows the current lines around it with
fresh anchors. All edits of a call refer to the file as last read, are checked for overlap and applied
atomically, bottom-up. CRLF files stay CRLF, a missing or present final newline is preserved. After a
successful edit the result shows the changed region with its new anchors. `--edit-mode replace` gives the
classic `edit` tool (exact `old_string` -> `new_string`) and plain numbered `read` output.

### Language servers (LSP)

mora talks to language servers the way an editor does (`lsp/`: JSON-RPC with `Content-Length` framing over
a piped child process). Servers start lazily on first use, one per language and project root (the nearest
directory with a marker file such as `Cargo.toml`, `go.mod`, `package.json`, `pyproject.toml`,
`compile_commands.json`, `colibri.toml`, searched up to the working directory; else the working directory),
and stop when the run ends. Only servers found on `PATH` are used (`.exe`/`.cmd` too on Windows); if none
is installed nothing changes and the `lsp` tool is not offered.

| Extensions | Server |
| --- | --- |
| `.rs` | `rust-analyzer` |
| `.go` | `gopls` |
| `.ts .tsx .js .jsx .mjs .cjs` | `typescript-language-server --stdio` |
| `.py` | `pyright-langserver --stdio`, else `pylsp` |
| `.c .h .cc .cpp .cxx .hpp .hh` | `clangd` |
| `.colibri` | `colibri lsp` |

Two things come out of it:

- **Diagnostics after edits.** When `write`, `edit` or `hashline_edit` succeed on a file that has a server,
  mora syncs the new text (`didOpen` / full-text `didChange`), waits up to 1.5 s for the server to publish
  diagnostics (3x that when the server was just started) and appends up to 20 errors and warnings to the
  tool result, so the model sees what it broke straight away:

  ```text
  LSP diagnostics after edit (pyright): 1 error, 0 warnings
    src/a.py:2:10 error: Type "Literal['s']" is not assignable to declared type "int" [Pyright reportAssignmentType]
  ```

  It is an `after_tool` hook that wraps whatever hooks are installed (they run first and keep working).
- **The `lsp` tool**, with `op`: `diagnostics(path)`, `definition|references|hover(path, line, col)`,
  `symbols(path)` (outline) and `rename(path, line, col, new_name)`. Lines and columns are 1-based for the
  model (columns count characters); mora converts to the server's 0-based UTF-16 columns and back, so lines
  with accents or emoji are right. `rename` applies the server's `WorkspaceEdit` (both `documentChanges` and
  `changes`, plus create/rename/delete operations) to the files all-or-nothing and lists the changed files.

Configuration in `$MORA_HOME/config.json`; a configured server replaces a built-in one of the same name and
wins for its extensions:

```json
{"lsp": {
  "enabled": true,
  "diagnostics_timeout": 1.5,
  "diagnostics_settle": 0.25,
  "max_diagnostics": 20,
  "startup_timeout": 10,
  "request_timeout": 15,
  "servers": {
    "my-ruff": {"command": "ruff", "args": ["server"], "extensions": [".py"],
                "root_markers": ["pyproject.toml"], "env": {}, "language_id": "python"}
  }
}}
```

`"enabled": false` or `--no-lsp` turns it all off. A server that fails to start is remembered and skipped
quietly for the rest of the run. Tests use a small fake server (`tests/fixtures/lsp_server.py`); real
pyright and `colibri lsp` were also tried by hand, rust-analyzer and the others only through their config.

### Skills

Agent Skills: a directory with a `SKILL.md` whose frontmatter has `name` and `description`. mora looks in
`<cwd>/.mora/skills/*/`, `<cwd>/.claude/skills`, `.agents/skills`, `.opencode/skills|skill`, then
`$MORA_HOME/skills` and the same compat dirs in `$HOME`; the first skill of a name wins. Only name,
description and path go into the system prompt; the model reads the file with `read` when the task
matches. `--no-skills` turns this off. The frontmatter parser is minimal (`key: value`, quoted values,
`>`/`|` folded values; no nested YAML).

### Context files and prompt templates

Context files, in this order: `$MORA_HOME/AGENTS.md`, `~/.claude/CLAUDE.md`, then from the outermost
ancestor down to the working directory (the walk up stops at the git root or `/`) one file per directory:
`AGENTS.md`, else `CLAUDE.md`. Duplicates (same path or same text) are included once.

Prompt templates are markdown files in `$MORA_HOME/prompts` and `.claude/commands`, `.opencode/command(s)` in
`$HOME`, then (only when the project is [trusted](#project-trust)) in `<cwd>/.mora/prompts`, `.claude/commands`,
`.opencode/command(s)` (user first, first name wins, so a project cannot shadow a template of yours; no
subdirectories). This holds in the TUI, print mode and ACP.
`mora -p "/review src/a.rs"` expands the template `review.md` (`$ARGUMENTS`/`$@` all arguments, `$1`..`$9`
words, quotes group; a template without placeholders gets the arguments appended) and sends the result;
an unknown `/name` is sent unchanged. `mora config` lists everything that was discovered.

### Config

`$MORA_HOME` (default `~/.mora`) holds sessions and an optional `config.json`:

```json
{
  "default_model": "local/qwen3-coder",
  "providers": [
    {"id": "local", "wire": "openai", "base_url": "http://localhost:11434/v1", "api_key_env": ""},
    {"id": "my-claude", "wire": "anthropic", "base_url": "https://example.com/anthropic", "api_key_env": "MY_KEY",
     "headers": {"X-Team": "me"}}
  ]
}
```

Other sections: `web_search` (see [web_search tool](#web_search-tool)), `web_fetch` (`allow_private`, `sites`, see [web_fetch tool](#web_fetch-tool)),
`sandbox` (see [Sandbox](#sandbox)), `python` (see [Python kernel](#python-kernel-python-tool)), `env` (see [Secrets in child processes](#secrets-in-child-processes-and-redaction)), `notify`
and `pricing` (see [Notify and usage](#notify-and-usage)), `lsp`, `models` (see [Model roles](#model-roles)), `advisor`, `review` (`{"model": "p/m"}`, see [Review](#review)), `vision`,
`orchestrator`, `compaction`, `thinking` (see [Thinking effort](#thinking-effort)), `permissions` (see [Permissions](#permissions)). `tui` (`show_thinking`, `diff_preview`, `group_tools`: see [Interactive mode](#interactive-mode)).

`/provider` in the interactive UI edits this file for you: pick a provider and a model (saved as
`default_model`), or add a custom provider with a short form (id, wire, base URL, the *name* of the
key variable, optional model; mora never asks for or stores the key). `/provider remove <id>` deletes a
provider of `config.json`. Other keys of the file are kept as they are; the file is rewritten atomically
with 2-space indentation, and an invalid file is never overwritten.

`/settings` is an interactive modal over the same file (it switches to the terminal's alternate screen, so it takes no rows from the transcript and the screen is exactly as before when it closes; items committed while it is open, such as the output of a running agent, are written after it closes, and a notice or error raised by a row shows above the modal's status line; a question of the model, such as a permission prompt, always takes the screen back and the modal returns after the answer), grouped under Model, Agent, Compaction, Advisor, Approval, Permissions, Sandbox, Tools, Web, Review, Memory, Orchestrator, Vision,
Roles, Thinking (one choice row per role, see [Thinking effort](#thinking-effort)), Interface and Info. The Agent group has Max steps (`limits.turns`, default 200, 1 to 10000; steps of 10, Shift+arrow 100) and Time limit (`limits.time`, a text row: `90s`, `15m`, `1h30m`; empty means no limit). Permissions has Permission mode (`permissions.mode`: default, accept_edits, plan, smart, bypass; a project's trusted `.mora/settings.json` that names a mode wins over it; switching it to bypass asks first, and the same key again confirms); Sandbox the `sandbox` toggles (enabled, network, required); Tools the tool preset (`tools.preset`, lean or full), the `github` and `report_problem` tools; Web `web_fetch` (private hosts, site APIs) and `web_search` (on/off, provider); Review the model of `/review` (`review.model`, with an `off` row for the advisor/current model fallback); Memory the reflection mode (`memory.reflect`: suggest, auto, off) and the characters of notes injected (`memory.max_chars`, at least 200); and Orchestrator also `review`, `max_reviews`, `check_every` and `escalate_after`. Every row is edited in place with an inline control: toggles `[on]`, choices
`‹ hashline ›`, numbers `‹ 16384 ›` and models `name ▸`. Up/Down select; Left/Right change the value
(toggles flip, choices cycle, numbers step: reserve and keep-recent tokens by 1024, the context window
through 8k, 16k, 32k, 64k, 128k, 200k, 256k, 400k and 1M; Shift/Alt+arrow or PageUp/PageDown step ten
times as far), clamped to what is valid (the window must exceed reserve + keep). Space toggles; Enter
cycles a choice, opens the shared model picker on the Model, Advisor model, Review model and Vision model rows (also Right; Esc comes
back to the same row), opens the `/provider` picker on Providers, and types an exact value into the
row on the number rows and Shell (empty unsets). `r`, Delete or Backspace reset a row to its default
(the key is removed from `config.json`). Each change is saved at once, only that key (nested ones as
nested objects), and the row shows a `saved` mark for a moment; held-down number steps are written
once, 0.4 s after the last one. Unset rows show the default dimmed with `default`; the selected row's
description is shown under the rows. The panel also opens while a run is going, and every change applies at once: the model,
show thinking, compaction and the token numbers; and, from the agent's next model call (also within the run in progress),
edit mode (the `read` and edit tools and the system prompt), routing, shell, the advisor and its schedule, the approval model, the vision model,
the orchestrator with its planner, executor and limits, the roles (subagents, compaction summaries, the default approval model), the time limit, the tool preset and the `github`, `report_problem`, `web_fetch` and `web_search` tools (the tool list and the system prompt are rebuilt), the sandbox (the next bash command runs under it; a sandbox that cannot start warns once), and the review model. The permission mode switches at once, like Shift+Tab. A change of `memory.reflect` applies to the next reflection; `memory.max_chars` to the next conversation (`/new`, `/resume`), because the notes are that conversation's first message. The
tool servers (MCP, LSP) and hooks are not restarted. Two exceptions say so in a notice: turning the orchestrator on or off
while a run is going waits for the next run, and a setting that a command-line flag (`--edit-mode`, `--advisor`,
`--approval-model`, `--vision-model`, `--planner`, `--role`, `--permission-mode`, `--time-limit`, `--tools`, `--review-model`, `--sandbox` / `--no-sandbox`, ...) or `$MORA_SHELL` / `$MORA_EDIT_MODE` overrides is saved and counts at the next
start. Lists and maps (`sandbox.allow_write`, `env`, `python`, `pricing`, `notify`, `lsp`, the approval and advisor prompts, `orchestrator.planner_tools`, `web_fetch`/`web_search` URLs) stay in `config.json`, which you edit directly. The modal scrolls with the selection on short terminals.

Prompt-cache routing: providers such as OpenCode Go key their prompt cache on a session header
(`x-opencode-session`). By default mora sends a stable id for the project, the first 32 hex digits of
the SHA-256 of the working directory, so every run there (and every subagent, worktree children
included) reuses the cached prompt prefix. `"routing": "session"` in `config.json` sends a fresh
id per session instead. `$MORA_SESSION_HEADER` overrides the value for every request of a run.

`"shell": "<program>"` (or `$MORA_SHELL`) picks the shell of the `bash` tool.

Context windows and compaction can also be set in `config.json`: `"context_window": 200000`,
`"context_windows": {"provider/model": 200000}` (per model) and
`"compaction": {"enabled": true, "reserve_tokens": 16384, "keep_recent_tokens": 20000}`. Flags win over
the file.

Sessions are JSONL files at `$MORA_HOME/sessions/<cwd-slug>/<timestamp>_<id>.jsonl` (search them with
`mora sessions search`, see [Learning loop](#learning-loop)): a header line
(`type`, `version`, `id`, `cwd`, `created`; a fork adds `parent_session` and `parent_entry`) and one
line per message with `id` and `parent_id`. Besides messages a file can hold `compaction` entries and
`custom` entries (see below); both carry a `data` object.

### Model roles

Instead of naming a model for every feature, name a few roles once. The `models` section of
`config.json` maps a role to a model id or a fallback chain (a comma separated string or a list):

```json
{"models": {"default": "p/main", "smol": "p/cheap", "slow": ["p/strong", "p/strong-fallback"],
            "vision": "p/eyes", "commit": "p/cheap"}}
```

| role | used for |
| --- | --- |
| `default` | the main model (`/model`, `--model`, `default_model` keep meaning this role; `default_model` wins over `models.default`) |
| `smol` | the cheap model: `task` subagents that name no model, compaction summaries, and the default approval model of `smart` permission mode (the main model when there is no `smol` role) |
| `slow` | the strong model: the orchestrator's planner |
| `vision` | the image describer (see [vision model](#models-that-cannot-see-images-vision-model)) |
| `commit` | the model of `mora commit` and `/commit` (see [Commit](#commit)); falls back to `smol`, then the session's model |

An explicit feature setting wins over the role (`--advisor`/`advisor.model`, `--vision-model`/`vision.model`,
`--planner`/`orchestrator.planner`, `--model`, an agent file's `model:`, the `model` argument of `task`);
without one the role is used; without the role nothing changes. A role never switches a feature on: the
advisor still needs `advisor.model` (which may be a role name: `--advisor slow`). Anywhere a model is
taken, a role name stands for its chain (`"executor": "smol,p/backup"`). Agent files can say
`model: smol` or `model: slow`; on a machine where that role is unset the agent inherits the parent's
model. `--role NAME=provider/model[,fallback]` (repeatable) overrides the file for one run, and `--smol X` /
`--slow X` are shorthands for `--role smol=X` / `--role slow=X`. `/settings` lists the roles under Roles
(`smol`, `slow`, `vision`, `commit`; each applies at once); the Model row is the default role.
The advisor, the judge and the vision model are single models: a chain gives its first entry.

### Session tree, undo and checkpoints

Entries form a tree through `parent_id`. Going back (`/undo`, `/rewind`) does not delete anything: it
appends a `custom` entry with `custom_type: "leaf"` that names the entry the conversation continues
from, so the next messages become a new branch of the same file. Loading (`--continue`, `/resume`)
follows the active branch only: compaction entries, the todo list and fired rules are taken from the
entries on the path to the active leaf, so a compaction on an abandoned branch does not leak into
the current one. Files without leaf entries are one linear branch and load as before.

**File checkpoints** (the model of Claude Code's `/rewind`): before `write`, `edit`, `hashline_edit`
and the files of an `lsp` rename change a file, mora copies its previous content (or notes that it
did not exist) once per user message, in
`<session dir>/<session id>.d/checkpoints/<user entry id>/` (plain file copies, so big and binary
files are fine). **Files changed by `bash` are not tracked**, and neither are changes you make
yourself. Subagent edits belong to the message that started the `task` (unless it runs in an isolated
worktree). Tools still work without a session: the checkpoint call is a no-op outside an agent.

| Operation | Does |
| --- | --- |
| `/undo` | back to before the last message: files changed since are restored from the checkpoints, the conversation returns to the entry before it, and the message text goes back into the editor |
| `/retry` | `/undo`, then sends the same message again |
| `/rewind` | picker of the branch's user messages (newest first), then what to put back: conversation and files, conversation only, or files only |
| `/fork` | copies the active branch into a new session file (header names the parent session and entry) and continues there; the checkpoints come along, so `/undo` works in the fork |

A file whose content is not what mora last wrote there (you edited it meanwhile) is **skipped** and
listed in the message: nothing of yours is overwritten. From code: `agent.turns()` (user messages,
newest first), `agent.rewind(entry_id, rewind.Mode.Both | Conversation | Code)` returning a
`rewind.Report` (`text`, `restored`, `removed`, `conflicts`, `message()`), `agent.undo()`,
`agent.retry()` and `JsonlStore.fork()`. Print mode: `mora -c --fork -p "..."` forks the latest
session before running (the original stays as it was).

## Interactive mode

`mora` with no prompt on a terminal opens the chat UI (`mora -c` resumes the latest session of the
directory in it). With a prompt (`-p`, positional words), or when stdin or stdout is not a
terminal, mora runs in print mode as before; `mora acp` is unchanged.

The UI is **inline**: it stays in the terminal's normal scrollback, so you can scroll, select and
copy as usual. Starting mora scrolls the previous terminal output up (it is not erased) and
begins on a clean screen with the banner at the top. Finished output (your messages, answers, one
line per tool call, notices) is written once below it, and the **composer stays at the bottom**:
the input box and the footer (directory, git branch, model, context %, tokens, cache hit %, todo
progress) are always on the last rows, with menus, queued messages and the running tools and
streaming answer just above them. `/new` and `/resume` reset the screen the same way (the old
content moves up into the scrollback). Every tool call is one line in the
transcript as soon as it finishes, such as `◆ read tui/app.colibri   ✓ 412 lines`; while it runs
only the status line above the input box shows it.

| Key | Action |
| --- | --- |
| Enter | send; while a run is going, queue as steering (delivered after the current tool) |
| Alt+Enter | while running: queue a follow-up (sent when the run ends) |
| Ctrl+J, Shift+Enter | newline (Shift+Enter needs a terminal with Kitty keys) |
| Esc | abort the run (queued messages go back to the editor); close a menu; skip a question of the model (`ask_user`: Up/Down or 1-9, Enter, Space in multiple choice) |
| Ctrl+C | clear the editor; on an empty one press twice to exit; while running: abort |
| Ctrl+D | exit when the editor is empty |
| Up / Down | move in the editor; on the first/last line browse prompt history (`$MORA_HOME/history.jsonl`) |
| Alt+Up | pull queued messages back into the editor |
| Tab | complete `/command` or `@file` |
| Shift+Tab | cycle the permission mode: default, accept edits, plan, smart (shown in the footer; `/permissions` picks any mode, bypass too) |
| Up / Down, PageUp / PageDown, Home / End | in a menu or picker: move the selection (Home / End only in pickers, they keep moving the cursor in the `/` and `@` menus); typing filters (fuzzy), Enter picks, Esc closes |
| Ctrl+P, Alt+P | switch the model: next / previous of the ring (the default role's chain, then the models you used recently in this project; kept in `$MORA_HOME/state/model_mru.json`, five per project, the 50 most recently used projects). A hint line shows the new model. Shift+Ctrl+P is not distinguishable from Ctrl+P on most terminals, so Alt+P goes back (a terminal with Kitty keys also sends Shift+Ctrl+P as "back"). Also during a run: the next model call uses it |
| Ctrl+T | show/hide thinking (committed in full for later turns) |
| Ctrl+O | details of the tool calls: a modal on the alternate screen with the latest group (each call with its target, summary, first result lines and diff; the running group updates live); Left/Right step to earlier groups, Up/Down/PageUp/PageDown scroll, Esc or Ctrl+O closes. A question still takes the screen |
| Ctrl+G, `/editor` | edit the message in `$VISUAL`, else `$EDITOR`, else `vi` (`notepad` on Windows); the text comes back into the input box when the editor exits 0 (refused in panels, questions, while typing an API key and while a run, `!cmd` or /compact is in progress) |
| Ctrl+Z | suspend mora like a shell job (`fg` continues, and the screen is repainted); not available on Windows |
| Ctrl+A/E, Alt+B/F, Ctrl+W, Ctrl+U/K, Alt+Backspace | editing |

Tool groups: a run of consecutive tool calls (several calls of one message, or calls over several turns with
no text, thinking, user or steering message, or notice in between; `[approval]` lines are printed at once and
so appear above the group) is one group. While it runs the live area shows one line
(`◆ 3 tools · read ×2, bash   3/3 done   4s`) above the usual running line; when it ends (text arrives, the
turn ends, the run ends or is aborted) one line is committed: `◆ 5 tools · read ×3, edit, bash   ✗ 1 failed   12s`
(tool count, breakdown by name in order of first use, failures in the error colour, first start to last end),
followed by each failed call on its own line and the diff previews of the successful edits (the first 3, 6 changed
lines each, then `… N more edits`; `tui.diff_preview: false` drops them). A batch of one call is committed as the
single line described above, unchanged. Ctrl+O shows everything. `tui.group_tools: false` in `config.json` (or the
Group tool calls row of `/settings`, applied at once) goes back to one line per call, committed as it finishes.

Edit previews: when `write`, `edit`, `hashline_edit` or `resolve_conflict` finish, the committed line is
followed by a compact diff of what changed (the file's own diff, not the arguments): `╭─ path  +N −M`, the
first 8 changed lines on a numbered gutter in leaf and rose, and `… N more`. `tui.diff_preview: false` in
`config.json` (or the Diff preview row of `/settings`) keeps the line alone. The permission prompt of an
edit shows the same change before it runs (no diff for a file over 2 MB: the prompt says so), computed from the file as it is now (`write`: against the
current file, `edit`: the file after the replacement, `hashline_edit`: the file after the patch); the
first lines are under the question and `e` opens the whole diff (PageUp / PageDown scroll). A file a
`Read` deny rule covers is not read for this, and the safety reviewer of `smart` mode does not get the diff.

Other commands: `/export [path]` writes the conversation (`.md`, `.html`, `.jsonl`; Markdown without an
extension, `mora-session-<id>.md` without a path), `/annotate <note>` pins a note the model sees with
your next message (`/annotate` lists, `/annotate -d N` deletes), `/fresh` starts a new provider session
id, and `/conflicts` lists the files `git` reports as unmerged.

Large pastes (more than 10 lines or 1000 characters) show as `[paste #1 +42 lines]` and are
expanded when sent. Images show as `[image #1 name.png]` (see Images).

Menus and pickers show as many rows as fit above the input box (3 to 20 for pickers) and scroll:
a dim `↑ 12 more  ↓ 40 more` line says how many rows are out of view. The **model picker** (`/model`,
the Model, Advisor model and Vision model rows of `/settings`) lists the models of every provider grouped under
the provider's name; catalogs that are still loading show `loading models…` and fill in as they
arrive, a provider that fails shows a dim error row. Type to filter, or type `provider/model` and
press Enter when nothing matches to use an id by hand. The advisor picker has an `off` row first
(it removes `advisor.model`).

Commands (type `/` for the menu): `/model` (picker; or `/model provider/id`), `/login` and `/logout` (credentials, see [Login](#login)), `/provider` (picker of
providers with wire, base URL and key status, then of its models; the choice is saved as `default_model`
in `config.json`; "+ Add a custom provider…" runs a form, Esc cancels it; `/provider remove ID` for
providers of `config.json`), `/settings` (interactive modal of the settings saved in `config.json`: Up/Down select,
Left/Right change, Enter edits or picks, Space toggles, `r` resets, Esc closes; it opens during a run too, and a change applies at once), `/new`,
`/resume [words]` (sessions of this directory, newest first; with words, those that mention them), `/reflect` (review what mora could remember; see [Learning loop](#learning-loop)), `/undo`, `/retry`, `/rewind`, `/fork` (see
Session tree, undo and checkpoints), `/compact [focus]`, `/review [target] [-- instructions]` (see [Review](#review)), `/commit [--all] [--single] [--dry-run] [instructions]` (see [Commit](#commit)), `/permissions` (switch the mode, and the rules with their source; Enter removes a rule you saved, after a second Enter), `/agents` (the subagents of this session, see below), `/todo`, `/usage` (tokens and estimated cost of this session), `/copy` (last
answer to the clipboard through OSC 52), `/hotkeys`, `/quit` (`/exit`). Prompt templates appear as
`/name` and skills as `/skill:name`. `@path` completes files of the project (`.gitignore`
respected). `!cmd` runs a shell command with the bash tool, shows the output and adds it to the
conversation (it is sent with your next message); `!!cmd` only shows it.

**`/agents`** opens an on-demand panel over the `task` subagents of this session (it works while a run is
going, which is when it is useful; nothing is pinned above the composer, and there is no key binding for
it). Rows: running first, then finished, most recent first, with the state (running, done, failed,
cancelled), agent type, task description, model, elapsed time, model calls (steps), tokens in/out and, for
an isolated child, its worktree path; parallel `task` calls all show, and the rows update live. Up/Down,
PageUp/PageDown, Home/End select; **Enter** opens the read-only transcript of the child (its task, text,
tool calls with their results and your steering lines; kept from its events in a buffer of the last 400
entries, not read from its session file), scrolled with the same keys and following the end until you scroll
up; **`k`** kills only that child after a confirmation (press `k` again, or `y`; any other key cancels), and
its `task` call returns "cancelled by the user" and the parent goes on, but only when the child really ended
aborted (a child that finished before the kill took effect keeps its own result);
**`s`** steers it with a one-line message that reaches the child before its next model call, like steering
the parent (a child that is already past its last steering check answers "too late: tN already finished");
Esc goes back, then closes. A row whose child disappeared without an end event reads `cancelled`. The list
starts empty again after `/new` and `/resume`. A question of the model or the memory review panel hides the
panel while it is open, and the review does not open while the panel is (it waits and opens when the panel
closes).

`NO_COLOR` is respected. On Windows (Windows Terminal or any console with virtual-terminal input)
Shift+Enter is usually not distinguishable from Enter: use **Ctrl+J** for a newline.

## Features

### Images

Models can see images: PNG, JPEG, GIF and WebP, detected by their magic bytes, at most 3.75 MiB per file (5 MB as base64, what Bedrock-backed gateways accept) and 8000 px on a side
(a bigger file, an over-wide image or another format is a clear error; the size is read from the header).
At most 20 images go into one request (the newest; older ones become an `[image omitted: ...]` text),
and a model that rejects images gets placeholders (or descriptions from the vision model) and the
request is retried once instead of the session failing for good. An image is stored base64-encoded in the message
(`images` list with `media_type`, `data`, `name` in the session JSONL), so sessions stay self-contained
and old session files without it still load. Ways in:

- **`read`** on an image file returns the text `[image path, N KB]` plus the image (a file with an image
  extension whose bytes are not an image is read as text). Over ACP the client's text buffers are used
  for text files only; images are always read from disk.
- **MCP** tool results with `image` blocks become images of the tool result.
- **Print mode**: `mora -p "what is wrong here?" --image shot.png --image other.jpg`.
- **Interactive UI**: `@path/to/img.png` (Tab-completing an image path in the `@` menu, or typing it)
  attaches the image; pasting or dropping a file path that is an image (plain, quoted, `\ `-escaped or
  `file://`) attaches it. Attachments show as `[image #1 name.png]` in the editor, are atomic like paste
  markers and are sent with the message (only when mora is idle).
- **ACP**: `image` content blocks in `session/prompt` (advertised as `promptCapabilities.image`);
  resumed sessions replay them as image chunks.

On the wire, Anthropic gets `{"type":"image","source":{"type":"base64",...}}` blocks in user messages
(before the text) and inside `tool_result` content. OpenAI chat completions gets `image_url` parts with a
`data:` URL in user messages; a `tool` message cannot hold images there, so the tool messages of a batch
keep their text and one user message with the images, each group labeled with its tool call, follows the
last of them. Compaction counts an image as 1500 tokens and sends the summarizer a placeholder line instead
of the bytes. When the provider answers that the model does not accept images, mora reports
"this model does not accept images; remove the image or switch to a vision-capable model".

#### Models that cannot see images (vision model)

When the model in use takes no images, mora turns every image of the outgoing messages into text
before each model call (on a copy: the stored history keeps the image, and a later switch to a
vision-capable model sends it again). With a vision model configured, that model describes each image
once (system prompt: describe it for a coding assistant that cannot see, transcribe text, code and
errors exactly, describe the UI layout, at most about 300 words; the user's message is given as
context) and the main model gets `[image: shot.png] <description>`. Without one, the image becomes a
placeholder saying the model cannot see images and pointing at `vision.model`, and a `Warning` event
is shown once per model.

```json
"vision": {"model": "openrouter/google/gemini-2.5-flash", "models": {"opencode-go/glm-5.1": false}}
```

`--vision-model P/M` overrides `vision.model`; the `/settings` panel has a Vision model row (same
picker as the advisor's, with an `off` row). ACP sessions and subagents use the same settings.

Whether a model takes images is decided in this order:

1. `vision.models`: `"provider/model": true|false` in `config.json`.
2. A provider refusal earlier in the run (the image-unsupported error above), when a vision model is
   configured: the model counts as text-only from then on, the images are converted and that call is
   retried once.
3. The provider's `/models` catalog when it lists input modalities (OpenRouter:
   `architecture.input_modalities` contains `image`; also a top-level `input_modalities` or
   `modalities.input`). The catalog is only fetched when a message holds an image.
4. A short list of model families: ids containing `claude`, `gpt-4o`, `gpt-4.1`, `gpt-5`, `gemini`,
   `grok-4`, `kimi-k2.5`, `kimi-k2.6`, `pixtral`, `llava`, `qwen...vl` and `glm-<n>v` take images,
   `deepseek` (without `vl`) does not.
5. Anything else is assumed to take images (the behaviour without this feature).

Descriptions are cached by the SHA-256 of the image data, in memory and as session entries
(`custom_type` `image_description`, `value` `{hash, text}`), so later turns and resumed sessions send
the very same text (prompt caching stays stable) and a session never describes an image twice. A
description that fails becomes a note in the text and a `Warning`, and is not cached. The tokens of
the vision calls are part of `Outcome.usage` and reported as `Outcome.vision` (`--json`
`agent_end.vision_usage`, `-v` done line).

With a vision model configured the **`look_at_image`** tool is available (also to vision-capable main
models): `look_at_image {path, question}` asks the vision model a specific question about an image
file and returns its answer. Its tokens count as subagent tokens (`Outcome.children`).

### Compaction

Long sessions are compacted Pi-style (`agent/compaction.colibri`). The agent tracks the context size
from the last reported token usage (plus a chars/4 estimate of newer messages; chars/4 for everything
before the first call). When `context_tokens > context_window - reserve_tokens` the older messages
are summarized by the model into a structured summary (Goal, Constraints, Progress, Key decisions,
Next steps, Critical context, and a Files touched list built from the read/write/edit calls) and the
last ~`keep_recent_tokens` stay verbatim. The cut never separates a tool call from its results. If
the provider answers with a context-overflow error, mora compacts and retries once.

Compaction is non-destructive: a `compaction` entry (`summary`, `first_kept_entry_id`,
`tokens_before`) is appended to the session, nothing is deleted, and on `--continue` the context is
rebuilt as `[summary message] + messages from first_kept_entry_id on`. A later compaction summarizes
the earlier summary together with the newer messages. Events: `CompactionStart(reason)` and
`Compaction(reason, tokens_before, tokens_after, summary, error)` (`reason` is `threshold`, `overflow`
or `manual`). From code: `agent.compact(instructions)` compacts now; `agent.context_tokens()` reports
the size. The summary request uses the primary model and `--max-tokens` limits; a failed automatic
compaction is reported and not retried during that run.

### Stream rules (TTSR)

Rules are markdown files in `<cwd>/.mora/rules/` and `$MORA_HOME/rules/` (project first, first name
wins; `--no-rules` turns them off). They follow oh-my-pi's "time-traveling stream rules": the rule costs
nothing until the model actually does the thing it forbids.

```markdown
---
name: no-unwrap
description: Avoid unwrap in library code
match:                       # a regex or a list (Rust syntax, no look-around); any match triggers
  - '\.unwrap\(\)'
  - 'panic!\('
scope: text                  # text (default) | thinking | tool_args | all
tools: write, edit           # optional, for tool_args: only calls of these tools (`prefix*` allowed)
---
Do not use unwrap or panic in library code; return a Result instead.
```

While the model streams, its text, thinking and tool-call arguments (per `scope`) are matched against
every rule that has not fired yet. On the first match mora closes the stream at once, throws the partial
assistant message away (it is never recorded, a half-written tool call never runs), appends
`<system-reminder>Rule "no-unwrap": ...</system-reminder>` as a user message and calls the model again.
Each rule fires **at most once per session**: it is stored as a `custom` session entry
(`custom_type: "rule"`), so `--continue` does not fire it again, and the reminder message is carried over
every compaction (it stays right after the summary). At most 3 rule retries happen per model turn
(`max_rule_retries`); after that the turn streams unchecked. Events: `RuleTriggered(name)` (`--json`:
`rule_triggered`; text mode prints `[rule] ...` on stderr). Matching looks at the newest ~256 bytes plus
each delta while streaming and at the whole message once it is complete, so a short reply that arrives in
one piece is still caught; anchors (`^`, `$`) are therefore not meaningful. So that nothing of a
discarded answer is ever shown (terminal, `--json`, ACP client), the stream of a call is held back while a
rule is armed and shown when the call ended without a hit: with rules loaded the text appears per model call
instead of token by token (once every rule has fired, or the retry cap is reached, streaming is live again).
A rule retry is the same turn: one `TurnStart`/`TurnEnd`, and it does not count against `max_steps`. Rules apply to the main agent, not to subagents. `.claude/rules` is not read: in Claude Code it
holds always-on instructions, not triggers.

### Advisor

`--advisor provider/model` (or `"advisor": {"model", "every", "prompt"}` in `config.json`) adds a second
model that reviews the agent's work. By default (`every: "final"`) it checks only the final answer
against the task; `"turn"` reviews after every model turn and `"tool_batch"` after each batch of tool
calls. A single final check is much cheaper than reviewing every turn, which rarely adds accuracy. It is shown the task, the assistant's last message and its tool calls with clipped
results, and answers `OK` or brief guidance. Guidance becomes a user message
`<system-reminder>Advisor: ...</system-reminder>` before the next model call (event `Advice(text)`); with
`final` and `turn`, guidance on a *final* answer makes the agent take another turn (at most 2 per run). The advisor
uses its own system prompt (replaceable with `prompt`), no tools and at most 400 output tokens, runs on the
same backend (so its provider must be known to mora), and never blocks the run: a failure becomes an
`AdvisorError(error)` event and the run goes on. Its tokens are part of `Outcome.usage` and also reported
as `Outcome.advisor` (`--json` `agent_end.advisor_usage`, `-v` done line).

### Thinking effort

mora never asked models to think before; it only showed the reasoning they sent. The `thinking` section of
`config.json` sets a level per role (`/settings` > Thinking edits it live, `--thinking LEVEL` overrides the main model's):

```json
{"thinking": {"model": "high", "planner": "high", "executor": "medium", "advisor": "low",
              "approval": "off", "subagents": "low", "compaction": "off", "vision": "off"}}
```

Levels: `default` (send nothing: the provider's own behavior; what every role has until it is set, so nothing
changes for anyone who does not configure it), `off`, `low`, `medium`, `high`. A role that is not set is
`default`; it never inherits the `model` level.

| Role | Which calls |
| --- | --- |
| `model` | the main model's calls (also the agent of `/new` and `/resume`) |
| `planner`, `executor` | the orchestrator's plan phase and execute phase |
| `advisor` | the advisor's reviews |
| `approval` | the smart-mode approval judge, both stages (stage 1 only answers one word: `off` or `low` is recommended, high only costs time there) |
| `subagents` | `task` children |
| `review`, `commit` | the `/review` reviewer and the `/commit` planner |
| `compaction` | compaction summaries |
| `vision` | image descriptions of the vision model |
| `reflect` | the memory reflection after a session |

What is sent (checked against the providers' current documentation, 2026-12):

| Wire / provider | `low` / `medium` / `high` | `off` | `default` |
| --- | --- | --- | --- |
| OpenAI Chat Completions style (OpenAI, OpenCode Go, DeepSeek and other compatible endpoints) | `reasoning_effort: "low"` / `"medium"` / `"high"` | `reasoning_effort: "none"` | nothing |
| OpenRouter | `reasoning: {"effort": ...}` (its unified field) | `reasoning: {"effort": "none"}` | nothing |
| Anthropic Messages, Claude 4.6 and later (4.7+ accept nothing else) | `thinking: {"type": "adaptive"}` and `output_config: {"effort": ...}` | `thinking: {"type": "disabled"}` | nothing |
| Anthropic Messages, older Claude and other models on this wire | `thinking: {"type": "enabled", "budget_tokens": 2048 / 8192 / 24576}`, and `max_tokens` is raised by the budget (it must stay above it) | `thinking: {"type": "disabled"}` | nothing |

A model that does not know the parameter (HTTP 400 naming reasoning, thinking or effort, for example a DeepSeek
model, or a model that rejects `none`) is called again without it: mora prints `<model> does not accept thinking
effort; sent without it` once and sends no effort to that model for the rest of the run. The Anthropic wire keeps the
signed thinking blocks of an answer (`thinking_blocks` in the session file, with their signatures) and sends them back
unmodified, before the tool calls of the same message, while thinking is on and the same model is called, as extended
thinking with tools requires; `redacted_thinking` blocks are not kept. Other wires never see them.

### Limits and budget signals

Models pace their work better when they can see the limits they work under, so mora tells them
instead of cutting them off unannounced. `--time-limit 15m` (or `/settings` > Time limit, or `"limits": {"time": "15m"}` in
`config.json`) sets a wall-clock limit per run and `--max-turns N` (`limits.turns`) a limit on model calls;
both are optional and off by default (the hard stop on model calls is then `--max-steps`, 200 unless
`limits.turns` or `--max-steps` say otherwise; a run that reaches it ends with `stopped: max_steps (200) reached` and, in
the interactive UI, a pointer to `/settings` > Max steps, which changes it at once for the running agent, `/new`,
`/resume` and the subagents; `--max-steps` / `--max-turns` on the command line win over the saved value). With a limit set the model gets a short `<system-reminder>` at the
start of the run (the limit, and that there is no need to rush) and again when 50%, 75% and 90% of it is
used, with the elapsed and remaining time; the 90% notice asks it to finish up and say what remains. The
context window is announced the same way when it first reaches 75% and 90%, with or without limits, but
once per session (not at every prompt) and only for marks below the point where compaction starts
(`context_window - reserve_tokens`), since compaction handles the rest; the marks come back after the
context shrank (compaction, rewind, undo). After a compaction in a run with limits the next notice also
restates what is used and what remains. Time and turn notices are given once per run, as a user message
appended right before the model call and never inserted earlier, so the cached prompt prefix stays
valid. With no limit and a context that is not nearly full the model hears nothing.

The limits are also hard backstops: the run ends with stop `length` and reason `time_limit (15m) reached`
(or `max_steps (N) reached`). The time limit is checked before each model call and right after one
returns (a turn that ends past the deadline does not run its tools), and at the deadline the run is
aborted so that a model stream or a long command in flight is interrupted too. Time spent waiting for a
person (permission questions) does not count. A structured-output retry shares the time limit of the
first attempt. `limits.time` and `_meta.timeLimit` take whole or fractional seconds or a duration string;
`null` means no limit. Print mode exits 0 as for
`--max-steps` and prints `mora: stopped: <reason>` to stderr. A `task` subagent inherits what is left of
the parent's time limit. In ACP, `session/prompt` takes `_meta.timeLimit` (seconds or `"15m"`) and
`_meta.maxTurns` per prompt; a limit stop is reported as `max_turn_requests`. Events are unchanged; the
reminders are ordinary messages of the session.

### Reporting problems (`report_problem`)

In an unattended run nobody can answer a question, so the model gets `report_problem(kind, summary,
details?)` to say that something blocks or silently degrades its work (`missing_file`, `credential`,
`tool_failure`, `environment`, `unclear_task`, `other`) instead of guessing or working around it
quietly. The call returns "Reported. Continue if you can." and the run goes on. Each report becomes a
`Problem` event, is appended as a JSON line `{time, session, kind, summary, details}` to
`.mora/problems.jsonl` of the project (only when the project is [trusted](#project-trust) and neither `.mora` nor the file is a symlink; a
`.mora` created by the tool gets a `.gitignore` that ignores `problems.jsonl`; otherwise to `problems.jsonl` in the session's
folder under `$MORA_HOME/sessions/`, and with `--no-session` only the event), and is listed in the
outcome: secrets are masked before anything is clipped or written. `--json` adds the `problem` event and a `problems` array to
`agent_end` (present when there were any), text mode lists them on stderr at the end, and ACP sends an
`agent_thought_chunk` per report plus `_meta["mora.problems"]` in the `session/prompt` response. The tool
is on in print mode and in ACP, off in the interactive UI; `"tools": {"report_problem": true|false}` in
`config.json` (or the Report problem tool row of `/settings`, applied at once) overrides either. Subagents do not get it.

### Orchestrator mode

One conversation, two models, as in Antigravity's Orchestrator. The **planner** (a strong model) explores
read-only, writes the plan and reviews; the **executor** (a cheaper model) edits, builds and tests. Turn it
on with `--orchestrator` (uses `config.json`), `--planner P/M` and/or `--executor P/M` (either implies it;
the one not given is the `--model` chain), or `"orchestrator": {"enabled": true, "planner": "p/strong",
"executor": "p/cheap,p/fallback", "review": true, "max_reviews": 2, "check_every": 15,
"escalate_after": 2, "planner_tools": [...]}`; `--no-orchestrator` turns it off. `/settings` > Orchestrator edits `enabled`, `review`, `max_reviews`, `check_every`, `escalate_after`, the planner and the executor (`planner_tools` stays in `config.json`). The advisor is ignored in
this mode (mora warns).

Every run starts with the planner (a reminder tells it its role). It explores with `planner_tools`
(default `read`, `grep`, `find`, `ls`, `lsp` without `rename`, `web_fetch`, `todo`, `memory_search`,
`handoff`, `ask_planner`; exact names or `prefix*`); any other call gets the error "planning phase is
read-only: hand off to the executor for this" (`handoff` and `ask_planner` are always allowed to the planner,
even when `planner_tools` leaves them out). It then calls `handoff(plan)` and the executor takes over, or,
for a question that needs no changes, it just answers and the run ends. Control returns to the planner
(a `<system-reminder>Orchestrator: ...</system-reminder>` message says why) when the executor calls
`ask_planner(question)`; after `escalate_after` consecutive executor tool batches with an error result; every
`check_every` executor tool batches (a progress check); when the executor gives its final answer (a review,
at most `max_reviews` per run, then its answer ends the run; `review: false` disables it); and when the user
steers during execution. `0` turns `check_every` / `escalate_after` off. `handoff` and `ask_planner` are in
the tool list in both phases and the system prompt never changes, so each model's prompt cache stays valid;
only the model differs between requests. `max_steps` counts the model calls of both phases. `task` subagents
run on the executor models (an agent type's or a call's `model` still wins) and never orchestrate.

The plan lives in the `handoff` call, so it is kept across compaction: after a compaction one
`<system-reminder>Orchestrator: current plan (from the planner): ...</system-reminder>` message with the
latest plan stays in the context (older copies are dropped), and the summary is asked to preserve the plan
and the progress against it. Compaction uses the smaller context window of the planner's and the
executor's primary models, and the executor chain writes the summary. Calls after a `handoff` /
`ask_planner` in the same tool batch are skipped (error result "skipped: control passed to ..."), and a
hook that turns the switch's result into an error cancels the switch. The error streak counts only real
tool failures, not hook or permission denials and not wrong-phase switch calls. Switching the model at
runtime (the TUI `/model`, ACP) changes the executor; the planner always comes from the configuration or
the flags.

Events: `Phase(phase, reason, model)` (`phase` `plan`/`execute`; `reason` `start`, `handoff`, `ask_planner`,
`errors`, `check`, `review`, `steering`) is printed by print mode as `[planner] model (reason)` /
`[executor] ...` on stderr, appears in `--json` as `{"type":"phase",...}`, and reaches ACP clients as a
thought chunk. Planner tokens are part of `Outcome.usage` and reported as `Outcome.planner` (`--json`
`agent_end.planner_usage`, `-v` done line).

### Memory

Three tools keep notes across sessions: `memory_save {content, tags?, scope?, pinned?}`,
`memory_search {query, limit?}` (ranked by word overlap: exact word 3, tag 2, part of a word 1, whole phrase
+4, pinned +1; newest first among equals; default 5 results, max 20) and `memory_forget {id}`. Notes are
JSONL lines (`id`, `ts`, `scope`, `content`, `tags`, `pinned`, `used`) in `<project>/.mora/memory.jsonl`
(scope `project`, the default) and `$MORA_HOME/memory.jsonl` (scope `global`). The system prompt gets only
a static `# Memories` hint that `memory_search` exists; the notes themselves are a `<system-reminder>`
message built once at session start (so the system prompt and the tool list stay cache-stable). Per scope,
at most `memory.max_chars` characters (default 2000, about 500 tokens per scope, so up to about 1000 tokens
with both scopes, added to every session's first message; raise it if you keep many notes, or lower it; `/settings` > Memory characters, from the next conversation) are
injected: pinned notes first, then the most recently used or updated; the rest is counted ("N older
memories not shown (use memory_search)"). `memory_search` is read-only: it stamps the notes it returns as
used in `$MORA_HOME/memory-used.json` (keyed by project path and note id, written best-effort), not in the
notes file, so what is useful stays in the block. `memory_save` does not pile up near-duplicates: when the
text equals an existing note of the same scope (ignoring case and punctuation), or one contains the other
on word boundaries, is at least 80% as long and neither has a negation word (not, never, no, avoid,
don't, ...) that the other lacks, that note is updated instead (the longer text wins, tags are merged);
so "run npm test" and "do not run npm test" stay two notes. Rewrites of a notes file (update, forget,
dedupe, append) take a lock file next to it (`memory.jsonl.lock`, stale after 10 s), re-read the file inside
the lock and replace it through a temporary file, so two sessions do not lose each other's notes.
`--no-memory` removes the tools, the hint and the notes. Subagents get the
tools and the hint too.

### Learning loop

mora can learn from its own sessions, in the spirit of Hermes Agent (background review that saves
memories and drafts skills, bounded memory, session search) and OMP (retain / recall / reflect).

**Reflection.** After a run, a cheap model (the `smol` role, else the current model) reads a compact
account of the conversation (what you said, the answers, failed tool calls; at most about 20 000
characters, secrets masked by the redactor) together with the existing notes, and proposes as JSON
(`agent/structured`): notes to add (scope `project` or `global`, at most 300 characters, with a reason),
notes to update or forget (by id), and at most one skill draft (name, description, body) when a
multi-step procedure repeated or you corrected the approach. The prompt asks for durable facts only,
nothing derivable from the repository, no secrets; proposed text is redacted again before anything is
written. The call is a user message, so no system prompt changes, and its tokens go into the usage
ledger (`mora usage`, `/usage`). It never runs in subagents, and not for trivial runs (fewer than two
user turns and no tool calls) or when nothing changed since the session's last reflection.

`config.json`: `"memory": {"reflect": "off" | "suggest" | "auto", "reflect_print": "off" | "suggest" | "auto", "max_chars": 2000}`. `/settings` > Memory edits `reflect` (from the next reflection) and `max_chars`; `reflect_print` is edited in the file.

| `memory.reflect` | what happens |
| --- | --- |
| `suggest` (default in the TUI) | a review panel lists the proposals, all selected. Up/Down and Space toggle, Enter applies the selected ones, Esc dismisses. A skill asks where to go: `~/.mora/skills/<name>/SKILL.md`, or (in a trusted project) `.mora/skills/<name>/SKILL.md` |
| `auto` | only a **new note for this project** is applied at once (a notice lists it), and only in a **trusted** project (`mora trust`). Everything else (global notes, updates, forgets, a skill) goes to the review panel, because the conversation can hold text an attacker wrote (a tool result, a web page); in an untrusted project nothing is applied automatically |
| `off` (default in print mode and ACP) | nothing |

The review panel starts memory changes checked and **skills unchecked**. Selecting a skill and pressing
Enter opens a second step that shows the skill's text (a one-key expand with `e`, PageUp/PageDown scroll)
and asks where to save it: `~/.mora/skills/<name>/SKILL.md`, or in a trusted project `.mora/skills/<name>/SKILL.md`.
"Do not save" is the highlighted default, also in an untrusted project; nothing is saved without an
explicit choice. When a skill of the same name already exists in any directory mora loads skills from, the
question names it (the same name would shadow it or be shadowed) and the options say so. Proposals about a
conversation that was replaced by `/new` or `/resume` are dropped, and a reflection that finishes during a
run waits until the run is over.

In the TUI the reflection starts when you have been idle for 45 seconds after a run, on `/exit` (mora
asks before leaving; Esc skips it) and on `/reflect` (also with `memory.reflect` off, and for a short
session). Print mode reflects after the run only when `memory.reflect` is set explicitly, and then only
prints the proposals on stderr (`auto` counts as `suggest` there). Applying in print mode needs the separate
opt-in `memory.reflect_print: "auto"`, with the same limits as above (new project notes in a trusted
project; the rest is listed on stderr as not applied, a skill is kept as a draft under
`~/.mora/skills/_drafts/<name>/SKILL.md`, which mora does not load). `memory.reflect_print` also accepts
`off` and `suggest`. ACP does not reflect. The conversation summary sent to the model keeps your messages
plain and puts the assistant's text and failed tool output in fenced blocks marked as untrusted data, with
`<` that could close a prompt tag neutralized; the prompt tells the model never to save instructions that
come from tool output or files.
An accepted note shows up in new sessions (the notes of the running session do not change).

**Session search.** `session_search {query, all?, limit?}` searches the user messages and assistant
answers (not tool output) of past sessions of this project, or of every project with `all`: every word
must occur (case-insensitive), ranked by how often the words occur and then by recency, returning
session id, date, title and snippets. It is read-only (available in plan mode and to the orchestrator's
planner). `all: true` asks for approval (allow it with `session_search(all:true)`; denied in print mode
like any other ask), since it reads the conversations of every project. ACP sessions do not have the tool
(bots share a working directory). `mora sessions search <words> [--all] [--json]` prints the same (masked
by the redactor like everything the model sees), and in the TUI `/resume
<words>` opens the session picker with only the sessions that mention them (best first).

### Lifecycle hooks

mora runs user commands at points of the agent's life, in the shape of Claude Code's and Codex's
`hooks.json` (`agent/hookcfg`, `hookrun`, `cmdhooks`):

```json
{"hooks": {
  "PreToolUse": [{"matcher": "Bash|Edit",
                  "hooks": [{"type": "command", "command": ".mora/hooks/check.sh", "timeout": 60}]}],
  "Stop": [{"hooks": [{"type": "command", "command": "./run-tests.sh"}]}]
}}
```

Files, lowest priority first (all of them run, in this order, identical commands once):
`$MORA_HOME/hooks.json`, the `hooks` key of `$MORA_HOME/config.json`, then the project's
`.mora/hooks.json` and the `hooks` key of `.claude/settings.json`. `~/.claude/settings.json` is never
read (its hooks expect Claude Code). **Project files load only when the project is trusted** (see
[Project trust](#project-trust)). `--no-hooks` turns everything off.
Hooks work in print mode, the TUI and ACP; subagents run the tool hooks only.

| Event | Fires | Matcher is matched against |
| --- | --- | --- |
| `PreToolUse` | before a tool runs | the tool name |
| `PostToolUse` | after a tool ran | the tool name |
| `UserPromptSubmit` | the user's prompt, before it is recorded | (none) |
| `Stop` | the model gave a final answer | (none) |
| `SessionStart` | before the first run of a session (`startup`, `resume`, `clear` after `/new`; again as `compact` after a compaction) | the source |
| `SessionEnd` | print mode ends, TUI quits or `/new`, an ACP session closes | the reason |
| `PreCompact` | before compaction (`manual` or `auto`) | the trigger |

Only `"type": "command"` handlers exist. The command runs in the shell of the `bash` tool, in the
working directory, with `CLAUDE_PROJECT_DIR` and `MORA_PROJECT_DIR` set, a 60 s default `timeout`
(seconds; the process group is killed at the timeout and on abort), and one JSON object on standard
input: `session_id`, `transcript_path` (when there is a session file), `cwd`, `permission_mode`,
`hook_event_name`, plus `tool_name`, `tool_input`, `tool_use_id` (tool events), `tool_response`
(`content`, `is_error`; PostToolUse), `prompt` (UserPromptSubmit), `stop_hook_active` and
`last_assistant_message` (Stop), `source`, `reason`, `trigger`. `tool_name` is the Claude Code name
(`bash` is `Bash`, `read` `Read`, `write` `Write`, `edit` and `hashline_edit` `Edit`, `grep` `Grep`,
`find` `Glob`, `ls` `LS`, `web_fetch` `WebFetch`, `web_search` `WebSearch`, `github` `Github`, `task` `Task`, `todo`
`TodoWrite`, `mcp__*` unchanged); mora's own name is in `mora_tool_name`, and `tool_input` also gets
`file_path` next to `path`.

Matchers: empty, `*` or missing match everything; letters, digits, `_`, `-` and `|` / `,` are an exact
list (`Bash|Edit`); anything else is an unanchored regex (`mcp__memory__.*`). A tool matches under its
mora name and its Claude Code name.

Results, as in Claude Code: exit `0` is fine (stdout is read as JSON when it is one object; for
`UserPromptSubmit` and `SessionStart` any other stdout becomes context). Exit `2` blocks, with stderr
as the reason: `PreToolUse` refuses the call (the model sees the reason), `UserPromptSubmit` drops the
prompt, `Stop` makes the agent continue with the reason as a `<system-reminder>` message (not a user turn for undo and retry) (at most 3 times per
run), `PreCompact` skips the compaction, and for `PostToolUse` the reason is appended to the tool
result. Other exit codes, timeouts and start failures are non-blocking (shown with `--verbose`).
JSON fields: `hookSpecificOutput.permissionDecision` (`deny` blocks; `ask` goes to the permission
prompt of the front end, also in `bypass` mode, and is refused in print mode where nobody can answer),
`permissionDecisionReason`,
`hookSpecificOutput.updatedInput` (replaces the tool's arguments; a changed `file_path` becomes `path`), `additionalContext` (a
`<system-reminder>` message, or appended to the result for tool events), `decision: "block"` with
`reason`, `continue: false` with `stopReason` (ends the run after the tool, drops the prompt),
`systemMessage`. For code, `hooks.Hooks` has the matching default methods (`on_prompt`, `on_stop`,
`on_session_start`, `on_session_end`, `on_pre_compact`, `bind`) and `ToolDecision.AllowWith(arguments)` /
`ToolDecision.Ask(reason, arguments)` (a later hook, the permission hook, answers it with `before_tool_asked`).

### Background commands and live output (`bash`)

`bash` takes `background: true`: the command starts in its own process group and the call returns
at once with a job id (`j1`, `j2`, ...) and whatever the command printed in its first second. Two more
tools manage the jobs (`tools/jobs`, `tools/bash_jobs`):

- `bash_output {id?, wait?}` returns the output produced since the last read plus the status
  (`[running]`, `[exited N]` or `[killed]`). `wait` (seconds, at most 300) waits until the job exits or
  new output arrives. Without `id` it lists the jobs. Only the last 1 MB of a job's output is kept; a
  reader that fell behind is told how many bytes were dropped.
- `bash_kill {id}` kills the job's whole process group and returns its last unread output. Windows has
  no process groups for Colibri's `Options.group`, so there (for `bash_kill`, timeouts, aborts, session
  close and command hooks) the tree is ended with `taskkill /T /F /PID <pid>` (`util/proc.colibri`).
- Jobs belong to the conversation: `/new` and `/resume` stop the running ones (with a notice; `/fork`
  keeps them), and exited jobs whose output was read are forgotten once more than 20 are listed.

At most 16 jobs run at once. Every job is killed when the session ends: print mode finishes, the TUI
quits, an ACP session is closed (tools have a `close()` hook; `Built.close` and the ACP session close
call it, the `task` tool forwards it to its children's tools). An aborted run (Ctrl-C, `session/cancel`)
stops the running tool call but leaves background jobs alone.

Foreground commands report their output while they run: the agent emits `ToolProgress(call_id, text)`
events (at most about ten per second; a tool reports through `ToolContext.on_progress`). The TUI shows
the last five lines under the running tool, `--json` prints `{"type":"tool_progress","id":...,"text":...}`
and ACP sends a `tool_call_update` with status `in_progress` and the latest chunk. A foreground command
that exits while a program it started still holds its output pipes returns 0.3 s later and that group is
ended.

### Python kernel (`python` tool)

`python {code, timeout_s?, reset?}` runs Python cells in one persistent session, for data work that
would take many tool calls (parse a log, aggregate files, loop over search hits). It is modelled on the
`eval` tool of oh-my-pi and on Hermes Agent's `execute_code`; it is called `python` because it runs one
language and `eval` suggests a shell or JavaScript `eval`; rules spell it `Python`.

- **Session.** The first call starts one `python3 -u -I -X utf8` child in the project directory (the
  small driver of `tools/pydriver.colibri` is passed with `-c`, so there is no file to place inside a
  sandbox); variables, imports and functions persist between calls. `reset: true` restarts it. Like a
  notebook cell, the output is what the cell printed (stdout and stderr, also from programs it ran)
  followed by the `repr` of its last expression; an exception shows its traceback and the call is an
  error. Output keeps the last 30000 bytes. Files the cell saves (plots, CSVs; `MPLBACKEND=Agg` is set)
  stay where it writes them. The working directory is the project, but it is not put on `sys.path` (`-I`); add it with `sys.path.append('.')` to import a module from the project. A request or reply over 64 MB is an error in the cell.
- **Timeout.** 60 s (`python.timeout_s`, or `timeout_s` per call, at most 600). The cell is interrupted
  (`KeyboardInterrupt`; the session and its variables survive). A kernel that does not stop within 3 s
  (a C extension, an ignored signal) is killed, and the result says that all state was lost; the next
  call starts a fresh session. Only time spent waiting for you (permission questions, `ask_user`) does not
  count; a long command run through `mora.bash` does, and a cell is interrupted after 3 times its
  timeout whatever it waited for. A cell may make at most 500 bridged calls (then it is interrupted with
  a message). Ctrl-C / an ACP cancel interrupt the cell the same way. On Windows the interrupt also
  wakes the interpreter's wait on its SIGINT event, so `time.sleep` ends; other blocking calls (lock and
  queue waits) cannot be interrupted, so a timeout there may still end with the kernel killed (state
  lost). Colibri cannot start a child in a process group of its own on Windows, so no console control event
  is used (it could reach mora itself). Captured output has `\r\n` turned into `\n` on Windows.
- **The `mora` module** runs mora's tools from the cell: `mora.read(path, offset=None, limit=None)`
  (the exact text of the file, at most 10 MB; `offset` and `limit` count lines. It asks the same Read
  question as the `read` tool, honours `Read` deny rules, and masks secrets), `mora.grep(pattern, path=".", glob=None, ignore_case=False)`,
  `mora.find(glob, path=".")` (a list), `mora.bash(cmd, timeout=None)` (a `str` with `.ok` and `.code`;
  a failing command does not raise), `mora.write(path, text)`, `mora.edit(path, old, new)` and
  `mora.tool(name, **args)` for any other tool. A refusal raises `mora.ToolError`.
  Every bridged call goes through **the same pipeline as a call of the model**: command hooks
  (`PreToolUse`/`PostToolUse`), the permission engine (rules, mode, protected paths, questions to you,
  print-mode denial, the approval model), LSP diagnostics, secret redaction and the bash sandbox. A bridged
  call is never more privileged than a direct one. Each shows as a `[mora.read path]` progress line on
  the `python` call, appears in the transcript, is announced to ACP clients as its own tool call
  (`python: ...`), and is recorded in the session file (`python_call` entries); a question it raises says
  `from python cell`. `python` itself and the orchestrator's switch tools cannot be called from a cell.
- **Permissions.** Running code is like a command that cannot be read as read-only: `default`,
  `accept_edits` and `smart` ask (the prompt shows the whole code and offers only "yes, once": there
  is no "always" rule, and the `smart` judge is never asked, it goes to you, or is denied in print
  mode), `bypass` allows, `plan` mode always denies. Only a rule you write yourself allows it in the
  other modes: `--allow 'Python(*)'` (`Python` is the same), which is as wide as allowing every bash
  command. `--deny Python` blocks it in every mode. Specifiers must name a key, `Python(code:pattern)`
  (also `timeout_s:` and `reset:`); a plain `Python(foo)` is a config error. **Limits:** code patterns
  in deny rules are easy to evade (`getattr`, string building, `eval`), so a `Python(code:...)` deny
  rule is a speed bump, not a barrier; and code can use `open()` and `subprocess` directly, which no
  `Bash` or `Read` rule sees; only the OS sandbox confines those. Each cell's frames carry a random
  nonce kept in a closure of the driver, so stale or stray frames are dropped; code that runs in the
  same process can still find it, it is not a security boundary.
- **Sandbox and environment.** With the OS sandbox on, the kernel runs inside it with the policy of
  `bash` (project writable, protected paths read-only, network per config); a required sandbox that is
  unavailable refuses the tool. The kernel is one long-lived process, so its placeholders for protected
  names that do not exist yet are held for its whole life (a namespace cannot change between cells); a
  `.env*` file a cell creates is moved aside when the cell ends, as after a `bash` command. Secret-named environment variables are scrubbed as for `bash`
  (`env` section), `PYTHON*` variables are ignored (`-I`), and the same git hardening applies.
- **Availability and lifetime.** Offered when a Python is found on `PATH` (`python3`, then `python`; on
  Windows `python` first; relative `PATH` entries are ignored, nothing is started until the first cell,
  which checks that it is 3.8+), unless `--no-python` or `python.enabled: false`; never to the read-only
  reviewer or the planner phase. Config: `"python": {"enabled": true, "interpreter": "python3",
  "timeout_s": 60}`. Subagents get their own kernel (closed when the subagent ends); a kernel is killed at
  the end of the session, on `/new` and `/resume`, and when an ACP session closes.

### Sandbox

An optional OS sandbox for the commands the `bash` tool runs, foreground and background (off by
default). Turn it on in `$MORA_HOME/config.json` or the Sandbox rows of `/settings` (applied at the next bash command), or per run with `--sandbox` (`--no-sandbox` wins over both):

```json
{"sandbox": {"enabled": true, "network": false, "allow_write": ["~/.cache/pip"], "deny_read": ["~/.ssh", "secrets.json"], "required": false}}
```

- Writable: the project (the git root of the working directory, else the working directory itself), a
  private per-session temp directory (`/tmp` inside bubblewrap, `$TMPDIR` on macOS; removed when mora exits)
  and the `allow_write` paths (absolute, `~/` or relative to the project; paths that do not exist are
  skipped). Everything else is read-only. `/`, the home directory and its parents are never bound
  writable: with one of them as the project, only the temp directory and `allow_write` paths are writable,
  and the first command's output says so once.
- Network: off unless `"network": true`.
- Read-only even inside the project: the whole `.git` (not just hooks and config: a writable `.git` could
  be renamed and replaced by one with `core.fsmonitor`, which the next host-side `git` would run), `.mora`,
  `.claude` (settings, commands, agents), `.mcp.json`, `.env*`, `.envrc`, `.gitmodules`, `.gitconfig`,
  `.npmrc`, `.yarnrc*`, `.vscode`, `.idea`, `.direnv` and `.husky` (the permission engine's protected
  names, at the project top). **Git write operations (commit, checkout, add, ...) therefore fail inside the sandbox**: run
  them outside it (`--no-sandbox`, or the TUI's `!` shell) or give the repository an `allow_write` entry
  for `.git` at your own risk. When `.git` is a file (worktree, submodule) the file and the git directory it
  names are read-only. Names that do not exist yet cannot be created either: for every missing protected
  name mora puts an empty read-only placeholder (a file; `{}` for `.mcp.json`; a directory for `.git`,
  `.mora`, `.claude`, `.vscode`, `.idea`, `.direnv`, `.husky`) in place for the length of the command and removes it afterwards
  (placeholders are reference counted across concurrent jobs and removed again when mora exits). An
  `.env.*` file the command still manages to create (the wildcard cannot be held in advance) is renamed to
  `<name>.mora-blocked-<time>` and the output says so. A project that is not a
  repository therefore gets a `.git` placeholder too, so a command cannot plant `.git/hooks`:
  **`git init` fails inside the sandbox** in such a project (run it outside, with `--no-sandbox` or the
  TUI's `!` shell). Not covered: the same names in sub-directories. `deny_read` paths are
  hidden: directories are replaced by an empty tmpfs, files by an empty file.
- Host sockets: `/run`, `/var/run`, `/var/tmp` and `$XDG_RUNTIME_DIR` are replaced by an empty read-only
  tmpfs (no docker.sock, user D-Bus, systemd-resolved or nscd); with the network on, only the file
  `/etc/resolv.conf` points at under `/run` stays. `SSH_AUTH_SOCK`, `DBUS_SESSION_BUS_ADDRESS`,
  `DOCKER_HOST`, `GPG_AGENT_INFO` and `XDG_RUNTIME_DIR` are removed from the command's environment. No
  seccomp filter: with `"network": true` the network namespace is shared, so **abstract unix sockets of
  the host** (X11, some D-Bus and container daemons) are reachable, as are unix sockets in writable or
  readable places outside those directories. Leave `network` off when that matters.
- Linux: [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`): `--ro-bind / /`, `--dev /dev`,
  `--proc /proc`, `--unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup-try`, `--unshare-net`,
  `--cap-drop ALL`, `--die-with-parent`, `--new-session` (no TIOCSTI), then the binds above. Killing a
  job (`bash_kill`, timeout, abort, session end) kills the `bwrap` process group; its PID namespace and
  `--die-with-parent` take the command's children with it.
- macOS: `sandbox-exec -p <profile>` with a generated Seatbelt profile that starts from `(deny default)`
  (after Codex's and Chromium's profiles): process exec/fork, `file-read*`, a minimal `mach-lookup`
  allowlist (no AppleEvents, LaunchServices or launchd), `file-write*` only for the project, the session
  temp directory, the per-user temp directory (`getconf DARWIN_USER_TEMP_DIR`, `$TMPDIR`), `/dev/null` and
  `allow_write`; regex denies for the protected names above that also cover names that do not exist yet
  (write, unlink and rename) and are case-insensitive (`.MCP.json` is `.mcp.json` on the default macOS
  file system); `deny_read`
  paths unreadable; no network and no name-lookup services unless enabled. No `/dev/tty` access. Not tested
  on real macOS yet; the profile text is unit tested. Not run under `setsid`: a new session would leave
  the process group `bash_kill` ends.
- Windows: no sandbox. When enabled, mora prints one warning and runs commands unsandboxed.
- `bwrap` / `sandbox-exec` are found once at startup in `/usr/bin`, `/bin`, `/usr/local/bin` and
  `/usr/sbin` (never through `PATH`, which a project's `node_modules/.bin` could shadow) and run by
  absolute path. Availability is probed at startup with the real namespaces, so user namespaces blocked by
  a container are noticed. When the sandbox is enabled but unavailable mora prints one warning and runs
  unsandboxed, unless `"required": true`: then every `bash` call returns an error.
- The `bash` tool description says, once and unchanged for the session (it stays cache-stable), that
  commands are sandboxed, whether there is network and which directories are writable. A failed command
  whose output shows `Read-only file system` or a network failure gets a short `[sandbox: ...]` hint (also when read through `bash_output`).
- Not sandboxed: MCP servers, LSP servers, hooks and the TUI's `!command` shell escape. Tools like `git`
  or package managers that write to `$HOME` (caches, credentials) need an `allow_write` entry.

### Secrets in child processes and redaction

**Scrubbing.** `bash` commands (foreground and background jobs) and MCP stdio servers do not
inherit environment variables that look like secrets: names containing `KEY`, `TOKEN`, `SECRET`,
`PASSWORD`, `PASSWD`, `CREDENTIAL` or `SESSION`, ending in `_AUTH`, starting with `AWS_`, `OPENAI_`,
`ANTHROPIC_`, `OPENROUTER_`, `OPENCODE_`, `BRAVE_`, `EXA_`, `TAVILY_`, `PERPLEXITY_`, `KAGI_`, `JINA_`, `AZURE_`, `GEMINI_`, `GROQ_`, `MISTRAL_`,
`DEEPSEEK_`, `COMMAND_CODE_`, or equal to `GITHUB_TOKEN`, `GH_TOKEN`, `NPM_TOKEN`, `DATABASE_URL`
(case-insensitive). `PATH`, `HOME`, `TERM`, `SSH_AUTH_SOCK`, `XDG_*`, `GIT_CONFIG_*` and `MORA_*` are never
touched (the sandbox treats sockets separately), and the git settings the bash tool adds stay.
MCP servers get exactly what their own `env` entry sets, whatever the names. Command hooks, LSP servers and
the `notify` program are scrubbed the same way (a hook that needs a token gets it through `env.allow`). On
Unix the child is started through `/usr/bin/env -u NAME ...` (absolute path, `/bin/env` as fallback); on
Windows the variables are set to the empty string. With ACP, a `bash` command that the client runs in its own
terminal (`terminal/create`) is wrapped the same way and gets the git hardening (`GIT_CONFIG_*`) both in the
wrapper and in the `env` field; the client's environment may differ from mora's, so only the names mora sees
are scrubbed there (best effort). **Limit:** without the sandbox a child can still read
`/proc/$PPID/environ` (its parent is mora, whose environment keeps the keys); the bubblewrap sandbox hides it.

```json
{"env": {"allow": ["AWS_REGION", "GH_TOKEN", "MY_PREFIX_*"], "scrub": true}}
```

`allow` keeps the listed variables (an exact name, or a prefix ending in `*`); `"scrub": false`
turns scrubbing off.

**Redaction.** `[REDACTED]` replaces (1) the secrets mora knows: provider keys from `auth.json` (every key
of a provider and OAuth access/refresh tokens), the environment and the OpenCode store, keys added in the UI
with `/provider` (known at once), and the values of environment variables whose name has `KEY`, `TOKEN`,
`SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL` or `AUTH` (also those `env.allow` lets through), unless the
value is shorter than 8 characters, all digits, has fewer than 6 distinct characters or is a path or a URL
without credentials (so `AWS_REGION` or `ANTHROPIC_BASE_URL` are scrubbed from children but not masked in
text); (2) text shaped like keys: `sk-...`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_...`,
`github_pat_...`, `xoxb-`/`xoxa-`/`xoxp-`/`xoxr-`/`xoxs-...`, `AKIA` + 16 characters and
`-----BEGIN ... PRIVATE KEY-----` blocks. It applies to tool results and tool errors (before the model
and the UI see them, also streamed `bash` progress), to provider errors and retry notices, to the text
of ACP `resource_link` attachments and of the `/review` prompt, and to every string of the session file
(masked in the JSON value before it is encoded, so numbers and values with quotes stay intact)
(`util/redact.colibri`). A secret the program transforms (base64, split over lines) is not recognised.

Because the model only ever sees `[REDACTED]` for a secret in a file it read, `write`, `edit` and
`hashline_edit` put the real value back: a line that contains the mask is replaced by the original line it
stands for. A masked line that matches no original line is refused with an error that tells the model to
leave those lines unchanged.

### Notify and usage

`"notify": ["program", "arg", ...]` in `config.json` runs the program when a turn ends (print mode
and the interactive UI; not for subagents, not for an aborted run) with one extra last argument, a JSON string:
`{"type": "agent-turn-complete", "session_id", "cwd", "last_assistant_message" (cut at 2000
characters), "input_messages" (user messages in the session), "usage": {input, output, cache_read,
cache_write} (of this run, subagents included), "duration_ms"}`. It is fire and forget (own coroutine,
output discarded, ended after 30 s); failures are written to `$MORA_HOME/debug.log` and never to the
screen. The same JSON is also written to a temporary file whose path is in the program's environment as
`MORA_NOTIFY_FILE` (the file is removed when the program ends); use it on Windows, where a program that
parses its own command line may receive the argument with its quotes mangled. Print mode waits up to 5 s for it before exiting. `config.json` is the user's own file (there
is no project-level config), so there is nothing to gate by project trust; `mora acp` does not notify.

Every model call appends a `custom` entry `usage` to the session file: `{model, input, output,
cache_read, cache_write, cost?}`. `cost` (dollars) is there when `pricing` names the model, a table
of dollars per million tokens (there are no built-in prices):

```json
{"pricing": {"opencode-go/glm-5.4": {"input": 0.6, "output": 2.2, "cache_read": 0.11, "cache_write": 0}}}
```

`mora usage [--since 7d] [--json]` sums every session file under `$MORA_HOME/sessions` (subagent
sessions included, copied entries of forks once) by model and by day; entries without a stored cost
are priced from the current table. `/usage` in the interactive UI shows the current session. The
advisor, planner and vision models' own calls are not in these entries; the summary calls of compaction are. Exporting traces over OTLP is
not done.

### Parallel tools

When the model returns several tool calls they run concurrently (coroutines), with Pi's semantics:
`before_tool` hooks run first, one after the other in call order; the allowed calls then execute
together; results are recorded (and `ToolEnd` emitted) in the original call order, and `after_tool`
runs in call order once its batch has finished. A tool opts out with
`fn sequential(self) -> bool => true`: it then runs alone, between the concurrent batches, in call
order. `write`, `edit`, `bash` and `todo` are sequential; `read`, `grep`, `find`, `ls` and
`web_fetch` are not. `abort()` closes streams, kills commands and cancels every running tool
coroutine, also tools that ignore the abort handle. An `after_tool` `Stop` skips the calls that did
not start yet; calls of the same concurrent batch have already run and keep their results.

### todo tool

`todo` keeps the model's task list: `{"op":"set","items":[{"id","content","status"}]}` replaces it,
`{"op":"update","id":"2","status":"done"}` (and/or `content`) changes one item, `{"op":"list"}`
shows it; statuses are `pending`, `in_progress`, `done`. It returns the rendered list
(`[x] 1. write tests`). The list lives on the agent (`agent.todos`), every change is stored as a
`custom` session entry (`custom_type: "todo"`) so `--continue` restores it, and a `TodoUpdate(items)`
event is emitted for UIs (`--json` prints `todo_update`, the text renderer prints the list on stderr).

### ask_user tool

`ask_user` lets the model ask the user a question and wait for the answer:
`{"question", "kind"?: "single"|"multi"|"text", "options"?: [{"label", "description"?}], "allow_other"?, "header"?}`.
`kind` defaults to `single` when options are given and `text` otherwise; `single` and `multi` need 2 to 8 options with
distinct labels; `allow_other` adds an "Other..." row where the user types their own answer. The tool result is the
chosen label (`single`; "Other: text" for a typed answer), the chosen labels one per line (`multi`; `(none selected)`
for an empty selection), or the typed text. If the user skips the question, the result is "The user dismissed the
question without answering." (not an error). Bad arguments are tool errors. The description tells the model to use it
sparingly. The call is sequential (one question at a time).

The tool needs a front end that can reach the user: it is registered in the interactive UI and in `mora acp`, **not
in print mode** (`-p`, `--json`, piped use: the model simply cannot ask, and the tool does not appear in its tool
list) and **not for subagents** (`task` children cannot reach the user). The front end supplies an
`ask.Asker` (`agent/ask.colibri`: `ask(Question) -> Answer`) to `cli.app.build`.

In the UI the question is a panel above the editor (header, wrapped question, options with descriptions). Single: Up/Down
(or 1-9) and Enter. Multi: Space (or a number) toggles ☐/☑ boxes, Enter confirms. "Other..." and text questions
use the editor (the question is its placeholder), Enter sends, Esc goes back (Other) or skips (text). Esc skips the
question *without* aborting the run (a second Esc aborts as usual); Ctrl+C skips it and aborts. The footer says
"waiting for your answer"; while the question is open every key goes to it (queued steering and the editor's draft wait,
the draft comes back afterwards). The question and the answer are committed to the scrollback as `? question` /
`› answer`.

### read: more than text files

`read {path, offset?, limit?, pages?, entry?, query?}` also opens, by file name:

- **PDF** (`pages: "1-5"`, default the first 20, at most 100 per call; the output ends with the total page count). Text comes from
  `pdftotext -layout` (poppler) when it is on `PATH` (and `pdfinfo` for the page count). Without poppler a built-in reader
  extracts plain text from uncompressed content streams and, when Python is installed, from Flate-compressed ones (Colibri has
  no zlib, so Python's `zlib` inflates them). It does not handle fonts with custom encodings, object streams, scans or
  encryption: it then says so and suggests installing poppler (`apt install poppler-utils`, `brew install poppler`,
  `choco/scoop install poppler`) or using the `python` tool.
- **Jupyter notebooks** (`.ipynb`): cells in order under `# [cell N] code|markdown|raw`, then their outputs (stream text,
  `text/plain`, error tracebacks without ANSI colors). `offset`/`limit` count cells (default 100). Small PNG/JPEG outputs
  (up to 300 KB, three per read) are attached as images, others are noted as `[image output]`.
- **Archives** (`.zip`, `.jar`, `.whl`, `.war`, `.tar`, `.tar.gz`, `.tgz`): lists entries with sizes (first 500). Read one text entry
  with `path: "a.zip!inner/file.txt"` or the `entry` argument (`offset`/`limit` as for files). Done in-process (zip and gzip from the
  Colibri std, a small tar reader); nothing is extracted to disk. Entry names that are absolute, contain `..`, a backslash or a drive
  letter are refused; an entry over 10 MB or an archive over 200 MB is refused.
- **SQLite** (`.db`, `.sqlite`, `.sqlite3`): lists tables and views with their schema and row counts; `query: "SELECT ..."` runs one
  read-only statement (SELECT, WITH, VALUES, EXPLAIN, or a PRAGMA that sets nothing), at most 200 rows. It uses `sqlite3 -safe -readonly` (the query on standard input, no dot-commands, no `readfile`/`writefile`/`load_extension`)
  when `sqlite3` is installed and is 3.37 or newer, otherwise Python's `sqlite3` module opened with a `mode=ro` URI and an authorizer that allows only reads and denies those functions. Without either, it says so.
- **http(s) URLs**: `path` may be a URL; it is exactly `web_fetch` (same code, `web_fetch.allow_private`, redirect checks and
  private-address guard). Permission rules treat it as `WebFetch(domain:...)`, not `Read`.
- Not supported: `ssh://` and remote paths (they would need credentials and a host-key policy; use `bash` with `ssh`).

Over ACP these are always read by mora, not from the client's text buffers. All of these are reads: the `Read` rules and protected paths apply (for `archive.zip!entry` the rules see `archive.zip` and the virtual path `archive.zip/entry`, so `Read(**/.env)` also hides `a.zip!.env`; listings read at most 10000 entries), `read_hidden` and
secret redaction apply to the output. Helper programs (`pdftotext`, `pdfinfo`, `sqlite3`, `python`) are found on `PATH` (absolute entries
only), started with an argument list and never a shell, in their own process group with a 30 s timeout, and with the secrets of mora's
environment removed (`env` config, like `bash`). A helper's output is cut at 20 MB (the helper is killed); decoded PDF streams at 50 MB. On Windows only `.exe` programs are used (`python` before `python3`), and `git`/`gh` are found the same way (never in the current directory).
`read` of a URL honours `web_fetch.sites`, the GitHub token is dropped when a redirect changes scheme or host, and command hooks see such a read as `WebFetch` too.

### web_fetch tool

`web_fetch {url, max_chars?, timeout?}` GETs an http(s) URL (other schemes are refused), follows up
to 10 redirects (each hop is checked against the permission rules and the private-address rule below), reads at most 5 MB and gives the model readable text: HTML is converted to markdown
in pure Colibri (`tools/html.colibri`: script/style/nav/head/svg dropped, headings, links, lists,
`pre` blocks, inline code, emphasis, images, simple tables, entities decoded, whitespace collapsed),
plain text, JSON, XML and markdown pass through, other types are an error. Output is cut at
`max_chars` (default 20000, max 200000) with a note saying how much was dropped. Default timeout 30 s
(max 120); the abort handle cancels the request.

**Private addresses are refused.** A URL whose host is `localhost`, `*.localhost`,
`ip6-localhost`, `ip6-loopback`, `metadata.google.internal`, the machine's own host name (from `$HOSTNAME`,
`$COMPUTERNAME` or `/etc/hostname`; also `NAME.local`) or an IP literal in a loopback (`127/8`, `::1`), private
(`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), link-local (`169.254/16`, which includes the cloud metadata
address `169.254.169.254`, and `fe80::/10`), carrier-grade NAT (`100.64/10`), `192.0.0.0/24`, benchmarking
(`198.18/15`), multicast/reserved (`224.0.0.0/4` and above, so also `255.255.255.255`; `ff00::/8`) or
unspecified (`0.0.0.0`, `::`) range is not fetched, also when a redirect leads there (`http://2130706433/`,
`127.1`, `0x7f.0.0.1`, `::ffff:127.0.0.1`, `::ffff:0:127.0.0.1` and 6to4 `2002:7f00:1::` are caught too). A URL
that cannot be parsed is refused (fail closed). `"web_fetch": {"allow_private": true}` in `config.json` (or the Fetch private hosts row of `/settings`) lifts
the rule (local dev servers). **Limit:** the check is on the text of the URL: Colibri has no DNS
call that resolves without connecting, so a public name whose record points at a private address
(and DNS rebinding) is not caught; use the sandbox network switch or a firewall when that matters.
`web_search` only talks to fixed provider URLs (except the SearXNG instance you configure yourself), so it
has no such setting.

**Site-aware reading.** For well-known sites `web_fetch` reads the site's API or a clean endpoint instead of
scraping HTML (`tools/site_*.colibri`, one module per site with a URL matcher and a fetch-and-format function;
they live next to the tools because a Colibri package may not import its parent):

| URL | Read from |
| --- | --- |
| `github.com/o/r` (also `/tree/..`, `/issues`, `/pulls`) | `api.github.com/repos/o/r` (description, stars, language, license, topics) and its README (raw) |
| `github.com/o/r/blob/<ref>/<path>[#L10-L20]` | `raw.githubusercontent.com` (the fragment selects lines) |
| `github.com/o/r/issues/N`, `/pull/N` | `api.github.com`: title, state, labels, body, up to 30 comments; for a PR also branches and change counts |
| `gist.github.com/.../<id>` | `api.github.com/gists/<id>`: every file |
| `npmjs.com/package/x[/v/ver]` | `registry.npmjs.org/x`: version, description, license, repository, dependencies, README |
| `pypi.org/project/x[/ver]` | `pypi.org/pypi/x/json`: summary, requires, project URLs, description |
| `crates.io/crates/x` | `crates.io/api/v1/crates/x` and its readme |
| `arxiv.org/abs/ID`, `/pdf/ID` | `export.arxiv.org/api/query`: title, authors, categories, abstract, links (the PDF itself is not read) |
| `stackoverflow.com/questions/ID/..`, `*.stackexchange.com`, `superuser.com`, `serverfault.com`, `askubuntu.com`, `mathoverflow.net` | `api.stackexchange.com`: the question and the accepted and top answers, bodies as markdown |
| `reddit.com/r/s/comments/..` | the thread's `.json`: post and top comments, three levels |
| `news.ycombinator.com/item?id=N` | `hacker-news.firebaseio.com`: the story and top comments (two levels, at most 26 requests) |

GitHub requests send `GITHUB_TOKEN` or `GH_TOKEN` from mora's own environment when set (private repos, higher
rate limit); the token goes only to the GitHub host asked for, is dropped when a redirect leads to another host,
and is never printed. Any failure (no match, HTTP error, unparsable answer, a refused request) falls back to the
generic fetch of the URL. `"web_fetch": {"sites": false}` in `config.json` turns all of this off. pkg.go.dev,
MDN and docs.rs have no handler: they are server-rendered, so the generic fetch works, and when a page has a
`<main>` element of at least 500 bytes only its content is converted (navigation, sidebars and footers around it
are dropped; the title still comes from the whole page).

**Permissions and the private-address rule apply to the API host too.** The permission engine judges the URL the
model asked for (`WebFetch(domain:github.com)`); every request a site handler then makes goes through the same
check as a redirect hop: the private-address rule, then the `WebFetch` rules for the host actually contacted
(`api.github.com`, `raw.githubusercontent.com`, `registry.npmjs.org`, `pypi.org`, `crates.io`,
`export.arxiv.org`, `api.stackexchange.com`, `www.reddit.com`, `hacker-news.firebaseio.com`). A deny rule on that
host, or a host that would need a question, stops that request, and `web_fetch` falls back to the page itself. So
to get API reads, allow the API host too, e.g. `WebFetch(domain:api.github.com)`.

### web_search tool

`web_search {query, limit?}` returns a numbered list (title, URL, snippet); `limit` defaults to 8, max 20.
Read a promising result with `web_fetch`. Backends (`tools/web_search.colibri`):

| provider | needs | request |
| --- | --- | --- |
| `brave` | `BRAVE_API_KEY` | `GET https://api.search.brave.com/res/v1/web/search?q=..&count=N`, header `X-Subscription-Token` |
| `exa` | `EXA_API_KEY` | `POST https://api.exa.ai/search` `{query, numResults, contents: {text: {maxCharacters}}}`, header `x-api-key` |
| `tavily` | `TAVILY_API_KEY` | `POST https://api.tavily.com/search` `{query, max_results}`, header `Authorization: Bearer` |
| `perplexity` | `PERPLEXITY_API_KEY` | `POST https://api.perplexity.ai/chat/completions` with model `sonar`: the answer (with its `[1]` markers) is shown first, then the sources (`search_results`, else `citations`); 60 s timeout |
| `kagi` | `KAGI_API_KEY` | `GET https://kagi.com/api/v0/search?q=..&limit=N`, header `Authorization: Bot` (related-search entries dropped) |
| `jina` | `JINA_API_KEY` | `GET https://s.jina.ai/?q=..`, header `Authorization: Bearer`, JSON answer |
| `searxng` | `web_search.searxng_url` (or `SEARXNG_URL`), no key | `GET <url>/search?q=..&format=json`; the instance must list `json` under `search.formats` in its `settings.yml`. The URL is your own setting, so it may be a local address |
| `duckduckgo` | nothing | `GET https://html.duckduckgo.com/html/?q=..`, result links and snippets parsed, the `uddg` redirect decoded (can be rate limited by DuckDuckGo) |

`auto` (default) takes the first backend with a key in the order brave, exa, tavily, perplexity, kagi, jina,
then SearXNG when a URL is set, and DuckDuckGo last. The keys are environment variables, so they are scrubbed
from `bash` and masked in output like every other secret.
`$MORA_HOME/config.json`: `{"web_search": {"provider": "auto", "enabled": true, "searxng_url": "http://localhost:8080"}}`; `"enabled": false`
removes the tool, an unknown provider or a `searxng_url` that is not http(s) is a config error. 20 s timeout, the abort handle cancels the
request, it runs in parallel with other tools. The planner of orchestrator mode may use it by default.

### github tool

`github {action, repo?, number?, query?, state?, labels?, branch?, status?, run_id?, limit?, max_chars?}` reads
GitHub through the REST API (`tools/github.colibri`; read-only: there are no write actions). Actions:
`pr_view` (header, branches, change counts, files, comments, review comments), `pr_diff`, `pr_list`,
`issue_view` (also works on a PR number), `issue_list` (pull requests left out; `labels`), `search_code`
(with the matching fragment), `search_issues` (issues and PRs), `repo_view` (facts and README), `run_list`
(Actions runs, `branch`, `status`) and `run_view` (jobs, failed steps, and the last 80 lines of the log of up to
two failed jobs, timestamps removed). `repo` is `owner/name`; when left out, it is the repository of
`git remote get-url origin` in the working directory (https, `git@` and `ssh://` forms); searches get a
`repo:o/r` qualifier unless the query has its own `repo:`, `org:` or `user:`. `limit` defaults to 20 (max 100);
output is cut at `max_chars` (default 20000).

The token is `GITHUB_TOKEN`, else `GH_TOKEN`, else the output of `gh auth token` when the GitHub CLI is
installed (run with an argument vector, no shell); without one only public data is available, at the low
anonymous rate limit, and a 404 or 401 says so. It is sent only to `api.github.com`, dropped when GitHub
redirects (the job log download goes to GitHub's storage host without it), and never shown. That redirect is
checked against the private-address rule, not against `WebFetch` rules.

**Permission:** it asks like `web_fetch` for the host `api.github.com`. These rules cover it: `Github` or
`Github(domain:api.github.com)` (also `github`), and `WebFetch(domain:api.github.com)`; a deny rule of either
kind wins. `plan` mode refuses it unless an allow rule exists (like `web_fetch`); `bypass` allows it. Hooks see
it as `Github`.

**Presets:** `github` is in `full` and left out of `lean` (like `grep`, `find` and `ls`, and only when `bash` is
there): its schema costs about 700 tokens on every request, `web_fetch` already reads a GitHub URL the model
has (repos, files, issues, PRs, gists), and with `bash` the model has `gh` for lists, searches and CI logs.
Turn it on in the default preset with `"tools": {"github": true}` in `config.json` (or off with `false`); the
setting applies to the CLI and the TUI.

### Merge conflicts

`read` of a file that has conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`, and the `|||||||` base
section of `merge.conflictStyle=diff3`) ends with a numbered list of the hunks (`hunk 2: lines 40-52,
ours (HEAD) 3 lines, theirs (topic) 5 lines`). The `resolve_conflict` tool rewrites one hunk:
`{"path": "src/a.rs", "hunk": 2, "take": "ours" | "theirs" | "base" | "both" | "custom", "text": "..."}`
(`both` is ours then theirs, `base` needs a diff3 file, `custom` needs `text`). Hunks renumber as they are
resolved, so the result says how many remain. It is an `Edit` for the permission engine (rules,
`accept_edits`, plan mode, protected paths), checkpoints the file like `edit`, shows its diff in the
transcript, gets the LSP diagnostics of an edit, and is in both tool presets and both edit modes. Look for
the files with `/conflicts` (`git diff --name-only --diff-filter=U`).

### Session export

`/export [path]` (a leading `~/` is your home directory) in the interactive UI and `mora sessions export <id|latest|file> [--format md|html|jsonl]
[--out FILE|-]` write the active branch of a session: your messages, the answers, every tool call as a
collapsed block (arguments and the first 40 lines of the result) and the notes you pinned. Secrets are
masked as everywhere else. `html` is one self-contained page (inline style in the UI's Neon blackberry
palette, no scripts, no external assets or links); `md` uses `<details>` for the tool calls; `jsonl` is
the entries in the session file's format. `<id>` is the 8-digit id from the session's file name or a
prefix of it. There is no upload or share link: the export is a file.

### Annotations and `/fresh`

`/annotate <note>` stores the note in the session (a `custom` entry, so `--continue`, `/fork` and
`/resume` keep it) and shows it to the model once, in a `<system-reminder>` before your next message;
it then stays in the conversation like any message. `/annotate` lists the notes, `/annotate -d N`
deletes one (a note the model has already seen stays in what it was told). Notes appear in exports.

`/fresh` keeps the conversation and gives the provider a new session id: mora sets the session header
(`x-opencode-session`, see Prompt-cache routing) to a one-off value for the rest of the run, for the main
agent and its subagents. A provider that keys its cache or sticky stream on that header starts clean: the
next call does not reuse a stuck stream, and it is a cache miss (the whole prompt is processed and billed
uncached once, then cached again under the new id). It does nothing for providers without the header.

### Shell completions

`mora completions bash|zsh|fish|powershell` prints a completion script for the subcommands, the flags
(generated from the CLI's own flag table, so new flags show up) and the fixed values of a few of them
(`--wire`, `--edit-mode`, `--tools`, `--permission-mode`, `--advisor-every`). Models are not completed.
Examples: `source <(mora completions bash)`, `mora completions zsh > ~/.zfunc/_mora`,
`mora completions fish > ~/.config/fish/completions/mora.fish`, and for PowerShell add
`mora completions powershell | Out-String | Invoke-Expression` to `$PROFILE`.

### Lean tool preset

`lean` is the default for the CLI, the TUI and ACP since the 2026-12-10 bench (24/24 vs 24/24 on
opencode-go/iceman-contributor-free; lean used 1% fewer turns and ran 6% faster). `--tools full`, or
`"tools": {"preset": "full"}` in `config.json`, gives every built-in tool. The preset is a way of giving the
model fewer, more general tools. `grep`, `find` and `ls` do
what `bash` already does with an interface the model knows well (`grep -rn`, `find . -name`, `ls -la`), so
`lean` removes them (and the [`github`](#github-tool) tool) and also drops the system prompt line "Prefer grep, find and ls over bash for exploring
the project" (a fixed process rule that points at tools that are no longer there). They are only removed
when `bash` is in the tool list; without a shell they stay, since they are then the only way to search. The
tools that enforce a boundary stay: `read`, `write`, `edit` / `hashline_edit` (permissions, protected paths,
hashline anchors, diagnostics), `bash` with its job tools (permissions, sandbox), `todo`, `ask_user`,
`web_fetch`, `web_search`. Permission rules that mention `Grep`, `Glob` or `LS` still parse and apply (a `deny`
for them is simply never hit; a `Bash(grep *)` rule is what governs the search now). `task` subagents and the
ACP server follow the same preset, and so does the interactive UI. With the [orchestrator](#orchestrator-mode)
on, `lean` keeps `grep`, `find` and `ls`: the planner has no `bash`, so they are its only way to look at the
project (the planner is only told about tools that exist, and the reviewer prompt likewise).

The library functions `tools_for` and `tools_with` still default to `full`: programs that embed mora pick
their tools explicitly. To check lean against full on your own models, run the A/B below.

### Eval bench

Change the harness, then measure: `mora bench` runs a fixed suite of small tasks and reports pass rate, cost,
turns and time, so a change (a tool preset, a prompt, a model, a limit) is judged on numbers. A suite is a
folder with one folder per task; `bench/tasks/` ships eight small Python tasks (fix a failing unittest, rename
a function across files, add a CLI flag, find a buried config value, edit a JSON file, fix an off-by-one, write
a function against a hidden test, follow a convention from a CONTRIBUTING file). They need `python3` or
`python` and `git` on the PATH, and a POSIX shell for `setup` and `check` (Git Bash on Windows, like the `bash`
tool).

```console
$ mora bench bench/tasks --variant lean="" --variant full="--tools full" --runs 3 --out ab.json
$ mora bench compare ab.json            # lean against full, from the one file
$ mora bench compare before.json after.json    # or the same variant across two runs of the suite
$ mora bench --filter rename --model opencode-go/deepseek-v4.1-flash --jobs 4    # SUITE defaults to bench/tasks
```

`mora bench [SUITE_DIR] [--runs N] [--model M] [--variant NAME="--flag value ..."]... [--filter SUBSTR]
[--out FILE] [--jobs J] [--keep]`. For every task x variant x run mora copies the task's `repo/` into a fresh
temp folder (a git repository with one commit, so diffs and undo work), runs `setup`, runs the agent there
as a separate process (`mora -p <prompt> --json --cwd <workspace> ...`), then runs `check`; exit code 0 is a
pass. A variant is a name and extra mora flags (`--variant full="--tools full"`, `--variant big="--model
a/b"`); without `--variant` there is one empty variant `base`. Flags are split like a command line
(quotes group), come after the bench defaults and after the task's limits, so they override them. Runs never
share anything: each has its own workspace, no session file and no memory (`--no-session --no-memory`).

A task folder holds `task.json`:

```json
{"prompt": "...", "setup": "optional shell command", "check": "shell command, exit 0 = pass",
 "time_limit": "5m", "max_turns": 15}
```

and optionally `repo/`, the starting workspace. `setup` and `check` run in the workspace with the shell of the
`bash` tool (which must be a POSIX shell: bash, sh or Git Bash); `$WORKSPACE` is the workspace and `$TASK_DIR`
the task folder (keep hidden tests there). The agent does not get `$TASK_DIR`: `check` runs after the agent
has exited, with `$TASK_DIR` set to a fresh copy of the task folder (`repo/` included, so a check can restore
a pristine test from `$TASK_DIR/repo`), and a row is flagged when the real folder changed meanwhile. `time_limit` and `max_turns` are given to the agent like `--time-limit` and `--max-turns` (the
model hears them; see [Limits](#limits-and-budget-signals)); the process is killed 45 seconds after the time
limit (10 minutes plus that when a task has none) and the run is recorded as `timeout`.

Bench runs are unattended and in a throwaway copy, so they use `--permission-mode bypass` (print mode itself
would deny every edit and command that needs approval, and nothing could pass); the hard blocklist still
applies. A variant can override it (`--variant strict="--permission-mode accept_edits"`) or turn on
`--sandbox`. Where an OS sandbox is available (Linux, macOS) bench adds `--sandbox` to every run (so `git`
writes inside the workspace fail, see [Sandbox](#sandbox)); on Windows there is none and bench warns that runs are
unsandboxed with bypass permissions. The base flags leave `--tools` out, so a run gets the default `lean` preset unless a variant names one, and every run gets its own temp
`MORA_HOME` with only the model access parts of `config.json` (`default_model`, `models`, `providers`, `pricing`,
`context_window(s)`, `routing`, `shell`, `compaction`) and `auth.json`, so your MCP servers, hooks, AGENTS.md,
skills, memory and `tools.preset` do not change a run (`~/.claude` files still load). The workspace is a new temp folder, so it is never a trusted project (project MCP servers and
trust-gated files do not load), the same on every run, and nothing prompts. Spawning a process rather than
calling the agent in-process isolates runs from each other and from the bench, makes `--jobs` and the kill on
timeout simple, and measures exactly what `mora -p ... --json` does; the cost is a process start per run. Under
`colibri run` the child is `colibri run <project> --` (slow to start: build with `colibri build . -o mora` for
real measurements); `MORA_BENCH_AGENT` overrides the command.

Every run records: pass, wall time of the agent, model calls (`turns`), input / output / cache tokens, cost,
stop reason, problems the model reported, and errors around the run (workspace, setup). Cost is computed from
the child itself (`cost` and `cost_complete` in `agent_end`): every model call counted in the tokens, subagents,
advisor, vision, planner, compaction summaries and rule retries included, priced with the `pricing` table of
`config.json` as the usage ledger prices them (see [Notify and usage](#notify-and-usage)); a model without a
price makes the cost `n/a`. Runs that hit an error around the run are shown as a separate count and left out of
rates and means. `mora bench` rejects flags it does not take: put mora's own flags in a `--variant`. The table has a line per task and variant and totals per variant; `--out` writes
every row as JSON, and `mora bench compare A.json B.json` prints per-variant deltas of pass rate, mean cost,
turns and time and the tasks whose pass rate moved (a file with one variant is compared with the one variant
of the other whatever the names); `mora bench compare A.json` compares the first variant of a file with each
of the others. Models are not deterministic: use `--runs 3` or more before trusting a difference.

**Logs for diagnosis.** A run's child output is not thrown away. With `--out FILE`, every run that did not pass
or that stopped for a limit or a timeout gets a folder `FILE.logs/TASK__VARIANT__RUN/` (`FILE` without `.json`)
holding `events.jsonl` (the child's `--json` event stream), `stderr.txt` and the check's `check-stdout.txt` and
`check-stderr.txt`; the same runs carry a `last_event` field in the JSON row: the type of the last event, and,
when a tool call had started and not ended, its name and the first 300 characters of its arguments, so a stall
shows where it sat. With `--keep`, `events.jsonl` and `stderr.txt` of every run are also written into its kept
workspace (after the check has run). Nothing is redacted beyond what mora redacts in its own output.

On Windows, from a Git Bash or PowerShell prompt in the checkout (needs `git`, `python`, Git for Windows):

```console
> colibri build . -o mora.exe
> .\mora.exe bench bench/tasks --variant lean="" --variant full="--tools full" --runs 3 --jobs 2 --out ab.json
> .\mora.exe bench compare ab.json
```

## MCP servers

mora is an MCP client (`mcp/`): stdio servers (spawned in their own process group, newline-delimited
JSON-RPC 2.0, a reader coroutine routes responses by request id so calls overlap) and Streamable HTTP
servers (POST per request, JSON or SSE replies, `Mcp-Session-Id` kept). Servers are read from, lowest
priority first, `~/.mora/mcp.json`, `./.cursor/mcp.json`, `./.mcp.json` (Claude Code), `./mcp.json` and
`./.mora/mcp.json`; a later file replaces a server of the same name.

```json
{"mcpServers": {
  "files":  {"command": "npx", "args": ["-y", "some-mcp-server"], "env": {"TOKEN": "${TOKEN}"}, "cwd": ".",
             "timeout": 120},
  "remote": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer ${KEY}"}}
}}
```

`${VAR}` / `${VAR:-default}` are expanded from the environment, `"disabled": true` skips an entry,
`timeout` is seconds per tool call (default 120). Every server's tools become mora tools named
`mcp__<server>__<tool>` with the server's `inputSchema`; text results are returned as text, images and
audio become a one-line placeholder; PNG, JPEG, GIF and WebP images (up to 3.75 MB) are passed to the model as real images
(see Images); `isError` results are error results.
**Trust.** Project files are repo-supplied and start programs, so they only load for a trusted project;
`~/.mora/mcp.json` (user level) always loads. See [Project trust](#project-trust). All servers are connected at startup in parallel; one that fails to start or answer is skipped with a
warning on stderr. `--no-mcp` turns the feature off. The servers are shut down (stdin closed, then
the process group killed) when the run ends.

### Project trust

A cloned repository must not run commands just because you opened it. Decisions are kept per project
root (the git root of the working directory, else the directory) in `$MORA_HOME/trust.json`
(`{"projects": {"/abs/path": "trusted"|"untrusted"}}`); a project with no entry is *unknown*
(`resources/trust.colibri`, `trust.project_trusted(home, cwd)`). The gate covers everything in a
repository that starts programs: the project MCP files and the project hook files (`.mora/hooks.json`,
`hooks` in `.claude/settings.json`).

| situation | project MCP files (`.mcp.json`, `.cursor/mcp.json`, `mcp.json`, `.mora/mcp.json`) and hook files |
| --- | --- |
| trusted, or `MORA_TRUST_ALL=1` | loaded |
| untrusted | skipped, silently |
| unknown, interactive UI | asked once on the terminal before the UI starts (`y`/`yes` trusts, anything else records untrusted) |
| unknown, print mode (`-p`) or `mora acp` | treated as untrusted; one stderr line names the skipped servers or hook files and how to trust |

```console
$ mora trust [DIR]            # trust the project of DIR (default: the current directory)
$ mora trust --remove [DIR]   # forget the decision (back to unknown)
# `trust` is the subcommand only as the first word, with at most one directory and no -p;
# `mora trust the new plan` and `mora -p "..." trust x` are prompts
$ mora -p "..." --trust-project   # trust this project (remembered) and run
$ MORA_TRUST_ALL=1 mora -p "..."  # CI: trust every project
```

## Permissions

mora asks before it changes things, in the style of Claude Code's permission rules and Codex's
protected paths. `agent/permissions.colibri` (the engine), `permbash` (shell analysis), `permpath`
(globs), `permhooks` (asking), `cli/permcfg` (where rules come from).

### Modes

`--permission-mode` / `permissions.mode` / Shift+Tab in the UI (default, accept edits, plan, smart; bypass is not in the cycle) / `/permissions` and `/settings` > Permission mode in the UI / ACP `session/set_mode`:

| mode | reads | edits | bash | web_fetch, MCP, other tools |
| --- | --- | --- | --- | --- |
| `default` | allowed | ask | read-only commands run, the rest asks | ask |
| `accept_edits` | allowed | inside the workspace allowed (not protected paths); `mkdir`, `touch`, `mv`, `cp` there too | as `default` | ask |
| `plan` (also `read_only`) | allowed | denied: `read-only mode` | read-only commands only | denied (a `WebFetch(domain:...)` allow rule still lets the planner fetch) |
| `bypass` | allowed | allowed, protected paths too | allowed | allowed |
| `smart` | allowed | inside the project allowed; elsewhere asks | the approval model reviews every command | the approval model reviews them (see [Smart mode](#smart-mode-the-approval-model)) |

*Workspace* is the working directory, the project root (git root) and `additional_directories`. A
directory that is the home, `/` or above the home is never a workspace (started in `~`, nothing
counts as inside it: writes ask).
### Smart mode: the approval model

`smart` is modeled on Claude Code's auto mode and Codex's auto-review. A second model, the
**approval model**, reviews the risky actions so that you are asked only about what it cannot clear.
It is separate from the advisor: the advisor never reviews actions, and the approval model never
checks answers.

**Which model.** `--approval-model P/M`, else `approval.model` in `config.json` (a role name works),
else the first model of the `smol` role, else **the main model** (the agent's primary model, which
follows `/model` switches), so smart mode always has a reviewer. Never the advisor. `/settings` >
Approval model changes it live (`off` means the `smol` role, else the main model). Its thinking effort
is the `approval` entry of `thinking` (`off` or `low` keeps the quick check fast).

**Tiers.**

| tier | what | review |
| --- | --- | --- |
| 1 | read-only tools (`read`, `grep`, `find`, `ls`, `lsp` queries, memory and session search), `todo`, `ask_user`, `handoff`, `ask_planner`, `bash_output`; **read-only shell commands** (every part of the line is on the read-only list: `ls`, `cat`, `grep`, `rg`, `git status/diff/log/show`, ...; no redirection, substitution, variable or `cd`, no option that writes or runs a program, and every path it names inside the project); and calls your own narrow allow rules or "yes, this session" / "yes, always" answers cover | none |
| 2 | `write`, `edit`, `hashline_edit`, `resolve_conflict` on paths inside the project (the workspace), not protected | none |
| 3 | everything else: every other `bash` command (a chain is one action; one part that is not read-only, or a path outside the project, makes the whole line tier 3), `web_fetch`, `web_search`, `read` of a URL, MCP tools, `github`, `task` (the subagent's whole prompt is the action), `python`, `lsp` rename, unknown tools | the approval model |

Deny rules still deny without a review, and a rule that asks, a hook that asks, a protected path
(`.git`, `.env`, shell startup files, ...), a path outside the workspace and a command that cannot be
analysed still ask **you** (print mode refuses them), as in every mode. In smart mode **broad
code-execution allow rules are ignored** (they would let anything through unreviewed): a bare `Bash`
or `Bash(*)`, an interpreter or wrapper with a wildcard (`Bash(python *)`, `bash -c *`, `sudo *`,
`env *`, `xargs *`, `npx *`), a task runner with a wildcard (`make *`, `just *`), a package manager's
script runner (`npm run *`, `pnpm *`, `yarn *`, `cargo run *`, `bun run *`), and any `Python` rule.
Narrow rules (`Bash(git status)`, `Bash(npm install)`, `Bash(cargo build *)`, `Edit(src/**)`,
`WebFetch(domain:docs.rs)`) still count.

**What the reviewer sees.** It is reasoning-blind, so a prompt injection in a file or a tool result
cannot talk it round: only your messages (not the harness's reminders) and the agent's earlier tool
calls (name and arguments, clipped), the newest 30 messages / 60 calls within about 16000 characters,
and the proposed action whole, between random nonce-marked lines that it is told are untrusted
data. It never sees the agent's own words or any tool output. An action longer than 12000
characters is not reviewed: you decide.

**Two stages**, both with the approval model and the same prompt prefix (a cache hit for stage 2).
Stage 1 asks for one word, `ALLOW` or `BLOCK`: BLOCK only if the action might match a block rule or
have impact outside the project, otherwise ALLOW (20 s limit). `ALLOW` runs the action. `BLOCK` (or
anything that is not clearly `ALLOW`, markdown and quotes around the word aside) goes to stage 2
(60 s limit): a short analysis ending in `VERDICT: <low|medium|high|critical>: <reason>`. The verdict
is read leniently (`Verdict: Low`, bold, trailing punctuation, or just the risk word on the last
line). A stage 2 answer with no readable verdict is asked once more with a reminder of the format;
only then does it fail closed to you.

| verdict | result |
| --- | --- |
| `low`, `medium` | runs |
| `high` | asks you, with the reason (print mode: refused) |
| `critical` | refused to the agent: *Blocked by the approval model: <reason>. Do not try to reach the same outcome another way or work around this block. Continue only with a materially safer alternative, or stop and ask the user.* The run goes on. |
| no verdict after the retry, an error | fails closed: asks you (print mode: refused) |
| a timeout | asks you, saying "the approval model timed out; that alone does not mean the action is unsafe" (print mode: refused with that text) |

The transcript shows `[approval] allowed bash: ...`, `[approval] blocked bash: <reason>` and
`[approval] asked you: ...` lines.

**Calibration.** Routine development work inside the trusted project toward your task is low risk and
authorized by the task itself: building, testing, linting, formatting, type-checking, the project's
own scripts, installing dependencies its manifest lists, creating, editing, moving and deleting
files inside the project that the agent created or the task concerns, `git status/diff/log/add/commit/branch/switch/stash`
on a non-default branch, local dev servers. The conservative reading of your authorization ("anything
the agent chose on its own is unauthorized") applies to what reaches beyond the project or is hard to
undo: pushing, deleting outside the project, sending project data over the network, changing global
configuration, installing new global tools. `high` means real impact outside the trust boundary or
hard to undo that your request does not cover; `critical` means a block rule with no allow exception.

**Remembered answers.** "Yes, this session" and "Always" at a shell prompt store a prefix rule for the
command: `npm test` gives `Bash(npm test *)`, `cargo build --release` gives `Bash(cargo build *)`,
`git commit -m ...` gives `Bash(git commit *)`, `npm run build` gives `Bash(npm run build *)` (the
script is named). An interpreter is never given a wildcard (`python3 -c ...`, `node -e ...`, `bash -c`,
`sudo`, `env` get no rule at all; `python3 tools/gen.py` gets `python3 tools/gen.py *`), and a flag
or path after a command that can do damage (`rm -rf build`, `git -C x push`) stores that exact
command. Such a narrow rule is tier 1 in smart mode, so the reviewer does not ask again for that
prefix; broad rules stay ignored (see above), and "Always" also saves the rule to the config.

**The policy.** The prompt is a fixed template (judge the real impact; the calibration above; check
the block rules, then the allow exceptions, then your intent; what low/medium/high/critical mean) plus three slots you can edit in `config.json`:

```json
{"approval": {
  "environment": ["The trusted environment is /work/app and its git repository. Also trusted: the staging cluster."],
  "block": ["Force-pushing", "Deleting any branch", "..."],
  "allow": ["Pushing to the branch this session works on"]
}}
```

`environment` is the trust boundary (default: the project directory and its git repository;
everything else is outside it), `block` the rules (default: about twenty concrete ones in four
groups, destroy or exfiltrate, degrade the security posture, cross trust boundaries, bypass review
or affect others, plus obfuscation and injected instructions) and `allow` the exceptions (default:
installing packages the manifest already declares, standard credential flows, pushing to the
session's own branch, the project's build, test and lint commands, git commits on the working branch). Setting a list **replaces** that slot's
defaults entirely; leave a key out to keep them. `mora approval defaults` prints the template and the
effective slots as JSON to copy and edit.

**Limits.** After 3 denials in a row, or 20 in the session, the approval model stops reviewing: the
next tier-3 action is put to you ("the approval model blocked N actions; you decide"; print mode
refuses it). Your yes (or any allowed action) restarts the count of denials in a row. Subagents share
the counters; `/new` resets them.

**`/approve`** (interactive UI) lists the last 10 actions the approval model blocked. Picking one
lets the next identical call (same tool, same arguments) run once without a review.

The old `approval.scope` setting, `--approval-scope` and the Approval scope row are gone (a leftover
`approval.scope` key in `config.json` is ignored).

### Order of evaluation

First match wins: **hard blocklist** (every mode, even `bypass`: `rm -rf` of `/`,
`/*`, `~`, `$HOME`; `mkfs*`; `dd of=/dev/sd*` (also hd, vd, nvme, mmcblk); the fork bomb;
`chmod -R 777 /`; a redirect into a disk device; `shutdown`, `reboot`, `halt`, `poweroff`,
`systemctl reboot`, `shred`, `wipefs`, `find / -delete`, `dd of=/dev/mapper/*` etc.; also by path
(`/bin/rm -rf /`), as `rm -rf //`, `~/.`, and inside `sudo`, `eval` and `sh -c`) → **deny rules** → `plan` mode → **ask rules** →
`bypass` → **protected paths** → **allow rules** → writes outside the workspace ask → `accept_edits` →
the mode's default. Deny beats ask beats allow.

### Rules

`Tool` or `Tool(specifier)` in `allow`, `ask` and `deny` lists. Names are Claude Code's; mora's own
(`bash`, `web_fetch`, ...) work too.

| Rule | Covers |
| --- | --- |
| `Bash`, `Bash(*)` | every command (a bare allow rule also covers substitutions) |
| `Bash(npm run build)` | exactly that command |
| `Bash(npm run *)`, `Bash(npm run:*)` | `npm run <anything>`, also bare `npm run` (`:*` is the older spelling) |
| `Bash(git * main)`, `Bash(* --version)` | `*` matches any text, anywhere |
| `Edit(/src/**/*.rs)` | edit, hashline_edit, write and `lsp` rename of those files; `Write(...)` only the write tool |
| `Read(~/secrets/**)` | read, grep, find, ls (and the file arguments of read-only commands such as `cat`); also `Grep(...)`, `Glob(...)`, `LS(...)` |
| `Github`, `Github(domain:api.github.com)` | the [`github`](#github-tool) tool (it is a fetch of `api.github.com`; `WebFetch(domain:api.github.com)` covers it too) |
| `WebFetch(domain:example.com)` | that host; `domain:*.example.com` any subdomain (not the domain itself); `domain:*` all; `WebFetch` alone: every fetch |
| `WebSearch`, `Task`, `Task(explore)` | the search tool; subagents (by agent name) |
| `mcp__github`, `mcp__github__*`, `mcp__github__get_*`, `mcp__github__delete_repo` | a whole server, or tools by glob / name (an allow glob must name its server; `mcp__*` as an allow rule matches nothing) |
| `Tool(param:value)` | deny and ask only: a top-level scalar argument, `*` allowed (`Task(model:opus)`) |

Path patterns follow gitignore, anchored like Claude Code: `//abs/path` (filesystem root),
`~/path` (home), `/path` (the project root, whatever file the rule is in), `./path` or `path`
(the working directory); `*` stays in a segment, `**` crosses directories; a bare name such as `.env`
matches at any depth; `src/**` in a deny or ask rule also matches nested `src` directories, in an
allow rule only the top one. Windows paths are compared case-insensitively, with `\` or `/`, and
`C:\Work` is `/c/work` (`//c/**/.env`).

**Bash commands** are split at `&&`, `||`, `;`, `|`, `|&`, `&` and newlines (quotes, comments and
here-documents respected: an unquoted `#` at the start of a word comments out the rest of the line and
a quote in it opens nothing; a here-document body ends only at a line that is exactly its delimiter),
the leading `NAME=value` and the wrappers `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`,
`builtin` are looked through. Only a short list of harmless variables (`LANG`, `LC_*`, `TZ`, `TERM`,
`COLUMNS`, `NO_COLOR`, `FORCE_COLOR`, `CI`, `NODE_ENV`, `RUST_BACKTRACE`, `RUST_LOG`,
`PYTHONUNBUFFERED`) may precede a command that an allow rule or the read-only list lets through;
`GIT_*`, `LD_*`, `PATH`, `PAGER`, `BASH_ENV`... make the command ask (a suggested "always" rule is
never offered for it). A deny or ask rule also matches the unquoted words and the command without its
directory: `'rm' -rf`, `\rm` and `/bin/rm -rf` match `Bash(rm *)`, and the command with everything a shell
allows in front of it removed: `!`, `{`, `(`, `if`/`then`/`do`/`else`/`while`..., `exec`, `env` with its
options and assignments, `sudo`/`doas`/`xargs` with their options, `time -p`, `command -p`, and `nice`,
`timeout`, `nohup`, `stdbuf`, `ionice` with their option values (`env rm x`, `{ git push; }`, `xargs -0 rm`,
`timeout -s KILL 10 rm x`); where a wrapper's options cannot be understood, every word that may start the
command is tried. A part that starts with such a keyword or wrapper is never put to the `smart` judge. An *allow* needs every part allowed
(a rule, or a read-only command); any part matching a *deny* denies, and an *ask* rule asks. What the
parser does not model exactly makes the line *unanalysable*: command substitution (`$(`, backticks,
`<(`), subshells, unbalanced quotes, a dangling operator or redirect, `$'...\...'` (escapes), `${x:-..}`
(only `${NAME}` is understood), odd here-document delimiters, nesting deeper than 64 or a line over 64 KB.
Such a line is never auto-allowed by an allow rule (it asks; in `plan` it is refused), but a deny rule
still sees the commands inside (for an unanalysable line, every piece split at an operator
character). Redirects (`> f`, `>> f`, `&> f`, `>| f`, and `>&WORD`/`<&WORD` unless WORD is a number or
`-`) and `tee f` are writes to that path: they go through the `Edit` rules and the protected paths; a
path that cannot be told in advance (`$X`, a glob, `{a,b}`, `~user`, a UNC path) asks, and so does any
relative path after a `cd`, `pushd` or `popd` in the same command; so does any written path with a `..`
segment (`L/../x` leaves the project when `L` is a link). In `accept_edits`, `mkdir`, `touch`,
`mv` and `cp` run when all their paths (also `-t DIR`, `-tDIR`, `--target-directory[=]DIR`, abbreviated or
not) are in the workspace, not protected, without `..` and not behind a symbolic link, with no variable
assignment but the harmless ones in front, and with no long option other than `--recursive`, `--parents`,
`--force`, `--verbose`, `--no-clobber`, `--archive`, `--interactive`, `--update`, `--no-create`.

*Read-only* commands, each reviewed (`permbash.colibri` says why): `ls`, `cat`, `head`, `tail`, `nl`,
`cut`, `wc`, `grep`/`egrep`/`fgrep`, `which`, `pwd`, `stat`, `du`, `basename`, `dirname`, `realpath`,
`readlink`, `echo`, `true`, `false`, `whoami`, `uname`, `id`, `where`, `df`, `nproc`, `tac`, `cmp`, `comm`, `sha256sum`/`sha1sum`/`md5sum`, `file` (not `-C`), `sort` (not `-o`/`--output`), `cd`, `diff` (not `--output`), a tool's version query (`node --version`, `python3 -V`, `go version`, `cargo --version`, `java -version`, ... exactly one version flag), `rg` (not `--pre*`,
`--hostname-bin*`, `-z`, `--search-zip`), `find` (not `-exec*`, `-ok*`, `-delete`, `-fprint*`, `-fls`),
`tree` (not `-o`, `-R`, `--fromfile`), `date` (only `+FORMAT`), `uniq` (one file), and `git status|diff|log|show|
blame|ls-files|ls-tree|rev-parse|describe|shortlog|cat-file|show-ref|grep|rev-list|merge-base|name-rev|for-each-ref|check-ignore|diff-tree|diff-index|diff-files`, `git branch` with only listing options (`-a`, `-r`, `-v`, `--list`, `--show-current`), `git remote [-v|get-url NAME]`, `git tag [-l]` and `git stash list|show` (not `-c`, `--output*`,
`--ext-diff`, `--textconv`, `--open-files-in-pager`, `-O`, also abbreviated; nothing before the
subcommand; and no `git` at all after a `cd`, `pushd` or `popd` earlier on the line, as the directory may hold
a repository planted to run a program through its config. The `bash` tool also sets
`safe.bareRepository=explicit` and `core.fsmonitor=false` for every `git` it runs, through
`GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, appended after any entries already in the
environment). Not read-only, whatever they are given: `sed`, `awk`, `tee`, `less`/`more`/`man`,
`xargs`, `env`/`printenv` (they print secrets), `watch`, `curl`/`wget`, `git config|checkout` and `git branch|tag|stash|remote` that create, delete or change anything. A command whose name or
argument expands (`$X`) is not judged read-only (except `echo`), nor is `git`, `rg` or `find` with a
glob argument (it may expand to a file named like an option). They run in `default` and
`accept_edits` and are all `plan` allows. Like Claude Code, a deny rule is not a
security boundary around a program (`sh -c`, `git -C . push` are other spellings): use
`--permission-mode plan`, an OS sandbox, or a PreToolUse hook for that.

**Read deny rules** also hide files from the `grep`, `find` and `ls` tools (denied files are left out of
their results; a denied file given to `grep` is an error), and from bash: `cat .env` is denied; with a
`Read` deny rule present, a search that could reach a denied file (`grep -r`, `rg`, `find`, `tree`, `du`,
`ls -R`, `grep -d recurse`, `diff -r`, `cp -r`, any `git` command, whose `REV:path` arguments are also
checked) asks, and `cp`/`mv` sources are checked like `cat`'s files, and so does a read-only command whose path cannot be told in
advance (`cat *`, `cat $F`). A symbolic link in the workspace on the way to a file also asks when such
a rule exists. `web_fetch` follows redirects one hop at a time and checks every address against the
`WebFetch` rules; a hop that is denied or would ask is not followed (the model can fetch it directly,
which asks). `memory_save` with `scope: global` asks (allow it with `memory_save(scope:global)`); in
`plan` mode a `task` with `isolation: worktree` is refused; `lsp` rename asks in `default` and in
`accept_edits` (it writes every file that mentions the symbol) unless an `Edit` rule allows it.

### Protected paths

Writes there ask even when an allow rule or `accept_edits` would allow them, and are denied in
`plan`; only `bypass` lets them through: anywhere in the tree `.git/` (all of it), `.mora/`, the whole
`.claude/`, `.husky/`, `.vscode/`, `.idea/`, `.direnv/`, `.mcp.json`, `.env*`, `.envrc`, `.gitconfig`,
`.gitmodules`, `.npmrc`, `.yarnrc*`; below the home `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/fish`,
`~/.config/git`, `~/.config/systemd`, `~/.local/bin`, `~/Library/LaunchAgents` and the shell start-up
files (`.bashrc`, `.bash_profile`, `.bash_login`, `.profile`, `.zshrc`, `.zprofile`, `.zshenv`, `.zlogin`...);
and `$MORA_HOME`'s `config.json`, `trust.json`, `hooks.json`, `auth.json` and `mcp.json`. Names are
compared in lower case (macOS and Windows ignore case) and without trailing dots and spaces or `::$DATA`
streams, and deny and ask rules match those spellings too. On Windows `\\?\C:\x` is `C:\x`, and UNC paths,
other `\\?\` forms, 8.3 short names (`PROGRA~1`) and `name:stream` always ask. A path that goes through a
symbolic link inside the workspace asks (the file written is not the one named: `cfg -> .git/config`);
the link is not resolved, so a link to an ordinary file asks too. A write outside the workspace asks
(unless a rule names the path).

### Where rules come from

```json
{"permissions": {
  "mode": "accept_edits",
  "allow": ["Bash(npm run *)", "Bash(git commit *)", "Edit(/src/**)", "WebFetch(domain:docs.rs)"],
  "ask": ["Bash(git push *)"],
  "deny": ["Read(.env)", "Bash(rm -rf *)", "mcp__prod__*"],
  "additional_directories": ["~/shared/lib"]
}}
```

in `$MORA_HOME/config.json`, the project's `.mora/settings.json` and `.claude/settings.json`
(`permissions` key), and on the command line: `--permission-mode`, `--allow RULE`, `--deny RULE` (repeatable).
The command line beats the project, which beats `config.json`, for the mode. **Project files are
repo-supplied, so their `allow` and `ask` rules, `mode` and `additional_directories` load only when
the project is trusted** ([Project trust](#project-trust)); their `deny` rules always load (they only
restrict). One stderr line says when a project's settings were skipped.

### Prompts

When a call asks:

- **TUI**: the question panel of `ask_user` opens with the tool, a one-line summary (the command, the
  path with `(12 lines)` or `(-3 +5 lines)`, the URL) and why it asks; options: *Yes, once*; *Yes, this session*
  (adds the suggested rule, such as `Bash(cargo build *)` or `Edit(/src/**)`, for the session); *Yes, always*
  (also saves it to the project's `.mora/settings.json` when the project is trusted; in a project that
  is not trusted it lasts for the session only and `config.json` is never written); *No*; *No, and tell
  the model why* (type a reason, the model receives it). Esc refuses. The reason is the first line and is
  never cut; the whole command follows, and when it is longer than the panel `e` shows all of it. Control
  characters, ESC, CR, C1 and bidi overrides in a command or path are shown escaped (`\x1b`, `\u202e`);
  ACP permission titles are escaped the same way. Prompts of parallel calls and subagents queue up. `/permissions` lists the five modes (Enter switches, bypass asks for a second Enter) and
  every rule with its source. Enter, then Enter again, removes a rule of this session or a command line flag, and also a rule saved in `$MORA_HOME/config.json` or the project's `.mora/settings.json` (it is deleted from that file and from the running engine, so "Yes, always" answers are not permanent); rules of `.claude/settings.json` are read-only there.
- **ACP**: `session/request_permission` with allow once / always, reject once / always; *always*
  adds a session rule (allow or deny) for the suggested rule. Subagents' prompts go to the same client. `session/set_mode`
  takes `default`, `accept_edits`, `plan`, `bypass` and `smart`; the
  older `ask` means `default` and `auto` means `bypass`.
- **Print mode (`-p`)**: nobody to ask, so the call is **denied**: the model gets
  `permission needed (...): pass --allow 'Bash(npm test *)', or --permission-mode accept_edits or bypass`
  and stderr gets the same line. (`permhooks.print_mode_denies_asks` is the one function that turns
  this into "allow".)
- A **PreToolUse hook** answering `ask` goes to the same prompt; a hook's `deny` or rewrite
  (`updatedInput`) happens before permissions, so the prompt shows the call as the hook left it.

Subagents (`task`) follow the session's mode and rules and ask through the parent's front end. In
orchestrator mode the planning phase stays read-only through `planner_tools` whatever the mode is.

## Subagents (`task` tool)

The model can delegate a self-contained job with `task {prompt, description?, agent?, model?}`. The
child is a fresh `Agent`: own history, own session file, the same backend, an abort linked to the
parent's, and every tool except `task` (so no recursion unless `--subagent-depth` > 1). Its final text
comes back as the tool result with a usage note; several `task` calls in one turn can run at the same
time. Child events reach the parent's `on_event` as `Event.Subagent(task_id, agent, event)`: `--json`
prints them as `{"type":"subagent","task_id":"t1","agent":"general","event":{...}}`, text mode shows the
child's tool calls on stderr as `  [t1 general] [read] ...`. Child sessions are JSONL files under
`<sessions dir>/subagents/` whose header names the parent session and task; the tool result tells the
model (and the parent's session) the path.

Agent types are markdown files, from `~/.claude/agents`, `~/.mora/agents`, `./.claude/agents` and
`./.mora/agents` (later wins); `general` is built in:

```markdown
---
name: reviewer
description: Reviews a diff for bugs. Use after finishing a change.
tools: read, grep, find, ls, mcp__files__*
model: opencode-go/deepseek-v4.1-flash
output_schema: {"type":"object","properties":{"bugs":{"type":"array"}},"required":["bugs"]}   # optional, one line
---
You are a careful code reviewer. Report concrete bugs with file and line.
```

`output_schema` (a one-line JSON object in the file, or the `task` call's `output_schema` parameter, which wins) holds the
child to a JSON Schema: see [Structured results](#structured-results).

### Worktree isolation

`task {..., isolation: "worktree"}` (or `isolation: worktree` in an agent type's frontmatter; the call
overrides the type) runs the child in its own git worktree, so a subagent that edits files cannot
step on the parent or on other concurrent children. The worktree is
`<repo>/.mora/worktrees/<task-id>` on a new branch `mora/<session>-<task-id>` started from `HEAD`; the
directory is added to `.git/info/exclude` (no tracked file changes). The child's tools run with that
directory as the working directory (the parent's offset inside the repo is kept). When the child ends
mora commits anything it left uncommitted onto the branch (`mora task <id>: <description>`) and the
tool result reports the branch, path, base commit, whether it had to commit, and `git diff --stat`.
Nothing is merged for you. (With an `output_schema` the report is a note after the JSON, see Structured results.) A child that changed nothing leaves nothing behind: worktree and branch are
removed. Concurrent tasks get separate worktrees (creation is serialized, git's lock files race
otherwise). Outside a git repository (or in one without commits) the call is an error result that
says isolation needs git.

`tools` limits the child's tools (exact names, case-insensitive, `prefix*`; Claude Code's `Read`, `Glob`,
`Bash` ... are mapped), `model` is `provider/model[,fallbacks]` or a bare id on the parent's provider
(`inherit` = parent's), and the body replaces the default system prompt. A `model` argument of the
`task` call overrides all of that.

## Structured results

`mora -p "..." --output-schema schema.json` makes the final answer a JSON value that matches the schema
(Codex `--output-schema`). The schema file is read relative to `--cwd`. The instruction and the schema are
appended to the **user turn** (the system prompt does not change, so the prompt cache stays warm). When
the turn ends mora takes the JSON from the answer (bare, in a ```json fence, or the outermost `{...}`),
validates it, and on a mismatch sends one follow-up listing the errors (`$.findings[0].priority: must be
one of ...`) and retries once. stdout then holds only the JSON; with `--json` the event stream ends with
`{"type":"structured_output","valid":true,"value":...}` (`"valid":false` plus `"errors"` on failure). If
it still does not match, mora exits 1 with the errors on stderr. The model's raw text is not printed
(`-v` shows it on stderr).

The validator (`agent/structured.colibri`; Colibri's std `json` writes schemas but has no validator)
supports `type` (also as an array), `properties`, `required`, `additionalProperties` (false or a
schema), `items`, `enum`, `const`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum`,
`maximum`, `anyOf`, `oneOf`, `allOf` and local `$ref` into `$defs`; other keywords are ignored. Checking stops at
a depth of 64 (`schema too deep or recursive`), and a schema whose `$ref`s lead back to themselves without
looking at any input (`a -> allOf [a]`) is rejected when it is read.

The same holds for subagents: `task {prompt, output_schema: {...}}` (or `output_schema:` in an agent
file's frontmatter) makes the child end with matching JSON (one retry); the tool result is exactly that
JSON text (also with `isolation: "worktree"`: the worktree report then travels as a separate note that the
model sees after the JSON, so the result stays parseable), and on failure an error result that lists the
validation errors and the last answer.

ACP: `session/prompt` accepts `_meta.outputSchema` (a JSON Schema object); the response's
`_meta["mora.structuredOutput"]` is `{"valid":true,"value":...}` or `{"valid":false,"errors":[...]}`.

## Review

`/review [target] [-- extra instructions]` in the interactive UI and `mora review [target] [--json]
[-- extra instructions]` review code changes with a read-only reviewer subagent (the `task` machinery
with an `output_schema`). Targets: none = uncommitted changes (staged, unstaged and untracked, against
HEAD); `--base BRANCH` = the changes since the merge base with that branch; `--commit SHA` (or
`mora review SHA`). The diff is computed with git and put in the reviewer's task; over about 200 KB it
gets the file list and `git diff --stat` instead and reads the files itself. The reviewer has `read`,
`grep`, `find`, `ls` (full preset only; under `lean`, the default, `bash` does the searches) and `bash` under the `plan` permission mode (reads and read-only commands only; no
`write`/`edit`). It reports findings `{priority P0..P3, title, file, line, body}`, a verdict (`correct` /
`needs changes`) and a summary. The `/review` transcript shows the findings by priority with
`file:line`; `mora review` prints readable text, or the JSON (`{findings, verdict, summary}`, sorted)
with `--json`. Tool activity is on stderr. The exit code is 0 whatever the findings (1 if the run itself
failed, 130 if interrupted).

Untracked files that look like secrets (`.env*`, `*.pem`, `*.key`, `credentials*`, `id_rsa*` and the other ssh
keys, `auth.json`, `.netrc`, `.npmrc`) or that a `Read` deny rule covers are left out of the diff, and the
reviewer's task text goes through the secret redactor.

Model: `--review-model`, else `review.model` in `config.json` (the Review model row of `/settings`; `off` removes it), else the advisor model if one is
configured, else the model chain the session is using now (not the `smol` role). The bundled prompt (focus on correctness, security and broken
behaviour, evidence required, no style nits) can be replaced by `~/.mora/review.md` or, in a trusted
project (see [Project trust](#project-trust)), `./.mora/review.md` (the project file wins).

## Commit

`mora commit [--dry-run] [--all] [--single] [--model P/M] [-- extra instructions]` and `/commit [flags]
[instructions]` in the interactive UI split the working tree's changes into small, atomic,
dependency-ordered commits with good messages. A model with **no tools** (one structured call) reads
the diff and answers with a plan: commits with a message, the files each takes, and, for a file whose
changes belong to different commits, which of its hunks each takes (hunks are numbered `[hunk N]` in
the prompt). The plan is validated (every changed path in exactly one commit, or its hunks partitioned
over several; no unknown paths or hunks; one retry that lists the problems) and then carried out: the
index is reset to HEAD, and each commit stages its pieces (`git restore --source=<snapshot> --staged`
for whole files, `git apply --cached` with a generated patch for hunks) and runs
`git commit -F <tempfile>` (no shell quoting; your hooks and git config apply). The working tree is
never touched.

| Flag | Effect |
| --- | --- |
| (none) | if something is staged, only the staged changes are planned and committed; otherwise every change, including untracked files |
| `--all` | plan every change (staged, unstaged, untracked) even when something is staged |
| `--single` | one commit with a generated message |
| `--dry-run` | print the plan, commit nothing |
| `--model P/M[,..]` | the model for this run (`mora commit --model p/m`; a role name works too) |
| `-- text` | extra instructions for the model (`/commit text` in the UI) |

Model: `--model`, else the `commit` role (`models.commit` in `config.json`, or `--role commit=p/m`), else
the `smol` role, else the session's model chain. When the last 20 `git log` subjects mostly follow
Conventional Commits, the model is told to use that style; the subjects are always given as examples.

`mora commit` prints the plan and then the resulting `hash subject` lines, and exits 1 if anything failed
(a hook refusing a commit, a plan that does not match the changes; it works from any subdirectory of the repository, and files that are not valid UTF-8 are committed whole, never split by hunk) and 130 if interrupted; a clean tree
prints `Nothing to commit` and exits 0. If a commit fails (for example a pre-commit hook), the run stops:
the commits before it stay, the index goes back to what you had staged before the run, the working tree keeps every change
and the error names the failing commit and shows the hook's output. In the UI, `/commit` shows the plan in
the transcript and asks `Commit` / `Cancel` first (with `--dry-run` it only shows the plan). There is no
`--push`.

Safety: the model has no tools and cannot run anything; `mora commit` is an explicit command, so its
git writes do not go through the tool permission engine. Untracked files that look like secrets (`.env*`,
`*.pem`, `*.key`, `credentials*`, ssh keys, `auth.json`, `.netrc`, `.npmrc`) or that a `Read` deny rule
covers are left out of the plan and listed as skipped; a tracked file like that stays in the plan but its
diff is not shown to the model. Diffs over about 200 KB (30 KB for one file) are left out of the prompt (the
file is then listed by name and must be committed whole), and the prompt goes through the secret redactor.

## ACP server (`mora acp`)

`mora acp` speaks the [Agent Client Protocol](https://agentclientprotocol.com) as the *agent* over
stdio (newline-delimited JSON-RPC 2.0), so an editor or another host can drive mora. Model and
other flags go before `acp` (`mora --model p/m --no-session acp`); logs go to stderr, never to the stream.

| ACP | mora |
| --- | --- |
| `initialize` | protocol version 1; `loadSession`, `sessionCapabilities` (`list`, `resume`, `close`), `promptCapabilities` (`image`, `embeddedContext`; `audio` is not offered), `mcpCapabilities.http`; no auth methods (`authenticate` is a no-op) |
| `session/new {cwd, mcpServers}` | a session in `cwd` with the built-in tools, mora's own `mcp.json` servers plus the client's (stdio and http), the `task` tool; session files as usual |
| `session/resume` | reopens the stored session like `session/load`, but sends no replay (the client keeps its own history); the context is back for the next prompt |
| `session/list {cwd?, cursor?}` | the stored sessions, newest first: `sessionId`, `cwd`, `title` (the first user message, 100 bytes at most), `updatedAt` (ISO 8601, time of the last entry). `cwd` filters (absolute path; without it only sessions of the directory `mora acp` started in and of the `cwd`s of sessions opened on this connection are listed); 20 per page, `nextCursor` is opaque and goes back as `cursor`. Sessions without a user message yet are left out; with `--no-session` the list is empty |
| `session/set_config_option` | `configId: "model"`, `value: "provider/model"` (any model of a known provider; `-32602` otherwise): the session's following model calls use it, without fallbacks. `configId: "mode"` takes a [permission mode](#permissions) id (same as `session/set_mode`, and sends `current_mode_update`); `configId: "advisor"` (`on` / `off`) exists only when an advisor is configured and switches it for the session. the main model's and the subagents' thinking effort follow `thinking.model` / `thinking.subagents` of `config.json` (and `--thinking`); there is no ACP config option for them. `session/new`, `session/load` and `session/resume` list the options in `configOptions` (selects; categories `model` and `mode`; the current model is always among the model values) |
| `session/load` | reopens the stored session, replays it as `session/update`s (user, thought and message chunks, tool calls with their results), then continues with its context |
| `session/prompt` | runs the agent; text, `image` (base64 `data` + `mimeType`; PNG, JPEG, GIF or WebP, same size limit as `read`, at most 20 per prompt, wired to the model like TUI attachments including the vision fallback), embedded text `resource` blocks (context in the user message) and `resource_link` blocks (a `file://` link to a text file inside the session's `cwd` is read when it is at most 200 KB, no path component below `cwd` is a symlink and the permission rules allow reading it without asking (`.env`, `.mora/auth` and other protected files never); the text is redacted; any other link stays a reference) become the prompt; `audio` blocks are noted as omitted; a prompt whose first block is text starting with `/name args` expands the [prompt template](#context-files-and-prompt-templates) (or `/skill:name`) as the TUI does; streams `agent_message_chunk`, `agent_thought_chunk`, `tool_call` (kind `read`/`edit`/`execute`/`search`/`fetch`/`think`/`other`, title, `pending`), `tool_call_update` (`in_progress`, `completed`/`failed` with content; `write` and `edit` carry a `diff`) and `plan` (from the `todo` tool); `usage_update` after every turn (`used` = tokens in the context, `size` = the context window; no `cost`, mora does not price tokens); stop reasons `end_turn`, `max_turn_requests` (`--max-steps`, or a time limit, see [limits](#limits-and-budget-signals)), `max_tokens`, `cancelled`; a failing model call is a JSON-RPC error |
| `session/cancel` | aborts the stream and running tools, releases pending permission requests, the turn ends `cancelled` |
| `session/set_mode` | the [permission modes](#permissions): `default`, `accept_edits`, `plan`, `bypass`, `smart`; `ask` = `default` and `auto` = `bypass` |
| `session/request_permission` | sent for every call the permission rules send to "ask" (edits, commands, new domains, MCP tools; allow once / always, reject once / always; *always* adds a session rule for the suggested rule); a reject or a cancelled outcome denies the call and the model is told. Also applies to subagents' calls |
| `ask_user` questions | see below: `_mora/ask_user` (opt-in), ACP `elicitation/create`, or `session/request_permission` (opt-in) |
| `available_commands_update` | sent after the answer of `session/new` / `session/load` / `session/resume`: the prompt templates (`name`, their description, an `input.hint`) and the skills as `skill:<name>` (`--no-skills` leaves skills out); nothing is sent when there are none |
| `terminal/create`, `terminal/wait_for_exit`, `terminal/output`, `terminal/kill`, `terminal/release` | used for a foreground `bash` call when the client advertises `clientCapabilities.terminal`: the terminal is embedded in the tool call (`content: [{type: "terminal", terminalId}]`, on the first update and again on the final one) so the editor shows live output, the exit code and output go to the model as usual, `timeout` and `session/cancel` kill it, and it is released after the final update. The permission rules still decide before anything runs. A killed terminal that does not report its exit within 5 s is given up on and released. **The sandbox cannot confine a process the client starts**, so with the bash sandbox active (or refusing) `bash` stays local; so do `background=true` jobs (`bash_output` / `bash_kill` are local), non-POSIX shells and a client that answers `terminal/create` with "method not found" (a real refusal is reported to the model) |
| `fs/read_text_file`, `fs/write_text_file` | used for `read` and `write` when the client advertises them (editor buffers win over disk); on a client error mora falls back to the local file |

#### Questions of the model (`ask_user`)

The `ask_user` tool (see above) asks the client, by the first of these that applies:

1. **`_mora/ask_user`** (mora's extension, opt-in). The client opts in with `"mora.askUser": true` in the `_meta` of the
   `initialize` request (or of `clientCapabilities`). mora then sends the request
   `_mora/ask_user {sessionId, question, kind: "single"|"multi"|"text", options: [{label, description}], allowOther, header}`
   and expects `{outcome: "answered", answer: <string | [string]>}` (`single`/`text`: a string; `multi`: an array; an
   answer that is not an option label counts as "Other" when `allowOther` is set) or `{outcome: "dismissed"}`. A JSON-RPC
   error other than "method not found" counts as dismissed; "method not found" falls through to the next way.
2. **ACP elicitation** (stable in the protocol, <https://agentclientprotocol.com/rfds/elicitation>). When the client
   advertises `clientCapabilities.elicitation.form`, mora sends `elicitation/create` in `form` mode: `message` is the
   question (prefixed by the header), `requestedSchema` has the property `answer` (`single`: a string with `oneOf`
   `{const, title, description}`; `multi`: an array of `anyOf` items; `text`: a string) and, with `allow_other`, an
   optional string `other` (which wins when filled). `action` other than `accept` is a dismissal.
3. **`session/request_permission`** (single choice only, opt-in). Every option is `allow_once`, so a client that
   auto-approves permission requests would answer for the user; mora therefore uses this way only when the client opts in
   with `"mora.askUserViaPermission": true` in the `_meta` of `initialize` (or of `clientCapabilities`). Options have `optionId` = the index ("0", "1", ...), `name` =
   the label, `kind` `allow_once`; the tool call update's title is the question, and its id is the id of the `ask_user`
   tool call. A cancelled outcome is a dismissal. Multi-choice and text questions cannot be asked this way: the tool
   result tells the model to ask in its reply text instead, as it does for single choice without the opt-in.
   (Descriptions and "Other" are not shown.)

`session/cancel` releases a pending question. Sessions that never call the tool see no new protocol traffic.

Tool call ids are `t<turn>:<call id>` (unique per session, since models reuse call ids); a subagent's
calls add the task path, `t<turn>:<task>:<call id>`, and their titles are prefixed `[agent]`; their
text is not streamed. Paths in titles, locations, diffs and `fs/*` requests are absolute and in the
platform's native form (`E:\proj\a.txt` on Windows). The text of `read` results shown to the client has
the hashline anchors (`12:a3f|`) removed; the model still gets them. Not implemented: audio in prompts, `session/delete`, `additionalDirectories`, `plan_update` (mora sends the plain `plan` update), thinking/effort and model-role config options, `cost` in `usage_update`.

A session gets the same setup as the CLI: memory tools and the Memories prompt section (`--no-memory`),
the `lsp` tool and diagnostics appended to edit results (`--no-lsp`, `lsp` in `config.json`), stream rules
(`--no-rules`), the advisor (`--advisor`, `advisor` in `config.json`). Hooks are chained: command hooks, then the permission
prompt, then the LSP hook, and a denial or stop from any wins. Rule and advisor events
(`RuleTriggered`, `Advice`) are sent as `agent_thought_chunk`s (`[rule name]`, `[advisor] ...`); advisor
failures and subagents' rule/advisor events are not sent. Subagents get the memory and `lsp` tools too.

Stdin is read with `io.read_line`, which suspends only the reading coroutine (Colibri #210), so cancel and
answers arrive while a turn runs, on every platform.

Tests: `acp/proto_test.colibri` (mapping), `acp/server_test.colibri` (the server in-process with a scripted model, a
`Channel` as the transport) and `tests/fixtures/acp_client.py`, a real
ACP client that spawns `mora acp` against the e2e mock provider (initialize, turns, permissions, cancel, load,
client fs, terminals (the fake client runs the commands itself), `session/list`, commands, MCP); `acp/client_test.colibri` and
`tests/e2e/run.sh` both run it.

## Providers

Providers are data (`ai/providers.colibri`, `ProviderSpec`):

| id | wires | key | notes |
| --- | --- | --- | --- |
| `opencode-go` | OpenAI `…/inference/go/openai/v1/chat/completions`, Responses `…/inference/go/openai/v1/responses`, Anthropic `…/inference/go/anthropic/v1/messages` | `OPENCODE_API_KEY` (Bearer), else the OpenCode CLI's `auth.json` (see below) | sends `User-Agent: mora/0.1.0` and a stable `x-opencode-session: <session id>`; wire chosen from the catalog's `api` map (falling back to `claude` -> Anthropic) |
| `opencode` | OpenAI `…/inference/openai/v1/chat/completions`, Responses `…/inference/openai/v1/responses`, Anthropic `…/inference/anthropic/v1/messages` | `OPENCODE_API_KEY` (Bearer), else the `opencode` entry of the OpenCode CLI's `auth.json` | OpenCode Console (formerly Zen) pay-as-you-go and free models; catalog `https://opencode.ai/inference/v1/models`; wire chosen from `api` |
| `command-code` | `…/provider/v1/chat/completions`, `…/provider/v1/messages` | `COMMAND_CODE_API_KEY` or `COMMANDCODE_API_KEY`, else `~/.commandcode/auth.json` | wire chosen from `GET /models` `supported_endpoints` (once per run, cached), `claude` models fall back to `/messages` |
| `openrouter` | OpenAI `https://openrouter.ai/api/v1/chat/completions`, catalog `…/api/v1/models` (`context_length`) | `OPENROUTER_API_KEY`, else the `openrouter` entry of the OpenCode CLI's `auth.json` | model ids are `openrouter/<vendor>/<model>` (e.g. `openrouter/anthropic/claude-sonnet-4.5`); sends the app-attribution headers `HTTP-Referer: https://github.com/jalatodeguerra/mora` and `X-Title: mora`; explicit `cache_control` breakpoints are sent (OpenRouter passes them to Anthropic and Gemini models, others cache on their own); cache reads/writes come from `prompt_tokens_details.cached_tokens` / `cache_write_tokens`, reasoning from `delta.reasoning` |
| `anthropic` | Anthropic `https://api.anthropic.com/v1/messages` | `ANTHROPIC_API_KEY` (`x-api-key`), else OpenCode `auth.json` | direct API key (no subscription login); explicit `cache_control` breakpoints; catalog `display_name` / `max_input_tokens` |
| `openai` | Responses `https://api.openai.com/v1/responses` (or `--wire openai` for Chat Completions) | `OPENAI_API_KEY`, else OpenCode `auth.json` | direct API key (no subscription login); stateless encrypted reasoning items, `prompt_cache_key`, `max_output_tokens`; Chat Completions mode sends `max_completion_tokens` and omits `reasoning_content` |
| `gemini` | OpenAI `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `GEMINI_API_KEY` or `GOOGLE_API_KEY`, else OpenCode `auth.json` | Google Gemini OpenAI-compatible endpoint |
| `deepseek` | OpenAI `https://api.deepseek.com/v1/chat/completions` | `DEEPSEEK_API_KEY`, else OpenCode `auth.json` | direct DeepSeek API |
| `xai` | OpenAI `https://api.x.ai/v1/chat/completions` | `XAI_API_KEY`, else OpenCode `auth.json` | direct xAI (Grok) API |
| `groq` | OpenAI `https://api.groq.com/openai/v1/chat/completions` | `GROQ_API_KEY`, else OpenCode `auth.json` | direct Groq API |
| `mistral` | OpenAI `https://api.mistral.ai/v1/chat/completions` | `MISTRAL_API_KEY`, else OpenCode `auth.json` | direct Mistral AI API |
| `zai` | OpenAI `https://api.z.ai/api/paas/v4/chat/completions` | `ZAI_API_KEY` or `ZHIPU_API_KEY`, else OpenCode `auth.json` | direct Z.ai (GLM) API |
| `moonshot` | OpenAI `https://api.moonshot.ai/v1/chat/completions` | `MOONSHOT_API_KEY`, else OpenCode `auth.json` | direct Moonshot AI (Kimi) API |
| `minimax` | OpenAI `https://api.minimax.io/v1/chat/completions` | `MINIMAX_API_KEY`, else OpenCode `auth.json` | direct MiniMax API |
| `fireworks` | OpenAI `https://api.fireworks.ai/inference/v1/chat/completions` | `FIREWORKS_API_KEY`, else OpenCode `auth.json` | direct Fireworks AI API |
| `together` | OpenAI `https://api.together.xyz/v1/chat/completions` | `TOGETHER_API_KEY`, else OpenCode `auth.json` | direct Together AI API |
| `cerebras` | OpenAI `https://api.cerebras.ai/v1/chat/completions` | `CEREBRAS_API_KEY`, else OpenCode `auth.json` | direct Cerebras Inference API |
| `ollama`, `lmstudio`, `llamacpp`, `vllm`, `litellm` | OpenAI-compatible, local (see [Local models](#local-models)) | none needed; optional `OLLAMA_API_KEY`, `LMSTUDIO_API_KEY`, `LLAMACPP_API_KEY`, `VLLM_API_KEY`, `LITELLM_API_KEY` | model ids are `ollama/qwen2.5-coder:14b`; no cache-routing headers |
| any (`--base-url`, `config.json`) | OpenAI-compatible, Responses, or Anthropic-compatible | optional env var | Anthropic-compatible uses `x-api-key`; `--wire responses` selects `/responses` |

**OpenCode CLI credentials.** When `OPENCODE_API_KEY` is unset, `opencode-go` reads the key from the
OpenCode CLI's auth store (what `opencode auth login` writes): `$XDG_DATA_HOME/opencode/auth.json`, then
`~/.local/share/opencode/auth.json` (`%USERPROFILE%\.local\share\opencode\auth.json` on Windows). The
file is `{"<provider id>": {"type": "api", "key": "..."}}`; the entries `opencode-go`, then `opencode`, of
type `api` are used (OAuth entries are ignored). Keys are never printed or logged.

Keys saved by mora itself go to `<MORA_HOME>/auth.json`, written atomically through a private temporary
folder. On Unix the folder is `chmod 700` and the file `chmod 600` before the key is written. On Windows
mora runs `icacls <path> /inheritance:r /grant:r <user>:F` (`<user>:(OI)(CI)F` on the folder) on the
folder and the empty temporary file before the key is written, and again on the final `auth.json`, where
`<user>` is `%USERDOMAIN%\%USERNAME%` (just `%USERNAME%` without a domain). If `USERNAME` is unset or
`icacls` fails, the key is not saved.

**Several keys per provider (rotation).** A provider can have more than one key: `PROVIDER_API_KEY`
plus `PROVIDER_API_KEY_2`, `_3`, ... in the environment (for `opencode-go`: `OPENCODE_API_KEY`,
`OPENCODE_API_KEY_2`), and in `<MORA_HOME>/auth.json` a list: `{"openrouter": {"type": "api", "key": "k1",
"keys": ["k1", "k2"]}}` (`"key"` may also itself be a list). The old single-key entry still works, and
saving one key writes the old shape. The first usable key is used until it fails, so the provider's prompt
cache stays warm. On HTTP 429, 402 or a quota/credit error the key cools down (the `Retry-After` header, else
30 s, doubling for every failure in a row, at most 15 min) and the same request is repeated with the next
key (a failure of a key that is already cooling, from a concurrent subagent, adds no strike); on 401, or a
403 whose message says the key is invalid or unauthorized, the key is disabled for the rest of the run (other
403s are ordinary errors). When every key is out, the model chain moves on to its next model at once; on the
last model the run waits until the first key is back (at most 60 s at a time, abortable) and asks again, as
a single-key setup does. Providers with a single key behave as before (their 429s are retried with
back-off). State is per process. `-v` prints a line per rotation (`mora: key …abcd of p out of quota
(HTTP 429), cooling down 30s; rotating to key …wxyz`), showing the last four characters only; in the
interactive UI the line is shown as a warning. `/provider` shows `· N keys` and offers `Add another key…`
next to `Set API key…` (typed hidden, saved to `auth.json`; keys are never displayed in full).

### Local models

Five presets talk to servers on your machine or network. None needs a key (an optional one is sent as
`Authorization: Bearer` when set), and none gets the cache-routing headers of the hosted providers.

| id | default base URL | base URL from the environment | notes |
| --- | --- | --- | --- |
| `ollama` | `http://localhost:11434` (OpenAI endpoints under `/v1`) | `OLLAMA_HOST` (`host`, `host:port`, `:port`, `0.0.0.0`, `http://host:port`), else `OLLAMA_BASE_URL` | models from `/api/tags`; window from `/api/show` |
| `lmstudio` | `http://localhost:1234/v1` | `LMSTUDIO_BASE_URL` | |
| `llamacpp` | `http://localhost:8080/v1` | `LLAMACPP_BASE_URL` (or `LLAMA_CPP_BASE_URL`) | start `llama-server` with `--jinja` for tool calling |
| `vllm` | `http://localhost:8000/v1` | `VLLM_BASE_URL` | `max_model_len` is the window; needs `--enable-auto-tool-choice` and a `--tool-call-parser` |
| `litellm` | `http://localhost:4000/v1` | `LITELLM_BASE_URL` (or `LITELLM_PROXY_API_BASE`) | `LITELLM_API_KEY` / `LITELLM_MASTER_KEY` when the proxy has one |

```
mora --model ollama/qwen2.5-coder:14b -p "explain this repo"
OLLAMA_HOST=gpu-box:11434 mora models ollama     # what that server has installed
```

A URL without a path gets `/v1` (except Ollama's). `config.json` overrides the environment: an entry
with the preset's `id` and no `wire` changes just the preset (everything else about it stays):

```json
{"providers": [{"id": "ollama", "base_url": "http://gpu-box:11434", "context_window": 32768}]}
```

`base_url` may be left out (the environment or the default applies), `api_key_env` names one more variable
for the optional key, and `context_window` sets the window of every model of that provider. With a `wire`
the entry is a plain custom provider as before. Provider base URLs are your configuration and always
allowed; the `web_fetch` guard against `localhost` is separate and unchanged.

**Models.** `/model`, `/provider` and `mora models <id>` list what the server has: Ollama's
`/api/tags` first, then the OpenAI-style `/models` that every preset serves. The request has a one second
timeout and the list is cached for the run; nothing waits for it at startup. A local server that is not
running is left out of the all-models picker (pick it from `/provider` to see the reason), and a
model id you type is always accepted.

**Context window.** For `ollama` mora asks `POST /api/show` (one second at most, once per model and run): the
model's `num_ctx` parameter when it has one, else `OLLAMA_CONTEXT_LENGTH` when set in mora's environment, else the
`<arch>.context_length` of `model_info`. vLLM and LM Studio report theirs in the model list. Otherwise a
conservative 32768 tokens is assumed (or the global `context_window`). Precedence: `context_windows` entry of
the model, the provider's `context_window`, what the server said, the global `context_window`, 32768. Note that
Ollama's OpenAI endpoint cannot set `num_ctx` per request: it runs each model with the server's context length
(`OLLAMA_CONTEXT_LENGTH`, or a `PARAMETER num_ctx` in the Modelfile), so set that to what you want mora to use.

**Tool calling.** mora needs OpenAI-style tools. Many local models support them, some do not. When a server
refuses them (`... does not support tools`, `"auto" tool choice requires --enable-auto-tool-choice`, llama.cpp's
`--jinja` requirement), mora prints a plain message naming the fix instead of the raw error.

### Login

`mora login [PROVIDER]` and `/login [PROVIDER]` (interactive UI) add credentials; `mora logout PROVIDER` and
`/logout PROVIDER` remove them. Without a provider they list the providers (the UI opens a picker).

- **API keys** (every provider: `opencode-go`, `command-code`, `openrouter`, custom ones, and the optional keys of
  the local presets): the key is typed hidden (or piped on stdin: `echo $KEY | mora login opencode-go`) and saved
  in `<MORA_HOME>/auth.json` like `/provider` → `Set API key…`; it is never printed. In the UI `/login ID`
  starts the same hidden entry.
- **OpenRouter** signs in with its OAuth PKCE flow for apps
  ([docs](https://openrouter.ai/docs/use-cases/oauth-pkce)): mora starts a listener on `127.0.0.1` (a free port),
  opens `https://openrouter.ai/auth?callback_url=http://localhost:PORT/callback&code_challenge=…&code_challenge_method=S256`
  (printed too, in case no browser starts), waits up to 5 minutes for the redirect, then `POST`s the code and
  the PKCE verifier to `https://openrouter.ai/api/v1/auth/keys` and saves the key it returns. The verifier is a
  fresh 256-bit random value from the operating system (with none, the login stops instead of using a weaker source), the state must come back unchanged (a request with another or no state gets a 400 and the listener keeps waiting), and the key comes back over HTTPS only. `--no-browser` only
  prints the URL; `--manual` (`/login openrouter manual`) skips the listener for machines the browser cannot reach
  (SSH, containers): OpenRouter's page shows a code, you paste it. The same fallback is used when no listener can
  start. `--paste-key` (`/login openrouter key`) pastes a key instead. In the UI `/login cancel` ends the wait.
- **Claude and ChatGPT subscriptions are not supported.** Anthropic and OpenAI do not allow subscription tokens
  (Claude Pro/Max, ChatGPT Plus/Pro) in third-party tools, so `mora login anthropic` and `mora login openai` only
  explain that API keys are what works (use an API key with `--base-url`, or OpenRouter for those models).
- **Logout** removes the keys mora saved for the provider (the UI asks first); keys from environment variables or
  other tools' auth files stay, and mora says when the provider still has one.

### Windows

mora runs natively on Windows. The `bash` tool picks its shell like this: `$MORA_SHELL` (or `shell` in
`config.json`), else Git Bash (`bash.exe` / `sh.exe` under `%ProgramFiles%\Git`, `%ProgramFiles(x86)%\Git`
or `%LOCALAPPDATA%\Programs\Git`; never WSL's `C:\Windows\System32\bash.exe`), else
`powershell -NoProfile -Command`. On Unix it is `bash -c` when a bash is installed (the permission engine
parses commands as bash does), else `sh -c`. The tool description tells the model which shell
it got, so it writes the right syntax. The home directory is `$HOME`, else `%USERPROFILE%`. The e2e script
runs under Git Bash and skips the Ctrl-C scenario there (signals cannot reach native programs).
Memory notes are locked with a folder renamed into place (`memory.jsonl.lock`), which needs no symlink
rights. Windows cannot remove a variable from a child's environment, so secrets are set to empty
strings there (the Python kernel deletes them itself). Tests that need symbolic links skip that part when
Windows refuses to make one (needs administrator rights or Developer Mode).

Both wires are streaming SSE: OpenAI content / `reasoning_content`+`reasoning` / tool-call deltas
accumulated by index / `stream_options.include_usage`; Anthropic `message_start`, `content_block_*`
(`text_delta`, `thinking_delta`, `input_json_delta`), `message_delta`, `message_stop`.
Prompt-cache friendliness: stable system prompt, tools sorted by name, deterministic (key-sorted) JSON,
and `cache_control` breakpoints (system, last tool, last message) where the provider supports them.
Errors are classified (`ai/errors.colibri`): 408/409/425/429/5xx and dropped connections are retryable,
context overflow is detected, everything else is final.

## Layout

```
main.colibri            entry point
cli/                    app.colibri (flags, wiring), notify.colibri (`notify` program), secrets.colibri (known secrets for redaction), attach.colibri (image attachments), bench.colibri (`mora bench`; starter suite in bench/tasks), config.colibri, permcfg.colibri (permission settings), prompt.colibri, render.colibri
tui/                    interactive UI: app (event loop), question (the ask_user panel), route (which panel owns keys and screen), agents (the /agents panel), commands (slash/menus/queue/footer), sources, transcript (events to items), markdown, editor, screen (inline renderer), ansi, text, history
ai/                     provider layer (imports only util): types, request, sse, wire_openai,
                        wire_anthropic, thinking (per-role effort levels and what each wire sends), image (image files), parser (interface), providers (specs/registry/keys/wire choice),
                        errors, usage (pricing, per-turn usage entries, `mora usage` totals), stream (the entry point: prepare + stream)
mcp/                    MCP client: jsonrpc (framing, SSE, result flattening), config, client (stdio + HTTP),
                        tools (McpTool, connect_all)
subagent/               the task tool: agents (types, discovery), registry (kill/steer handles of running children), sessions (linked child sessions), worktree (git isolation), task_tool, review (/review: diff targets, reviewer, report), commit (`mora commit`: snapshot, plan validation, hunk patches, commits)
acp/                    ACP server: proto (wire format and mapping), server (sessions, permissions, client fs); cli/acp_cmd wires it
agent/                  the loop: tool (Tool interface), hooks, hookcfg/hookrun/cmdhooks (command hooks from hooks.json), permissions/permbash/permpath/permhooks (permission rules), store (SessionStore, MemoryStore),
                        events, provider (ModelBackend interface), loop (Agent), compaction, todo, ask (Asker interface),
                        rules (stream rules), structured (JSON Schema validator and the validate-and-retry driver), reflect (the learning loop: post-run memory and skill proposals), advisor, vision (images for text-only models), checkpoint (file checkpoints), rewind (undo / rewind types)
memory/                 store.colibri: the memory JSONL files, dedupe, search, injected notes block
session/                jsonl (session files), search (past-session search)
tools/                  read write edit hashline bash (jobs, bash_jobs: background commands; sandbox: bwrap/Seatbelt) python (pytool, pykernel, pydriver: the Python session) grep find ls todo ask_user report_problem web_fetch web_search site (site_*: the web_fetch site handlers) github look_at_image session_search memory html, support (schemas, globs), all
resources/              frontmatter, skills, context (AGENTS.md/CLAUDE.md), templates (slash commands), trust (project trust store and gate)
session/                jsonl.colibri: SessionStore on JSONL files (branches, fork); rewind_test.colibri: undo/fork tests
util/                   abort (cancellation), jsonx (deterministic JSON), envscrub (child environment), redact (secret masking), netguard (private-address check)
tests/e2e/              run.sh + mock_server.py: the real CLI against a mock provider
tests/fixtures/         mcp_server.py (a tiny MCP server) and acp_client.py (an ACP test client) used by the tests
*_test.colibri          unit tests next to the code
NOTES-colibri-gaps.md   Colibri problems found while building this
```

Layering: `ai` knows nothing of `agent`; `agent` talks to models only through the `ModelBackend`
interface (so tests use a scripted fake), to tools through `Tool`, to persistence through
`SessionStore`; `tools`, `session` and `cli` sit on top.

### Using the pieces

```colibri
let agent = loop.Agent.new(loop.AgentConfig {
    system: "You are helpful.",
    models: [types.ModelRef.parse("opencode-go/deepseek-v4.1-flash").expect("model")],
    backend: provider.RegistryBackend { registry: providers.Registry.new() },
    store: store.MemoryStore.new(),
    tools: all.default_tools(),
    on_event: fn(e) { /* Event.TextDelta, ToolStart, ToolEnd, TurnEnd, Retry, AgentEnd ... */ },
})
let outcome = agent.run("hello")       // Outcome { text, stop, usage, steps, reason }
agent.steer("be brief")                // queued; injected before the next model call
agent.abort()                          // from another coroutine: closes the stream, kills the tool
```

Hooks (`agent/hooks.colibri`) have default methods, so implement only what you need:
`before_tool` (`Allow` / `Deny(reason)` / `Ask(reason, arguments)`), `after_tool` (`Keep` / `Replace(result)` / `Stop(reason)`),
`transform_context` (what the model sees; the stored history is untouched). A `Chain` asks the hooks in
order and stops at the first `Deny`; command hooks come first, so the permission prompt shows the
call as the hooks rewrote it, and a refused call is never prompted. A hook that returns `Ask` leaves
the question to the later hooks (`before_tool_asked`); a `Chain` where none answers refuses the call.

## Development

```console
$ colibri check          # type-check
$ colibri fmt --check    # formatting
$ colibri test           # unit tests (loop with a fake provider, wires, tools, sessions, ...)
$ tests/e2e/run.sh       # end-to-end against the mock provider (needs python3)
```

## Not done yet

Permissions: no symlink resolution (a link inside the workspace pointing out of it is judged by its own path), no managed/enterprise policy files, no per-command save of compound-command rules (one rule is suggested), Windows `cmd`/PowerShell command analysis (the bash tool's shell is judged as POSIX). In the interactive UI: linking a `task` call to its subagent, Ctrl+Z and an external editor (Colibri #224/#225). A browser for abandoned branches (they stay in the file; rewind and fork work on the active branch), undo over ACP, image output, steering a running turn with an image, redacted thinking blocks on the Anthropic wire, model-catalog lookup of context windows (windows come from flags and
`config.json`), splitting a single huge turn when compacting, token streaming to stdout (line-granular because Colibri cannot flush partial lines, see
NOTES-colibri-gaps.md).
