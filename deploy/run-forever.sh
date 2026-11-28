#!/usr/bin/env bash
# Supervisor loop for hosts without systemd --user (replaces systemd Restart=always).
set -uo pipefail
APP_DIR="${APP_DIR:-$HOME/frantic-worker}"
ENV_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/frantic-worker"
cd "$APP_DIR"
mkdir -p data

while true; do
  set -a
  # shellcheck disable=SC1091
  . "$ENV_DIR/env"
  set +a
  node src/run.mjs >> data/run.log 2>&1
  rc=$?
  echo "$(date -Is) worker exited rc=$rc; restarting in 20s" >> data/run.log
  sleep 20
done
