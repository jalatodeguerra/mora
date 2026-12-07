# mora

A minimal coding-agent harness in pure Colibri, inspired by
[Pi](https://github.com/badlogic/pi-mono). It streams a model's answer, runs the tools the model
asks for (read, write, edit, bash, grep, find, ls, todo, web_fetch, plus MCP tools and subagents), feeds the results back, and repeats until the
model is done.

**Status: early (0.1.0).** Print mode only: one prompt in, the assistant's text on stdout. No
interactive UI yet. Tested against a local mock provider and with scripted fake providers; it has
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
$ colibri build . -o mora && ./mora -p "..."                      # one executable
```

| Option | Meaning |
| --- | --- |
| `-p, --prompt TEXT` | the prompt (or give it as positional words) |
| `-m, --model P/M[,P/M...]` | model, then fallbacks. Default: `$MORA_MODEL`, `config.json`, then `opencode-go/deepseek-v4.1-flash` |
| `-c, --continue` | resume the newest session for the working directory |
| `--no-session` | do not write a session file |
| `--json` | print agent events as JSONL on stdout |
| `-v, --verbose` | show thinking, token usage and the session path on stderr |
| `--cwd DIR` | working directory for tools (default: current) |
| `--edit-mode hashline\|replace` | file editing style (default `hashline`, see below; also `$MORA_EDIT_MODE`, `edit_mode` in `config.json`) |
| `--no-skills` | do not discover or list skills |
| `--list-resources` | list discovered context files, skills and prompt templates, then exit (same as `mora config`) |
| `--max-steps N` | model calls per run (default 50) |
| `--context-window N` | the model's context window in tokens (default: `config.json`, then 128000) |
| `--reserve-tokens N` | compact when the context exceeds window minus N (default 16384) |
| `--keep-recent-tokens N` | recent tokens kept verbatim when compacting (default 20000) |
| `--no-compact` | never compact |
| `--no-mcp` | do not connect to MCP servers |
| `--subagent-depth N` | levels of subagents the `task` tool allows (default 1; 0 removes the tool) |
| `--base-url URL --wire openai\|anthropic --api-key-env VAR` | define the `--model` provider as any compatible endpoint (local servers, mocks) |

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

Prompt templates are markdown files in `<cwd>/.mora/prompts`, `.claude/commands`, `.opencode/command(s)`,
then `$MORA_HOME/prompts` and the same dirs in `$HOME` (project first, first name wins; no subdirectories).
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

`"shell": "<program>"` (or `$MORA_SHELL`) picks the shell of the `bash` tool.

Context windows and compaction can also be set in `config.json`: `"context_window": 200000`,
`"context_windows": {"provider/model": 200000}` (per model) and
`"compaction": {"enabled": true, "reserve_tokens": 16384, "keep_recent_tokens": 20000}`. Flags win over
the file.

Sessions are JSONL files at `$MORA_HOME/sessions/<cwd-slug>/<timestamp>_<id>.jsonl`: a header line
(`type`, `version`, `id`, `cwd`, `created`) and one line per message with `id` and `parent_id`
(a linear chain for now; the ids make a tree possible later). Besides messages a file can hold
`compaction` entries and `custom` entries (see below); both carry a `data` object.

## Features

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

### web_fetch tool

`web_fetch {url, max_chars?, timeout?}` GETs an http(s) URL (other schemes are refused), follows up
to 10 redirects, reads at most 5 MB and gives the model readable text: HTML is converted to markdown
in pure Colibri (`tools/html.colibri`: script/style/nav/head/svg dropped, headings, links, lists,
`pre` blocks, inline code, emphasis, images, simple tables, entities decoded, whitespace collapsed),
plain text, JSON, XML and markdown pass through, other types are an error. Output is cut at
`max_chars` (default 20000, max 200000) with a note saying how much was dropped. Default timeout 30 s
(max 120); the abort handle cancels the request.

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
audio become a one-line placeholder (mora has no image input yet), `isError` results are error results.
All servers are connected at startup in parallel; one that fails to start or answer is skipped with a
warning on stderr. `--no-mcp` turns the feature off. The servers are shut down (stdin closed, then
the process group killed) when the run ends.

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
---
You are a careful code reviewer. Report concrete bugs with file and line.
```

### Worktree isolation

`task {..., isolation: "worktree"}` (or `isolation: worktree` in an agent type's frontmatter; the call
overrides the type) runs the child in its own git worktree, so a subagent that edits files cannot
step on the parent or on other concurrent children. The worktree is
`<repo>/.mora/worktrees/<task-id>` on a new branch `mora/<session>-<task-id>` started from `HEAD`; the
directory is added to `.git/info/exclude` (no tracked file changes). The child's tools run with that
directory as the working directory (the parent's offset inside the repo is kept). When the child ends
mora commits anything it left uncommitted onto the branch (`mora task <id>: <description>`) and the
tool result reports the branch, path, base commit, whether it had to commit, and `git diff --stat`.
Nothing is merged for you. A child that changed nothing leaves nothing behind: worktree and branch are
removed. Concurrent tasks get separate worktrees (creation is serialized, git's lock files race
otherwise). Outside a git repository (or in one without commits) the call is an error result that
says isolation needs git.

`tools` limits the child's tools (exact names, case-insensitive, `prefix*`; Claude Code's `Read`, `Glob`,
`Bash` ... are mapped), `model` is `provider/model[,fallbacks]` or a bare id on the parent's provider
(`inherit` = parent's), and the body replaces the default system prompt. A `model` argument of the
`task` call overrides all of that.

## ACP server (`mora acp`)

`mora acp` speaks the [Agent Client Protocol](https://agentclientprotocol.com) as the *agent* over
stdio (newline-delimited JSON-RPC 2.0), so an editor or another host can drive mora. Model and
other flags go before `acp` (`mora --model p/m --no-session acp`); logs go to stderr, never to the stream.

| ACP | mora |
| --- | --- |
| `initialize` | protocol version 1; `loadSession`, `promptCapabilities.embeddedContext`, `mcpCapabilities.http`; no auth methods (`authenticate` is a no-op) |
| `session/new {cwd, mcpServers}` | a session in `cwd` with the built-in tools, mora's own `mcp.json` servers plus the client's (stdio and http), the `task` tool; session files as usual |
| `session/load` | reopens the stored session, replays it as `session/update`s (user, thought and message chunks, tool calls with their results), then continues with its context |
| `session/prompt` | runs the agent; text, `resource_link` and embedded `resource` blocks become the prompt; streams `agent_message_chunk`, `agent_thought_chunk`, `tool_call` (kind `read`/`edit`/`execute`/`search`/`fetch`/`think`/`other`, title, `pending`), `tool_call_update` (`in_progress`, `completed`/`failed` with content; `write` and `edit` carry a `diff`) and `plan` (from the `todo` tool); stop reasons `end_turn`, `max_turn_requests` (`--max-steps`), `max_tokens`, `cancelled`; a failing model call is a JSON-RPC error |
| `session/cancel` | aborts the stream and running tools, releases pending permission requests, the turn ends `cancelled` |
| `session/set_mode` | `ask` (default) and `auto` (no permission requests) |
| `session/request_permission` | sent before `write`, `edit`, `hashline_edit` and `bash` (options allow once / always, reject once / always; *always* is remembered per group, edit or execute, for the session); a reject or a cancelled outcome denies the call and the model is told. Also applies to subagents' calls |
| `fs/read_text_file`, `fs/write_text_file` | used for `read` and `write` when the client advertises them (editor buffers win over disk); on a client error mora falls back to the local file |

Subagent tool calls show up as `tool_call`s with ids `<task>:<call id>` and titles prefixed `[agent]`;
their text is not streamed. Not implemented: terminals (`bash` runs locally), `session/list`, images and
audio in prompts, slash commands, config options.

On Unix stdin is read as a file (`/dev/stdin`), which suspends only the reading coroutine, so cancel and
answers arrive while a turn runs. Windows has no `/dev/stdin` and `io.read_line` blocks every
coroutine (Colibri #210), so there requests run one at a time: permission and fs answers are still read
while waiting for them, but `session/cancel` is only noticed at those points (see NOTES-colibri-gaps.md 19).

Tests: `acp/proto_test.colibri` (mapping), `acp/server_test.colibri` (the server in-process with a scripted model, a
`Channel` as the transport, including the blocking-transport mode) and `tests/fixtures/acp_client.py`, a real
ACP client that spawns `mora acp` against the e2e mock provider (initialize, turns, permissions, cancel, load,
client fs, MCP); `acp/client_test.colibri` and `tests/e2e/run.sh` both run it.

## Providers

Providers are data (`ai/providers.colibri`, `ProviderSpec`):

| id | wires | key | notes |
| --- | --- | --- | --- |
| `opencode-go` | OpenAI `…/inference/go/openai/v1/chat/completions`, Anthropic `…/inference/go/anthropic/v1/messages` | `OPENCODE_API_KEY` (Bearer), else the OpenCode CLI's `auth.json` (see below) | sends `User-Agent: mora/0.1.0` and a stable `x-opencode-session: <session id>`; model ids containing `claude` use the Anthropic wire |
| `command-code` | `…/provider/v1/chat/completions`, `…/provider/v1/messages` | `COMMAND_CODE_API_KEY` or `COMMANDCODE_API_KEY`, else `~/.commandcode/auth.json` | wire chosen from `GET /models` `supported_endpoints` (once per run, cached), `claude` models fall back to `/messages` |
| any (`--base-url`, `config.json`) | OpenAI-compatible or Anthropic-compatible | optional env var | Anthropic-compatible uses `x-api-key` |

**OpenCode CLI credentials.** When `OPENCODE_API_KEY` is unset, `opencode-go` reads the key from the
OpenCode CLI's auth store (what `opencode auth login` writes): `$XDG_DATA_HOME/opencode/auth.json`, then
`~/.local/share/opencode/auth.json` (`%USERPROFILE%\.local\share\opencode\auth.json` on Windows). The
file is `{"<provider id>": {"type": "api", "key": "..."}}`; the entries `opencode-go`, then `opencode`, of
type `api` are used (OAuth entries are ignored). Keys are never printed or logged.

### Windows

mora runs natively on Windows. The `bash` tool picks its shell like this: `$MORA_SHELL` (or `shell` in
`config.json`), else Git Bash (`bash.exe` / `sh.exe` under `%ProgramFiles%\Git`, `%ProgramFiles(x86)%\Git`
or `%LOCALAPPDATA%\Programs\Git`; never WSL's `C:\Windows\System32\bash.exe`), else
`powershell -NoProfile -Command`. On Unix it is `sh -c`. The tool description tells the model which shell
it got, so it writes the right syntax. The home directory is `$HOME`, else `%USERPROFILE%`. The e2e script
runs under Git Bash and skips the Ctrl-C scenario there (signals cannot reach native programs).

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
cli/                    app.colibri (flags, wiring), config.colibri, prompt.colibri, render.colibri
ai/                     provider layer (imports only util): types, request, sse, wire_openai,
                        wire_anthropic, parser (interface), providers (specs/registry/keys/wire choice),
                        errors, stream (the entry point: prepare + stream)
mcp/                    MCP client: jsonrpc (framing, SSE, result flattening), config, client (stdio + HTTP),
                        tools (McpTool, connect_all)
subagent/               the task tool: agents (types, discovery), sessions (linked child sessions), worktree (git isolation), task_tool
acp/                    ACP server: proto (wire format and mapping), server (sessions, permissions, client fs); cli/acp_cmd wires it
agent/                  the loop: tool (Tool interface), hooks, store (SessionStore, MemoryStore),
                        events, provider (ModelBackend interface), loop (Agent), compaction, todo
tools/                  read write edit hashline bash grep find ls todo web_fetch html, support (schemas, globs), all
resources/              frontmatter, skills, context (AGENTS.md/CLAUDE.md), templates (slash commands)
session/                jsonl.colibri: SessionStore on JSONL files
util/                   abort (cancellation), jsonx (deterministic JSON)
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
`before_tool` (`Allow` / `Deny(reason)`), `after_tool` (`Keep` / `Replace(result)` / `Stop(reason)`),
`transform_context` (what the model sees; the stored history is untouched).

## Development

```console
$ colibri check          # type-check
$ colibri fmt --check    # formatting
$ colibri test           # unit tests (loop with a fake provider, wires, tools, sessions, ...)
$ tests/e2e/run.sh       # end-to-end against the mock provider (needs python3)
```

## Not done yet

Interactive mode (blocked on Colibri issues #209/#210; so there is no `/compact` command, only
`Agent.compact()`), a session tree UI (entries carry `parent_id` but only one linear branch is
written), image input, extended-thinking signatures on the Anthropic wire (thinking is not requested,
so none are needed), model-catalog lookup of context windows (windows come from flags and
`config.json`), splitting a single huge turn when compacting, token streaming to stdout (line-granular because Colibri cannot flush partial lines, see
NOTES-colibri-gaps.md).
