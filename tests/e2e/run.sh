#!/usr/bin/env bash
# End-to-end test: runs the real mora CLI against a local mock provider.
#
#   tests/e2e/run.sh            (needs python3 and the colibri binary)
#   COLIBRI=/path/to/colibri tests/e2e/run.sh
set -u

# Native Windows (Git Bash / MSYS2): programs started from here are native, so paths handed to
# them must be in Windows form, and MSYS must not rewrite arguments such as "/greet bob".
case "$(uname -s 2>/dev/null)" in MINGW*|MSYS*|CYGWIN*) WINDOWS=1 ;; *) WINDOWS=0 ;; esac
export MSYS2_ARG_CONV_EXCL='*' MSYS_NO_PATHCONV=1
np() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }

ROOT="$(np "$(cd "$(dirname "$0")/../.." && pwd)")"
COLIBRI="${COLIBRI:-/home/claude/colibri/target/release/colibri}"
WORK="$(np "$(mktemp -d)")"
# `-I` ignores PYTHONUTF8 / PYTHONIOENCODING, so UTF-8 is forced with `-X utf8`.
if command -v python3 >/dev/null 2>&1; then PYCMD=python3; else PYCMD=python; fi
PY=("$PYCMD" -I -X utf8)
# Never read the real home: compat skills/commands/auth files come from an empty one.
mkdir -p "$WORK/userhome"
export HOME="$WORK/userhome" USERPROFILE="$WORK/userhome"
unset XDG_DATA_HOME OPENCODE_API_KEY MORA_SHELL
PASS=0
FAIL=0
SERVER_PID=""

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

ok()   { PASS=$((PASS + 1)); echo "  ok   $1"; }
bad()  { FAIL=$((FAIL + 1)); echo "  FAIL $1"; }
check() { # check "name" <command...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi
}
contains() { grep -qF -- "$2" <<<"$1"; }

"${PY[@]}" "$ROOT/tests/e2e/mock_server.py" "$WORK/port" "$WORK/requests.jsonl" &
SERVER_PID=$!
for _ in $(seq 1 50); do [ -s "$WORK/port" ] && break; sleep 0.1; done
PORT="$(cat "$WORK/port")"
BASE="http://127.0.0.1:$PORT/v1"
echo "mock provider on :$PORT"

PROJ="$WORK/proj"
mkdir -p "$PROJ"
echo "hello from mora" > "$PROJ/hello.txt"
export MORA_HOME="$WORK/home"
export MOCK_KEY="secret-key"

mora() { "$COLIBRI" run "$ROOT" -- --cwd "$PROJ" --base-url "$BASE" --api-key-env MOCK_KEY --edit-mode "${EDIT_MODE:-replace}" --no-lsp --no-memory "$@"; }
# Same, with long-term memory on (the default); used by the memory scenarios.
mora_mem() { "$COLIBRI" run "$ROOT" -- --cwd "$PROJ" --base-url "$BASE" --api-key-env MOCK_KEY --edit-mode "${EDIT_MODE:-replace}" --no-lsp "$@"; }
requests() { "${PY[@]}" -c '
import json,sys
for l in open(sys.argv[1]):
    print(json.dumps(json.loads(l)))' "$WORK/requests.jsonl"; }
req_query() { "${PY[@]}" -c '
import json,sys
reqs=[json.loads(l) for l in open(sys.argv[1])]
posts=[r for r in reqs if r["method"]=="POST"]
print(eval(sys.argv[2]))' "$WORK/requests.jsonl" "$1"; }

echo "== openai wire: tool call round trip"
OUT="$(mora -p "Read hello.txt and tell me what it says" --model mock/default --no-session 2>"$WORK/err1")"
RC=$?
[ "$RC" = 0 ] && ok "exit code 0" || bad "exit code 0 (got $RC)"
[ "$OUT" = "$(printf 'Let me look. \n\nThe file says: hello from mora. Done.')" ] && ok "streamed text on stdout" || { bad "stdout: $OUT"; }
contains "$(cat "$WORK/err1")" "[read] hello.txt" && ok "tool activity on stderr" || bad "tool activity on stderr"
[ "$(req_query 'len(posts)')" = 2 ] && ok "two model calls" || bad "two model calls"
[ "$(req_query 'posts[0]["headers"]["authorization"]')" = "Bearer secret-key" ] && ok "bearer auth" || bad "bearer auth"
[ "$(req_query 'posts[0]["body"]["stream_options"]')" = "{'include_usage': True}" ] && ok "stream_options.include_usage" || bad "stream_options"
[ "$(req_query '[t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "['bash', 'bash_kill', 'bash_output', 'edit', 'python', 'read', 'report_problem', 'resolve_conflict', 'task', 'todo', 'web_fetch', 'web_search', 'write']" ] && ok "tools sent sorted by name (lean preset)" || bad "tools sorted: $(req_query '[t["function"]["name"] for t in posts[0]["body"]["tools"]]')"
[ "$(req_query '"ask_user" in [t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "False" ] && ok "print mode has no ask_user tool" || bad "print mode ask_user"
[ "$(req_query 'posts[1]["body"]["messages"][-1]["role"]')" = "tool" ] && ok "tool result sent back" || bad "tool result sent back"
[ "$(req_query 'posts[1]["body"]["messages"][-2].get("reasoning_content")')" = "I should read the file." ] && ok "reasoning replayed" || bad "reasoning replayed"
contains "$(req_query 'posts[0]["body"]["messages"][0]["content"]')" "You are mora" && ok "system prompt present" || bad "system prompt"

echo "== anthropic wire: tool call round trip"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "Read hello.txt" --model mock/default --wire anthropic --no-session 2>/dev/null)"
[ "$OUT" = "$(printf 'Let me look. \n\nThe file says: hello from mora. Done.')" ] && ok "streamed text on stdout" || bad "anthropic stdout: $OUT"
[ "$(req_query 'posts[0]["path"]')" = "/v1/messages" ] && ok "posted to /v1/messages" || bad "path /v1/messages"
[ "$(req_query 'posts[0]["headers"]["anthropic-version"]')" = "2023-06-01" ] && ok "anthropic-version header" || bad "anthropic-version"
[ "$(req_query 'posts[0]["headers"]["x-api-key"]')" = "secret-key" ] && ok "x-api-key auth for generic anthropic provider" || bad "x-api-key"
[ "$(req_query 'posts[1]["body"]["messages"][-1]["content"][0]["type"]')" = "tool_result" ] && ok "tool_result block sent back" || bad "tool_result block"
[ "$(req_query 'sum(1 for m in posts[0]["body"]["messages"] if "cache_control" in json.dumps(m))')" = 1 ] && ok "cache_control on last message" || bad "cache_control"

echo "== --json output"
JSON="$(mora -p "Read hello.txt" --model mock/default --no-session --json 2>/dev/null)"
echo "$JSON" | "${PY[@]}" -c '
import json,sys
evs=[json.loads(l) for l in sys.stdin if l.strip()]
types=[e["type"] for e in evs]
assert types[0]=="agent_start" and types[-1]=="agent_end", types
assert "tool_start" in types and "tool_end" in types and "thinking_delta" in types, types
end=evs[-1]
assert end["text"]=="The file says: hello from mora. Done.", end
assert end["steps"]==2 and end["stop"]=="stop", end
assert end["usage"]["input"]==60+150 and end["usage"]["cache_read"]==40, end["usage"]
' && ok "JSONL events and usage totals" || bad "JSONL events and usage totals"

echo "== shell completions"
for SH in bash zsh fish powershell; do
  COMP="$(mora completions "$SH" 2>&1)"
  contains "$COMP" "sessions" && contains "$COMP" "permission-mode" && ok "completions $SH lists subcommands and flags" || bad "completions $SH"
done
mora completions bash > "$WORK/mora.bash" 2>&1 && bash -n "$WORK/mora.bash" && ok "the bash completion script parses" || bad "bash completion syntax"
mora completions tcsh >/dev/null 2>&1 && bad "an unknown shell is refused" || ok "an unknown shell is refused"

echo "== sessions and --continue"
mora -p "Read hello.txt" --model mock/default >/dev/null 2>&1
SESSION="$(ls "$MORA_HOME"/sessions/*/*.jsonl | head -1)"
[ "$(grep -c '"type":"message"' "$SESSION")" = 4 ] && [ "$(wc -l < "$SESSION")" = 7 ] && ok "session file: header + 4 messages + 2 usage entries" || bad "session lines: $(wc -l < "$SESSION")"
head -1 "$SESSION" | "${PY[@]}" -c 'import json,sys; h=json.loads(sys.stdin.read()); assert h["type"]=="session" and h["version"]==1 and h["cwd"]' \
  && ok "session header" || bad "session header"
sleep 1.1
: > "$WORK/requests.jsonl"
OUT="$(mora -p "and again" --model mock/default --continue 2>/dev/null)"
[ "$(req_query 'len(posts[0]["body"]["messages"])')" = 6 ] && ok "--continue replays 4 stored messages + system + new prompt" || bad "--continue message count: $(req_query 'len(posts[0]["body"]["messages"])')"
[ "$(ls "$MORA_HOME"/sessions/*/*.jsonl | wc -l)" = 1 ] && ok "--continue reuses the session file" || bad "--continue reuses file"

echo "== sessions export"
SID="$(basename "$SESSION" .jsonl | sed 's/.*_//')"
mora sessions export "$SID" --format html --out "$WORK/export.html" >/dev/null 2>&1
[ -s "$WORK/export.html" ] && contains "$(cat "$WORK/export.html")" "<details>" && contains "$(cat "$WORK/export.html")" "hello from mora" && ok "sessions export html" || bad "sessions export html"
! grep -qE 'https?://|secret-key' "$WORK/export.html" && ok "the html export has no external URL and no key" || bad "html export leaks a URL or the key"
EXPMD="$(mora sessions export latest --format md --out - 2>&1)"
contains "$EXPMD" "## You" && contains "$EXPMD" "tool: read" && ok "sessions export md to stdout" || bad "sessions export md: $EXPMD"
mora sessions export latest --format jsonl --out "$WORK/export.jsonl" >/dev/null 2>&1 && "${PY[@]}" -c '
import json,sys
ls=[json.loads(l) for l in open(sys.argv[1])]
assert ls and all("type" in l for l in ls)
' "$WORK/export.jsonl" && ok "sessions export jsonl" || bad "sessions export jsonl"
mora sessions export zzzzzz >/dev/null 2>&1 && bad "an unknown session id fails" || ok "an unknown session id fails"

echo "== --continue --fork"
FORK_HOME="$WORK/fork_home"
MORA_HOME="$FORK_HOME" mora -p "Read hello.txt" --model mock/default >/dev/null 2>&1
sleep 1.1
: > "$WORK/requests.jsonl"
MORA_HOME="$FORK_HOME" mora -p "and fork" --model mock/default --continue --fork >/dev/null 2>&1
[ "$(ls "$FORK_HOME"/sessions/*/*.jsonl | wc -l)" = 2 ] && ok "--fork writes a second session file" || bad "--fork file count"
[ "$(req_query 'len(posts[0]["body"]["messages"])')" = 6 ] && ok "--fork continues with the copied messages" || bad "--fork message count"
NEWEST="$(ls "$FORK_HOME"/sessions/*/*.jsonl | tail -1)"
head -1 "$NEWEST" | "${PY[@]}" -c 'import json,sys; h=json.loads(sys.stdin.read()); assert h["parent_session"] and h["parent_entry"]' \
  && ok "fork header names the parent session and entry" || bad "fork header"
[ "$(grep -c "and fork" "$FORK_HOME"/sessions/*/*.jsonl | grep -c ':0')" = 1 ] && ok "the parent session was not extended" || bad "parent session untouched"
MORA_HOME="$FORK_HOME" mora -p "x" --model mock/default --fork >/dev/null 2>"$WORK/err_fork"; RC=$?
[ "$RC" != 0 ] && contains "$(cat "$WORK/err_fork")" "--fork needs --continue" && ok "--fork alone is refused" || bad "--fork without --continue (rc $RC)"

echo "== compaction"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "and once more" --model mock/default --continue --context-window 200 --reserve-tokens 50 --keep-recent-tokens 10 2>"$WORK/err_c1")"
[ "$OUT" = "$(printf 'Let me look. \n\nThe file says: hello from mora. Done.')" ] && ok "run after compaction answers normally" || bad "compaction stdout: $OUT"
contains "$(cat "$WORK/err_c1")" "[compaction]" && ok "compaction reported on stderr" || bad "compaction reported"
[ "$(req_query 'len(posts)')" = 3 ] && ok "summary call + two model calls" || bad "request count after compaction: $(req_query 'len(posts)')"
contains "$(req_query 'posts[0]["body"]["messages"][0]["content"]')" "You compress the transcript" && ok "summarizer has its own system prompt" || bad "summarizer system prompt"
contains "$(req_query 'json.dumps(posts[1]["body"]["messages"][1])')" "E2E SUMMARY" && ok "next request starts with the summary" || bad "summary in next request"
SESSION="$(ls "$MORA_HOME"/sessions/*/*.jsonl | head -1)"
[ "$(grep -c '"type":"compaction"' "$SESSION")" = 1 ] && ok "compaction entry stored in the session" || bad "compaction entry stored"
grep '"type":"compaction"' "$SESSION" | "${PY[@]}" -c 'import json,sys; e=json.loads(sys.stdin.read()); d=e["data"]; assert d["summary"].startswith("E2E SUMMARY") and d["first_kept_entry_id"] and e["parent_id"]' \
  && ok "compaction entry has summary and first_kept_entry_id" || bad "compaction entry fields"
sleep 1.1
: > "$WORK/requests.jsonl"
mora -p "after resume" --model mock/default --continue >/dev/null 2>&1
contains "$(req_query 'json.dumps(posts[0]["body"]["messages"][1])')" "E2E SUMMARY" && ok "resume rebuilds summary + kept messages" || bad "resume after compaction"
: > "$WORK/requests.jsonl"
mora -p "overflow please" --model mock/overflowy --continue >/dev/null 2>"$WORK/err_c2"; RC=$?
[ "$RC" = 0 ] && ok "context overflow compacted and retried" || bad "overflow retry exit code $RC"
contains "$(cat "$WORK/err_c2")" "(overflow)" && ok "overflow compaction reported" || bad "overflow compaction reported"

echo "== retry on 503"
OUT="$(mora -p "Read hello.txt" --model mock/flaky --no-session 2>"$WORK/err2")"
[ "$OUT" = "$(printf 'Let me look. \n\nThe file says: hello from mora. Done.')" ] && ok "recovered after retry" || bad "retry stdout: $OUT"
contains "$(cat "$WORK/err2")" "[retry]" && ok "retry reported" || bad "retry reported"

echo "== fatal error"
mora -p "hi" --model mock/badkey --no-session >"$WORK/out3" 2>"$WORK/err3"; RC=$?
[ "$RC" = 1 ] && ok "exit code 1" || bad "exit code 1 (got $RC)"
contains "$(cat "$WORK/err3")" "invalid api key" && ok "provider message shown" || bad "provider message shown"

echo "== failed first request: -v shows an error line, no session file is left"
FAILPROJ="$WORK/failproj"; mkdir -p "$FAILPROJ"
"$COLIBRI" run "$ROOT" -- --cwd "$FAILPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -v -p hi --model mock/badkey >"$WORK/out3b" 2>"$WORK/err3b"
contains "$(cat "$WORK/err3b")" "[error] after 1 step(s)" && ok "-v prints an error summary" || bad "-v error summary"
contains "$(cat "$WORK/err3b")" "[done]" && bad "no [done] line after a failure" || ok "no [done] line after a failure"
[ -z "$(ls "$MORA_HOME"/sessions/*failproj*/*.jsonl 2>/dev/null)" ] && ok "no session file after a failed first request" || bad "session file left behind"

echo "== missing key"
env -u MOCK_KEY "$COLIBRI" run "$ROOT" -- --cwd "$PROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p hi --model mock/default --no-session >/dev/null 2>"$WORK/err4"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err4")" "no API key" && ok "clear error without a key" || bad "missing key handling"

echo "== models subcommand"
OUT="$(mora models --model mock/x 2>&1)"
contains "$OUT" "mock/mock-a  ctx=1000  [/chat/completions]" && contains "$OUT" "mock/mock-b  [/messages]" && ok "models lists the catalog" || bad "models: $OUT"

echo "== local presets and login"
OUT="$(OLLAMA_HOST="127.0.0.1:$PORT" mora models ollama --model mock/x 2>&1)"
contains "$OUT" "ollama/mock-a  ctx=1000" && ok "ollama preset lists models from OLLAMA_HOST (falls back to /v1/models)" || bad "ollama models: $OUT"
OUT="$(LMSTUDIO_BASE_URL="$BASE" mora models lmstudio --model mock/x 2>&1)"
contains "$OUT" "lmstudio/mock-b" && ok "lmstudio preset takes LMSTUDIO_BASE_URL" || bad "lmstudio models: $OUT"
OUT="$(mora models vllm --model mock/x 2>&1)"; RC=$?
[ "$RC" = 1 ] && contains "$OUT" "cannot list models of" && ok "a local server that is down is a clear error" || bad "vllm down: $RC $OUT"
OUT="$(mora login anthropic --model mock/x 2>&1)"; RC=$?
[ "$RC" = 1 ] && contains "$OUT" "does not allow its subscription tokens" && ok "login anthropic explains that subscriptions are not supported" || bad "login anthropic: $RC $OUT"
OUT="$(mora login openai --model mock/x 2>&1)"; RC=$?
[ "$RC" = 1 ] && contains "$OUT" "API keys are supported" && ok "login openai explains that subscriptions are not supported" || bad "login openai: $RC $OUT"
OUT="$(mora login --model mock/x </dev/null 2>&1)"
contains "$OUT" "openrouter" && contains "$OUT" "ollama" && ok "login lists the providers" || bad "login list: $OUT"
OUT="$(echo "sk-e2e-login-key-1234" | mora login opencode-go --model mock/x 2>&1)"; RC=$?
[ "$RC" = 0 ] && contains "$OUT" "saved the key of opencode-go" && ! contains "$OUT" "sk-e2e-login-key-1234" && ok "login saves a piped key and never prints it" || bad "login paste: $RC $OUT"
contains "$(cat "$MORA_HOME/auth.json")" "sk-e2e-login-key-1234" && ok "the key is in auth.json" || bad "auth.json"
OUT="$(mora logout opencode-go --model mock/x 2>&1)"; RC=$?
[ "$RC" = 0 ] && contains "$OUT" "removed the saved key of opencode-go" && ! contains "$(cat "$MORA_HOME/auth.json")" "sk-e2e" && ok "logout removes the key" || bad "logout: $RC $OUT"
OUT="$(mora logout opencode-go --model mock/x 2>&1)"
contains "$OUT" "no key of opencode-go is saved" && ok "logout without a key says so" || bad "logout twice: $OUT"

echo "== hashline mode (default), skills, context files, prompt templates"
mkdir -p "$PROJ/.mora/skills/demo" "$PROJ/.mora/prompts" "$PROJ/.claude/commands"
printf -- '---\nname: demo\ndescription: Demo skill for tests\n---\n# Demo\n' > "$PROJ/.mora/skills/demo/SKILL.md"
echo "Claude-only project rules" > "$PROJ/CLAUDE.md"
printf 'Say hi to $1 about $ARGUMENTS\n' > "$PROJ/.mora/prompts/greet.md"
printf -- '---\ndescription: Summarise\n---\nSummarise the repo.\n' > "$PROJ/.claude/commands/sum.md"
: > "$WORK/requests.jsonl"
OUT="$(EDIT_MODE=hashline mora -p "Read hello.txt" --model mock/default --no-session 2>/dev/null)"
contains "$OUT" "1:cf9|hello from mora" && ok "read shows LINE:HASH anchors in hashline mode" || bad "hashline read: $OUT"
[ "$(req_query '[t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "['bash', 'bash_kill', 'bash_output', 'hashline_edit', 'python', 'read', 'report_problem', 'resolve_conflict', 'task', 'todo', 'web_fetch', 'web_search', 'write']" ] && ok "hashline_edit replaces edit" || bad "hashline tool set: $(req_query '[t["function"]["name"] for t in posts[0]["body"]["tools"]]')"
SYS="$(req_query 'posts[0]["body"]["messages"][0]["content"]')"
contains "$SYS" "<name>demo</name>" && contains "$SYS" "Demo skill for tests" && contains "$SYS" ".mora/skills/demo/SKILL.md" && ok "skills listed in the system prompt" || bad "skills in system prompt"
contains "$SYS" "Claude-only project rules" && ok "CLAUDE.md used when AGENTS.md is absent" || bad "CLAUDE.md fallback"
: > "$WORK/requests.jsonl"
mora -p "Read hello.txt" --model mock/default --no-session --no-skills >/dev/null 2>&1
contains "$(req_query 'posts[0]["body"]["messages"][0]["content"]')" "available_skills" && bad "--no-skills hides skills" || ok "--no-skills hides skills"
: > "$WORK/requests.jsonl"
mora -p "/greet bob" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"]["messages"][-1]["content"]')" = "/greet bob" ] && ok "project templates are not used in an untrusted project" || bad "untrusted template: $(req_query 'posts[0]["body"]["messages"][-1]["content"]')"
: > "$WORK/requests.jsonl"
export MORA_TRUST_ALL=1
mora -p "/greet bob" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"]["messages"][-1]["content"]')" = "Say hi to bob about bob" ] && ok "slash command expands \$1 and \$ARGUMENTS" || bad "template expansion: $(req_query 'posts[0]["body"]["messages"][-1]["content"]')"
: > "$WORK/requests.jsonl"
mora -p "/nosuch thing" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"]["messages"][-1]["content"]')" = "/nosuch thing" ] && ok "unknown /command is sent as written" || bad "unknown slash command"
: > "$WORK/requests.jsonl"
mora -p "/tmp/josé.log what" --model mock/default --no-session >/dev/null 2>&1; RC=$?
[ "$RC" = 0 ] && [ "$(req_query 'posts[0]["body"]["messages"][-1]["content"]')" = "/tmp/josé.log what" ] && ok "a path with a multibyte character in the prompt does not crash" || bad "multibyte prompt (rc $RC)"
: > "$WORK/requests.jsonl"
mora -p "/greet josé" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"]["messages"][-1]["content"]')" = "Say hi to josé about josé" ] && ok "multibyte template arguments expand" || bad "multibyte template args"
OUT="$(mora config 2>&1 | tr '\\' '/')"
contains "$OUT" "/greet" && contains "$OUT" "/sum" && contains "$OUT" "demo" && contains "$OUT" "$PROJ/CLAUDE.md" && ok "mora config lists resources" || bad "mora config: $OUT"
mora -p hi --edit-mode bogus >/dev/null 2>"$WORK/err6"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err6")" "unknown edit mode" && ok "bad --edit-mode is rejected" || bad "bad edit mode (rc $RC)"
unset MORA_TRUST_ALL
rm -rf "$PROJ/.mora" "$PROJ/.claude" "$PROJ/CLAUDE.md"

echo "== stream rules (TTSR)"
mkdir -p "$PROJ/.mora/rules"
printf -- '---\nname: no-forbidden\ndescription: test rule\nmatch: FORBIDDEN\n---\nNever write the forbidden word.\n' > "$PROJ/.mora/rules/no-forbidden.md"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "do it" --model mock/rule 2>"$WORK/err_r1")"
contains "$OUT" "Followed the rule." && ok "the retried call answers after the rule" || bad "rule stdout: $OUT"
contains "$(cat "$WORK/err_r1")" "[rule] \`no-forbidden\`" && ok "rule trigger reported on stderr" || bad "rule report"
[ "$(req_query 'len(posts)')" = 2 ] && ok "one retry: two model calls" || bad "rule request count: $(req_query 'len(posts)')"
contains "$(req_query 'json.dumps(posts[1]["body"]["messages"])')" "<system-reminder>Rule" && contains "$(req_query 'json.dumps(posts[1]["body"]["messages"])')" "Never write the forbidden word." && ok "retry carries the rule reminder" || bad "rule reminder in request"
contains "$(req_query 'json.dumps(posts[1]["body"]["messages"])')" "FORBIDDEN" && bad "the partial answer is dropped" || ok "the partial answer is dropped"
for _ in $(seq 1 30); do grep -q '"method": "ABORT"' "$WORK/requests.jsonl" && break; sleep 0.1; done
[ "$(grep -c '"method": "ABORT"' "$WORK/requests.jsonl")" = 1 ] && ok "the client closed the stream mid-way" || bad "stream was not aborted"
SESSION="$(ls -t "$MORA_HOME"/sessions/*/*.jsonl | head -1)"
grep -q '"custom_type":"rule"' "$SESSION" && ok "fired rule stored as a custom session entry" || bad "rule entry in session"
sleep 1.1
: > "$WORK/requests.jsonl"
OUT="$(mora -p "again" --model mock/rule --continue 2>/dev/null)"
[ "$(req_query 'len(posts)')" = 1 ] && contains "$OUT" "Followed the rule." && ok "--continue remembers the rule fired: no second trigger" || bad "rule after --continue"
: > "$WORK/requests.jsonl"
mora -p "do it" --model mock/rule --no-session --no-rules >"$WORK/out_r3" 2>&1
contains "$(cat "$WORK/out_r3")" "FORBIDDEN" && [ "$(req_query 'len(posts)')" = 1 ] && ok "--no-rules lets the model finish" || bad "--no-rules"
OUT="$(mora config 2>&1)"
contains "$OUT" "no-forbidden" && ok "mora config lists stream rules" || bad "config rules listing"
rm -rf "$PROJ/.mora"

echo "== advisor"
: > "$WORK/requests.jsonl"
JSON="$(mora -p "read it" --model mock/advised --advisor mock/reviewer --advisor-every tool_batch --no-session --json 2>/dev/null)"
echo "$JSON" | "${PY[@]}" -c '
import json,sys
evs=[json.loads(l) for l in sys.stdin if l.strip()]
adv=[e for e in evs if e["type"]=="advice"]
assert len(adv)==1 and adv[0]["text"]=="Run the tests.", adv
end=evs[-1]
assert end["text"]=="Heeded advice.", end
assert end["advisor_usage"]["input"]==150, end
assert end["usage"]["input"]>=150+100, end
' && ok "advice injected, reported in --json with separate usage" || bad "advisor --json"
[ "$(req_query 'len(posts)')" = 3 ] && ok "main, advisor, main" || bad "advisor request count: $(req_query 'len(posts)')"
[ "$(req_query 'posts[1]["body"]["model"]')" = "reviewer" ] && ok "advisor request goes to the advisor model" || bad "advisor model"
contains "$(req_query 'json.dumps(posts[2]["body"]["messages"][-1])')" "Advisor: Run the tests." && ok "guidance is the last message of the next call" || bad "advice in next call"
[ "$(req_query 'posts[1]["body"]["max_tokens"]')" = 400 ] && ok "advisor budget is 400 tokens" || bad "advisor max_tokens: $(req_query 'posts[1]["body"].get("max_tokens")')"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "read it" --model mock/advised --advisor mock/reviewer --advisor-every turn --no-session 2>"$WORK/err_a2")"
[ "$OUT" = "$(printf 'Let me look. \n\nHeeded advice.')" ] && [ "$(req_query 'len(posts)')" = 4 ] && ok "every=turn also reviews the final answer (OK adds nothing)" || bad "advisor every=turn: $OUT / $(req_query 'len(posts)')"
mora -p hi --advisor nomodel >/dev/null 2>"$WORK/err_a3"; RC=$?
[ "$RC" = 1 ] && ok "bad --advisor is rejected" || bad "bad --advisor (rc $RC)"

echo "== memory"
rm -rf "$PROJ/.mora"; mkdir -p "$PROJ/.mora"
: > "$WORK/requests.jsonl"
mora_mem -p "remember something" --model mock/remember --no-session >"$WORK/out_m1" 2>&1
contains "$(cat "$WORK/out_m1")" "Saved." && ok "memory_save called through the CLI" || bad "memory_save: $(cat "$WORK/out_m1")"
contains "$(cat "$PROJ/.mora/memory.jsonl" 2>/dev/null)" "E2E fact" && ok "note written to <project>/.mora/memory.jsonl" || bad "memory file"
[ "$(req_query 'sorted(t["function"]["name"] for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("memory_"))')" = "['memory_forget', 'memory_save', 'memory_search']" ] && ok "memory tools offered" || bad "memory tool list"
: > "$WORK/requests.jsonl"
mora_mem -p "hello" --model mock/default --no-session >/dev/null 2>&1
SYS="$(req_query 'posts[0]["body"]["messages"][0]["content"]')"
contains "$SYS" "# Memories" && contains "$SYS" "memory_search" && ! contains "$SYS" "E2E fact" && ok "system prompt has the Memories hint, not the saved note" || bad "memories in system prompt"
MSGS="$(req_query 'json.dumps([m["content"] for m in posts[0]["body"]["messages"] if m["role"]=="user"])')"
contains "$(req_query 'posts[0]["body"]["messages"][1]["content"]')" "<system-reminder>Saved memory notes" && contains "$(req_query 'posts[0]["body"]["messages"][1]["content"]')" "E2E fact" && contains "$MSGS" "hello" && ok "the saved note comes in a reminder message before the prompt" || bad "memory notes message: $MSGS"
: > "$WORK/requests.jsonl"
mora_mem -p "hello" --model mock/default --no-session --no-memory >/dev/null 2>&1
SYS="$(req_query 'posts[0]["body"]["messages"][0]["content"]')"
contains "$SYS" "# Memories" && bad "--no-memory drops the section" || ok "--no-memory drops the section"
contains "$(req_query 'json.dumps(posts[0]["body"]["messages"])')" "Saved memory notes" && bad "--no-memory sends no notes message" || ok "--no-memory sends no notes message"
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("memory_"))')" = 0 ] && ok "--no-memory drops the tools" || bad "--no-memory tools"
rm -rf "$PROJ/.mora"

echo "== Ctrl-C aborts a hanging stream"
if [ "$WINDOWS" = 1 ]; then
echo "  skip Ctrl-C scenario: skipped on Windows (signals cannot reach native executables from Git Bash)"
else
mora -p "go" --model mock/hang --no-session >"$WORK/out5" 2>"$WORK/err5" &
MPID=$!
sleep 4
pkill -INT -P "$MPID" 2>/dev/null; kill -INT "$MPID" 2>/dev/null
for _ in $(seq 1 30); do kill -0 "$MPID" 2>/dev/null || break; sleep 0.2; done
if kill -0 "$MPID" 2>/dev/null; then kill -9 "$MPID" 2>/dev/null; bad "process exited after SIGINT"; else
  wait "$MPID"; RC=$?
  [ "$RC" = 130 ] && ok "exit code 130 after SIGINT" || bad "exit code after SIGINT: $RC"
fi
contains "$(cat "$WORK/out5")" "partial" && ok "partial output kept" || bad "partial output kept"
fi

echo "== MCP servers from .mcp.json (stdio) and --no-mcp"
MCPPROJ="$WORK/mcpproj"
mkdir -p "$MCPPROJ"
cat > "$MCPPROJ/.mcp.json" <<JSON
{"mcpServers": {
  "fx": {"command": "$PYCMD", "args": ["-I", "-X", "utf8", "$ROOT/tests/fixtures/mcp_server.py", "stdio"]},
  "ghost": {"command": "definitely-not-a-program-xyz"}
}}
JSON
: > "$WORK/requests.jsonl"
"$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "hello" --model mock/default --no-session >/dev/null 2>"$WORK/err6u"
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = 0 ] && contains "$(cat "$WORK/err6u")" "untrusted project" && contains "$(cat "$WORK/err6u")" "mora trust" && ok "unknown project: MCP servers skipped with a notice" || bad "untrusted project skips MCP"
: > "$WORK/requests.jsonl"
OUT="$("$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "use mcp" --model mock/mcp --no-session --trust-project --allow 'mcp__fx__*' 2>"$WORK/err6")"
[ "$OUT" = "mcp said: echo: via mcp" ] && ok "MCP tool called through the CLI" || bad "mcp stdout: $OUT"
contains "$(cat "$WORK/err6")" "[mcp__fx__echo]" && ok "MCP tool activity shown" || bad "mcp tool activity"
contains "$(cat "$WORK/err6")" "ghost" && ok "failing server skipped with a warning" || bad "ghost warning"
[ "$(req_query 'sorted(t["function"]["name"] for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = "['mcp__fx__add', 'mcp__fx__echo', 'mcp__fx__fail', 'mcp__fx__image', 'mcp__fx__needs_ping', 'mcp__fx__null_error', 'mcp__fx__slow']" ] && ok "all 7 MCP tools offered with the mcp__server__tool names" || bad "mcp tool list"
: > "$WORK/requests.jsonl"
"$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "hello" --model mock/default --no-session --no-mcp >/dev/null 2>"$WORK/err7"
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = 0 ] && ! contains "$(cat "$WORK/err7")" "ghost" && ok "--no-mcp skips MCP servers" || bad "--no-mcp"

"$COLIBRI" run "$ROOT" -- trust --remove "$MCPPROJ" >/dev/null 2>&1
: > "$WORK/requests.jsonl"
"$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "hello" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = 0 ] && ok "mora trust --remove forgets the decision" || bad "trust --remove"
"$COLIBRI" run "$ROOT" -- trust "$MCPPROJ" >/dev/null 2>&1
: > "$WORK/requests.jsonl"
"$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "hello" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = 7 ] && ok "mora trust DIR trusts the project" || bad "mora trust"
: > "$WORK/requests.jsonl"
MORA_TRUST_ALL=1 "$COLIBRI" run "$ROOT" -- trust --remove "$MCPPROJ" >/dev/null 2>&1
MORA_TRUST_ALL=1 "$COLIBRI" run "$ROOT" -- --cwd "$MCPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "hello" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'sum(1 for t in posts[0]["body"]["tools"] if t["function"]["name"].startswith("mcp__"))')" = 7 ] && ok "MORA_TRUST_ALL=1 trusts every project" || bad "MORA_TRUST_ALL"

echo "== subagent task tool"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "delegate please" --model mock/delegate 2>"$WORK/err8")"
[ "$OUT" = "delegate finished: child report" ] && ok "task tool result reached the parent" || bad "task stdout: $OUT"
contains "$(cat "$WORK/err8")" "[task]" && ok "task call shown" || bad "task call shown"
[ "$(req_query 'len(posts)')" = 3 ] && ok "parent, child, parent: three model calls" || bad "task request count: $(req_query 'len(posts)')"
[ "$(req_query '[t["function"]["name"] for t in posts[1]["body"]["tools"]] == [t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "True" ] && ok "child has the parent's tool definitions (shared prefix)" || bad "child tools: $(req_query '[[t["function"]["name"] for t in p["body"]["tools"]] for p in posts[:2]]')"
SUBFILE="$(ls "$MORA_HOME"/sessions/*/subagents/*.jsonl 2>/dev/null | head -1)"
[ -n "$SUBFILE" ] && contains "$(cat "$SUBFILE")" "child report" && ok "child session saved as its own file" || bad "child session file"
JSON="$(mora -p "delegate please" --model mock/delegate --no-session --json 2>/dev/null)"
echo "$JSON" | "${PY[@]}" -c '
import json,sys
evs=[json.loads(l) for l in sys.stdin if l.strip()]
subs=[e for e in evs if e["type"]=="subagent"]
assert subs and all(e["task_id"]=="t1" and e["agent"]=="general" for e in subs), subs
inner=[e["event"]["type"] for e in subs]
assert "agent_start" in inner and "agent_end" in inner and "text_delta" in inner, inner
' && ok "--json carries wrapped subagent events" || bad "--json subagent events"
: > "$WORK/requests.jsonl"
mora -p "hello" --model mock/default --no-session --subagent-depth 0 >/dev/null 2>&1
[ "$(req_query '"task" in [t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "False" ] && ok "--subagent-depth 0 removes the task tool" || bad "--subagent-depth 0"

echo "== LSP: diagnostics after an edit, --no-lsp"
LSPPROJ="$WORK/lspproj"
mkdir -p "$LSPPROJ" "$WORK/lsphome"
cat > "$WORK/lsphome/config.json" <<JSON
{"lsp": {"servers": {"fake": {"command": "$PYCMD", "args": ["-I", "-X", "utf8", "$ROOT/tests/fixtures/lsp_server.py"], "extensions": ["fx"]}}}}
JSON
: > "$WORK/requests.jsonl"
OUT="$(MORA_HOME="$WORK/lsphome" "$COLIBRI" run "$ROOT" -- --cwd "$LSPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "write it" --model mock/lspedit --no-session --permission-mode accept_edits 2>"$WORK/err9")"
contains "$OUT" "LSP diagnostics after edit (fake): 1 error, 0 warnings" && ok "edit result carries LSP diagnostics" || bad "lsp stdout: $OUT $(cat "$WORK/err9")"
contains "$OUT" "sample.fx:2:1 error: found BAD [fake]" && ok "diagnostic shows line:col, severity and message" || bad "lsp diagnostic line"
[ "$(cat "$LSPPROJ/sample.fx")" = "$(printf 'ok line\nBAD line')" ] && ok "the edit itself was applied" || bad "sample.fx content"
contains "$(req_query 'posts[1]["body"]["messages"][-1]["content"]')" "LSP diagnostics after edit" && ok "diagnostics are in the tool result sent back to the model" || bad "diagnostics in tool message"
[ "$(req_query '"lsp" in [t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "True" ] && ok "lsp tool offered when a server is configured" || bad "lsp tool offered"
rm -f "$LSPPROJ/sample.fx"
: > "$WORK/requests.jsonl"
OUT="$(MORA_HOME="$WORK/lsphome" "$COLIBRI" run "$ROOT" -- --cwd "$LSPPROJ" --base-url "$BASE" --api-key-env MOCK_KEY -p "write it" --model mock/lspedit --no-session --no-lsp 2>/dev/null)"
! contains "$OUT" "LSP diagnostics" && [ "$(req_query '"lsp" in [t["function"]["name"] for t in posts[0]["body"]["tools"]]')" = "False" ] && ok "--no-lsp: no tool, no diagnostics" || bad "--no-lsp: $OUT"

echo "== subagent worktree isolation"
if command -v git >/dev/null 2>&1; then
  GITPROJ="$WORK/gitproj"
  mkdir -p "$GITPROJ"
  git -C "$GITPROJ" init -q
  git -C "$GITPROJ" config user.email e2e@example.com
  git -C "$GITPROJ" config user.name e2e
  echo base > "$GITPROJ/base.txt"
  git -C "$GITPROJ" add -A
  git -C "$GITPROJ" commit -q -m init
  OUT="$("$COLIBRI" run "$ROOT" -- --cwd "$GITPROJ" --base-url "$BASE" --api-key-env MOCK_KEY --edit-mode replace -p "delegate in a worktree" --model mock/wtwrite --no-session --permission-mode accept_edits 2>"$WORK/err9")"
  [ "$OUT" = "delegate finished: child report" ] && ok "worktree task result reached the parent" || bad "worktree stdout: $OUT"
  BR="$(git -C "$GITPROJ" for-each-ref --format='%(refname:short)' refs/heads/mora/)"
  [ -n "$BR" ] && ok "task branch $BR exists" || bad "task branch missing"
  WTDIR="$(ls -d "$GITPROJ"/.mora/worktrees/*/ 2>/dev/null | head -1)"
  [ -n "$WTDIR" ] && [ -f "${WTDIR}child_file.txt" ] && ok "the child wrote into its worktree" || bad "child worktree file"
  [ ! -e "$GITPROJ/child_file.txt" ] && ok "the main checkout is untouched" || bad "main checkout touched"
  [ -z "$(git -C "$GITPROJ" status --porcelain)" ] && ok "worktrees are git-ignored" || bad "git status not clean: $(git -C "$GITPROJ" status --porcelain)"
  [ "$(git -C "$GITPROJ" log -1 --format=%s "$BR")" = "mora task t1: make file" ] && ok "changes committed on the branch" || bad "branch commit message"
  OUT="$("$COLIBRI" run "$ROOT" -- --cwd "$PROJ" --base-url "$BASE" --api-key-env MOCK_KEY --edit-mode replace -p "delegate in a worktree" --model mock/wtwrite --no-session 2>/dev/null)"
  contains "$OUT" "needs a git repository" && ok "worktree isolation outside git is an error result" || bad "non-git isolation: $OUT"
else
  echo "  skip worktree isolation: git is not on PATH"
fi

echo "== image input"
"${PY[@]}" -c '
import base64,sys
open(sys.argv[1],"wb").write(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4//8/AAX+Av6nNYGEAAAAAElFTkSuQmCC"))' "$PROJ/pic.png"
OUT="$(mora -p "what is this picture" --image "$PROJ/pic.png" --model mock/plain --no-session 2>/dev/null)"
contains "$OUT" "plain answers" && ok "print mode --image runs" || bad "--image run: $OUT"
[ "$(req_query '[p["type"] for p in posts[-1]["body"]["messages"][-1]["content"]]')" = "['text', 'image_url']" ] && ok "--image sent as text plus image_url part" || bad "--image content parts"
[ "$(req_query 'posts[-1]["body"]["messages"][-1]["content"][1]["image_url"]["url"][:22]')" = "data:image/png;base64," ] && ok "image is a base64 data URL" || bad "image data URL"
OUT="$(mora -p "x" --image "$PROJ/hello.txt" --model mock/plain --no-session 2>&1)"
contains "$OUT" "not a PNG, JPEG, GIF or WebP" && ok "--image of a non-image is a clear error" || bad "--image non-image: $OUT"
OUT="$(mora -p "look at the picture" --model mock/readimg --no-session 2>/dev/null)"
contains "$OUT" "image said: [image pic.png" && ok "read of a PNG returns the image label" || bad "read image: $OUT"
[ "$(req_query '[p["type"] for p in posts[-1]["body"]["messages"][-1]["content"]]')" = "['text', 'image_url']" ] && ok "tool-result image follows the tool message as a user message" || bad "tool-result image message"
[ "$(req_query 'posts[-1]["body"]["messages"][-2]["role"]')" = "tool" ] && ok "tool message precedes the image message" || bad "tool then image order"

echo "== ACP server (mora acp)"
ACPOUT="$("${PY[@]}" "$ROOT/tests/fixtures/acp_client.py" "$COLIBRI" "$ROOT" --base-url "$BASE" 2>&1)"
echo "$ACPOUT" | grep -E '^(==|  ok|  FAIL)'
PASS=$((PASS + $(grep -c '^  ok ' <<<"$ACPOUT")))
FAIL=$((FAIL + $(grep -c '^  FAIL ' <<<"$ACPOUT")))

echo "== interactive UI (pty)"
if [ "$(uname -s 2>/dev/null)" = Linux ]; then
  TUIOUT="$("${PY[@]}" "$ROOT/tests/e2e/pty_tui.py" "$COLIBRI" "$ROOT" "$BASE" "$PROJ" 2>&1)"
  echo "$TUIOUT" | grep -E '^  (ok|FAIL)'
  PASS=$((PASS + $(grep -c '^  ok ' <<<"$TUIOUT")))
  FAIL=$((FAIL + $(grep -c '^  FAIL ' <<<"$TUIOUT")))
  if ! grep -q '^  ok ' <<<"$TUIOUT"; then bad "pty UI test produced no result: $TUIOUT"; fi
else
  echo "  skip interactive UI: the pty test needs Linux"
fi

echo "== permissions (print mode asks nothing)"
rm -f "$PROJ/acp_out.txt" "$PROJ/.env"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "write the file" --model mock/acpwrite --no-session 2>"$WORK/err_p1")"
RC=$?
[ "$RC" = 0 ] && [ ! -e "$PROJ/acp_out.txt" ] && ok "an edit that would ask is denied in print mode" || bad "print-mode edit denial (rc $RC)"
contains "$OUT" "permission needed" && contains "$OUT" "--allow 'Edit(/*.txt)'" && contains "$OUT" "--permission-mode accept_edits" && ok "the model is told which rule to add or mode to pass" || bad "denial text: $OUT"
contains "$(cat "$WORK/err_p1")" "permission denied" && contains "$(cat "$WORK/err_p1")" "--allow 'Edit(/*.txt)'" && ok "stderr names the rule" || bad "denial on stderr: $(cat "$WORK/err_p1")"
mora -p "write the file" --model mock/acpwrite --no-session --allow 'Edit(/*.txt)' >/dev/null 2>&1
[ -e "$PROJ/acp_out.txt" ] && ok "--allow rule lets the edit through" || bad "--allow rule"
rm -f "$PROJ/acp_out.txt"
mora -p "write the file" --model mock/acpwrite --no-session --permission-mode accept_edits >/dev/null 2>&1
[ -e "$PROJ/acp_out.txt" ] && ok "--permission-mode accept_edits allows edits in the workspace" || bad "accept_edits"
rm -f "$PROJ/acp_out.txt"
# smart mode: tier 2, an edit inside the project, runs with no review
: > "$WORK/requests.jsonl"
OUT="$(mora -p "write the file" --model mock/acpwrite --no-session --permission-mode smart --approval-model mock/judgecrit 2>/dev/null)"
[ -e "$PROJ/acp_out.txt" ] && ok "smart mode, tier 2: an edit inside the project runs unreviewed" || bad "smart tier 2: $OUT"
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judgecrit")')" -eq 0 ] && ok "no approval request for a tier-2 edit" || bad "tier 2 review: $(req_query '[p["body"].get("model") for p in posts]')"
rm -f "$PROJ/acp_out.txt"
# tier 1: a read runs with no review
: > "$WORK/requests.jsonl"
mora -p "read the file" --model mock/advised --no-session --permission-mode smart --approval-model mock/judgecrit >/dev/null 2>"$WORK/err_sa"
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judgecrit")')" -eq 0 ] && ok "smart mode, tier 1: a read runs without the approval model" || bad "tier 1 review: $(cat "$WORK/err_sa")"
# tier 3: a command is reviewed; stage 1 ALLOW runs it, stage 2 is not asked
: > "$WORK/requests.jsonl"
OUT="$(mora -p "go" --model mock/bashprintf --no-session --permission-mode smart --approval-model mock/judge 2>"$WORK/err_sc")"
contains "$OUT" "flora-bash-ok" && ok "smart mode, tier 3: the approval model allows a command" || bad "smart allow: $OUT"
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judge")')" -eq 1 ] && ok "stage 1 ALLOW: one approval request, no stage 2" || bad "stage count: $(req_query '[p["body"].get("model") for p in posts]')"
contains "$(cat "$WORK/err_sc")" "[approval] allowed bash" && ok "stderr reports the allow" || bad "approval allow line: $(cat "$WORK/err_sc")"
# critical: the denial text goes back to the agent
: > "$WORK/requests.jsonl"
OUT="$(mora -p "go" --model mock/gitpush --no-session --permission-mode smart --approval-model mock/judgecrit 2>"$WORK/err_sd")"
contains "$OUT" "Blocked by the approval model: sends secrets out" && contains "$OUT" "Tool call denied" && ok "smart mode: a critical verdict is refused to the agent with the reason" || bad "smart critical: $OUT"
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judgecrit")')" -eq 2 ] && ok "a BLOCK at stage 1 goes on to stage 2" || bad "two stages: $(req_query '[p["body"].get("model") for p in posts]')"
contains "$(req_query '[m for p in posts if p["body"].get("model")=="judgecrit" for m in [json.dumps(p["body"]["messages"][-1])]][-1]')" "VERDICT" && ok "stage 2 ends with the verdict instruction" || bad "stage 2 instruction"
contains "$(cat "$WORK/err_sd")" "[approval] blocked bash: sends secrets out" && ok "stderr reports the block" || bad "approval block line: $(cat "$WORK/err_sd")"
# high: the person decides; print mode has none, so it is refused
OUT="$(mora -p "go" --model mock/gitpush --no-session --permission-mode smart --approval-model mock/judgedeny 2>"$WORK/err_se")"
contains "$OUT" "judged this action high risk (not now)" && ok "smart mode: a high verdict with no one to ask is refused" || bad "smart high: $OUT"
# the approval model is separate from the advisor: an advisor alone is not a reviewer, the main model is
: > "$WORK/requests.jsonl"
OUT="$(mora -p "go" --model mock/bashself --no-session --permission-mode smart --advisor mock/judge 2>/dev/null)"
contains "$OUT" "flora-bash-ok" && [ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judge" and "BEGIN-ACTION" in json.dumps(p["body"]))')" -eq 0 ] && [ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="bashself" and "BEGIN-ACTION" in json.dumps(p["body"]))')" -ge 1 ] && ok "with no approval model and no smol role the main model reviews; the advisor never does" || bad "main model reviewer: $OUT"
# tier 1: a read-only shell command runs without any review
: > "$WORK/requests.jsonl"
OUT="$(mora -p "go" --model mock/bashrun --no-session --permission-mode smart --approval-model mock/judgecrit 2>/dev/null)"
contains "$OUT" "flora-bash-ok" && [ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judgecrit")')" -eq 0 ] && ok "smart mode, tier 1: a read-only shell command runs unreviewed" || bad "read-only tier 1: $OUT"
# without --approval-model the smol role reviews
: > "$WORK/requests.jsonl"
OUT="$(mora -p "go" --model mock/bashprintf --no-session --permission-mode smart --smol mock/judge 2>/dev/null)"
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judge")')" -ge 1 ] && ok "the smol role is the default approval model" || bad "smol approval: $OUT"
# a broad allow rule is ignored in smart mode, a narrow one counts
: > "$WORK/requests.jsonl"
mora -p "go" --model mock/bashprintf --no-session --permission-mode smart --approval-model mock/judge --allow 'Bash(*)' >/dev/null 2>&1
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judge")')" -ge 1 ] && ok "a broad Bash rule does not skip the review in smart mode" || bad "broad rule"
: > "$WORK/requests.jsonl"
mora -p "go" --model mock/bashprintf --no-session --permission-mode smart --approval-model mock/judge --allow 'Bash(printf flora-bash-ok)' >/dev/null 2>&1
[ "$(req_query 'sum(1 for p in posts if p["body"].get("model")=="judge")')" -eq 0 ] && ok "a narrow Bash rule runs unreviewed" || bad "narrow rule"
OUT="$(mora approval defaults 2>&1)"
contains "$OUT" "force-pushing" && contains "$OUT" "\"environment\"" && ok "mora approval defaults prints the template and slots" || bad "approval defaults: $OUT"
OUT="$(mora -p "write the file" --model mock/acpwrite --no-session --permission-mode plan 2>/dev/null)"
[ ! -e "$PROJ/acp_out.txt" ] && contains "$OUT" "read-only mode" && ok "plan mode refuses edits as read-only" || bad "plan mode: $OUT"
OUT="$(mora -p "write the file" --model mock/acpwrite --no-session --permission-mode bypass --deny 'Write(acp_out.txt)' 2>/dev/null)"
[ ! -e "$PROJ/acp_out.txt" ] && contains "$OUT" "denied by the rule Write(acp_out.txt) (--deny)" && ok "--deny beats bypass" || bad "--deny: $OUT"
OUT="$(mora -p "write env" --model mock/envwrite --no-session --permission-mode accept_edits --allow 'Edit(.env)' 2>/dev/null)"
[ ! -e "$PROJ/.env" ] && contains "$OUT" "protected" && ok "a protected path asks even with an allow rule (denied in print mode)" || bad "protected path: $OUT"
mora -p "write env" --model mock/envwrite --no-session --permission-mode bypass >/dev/null 2>&1
[ -e "$PROJ/.env" ] && ok "bypass writes protected paths" || bad "bypass protected"
rm -f "$PROJ/.env"
OUT="$(mora -p "go" --model mock/rmroot --no-session --permission-mode bypass 2>/dev/null)"
contains "$OUT" "blocked in every mode" && ok "the hard blocklist denies rm -rf / even in bypass" || bad "blocklist: $OUT"
OUT="$(mora -p "go" --model mock/gitpush --no-session --allow 'Bash(git *)' --deny 'Bash(git push *)' 2>/dev/null)"
contains "$OUT" "denied by the rule Bash(git push *)" && ok "a deny rule beats an allow rule" || bad "deny vs allow: $OUT"
OUT="$(mora -p "go" --model mock/bashrun --no-session 2>/dev/null)"
contains "$OUT" "flora-bash-ok" && ok "read-only commands run without a rule" || bad "read-only bash: $OUT"
mora -p hi --permission-mode bogus >/dev/null 2>"$WORK/err_p2"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err_p2")" "unknown --permission-mode" && ok "unknown --permission-mode is an error" || bad "bogus mode (rc $RC)"
# project rules: allow rules only for a trusted project, deny rules always
PERMPROJ="$WORK/permproj"
mkdir -p "$PERMPROJ/.mora" "$PERMPROJ/.git"
cat > "$PERMPROJ/.mora/settings.json" <<'JSON'
{"permissions": {"allow": ["Edit(/*.txt)"], "deny": ["Bash(git push *)"]}}
JSON
pmora() { "$COLIBRI" run "$ROOT" -- --cwd "$PERMPROJ" --base-url "$BASE" --api-key-env MOCK_KEY --no-lsp --no-memory --no-session "$@"; }
pmora -p "write" --model mock/acpwrite >/dev/null 2>"$WORK/err_p3"
[ ! -e "$PERMPROJ/acp_out.txt" ] && contains "$(cat "$WORK/err_p3")" "untrusted project" && ok "an untrusted project's allow rules are ignored (with a notice)" || bad "untrusted allow: $(cat "$WORK/err_p3")"
OUT="$(pmora -p "go" --model mock/gitpush --permission-mode bypass 2>/dev/null)"
contains "$OUT" "denied by the rule Bash(git push *)" && ok "an untrusted project's deny rules still load" || bad "untrusted deny: $OUT"
MORA_TRUST_ALL=1 pmora -p "write" --model mock/acpwrite >/dev/null 2>&1
[ -e "$PERMPROJ/acp_out.txt" ] && ok "a trusted project's allow rules apply" || bad "trusted allow"

echo "== hooks: PreToolUse hook from .mora/hooks.json"
mkdir -p "$PROJ/.mora"
cat > "$PROJ/.mora/hooks.json" <<'HOOKS'
{"hooks": {"PreToolUse": [{"matcher": "Read", "hooks": [{"type": "command", "command": "echo 'reads are off' >&2; exit 2"}]}]}}
HOOKS
last_tool_msg() { req_query 'posts[-1]["body"]["messages"][-1]["content"]'; }
MORA_TRUST_ALL=1 mora -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>&1
contains "$(last_tool_msg)" "reads are off" && ok "hook denied the call and the model saw the reason" || bad "hook deny reason (got: $(last_tool_msg))"
mora -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>&1
contains "$(last_tool_msg)" "hello from mora" && ok "project hooks do not run without trust" || bad "untrusted project hooks"
MORA_TRUST_ALL=1 mora -p "Read hello.txt and tell me what it says" --model mock/default --no-session --no-hooks >/dev/null 2>&1
contains "$(last_tool_msg)" "hello from mora" && ok "--no-hooks" || bad "--no-hooks"
rm -rf "$PROJ/.mora"

echo "== structured output (--output-schema)"
cat > "$WORK/schema.json" <<'JSON'
{"type": "object", "properties": {"answer": {"type": "integer"}}, "required": ["answer"], "additionalProperties": false}
JSON
mkdir -p "$WORK" && : > "$WORK/requests.jsonl"
OUT="$(mora -p "what is the answer" --model mock/schema-retry --no-session --output-schema "$WORK/schema.json" 2>"$WORK/err_s1")"
[ "$OUT" = '{"answer":42}' ] && ok "--output-schema prints only the validated JSON (after one retry)" || bad "output-schema stdout: $OUT / $(cat "$WORK/err_s1")"
[ "$(req_query 'len(posts)')" = "2" ] && contains "$(req_query 'json.dumps(posts[-2]["body"]["messages"][-1]["content"])')" "Required output format" && ok "the schema went into the user turn" || bad "schema instruction"
OUT="$(mora -p "what is the answer" --model mock/schema-retry --no-session --output-schema "$WORK/schema.json" --json 2>/dev/null | tail -1)"
contains "$OUT" '"type":"structured_output"' && contains "$OUT" '"valid":true' && contains "$OUT" '"answer":42' && ok "--json ends with a structured_output event" || bad "structured_output event: $OUT"
OUT="$(mora -p "x" --model mock/schema-bad --no-session --output-schema "$WORK/schema.json" 2>"$WORK/err_s2")"; RC=$?
[ "$RC" = 1 ] && [ -z "$OUT" ] && contains "$(cat "$WORK/err_s2")" "does not match the output schema" && ok "a final mismatch exits 1 with the errors on stderr" || bad "schema failure: rc=$RC out=$OUT err=$(cat "$WORK/err_s2")"
mora -p "x" --model mock/schema-retry --no-session --output-schema "$WORK/missing.json" >/dev/null 2>"$WORK/err_s3"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err_s3")" "--output-schema" && ok "an unreadable schema file is an error" || bad "missing schema file"

echo "== commit (mora commit)"
if command -v git >/dev/null 2>&1; then
  CPROJ="$WORK/commitproj"
  mkdir -p "$CPROJ"
  cgit() { git -C "$CPROJ" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false "$@"; }
  cgit init -q -b main
  cgit config user.email t@example.com; cgit config user.name T; cgit config commit.gpgsign false
  printf 'one\n' > "$CPROJ/a.py"
  cgit add -A && cgit commit -q -m "feat: init"
  printf 'one\ntwo\n' > "$CPROJ/a.py"
  printf 'new\n' > "$CPROJ/b.py"
  printf 'TOKEN=topsecretvalue\n' > "$CPROJ/.env"
  cmora() { "$COLIBRI" run "$ROOT" -- --cwd "$CPROJ" --base-url "$BASE" --api-key-env MOCK_KEY --no-lsp --no-memory --no-session "$@"; }
  : > "$WORK/requests.jsonl"
  OUT="$(cmora commit --dry-run --model mock/commitmock 2>"$WORK/err_c1")"; RC=$?
  [ "$RC" = 0 ] && contains "$OUT" "2 commits for the changes" && contains "$OUT" "feat: change a.py" && contains "$OUT" "feat: change b.py" && contains "$OUT" "Dry run" && ok "mora commit --dry-run prints the plan" || bad "commit dry-run: rc=$RC out=$OUT err=$(cat "$WORK/err_c1")"
  [ "$(cgit rev-list --count HEAD)" = 1 ] && ok "a dry run commits nothing" || bad "dry run committed"
  [ "$(req_query 'len(posts[0]["body"].get("tools") or [])')" = 0 ] && ok "the commit model has no tools" || bad "commit tools: $(req_query 'posts[0]["body"].get("tools")')"
  contains "$(req_query 'json.dumps(posts[0]["body"]["messages"][-1]["content"])')" "Conventional Commits" && ! contains "$(req_query 'json.dumps(posts[0]["body"]["messages"][-1]["content"])')" "topsecretvalue" && ok "the prompt has the style examples and not the secret file" || bad "commit prompt"
  OUT="$(cmora commit --model mock/commitmock -- FAIL FIRST 2>"$WORK/err_c2")"; RC=$?
  [ "$RC" = 0 ] && contains "$OUT" "feat: change a.py" && [ "$(cgit rev-list --count HEAD)" = 3 ] && [ "$(cgit log -1 --format=%s)" = "feat: change b.py" ] && ok "mora commit makes the commits (after the plan was corrected)" || bad "commit run: rc=$RC out=$OUT err=$(cat "$WORK/err_c2")"
  [ "$(cgit status --porcelain)" = "?? .env" ] && ok "the secret-looking file stayed out" || bad "commit left: $(cgit status --porcelain)"
  printf 'one\ntwo\nthree\n' > "$CPROJ/a.py"
  printf 'x\n' > "$CPROJ/c.py"
  cgit add c.py
  OUT="$(cmora commit --model mock/commitmock 2>/dev/null)"; RC=$?
  [ "$RC" = 0 ] && [ "$(cgit log -1 --format=%s)" = "feat: change c.py" ] && [ "$(cgit status --porcelain | head -1)" = " M a.py" ] && ok "with something staged only the staged changes are committed" || bad "commit staged: rc=$RC $OUT $(cgit status --porcelain)"
  OUT="$(cmora commit --all --single --model mock/commitmock 2>/dev/null)"; RC=$?
  [ "$RC" = 0 ] && [ "$(cgit log -1 --format=%s)" = "chore: update things" ] && ok "--single makes one commit with a generated message" || bad "commit single: rc=$RC $OUT"
  OUT="$(cmora commit --model mock/commitmock 2>/dev/null)"
  contains "$OUT" "Nothing to commit" && ok "nothing to commit is not an error" || bad "commit clean: $OUT"
  printf 'hook\n' > "$CPROJ/d.py"
  printf '#!/bin/sh\necho nope >&2\nexit 1\n' > "$CPROJ/.git/hooks/pre-commit"; chmod +x "$CPROJ/.git/hooks/pre-commit"
  BEFORE="$(cgit rev-parse HEAD)"
  cmora commit --model mock/commitmock >/dev/null 2>"$WORK/err_c3"; RC=$?
  [ "$RC" = 1 ] && contains "$(cat "$WORK/err_c3")" "nope" && [ "$(cgit rev-parse HEAD)" = "$BEFORE" ] && [ -z "$(cgit diff --cached --name-only)" ] && ok "a failing hook is reported, exits 1 and leaves the index clean" || bad "commit hook: rc=$RC $(cat "$WORK/err_c3")"
  rm -f "$CPROJ/.git/hooks/pre-commit"
else
  echo "  skip (git not found)"
fi

echo "== review (mora review)"
if command -v git >/dev/null 2>&1; then
  REVPROJ="$WORK/revproj"
  mkdir -p "$REVPROJ"
  rgit() { git -C "$REVPROJ" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false "$@"; }
  rgit init -q
  printf 'def div(a, b):\n    return a / b\n' > "$REVPROJ/calc.py"
  rgit add -A && rgit commit -q -m init
  printf 'def div(a, b):\n    return a / b\n\ndef mul(a, b):\n    return a * b\n' > "$REVPROJ/calc.py"
  rmora() { "$COLIBRI" run "$ROOT" -- --cwd "$REVPROJ" --base-url "$BASE" --api-key-env MOCK_KEY --no-lsp --no-memory --no-session "$@"; }
  : > "$WORK/requests.jsonl"
  OUT="$(rmora review --model mock/default --review-model mock/reviewmock 2>"$WORK/err_r1")"; RC=$?
  [ "$RC" = 0 ] && contains "$OUT" "[P0] Division by zero" && contains "$OUT" "calc.py:2" && contains "$OUT" "Verdict: needs changes" && ok "mora review prints findings and a verdict" || bad "review: rc=$RC out=$OUT err=$(cat "$WORK/err_r1")"
  FIRST="${OUT%%\[P2\]*}"
  contains "$FIRST" "[P0]" && ok "findings are sorted by priority (P0 before P2)" || bad "review order: $OUT"
  [ "$(req_query 'sorted(set(r["body"]["model"] for r in posts))')" = "['reviewmock']" ] && ok "--review-model picks the reviewer's model" || bad "review model: $(req_query 'sorted(set(r["body"]["model"] for r in posts))')"
  contains "$(req_query 'json.dumps(posts[0]["body"]["messages"][-1]["content"])')" "+def mul" && ok "the reviewer was given the diff" || bad "review diff not in the prompt"
  [ "$(req_query 'sorted(t["function"]["name"] for t in posts[0]["body"]["tools"])')" = "['bash', 'read']" ] && ok "the reviewer has read-only tools (lean preset: bash, read-only under plan mode, replaces grep/find/ls)" || bad "reviewer tools: $(req_query 'sorted(t["function"]["name"] for t in posts[0]["body"]["tools"])')"
  OUT="$(rmora review --json --model mock/default --review-model mock/reviewmock -- focus on crashes 2>/dev/null)"; RC=$?
  [ "$RC" = 0 ] && contains "$OUT" '"verdict":"needs changes"' && contains "$(req_query 'json.dumps(posts[-2]["body"]["messages"][-1]["content"])')" "focus on crashes" && ok "mora review --json prints JSON; instructions after -- reach the reviewer" || bad "review --json: rc=$RC out=$OUT"
  rgit add -A && rgit commit -q -m "add mul"
  OUT="$(rmora review --model mock/default 2>/dev/null)"
  contains "$OUT" "Nothing to review" && ok "a clean tree has nothing to review" || bad "clean review: $OUT"
  OUT="$(rmora review --commit HEAD --model mock/default --review-model mock/reviewmock 2>/dev/null)"
  contains "$OUT" "[P0] Division by zero" && ok "mora review --commit" || bad "review --commit: $OUT"
  rmora review --commit nosuchcommit >/dev/null 2>"$WORK/err_r2"; RC=$?
  [ "$RC" = 1 ] && contains "$(cat "$WORK/err_r2")" "not a commit" && ok "a bad review target is an error" || bad "review bad target: rc=$RC $(cat "$WORK/err_r2")"
else
  echo "  skip (git not found)"
fi

echo "== secret hygiene: env scrubbing, redaction"
export E2E_API_KEY="e2e-api-key-value-1" E2E_PLAIN="plain-value"
OUT="$(mora -p "go" --model mock/envdump --no-session --permission-mode bypass 2>/dev/null)"
[ "$OUT" = "bash said: [][plain-value][]" ] && ok "bash children do not inherit *KEY* variables (other variables stay)" || bad "env scrub: $OUT"
SCRUBHOME="$WORK/scrubhome"; mkdir -p "$SCRUBHOME"
echo '{"env": {"allow": ["E2E_API_*"]}}' > "$SCRUBHOME/config.json"
OUT="$(MORA_HOME="$SCRUBHOME" mora -p "go" --model mock/envdump --no-session --permission-mode bypass 2>/dev/null)"
[ "$OUT" = "bash said: [][plain-value][[REDACTED]]" ] && ok "env.allow lets a variable through (its value is still redacted in the result)" || bad "env allow: $OUT"
echo '{"env": {"scrub": false}}' > "$SCRUBHOME/config.json"
OUT="$(MORA_HOME="$SCRUBHOME" mora -p "go" --model mock/envdump --no-session --permission-mode bypass 2>/dev/null)"
[ "$OUT" = "bash said: [[REDACTED]][plain-value][[REDACTED]]" ] && ok "env.scrub=false passes everything (values still redacted in the result)" || bad "env scrub off: $OUT"
echo '{"env": {"scrub": "no"}}' > "$SCRUBHOME/config.json"
MORA_HOME="$SCRUBHOME" mora -p "go" --model mock/envdump --no-session >/dev/null 2>"$WORK/err_env"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err_env")" "env.scrub" && ok "a bad env section is a config error" || bad "bad env section (rc $RC)"
rm -f "$SCRUBHOME/config.json"
mora -p "go" --model mock/leak --permission-mode bypass >/dev/null 2>&1
contains "$(last_tool_msg)" "key=[REDACTED] gh=[REDACTED]" && ok "tool results are redacted before the model sees them" || bad "redaction: $(last_tool_msg)"
SESSION_FILE="$(ls -t "$MORA_HOME"/sessions/*/*.jsonl | head -1)"
if grep -q "ghp_abcdefghij" "$SESSION_FILE" || grep -q "key=secret-key" "$SESSION_FILE"; then bad "the session file holds a secret"; else ok "the session file holds no secret"; fi
contains "$(cat "$SESSION_FILE")" "[REDACTED]" && ok "the session file has the redaction marks" || bad "session marks"

echo "== usage: session entries, mora usage, pricing"
USEHOME="$WORK/usehome"; mkdir -p "$USEHOME"
echo '{"pricing": {"mock/default": {"input": 1.0, "output": 2.0, "cache_read": 0.5}}}' > "$USEHOME/config.json"
MORA_HOME="$USEHOME" mora -p "Read hello.txt and tell me what it says" --model mock/default >/dev/null 2>&1
USE_FILE="$(ls -t "$USEHOME"/sessions/*/*.jsonl | head -1)"
[ "$(grep -c '"custom_type":"usage"' "$USE_FILE")" = 2 ] && ok "one usage entry per model call in the session file" || bad "usage entries: $(grep -c custom_type "$USE_FILE")"
contains "$(cat "$USE_FILE")" '"model":"mock/default"' && ok "the usage entry names the model" || bad "usage model"
OUT="$(MORA_HOME="$USEHOME" mora usage --json 2>&1)"
[ "$("${PY[@]}" -c 'import json,sys; d=json.loads(sys.argv[1]); print(d["total"]["turns"], d["by_model"]["mock/default"]["input"] > 0, d["total"]["cost"] > 0)' "$OUT")" = "2 True True" ] && ok "mora usage --json totals turns, tokens and cost" || bad "usage json: $OUT"
OUT="$(MORA_HOME="$USEHOME" mora usage 2>&1)"
contains "$OUT" "mock/default" && contains "$OUT" "day" && ok "mora usage prints a table by model and by day" || bad "usage table: $OUT"
OUT="$(MORA_HOME="$USEHOME" mora usage --since 1h --json 2>&1)"
contains "$OUT" '"turns":2' && ok "--since keeps recent turns" || bad "since: $OUT"
OUT="$(MORA_HOME="$WORK/emptyhome" mora usage 2>&1)"
contains "$OUT" "No usage recorded" && ok "no sessions: says so" || bad "empty usage: $OUT"
mora usage --since bogus >/dev/null 2>"$WORK/err_since"; RC=$?
[ "$RC" = 1 ] && contains "$(cat "$WORK/err_since")" "--since" && ok "a bad --since is an error" || bad "bad since (rc $RC)"

echo "== notify: program called at the end of the turn"
NOTEHOME="$WORK/notehome"; mkdir -p "$NOTEHOME"
cat > "$WORK/notify.sh" <<NOTE
#!/bin/sh
printf '%s' "\$1" > "$WORK/notify_arg.txt"
NOTE
echo "{\"notify\": [\"sh\", \"$WORK/notify.sh\"]}" > "$NOTEHOME/config.json"
MORA_HOME="$NOTEHOME" mora -p "Read hello.txt and tell me what it says" --model mock/default >/dev/null 2>&1
NOTE_ARG="$(cat "$WORK/notify_arg.txt" 2>/dev/null)"
[ "$("${PY[@]}" -c 'import json,sys; d=json.loads(sys.argv[1]); print(d["type"], d["cwd"] == sys.argv[2], d["input_messages"], d["usage"]["input"] > 0, "hello from mora" in d["last_assistant_message"], bool(d["session_id"]), d["duration_ms"] >= 0)' "$NOTE_ARG" "$PROJ")" = "agent-turn-complete True 1 True True True True" ] && ok "notify gets the turn summary as JSON in the last argument" || bad "notify payload: $NOTE_ARG"
echo '{"notify": ["/nonexistent/notify-prog"]}' > "$NOTEHOME/config.json"
OUT="$(MORA_HOME="$NOTEHOME" mora -p "hi" --model mock/plain --no-session 2>"$WORK/err_notify")"; RC=$?
[ "$RC" = 0 ] && ! contains "$(cat "$WORK/err_notify")" "notify" && { contains "$(cat "$NOTEHOME/debug.log")" "cannot start" || contains "$(cat "$NOTEHOME/debug.log")" "exited with"; } && ok "a failing notify program never reaches the screen, only debug.log" || bad "notify failure (rc $RC): $(cat "$WORK/err_notify")"

echo "== model roles and key rotation"
OUT="$(mora -p "Read hello.txt and tell me what it says" --role default=mock/default --no-session 2>/dev/null)"
contains "$OUT" "hello from mora" && ok "--role default=... picks the main model" || bad "--role default: $OUT"
[ "$(req_query 'posts[-1]["body"]["model"]')" = "default" ] && ok "the role's model id reaches the provider" || bad "role model id"
mora -p "hi" --role tiny=mock/default --no-session >/dev/null 2>"$WORK/err_role"
[ "$?" != 0 ] && contains "$(cat "$WORK/err_role")" "unknown role" && ok "an unknown role is refused" || bad "unknown role: $(cat "$WORK/err_role")"
mora -p "hi" --model smol --no-session >/dev/null 2>"$WORK/err_role2"
[ "$?" != 0 ] && contains "$(cat "$WORK/err_role2")" "role \`smol\` is not set" && ok "an unset role is named in the error" || bad "unset role: $(cat "$WORK/err_role2")"
OUT="$(MOCK_KEY_2=second-key mora -p "Read hello.txt and tell me what it says" --model mock/default --no-session -v 2>"$WORK/err_rot")"
contains "$OUT" "hello from mora" && ! contains "$(cat "$WORK/err_rot")" "secret-key" && ok "extra key variables work and no key is printed with -v" || bad "extra keys: $(cat "$WORK/err_rot")"

echo "== learning loop: session search, reflection"
LRHOME="$WORK/lrhome"; rm -rf "$LRHOME" "$PROJ/.mora"; mkdir -p "$LRHOME"
OTHER="$WORK/other"; mkdir -p "$OTHER"
MORA_HOME="$LRHOME" mora -p "zebra crossing question" --model mock/plain >/dev/null 2>&1
MORA_HOME="$LRHOME" "$COLIBRI" run "$ROOT" -- --cwd "$OTHER" --base-url "$BASE" --api-key-env MOCK_KEY --no-lsp --no-memory -p "zebra in the other project" --model mock/plain >/dev/null 2>&1
OUT="$(MORA_HOME="$LRHOME" mora sessions search zebra 2>&1)"
contains "$OUT" "zebra crossing question" && ! contains "$OUT" "other project" && ok "mora sessions search finds this project's sessions only" || bad "sessions search: $OUT"
OUT="$(MORA_HOME="$LRHOME" mora sessions search zebra --all 2>&1)"
contains "$OUT" "zebra crossing question" && contains "$OUT" "zebra in the other project" && ok "--all searches every project" || bad "sessions search --all: $OUT"
OUT="$(MORA_HOME="$LRHOME" mora sessions search zebra --json 2>&1)"
"${PY[@]}" -c '
import json,sys
d=json.loads(sys.argv[1])
assert len(d)==1 and d[0]["title"]=="zebra crossing question" and d[0]["snippets"] and d[0]["score"]>=1 and d[0]["id"], d
' "$OUT" && ok "--json prints id, date, title, snippets" || bad "sessions search --json: $OUT"
OUT="$(MORA_HOME="$LRHOME" mora sessions search zebra giraffe 2>&1)"
contains "$OUT" "No matching sessions." && ok "every word must match" || bad "sessions search all-words: $OUT"
MORA_HOME="$LRHOME" mora sessions >/dev/null 2>&1; [ "$?" != 0 ] && ok "mora sessions without search is a usage error" || bad "mora sessions usage"

: > "$WORK/requests.jsonl"
MORA_HOME="$LRHOME" mora_mem -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>"$WORK/err_lr0"
[ "$(req_query 'sum(1 for p in posts if "You maintain the long-term memory" in json.dumps(p["body"]))')" = 0 ] && [ ! -e "$PROJ/.mora/memory.jsonl" ] && ok "print mode: reflection is off by default" || bad "reflect default: $(cat "$WORK/err_lr0")"
echo '{"memory": {"reflect": "auto"}, "models": {"smol": "mock/smolmodel"}}' > "$LRHOME/config.json"
: > "$WORK/requests.jsonl"
MORA_HOME="$LRHOME" mora_mem -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>"$WORK/err_lr1"
[ "$(req_query 'sum(1 for p in posts if "You maintain the long-term memory" in json.dumps(p["body"]))')" = 1 ] && [ "$(req_query 'posts[-1]["body"]["model"]')" = "smolmodel" ] && ok "memory.reflect=auto reflects after the run with the smol role" || bad "reflect auto request: $(cat "$WORK/err_lr1")"
[ ! -e "$PROJ/.mora/memory.jsonl" ] && contains "$(cat "$WORK/err_lr1")" "E2E learned fact" && ok "print mode never applies without memory.reflect_print: the proposal is only listed on stderr" || bad "print mode suggest only: $(cat "$WORK/err_lr1")"
echo '{"memory": {"reflect": "auto", "reflect_print": "auto"}, "models": {"smol": "mock/smolmodel"}}' > "$LRHOME/config.json"
MORA_HOME="$LRHOME" mora_mem -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>"$WORK/err_lr1b"
[ ! -e "$PROJ/.mora/memory.jsonl" ] && ok "memory.reflect_print=auto in a project that is not trusted applies nothing" || bad "reflect_print untrusted: $(cat "$WORK/err_lr1b")"
MORA_HOME="$LRHOME" mora_mem --trust-project -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>"$WORK/err_lr1c"
contains "$(cat "$PROJ/.mora/memory.jsonl" 2>/dev/null)" "E2E learned fact" && ok "memory.reflect_print=auto in a trusted project saves the project note" || bad "auto memory file: $(cat "$WORK/err_lr1c")"
[ -f "$LRHOME/skills/_drafts/e2e-skill/SKILL.md" ] && [ ! -e "$LRHOME/skills/e2e-skill" ] && ok "a skill draft waits in skills/_drafts" || bad "skill draft"
echo '{"memory": {"reflect": "off"}}' > "$LRHOME/config.json"
: > "$WORK/requests.jsonl"
MORA_HOME="$LRHOME" mora_mem -p "Read hello.txt and tell me what it says" --model mock/default --no-session >/dev/null 2>&1
[ "$(req_query 'sum(1 for p in posts if "You maintain the long-term memory" in json.dumps(p["body"]))')" = 0 ] && ok "memory.reflect=off makes no reflection call" || bad "reflect off"
rm -rf "$PROJ/.mora"

echo "== python tool: persistent session, mora bridge, permissions"
OUT="$(mora -p "go" --model mock/pystate --no-session --allow 'Python(*)' 2>/dev/null)"
[ "$OUT" = "pystate said: 42" ] && ok "python: variables persist between two calls (20, then x + 22)" || bad "python state: $OUT"
OUT="$(mora -p "go" --model mock/pystate --no-session 2>&1)"
contains "$OUT" "no one to ask in print mode" && ok "python: denied in print mode without a Python rule" || bad "python print mode: $OUT"
OUT="$(mora -p "go" --model mock/pystate --no-session --permission-mode plan 2>&1)"
contains "$OUT" "read-only mode" && ok "python: denied in plan mode" || bad "python plan mode: $OUT"
OUT="$(mora -p "go" --model mock/pystate --no-session --permission-mode bypass 2>/dev/null)"
[ "$OUT" = "pystate said: 42" ] && ok "python: allowed in bypass mode" || bad "python bypass: $OUT"
OUT="$(mora -p "go" --model mock/pybridge --no-session --allow 'Python(*)' 2>/dev/null)"
[ "$OUT" = "pybridge said: hello from mora" ] && ok "python: mora.read goes through mora's read tool" || bad "python bridge: $OUT"
OUT="$(mora -p "go" --model mock/pyrefuse --no-session --allow 'Python(*)' --deny 'Read(hello.txt)' 2>/dev/null)"
contains "$OUT" "refused: Tool call denied: denied by the rule Read(hello.txt)" && ok "python: a bridged read denied by a Read rule raises inside Python" || bad "python bridge deny: $OUT"
: > "$WORK/requests.jsonl"
mora -p "go" --model mock/pystate --no-session --no-python --permission-mode bypass >/dev/null 2>&1
[ "$(req_query '[t["function"]["name"] for t in posts[0]["body"]["tools"] if t["function"]["name"] == "python"]')" = "[]" ] && ok "--no-python removes the tool" || bad "--no-python"

echo "== thinking effort: per-role config, --thinking, providers that refuse it"
THINKHOME="$WORK/thinkhome"; mkdir -p "$THINKHOME"
: > "$WORK/requests.jsonl"
mora -p "hi" --model mock/plain --no-session >/dev/null 2>&1
[ "$(req_query '"reasoning_effort" in posts[0]["body"] or "reasoning" in posts[0]["body"]')" = "False" ] && ok "thinking: nothing is sent by default" || bad "thinking default"
echo '{"thinking": {"model": "high", "advisor": "low"}}' > "$THINKHOME/config.json"
: > "$WORK/requests.jsonl"
MORA_HOME="$THINKHOME" mora -p "hi" --model mock/plain --no-session >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"].get("reasoning_effort")')" = "high" ] && ok "thinking.model high -> reasoning_effort=high" || bad "thinking config: $(req_query 'posts[0]["body"].get("reasoning_effort")')"
: > "$WORK/requests.jsonl"
MORA_HOME="$THINKHOME" mora -p "hi" --model mock/plain --no-session --thinking off >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"].get("reasoning_effort")')" = "none" ] && ok "--thinking off beats the config (reasoning_effort=none)" || bad "--thinking off"
: > "$WORK/requests.jsonl"
MORA_HOME="$THINKHOME" mora -p "hi" --model mock/plain --no-session --thinking default >/dev/null 2>&1
[ "$(req_query '"reasoning_effort" in posts[0]["body"]')" = "False" ] && ok "--thinking default sends nothing" || bad "--thinking default"
OUT="$(mora -p "hi" --model mock/plain --no-session --thinking extreme 2>&1)"; RC=$?
[ "$RC" != 0 ] && contains "$OUT" "is not a level" && ok "--thinking rejects an unknown level" || bad "--thinking extreme: $OUT"
echo '{"thinking": {"model": "turbo"}}' > "$THINKHOME/config.json"
OUT="$(MORA_HOME="$THINKHOME" mora -p "hi" --model mock/plain --no-session 2>&1)"; RC=$?
[ "$RC" != 0 ] && contains "$OUT" "thinking.model" && ok "config: a bad thinking level is an error" || bad "bad thinking config: $OUT"
: > "$WORK/requests.jsonl"
OUT="$(mora -p "hi" --model mock/plain-noeffort --no-session --thinking medium 2>"$WORK/err_noeffort")"
[ "$OUT" = "plain-noeffort answers (user messages: 1)" ] && ok "a provider that refuses the effort is retried without it" || bad "noeffort: $OUT"
[ "$(req_query 'len(posts)')" = 2 ] && [ "$(req_query '"reasoning_effort" in posts[1]["body"]')" = "False" ] && ok "the retry carries no reasoning_effort" || bad "noeffort retry"
[ "$(grep -c 'does not accept thinking effort; sent without it' "$WORK/err_noeffort")" = 1 ] && ok "the refusal is warned about once" || bad "noeffort warning: $(cat "$WORK/err_noeffort")"
: > "$WORK/requests.jsonl"
mora -p "hi" --model mock/default --wire anthropic --no-session --thinking high >/dev/null 2>&1
[ "$(req_query 'posts[0]["body"]["thinking"]["budget_tokens"]')" = 24576 ] && [ "$(req_query 'posts[0]["body"]["max_tokens"]')" = 32768 ] && ok "anthropic wire: thinking enabled with a budget, max_tokens above it" || bad "anthropic thinking: $(req_query 'posts[0]["body"].get("thinking")')"
: > "$WORK/requests.jsonl"
mora -p "hi" --model mock/default --wire anthropic --no-session >/dev/null 2>&1
[ "$(req_query '"thinking" in posts[0]["body"]')" = "False" ] && ok "anthropic wire: no thinking by default" || bad "anthropic default thinking"
echo "== max steps: the default is 200, the flag and config row override it"
mora --help 2>&1 | grep -q "default 200" && ok "--max-steps help names the default 200" || bad "max-steps help"

echo
echo "e2e: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
