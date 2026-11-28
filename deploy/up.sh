#!/usr/bin/env bash
# One-command (re)start without systemd. Run after a reboot or rebuild.
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/frantic-worker}"
ENV_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/frantic-worker"

[ -f "$ENV_DIR/env" ] || { echo "missing $ENV_DIR/env" >&2; exit 1; }
cd "$APP_DIR"
mkdir -p data

pkill -f "deploy/run-forever.sh" 2>/dev/null || true
pkill -f "frantic-worker/src/run.mjs" 2>/dev/null || true
sleep 1

set -a
# shellcheck disable=SC1091
. "$ENV_DIR/env"
set +a

nohup bash "$APP_DIR/deploy/run-forever.sh" >> "$APP_DIR/data/run.log" 2>&1 &
echo "started pid $! — log: $APP_DIR/data/run.log"
