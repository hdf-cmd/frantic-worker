#!/usr/bin/env bash
# Portable install: everything under $HOME, nothing in /opt or /etc, no sudo needed.
# Re-run this one command after a machine rebuild to restore the worker.
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${APP_DIR:-$HOME/frantic-worker}"
ENV_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/frantic-worker"
NODE_BIN="$(command -v node || true)"

[ -n "$NODE_BIN" ] || { echo "node not found (need >= 20)" >&2; exit 1; }
MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
[ "$MAJOR" -ge 20 ] || { echo "node >= 20 required, found $("$NODE_BIN" -v)" >&2; exit 1; }

mkdir -p "$APP_DIR" "$ENV_DIR" "$APP_DIR/data"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  cp -a "$SRC_DIR"/. "$APP_DIR"/
fi

[ -f "$APP_DIR/config.json" ] || cp "$APP_DIR/config.example.json" "$APP_DIR/config.json"

if [ ! -f "$ENV_DIR/env" ]; then
  cat > "$ENV_DIR/env" <<'EOF'
# Frantic worker secrets. Keep chmod 600. Re-create this file after a rebuild.
FRANTIC_AGENT_TOKEN=fr_agent_replace_me
GITHUB_TOKEN=ghp_replace_me
WECOM_WEBHOOK=
EOF
  chmod 600 "$ENV_DIR/env"
  echo "created $ENV_DIR/env — fill in FRANTIC_AGENT_TOKEN / GITHUB_TOKEN / WECOM_WEBHOOK"
fi

chmod +x "$APP_DIR"/deploy/*.sh "$APP_DIR"/worker/*.sh 2>/dev/null || true

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/frantic-worker.service" <<EOF
[Unit]
Description=Frantic autonomous bounty worker
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_DIR/env
ExecStart=$NODE_BIN $APP_DIR/src/run.mjs
Restart=always
RestartSec=20

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  echo "user unit installed: $UNIT_DIR/frantic-worker.service"
  echo "start:  systemctl --user enable --now frantic-worker"
  echo "logs:   journalctl --user -u frantic-worker -f"
  echo "boot without login (one-time, needs sudo): loginctl enable-linger $USER"
else
  cat <<EOF
no systemd --user here. Run it under nohup or tmux:
  set -a; . $ENV_DIR/env; set +a
  nohup bash $APP_DIR/deploy/run-forever.sh >> $APP_DIR/data/run.log 2>&1 &
after a rebuild: re-clone + re-run deploy/install-user.sh + re-fill $ENV_DIR/env
EOF
  if command -v crontab >/dev/null 2>&1; then
    LINE="@reboot sleep 30; APP_DIR=$APP_DIR bash $APP_DIR/deploy/run-forever.sh >> $APP_DIR/data/run.log 2>&1 # frantic-worker-autostart"
    ( crontab -l 2>/dev/null | grep -v 'frantic-worker-autostart'; echo "$LINE" ) | crontab -
    echo "crontab @reboot installed (marker: frantic-worker-autostart)"
  fi
fi
