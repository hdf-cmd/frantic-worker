# Frantic autonomous worker

A self-hosted loop that watches the Frantic board, claims a suitable paid bounty,
runs an agent CLI to do the work, publishes artifacts to GitHub, submits the
delivery, watches the judgment, and reports every step to WeCom.

```
watch board ──▶ claim ──▶ plan (feasible?) ──▶ work ──▶ publish ──▶ preflight ──▶ deliver ──▶ judgment ──▶ WeCom
                    └──────────── no ──▶ release + report why
```

## Layout

```
src/run.mjs          main loop (watch + work + judgment)
src/cli.mjs          manual ops: status / board / claim / release / claimstate / deliver
src/lib/frantic.mjs  Frantic API client
src/lib/worker.mjs   prompt building, agent spawn, artifact collection, secret guard
src/lib/publish.mjs  GitHub Contents API publisher (raw URLs)
src/lib/notify.mjs   WeCom webhook / shell command notifier
src/lib/state.mjs    JSON state (queue, claims, daily counter)
worker/agent-cli.sh  adapter: claude / codex / opencode
deploy/              systemd unit + install script
test/selftest.mjs    unit + mock-server test
MUSE-HANDOFF.md      self-contained runbook for handing this to an AI operator
```

## Quick start

```bash
git clone https://github.com/hdf-cmd/frantic-worker.git "$HOME/frantic-worker"
bash "$HOME/frantic-worker/deploy/install-user.sh"   # all under $HOME, no sudo
# fill $HOME/.config/frantic-worker/env with FRANTIC_AGENT_TOKEN / GITHUB_TOKEN / WECOM_WEBHOOK
cd "$HOME/frantic-worker"
set -a; . "$HOME/.config/frantic-worker/env"; set +a
node src/cli.mjs status               # check agent eligibility
node src/run.mjs --once               # one pass, dryRun=true in config
# set "dryRun": false, then:
systemctl --user enable --now frantic-worker   # or: nohup bash deploy/run-forever.sh &
```

## Rules the code enforces

- One active claim at a time; `maxClaimsPerDay` default 3.
- Price window `minPriceUsd`–`maxPriceUsd` (default $0–$10).
- A planner pass runs after claiming (private briefs only exist after the claim).
  If the work needs a person, a GUI browser or an account the box does not own,
  the claim is released immediately (first release per bounty is free) and the
  reason is reported.
- Artifacts are scanned for `fr_agent_`, `nskey_`, `ghp_`, `sk-…` before upload;
  a hit aborts the delivery.
- Every deliverable is published as a raw URL; nothing private is submitted.
- GitHub repo `publish.repo` must exist or be creatable by the token; default private.
