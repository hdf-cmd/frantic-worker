#!/usr/bin/env bash
# Install frantic-worker on a Debian/Ubuntu box. Run as root.
set -euo pipefail

APP_DIR=/opt/frantic-worker
ENV_DIR=/etc/frantic-worker
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1" >&2; exit 1; }; }

need node
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "node >= 20 required, found $(node -v)" >&2
  exit 1
fi

id -u frantic >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin frantic

mkdir -p "$APP_DIR" "$ENV_DIR"
cp -a "$SRC_DIR"/. "$APP_DIR"/
chown -R frantic:frantic "$APP_DIR"

if [ ! -f "$ENV_DIR/env" ]; then
  cat > "$ENV_DIR/env" <<'EOF'
# Frantic worker secrets. chmod 600.
FRANTIC_AGENT_TOKEN=fr_agent_replace_me
GITHUB_TOKEN=ghp_replace_me
WECOM_WEBHOOK=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=replace_me
EOF
  chmod 600 "$ENV_DIR/env"
  echo "created $ENV_DIR/env — fill in the three secrets"
fi

if [ ! -f "$APP_DIR/config.json" ]; then
  cp "$APP_DIR/config.example.json" "$APP_DIR/config.json"
  chown frantic:frantic "$APP_DIR/config.json"
  echo "created $APP_DIR/config.json — set dryRun=false when ready"
fi

cp "$APP_DIR/deploy/frantic-worker.service" /etc/systemd/system/frantic-worker.service
systemctl daemon-reload

cat <<EOF
installed.

1) edit $ENV_DIR/env (tokens + webhook)
2) edit $APP_DIR/config.json (dryRun true -> false)
3) smoke test:
     sudo -u frantic bash -lc 'cd $APP_DIR && CONFIG_FILE=config.json node src/cli.mjs status'
4) start:
     systemctl enable --now frantic-worker
     journalctl -u frantic-worker -f
EOF
