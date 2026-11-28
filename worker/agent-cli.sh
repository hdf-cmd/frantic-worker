#!/usr/bin/env bash
# Worker adapter: run an agent CLI on the task file.
# Contract: read $TASK_FILE, write files under $WORK_DIR/out and $WORK_DIR/artifacts.json.
#
# Env: WORKER_MODEL, CLAUDE_SETTINGS (optional file with env overrides), CLAUDE_EXTRA_ARGS.
set -euo pipefail

: "${TASK_FILE:?TASK_FILE missing}"
: "${WORK_DIR:?WORK_DIR missing}"

[ -f "$TASK_FILE" ] || { echo "TASK_FILE not found: $TASK_FILE" >&2; exit 2; }
TASK_FILE="$(cd "$(dirname "$TASK_FILE")" && pwd)/$(basename "$TASK_FILE")"

cd "$WORK_DIR"

# ---- pick ONE backend and delete the others ----

# 1) Claude Code (needs a working key; --settings can hold ANTHROPIC_BASE_URL/AUTH_TOKEN)
if command -v claude >/dev/null 2>&1; then
  args=(-p "$(cat "$TASK_FILE")"
        --model "${WORKER_MODEL:-deepseek-v4.1-flash}"
        --permission-mode acceptEdits
        --allowedTools "Bash,Read,Write,Edit,WebFetch,WebSearch")
  [ -n "${CLAUDE_SETTINGS:-}" ] && args+=(--settings "$CLAUDE_SETTINGS")
  exec claude "${args[@]}"
fi

# 2) Codex CLI
# exec codex exec --skip-git-repo-check -m "${WORKER_MODEL:-gpt-5.1-codex}" "$(cat "$TASK_FILE")"

# 3) opencode
# exec opencode run "$(cat "$TASK_FILE")"

echo "no agent CLI found: install claude/codex/opencode or edit worker/agent-cli.sh" >&2
exit 127
