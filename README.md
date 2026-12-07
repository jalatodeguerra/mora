# mora

A minimal coding-agent harness in pure Colibri, inspired by
[Pi](https://github.com/badlogic/pi-mono). It streams a model's answer, runs the tools the model
asks for (read, write, edit, bash, grep, find, ls, plus MCP tools and subagents), feeds the results back, and repeats until the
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
$ colibri run . -- -p "..." --model command-code/kimi-k3,opencode-go/glm-5   # fallbacks after the first
$ colibri run . -- -p "And now add docs" --continue              # resume the latest session of this directory
$ colibri run . -- -p "..." --json                               # events as JSON lines
$ colibri run . -- models opencode-go                            # list a provider's models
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
| `--max-steps N` | model calls per run (default 50) |
| `--no-mcp` | do not connect to MCP servers |
| `--subagent-depth N` | levels of subagents the `task` tool allows (default 1; 0 removes the tool) |
| `--base-url URL --wire openai\|anthropic --api-key-env VAR` | define the `--model` provider as any compatible endpoint (local servers, mocks) |

Tool activity goes to stderr (`[read] src/main.colibri`, `  ok: ...`), assistant text to stdout. Exit
code: 0 normal, 1 error, 2 usage, 130 aborted (Ctrl-C aborts the stream and kills a running command
instead of killing mora).

The system prompt is a short role + tool list + guidelines, followed by `~/.mora/AGENTS.md` and
`./AGENTS.md` when present. It contains no clock, so provider prompt caches stay valid.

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

Sessions are JSONL files at `$MORA_HOME/sessions/<cwd-slug>/<timestamp>_<id>.jsonl`: a header line
(`type`, `version`, `id`, `cwd`, `created`) and one line per message with `id` and `parent_id`
(a linear chain for now; the ids make a tree possible later).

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

`tools` limits the child's tools (exact names, case-insensitive, `prefix*`; Claude Code's `Read`, `Glob`,
`Bash` ... are mapped), `model` is `provider/model[,fallbacks]` or a bare id on the parent's provider
(`inherit` = parent's), and the body replaces the default system prompt. A `model` argument of the
`task` call overrides all of that.

## Providers

Providers are data (`ai/providers.colibri`, `ProviderSpec`):

| id | wires | key | notes |
| --- | --- | --- | --- |
| `opencode-go` | OpenAI `…/inference/go/openai/v1/chat/completions`, Anthropic `…/inference/go/anthropic/v1/messages` | `OPENCODE_API_KEY` (Bearer) | sends `User-Agent: mora/0.1.0` and a stable `x-opencode-session: <session id>`; model ids containing `claude` use the Anthropic wire |
| `command-code` | `…/provider/v1/chat/completions`, `…/provider/v1/messages` | `COMMAND_CODE_API_KEY` or `COMMANDCODE_API_KEY`, else `~/.commandcode/auth.json` | wire chosen from `GET /models` `supported_endpoints` (once per run, cached), `claude` models fall back to `/messages` |
| any (`--base-url`, `config.json`) | OpenAI-compatible or Anthropic-compatible | optional env var | Anthropic-compatible uses `x-api-key` |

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
subagent/               the task tool: agents (types, discovery), sessions (linked child sessions), task_tool
agent/                  the loop: tool (Tool interface), hooks, store (SessionStore, MemoryStore),
                        events, provider (ModelBackend interface), loop (Agent)
tools/                  read write edit bash grep find ls, support (schemas, globs), all
session/                jsonl.colibri: SessionStore on JSONL files
util/                   abort (cancellation), jsonx (deterministic JSON)
tests/e2e/              run.sh + mock_server.py: the real CLI against a mock provider
tests/fixtures/         mcp_server.py: a tiny MCP server (stdio and HTTP) used by the tests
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

Interactive mode (blocked on Colibri issues #209/#210), a session tree UI (entries carry `parent_id`
but only one linear branch is written), parallel tool execution, image input, extended-thinking
signatures on the Anthropic wire (thinking is not requested, so none are needed), context compaction
(`transform_context` is the hook for it; overflow is detected and reported but not repaired), token
streaming to stdout (line-granular because Colibri cannot flush partial lines, see
NOTES-colibri-gaps.md).
