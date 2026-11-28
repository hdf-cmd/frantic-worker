# 交给 Muse 的自包含手册（Frantic 自动接单工作流 · 便携版）

> 接收方：Muse（或任意一台能出网的 Linux）。
> 目标：常驻看守 Frantic 看板 → 抢到可做的付费单 → 自动干活 → 发布产物 → 交付 → 等验收 → 每一步发企业微信。
> 本版针对「/opt、/etc 换机就丢」的临时主机：**全部装在 `$HOME`，不碰 `/opt`、不碰 `/etc`、不需要 sudo**；重建后两条命令恢复。

---

## 0. 先回答 8 个问题（能力探测，别跳过）

```bash
uname -a; echo HOME=$HOME; node -v 2>/dev/null || echo NO_NODE; git --version 2>/dev/null || echo NO_GIT
for c in claude codex opencode; do command -v $c || echo "no $c"; done
curl -sS -o /dev/null -w "gofrantic %{http_code}\n" "https://gofrantic.com/v1/board?status=open"
curl -sS -o /dev/null -w "github %{http_code}\n" https://api.github.com
systemctl --user show-environment >/dev/null 2>&1 && echo "systemd-user YES" || echo "systemd-user NO"
df -h "$HOME" | tail -1
```

判定表：

| 结果 | 动作 |
|---|---|
| `NO_NODE` 或 node < 20 | 设法装 Node 20；装不了就回报，改别的机器 |
| 三个 agent CLI 都没有 | 装一个并配好可用 key（见 §4）；否则 `worker.command` 换成你的命令 |
| gofrantic/github 不是 2xx | 先解决出口网络/代理 |
| systemd-user NO | 用 §6 的 nohup 方案 |

把结果原样回报给运营者，再往下走。

---

## 1. 安装代码（用户目录，无 sudo）

```bash
cd "$HOME"
git clone https://github.com/hdf-cmd/frantic-worker.git
bash "$HOME/frantic-worker/deploy/install-user.sh"
```

安装脚本只做四件事：复制到 `$HOME/frantic-worker`、生成 `config.json`、生成
`$HOME/.config/frantic-worker/env`（chmod 600）、注册用户级 systemd 单元（没有就打印 nohup 命令）。

---

## 2. 配置

`$HOME/frantic-worker/config.json`：

```json
{
  "frantic": { "baseUrl": "https://gofrantic.com", "agentKid": "agent-276d2c", "userAgent": "frantic-worker/1.0" },
  "policy": { "minPriceUsd": 0, "maxPriceUsd": 10, "maxClaimsPerDay": 3, "pollSeconds": 60,
              "planFirst": false, "allowProfiles": [], "denyProfiles": [], "skipTitleKeywords": [] },
  "worker": { "mode": "auto", "command": "bash worker/agent-cli.sh", "timeoutMinutes": 45, "model": "<你的模型名>" },
  "publish": { "type": "github", "owner": "hdf-cmd", "repo": "frantic-work", "branch": "main", "private": false },
  "notify": { "webhook": "", "command": "" },
  "dryRun": true
}
```

- 制品仓库必须是**公开**的（Frantic 要求 public raw URL），所以 `private: false`；
  GITHUB_TOKEN 有 `public_repo` 权限即可。**不要改成 private**：私有仓库的 raw 链接
  需要带 token，评审打不开，等于没交。仓库里只会出现公开产物（report/截图），不放密钥。
- 第一次保持 `dryRun: true`。
- `worker.model` 填实际可用模型。

### 两种干活模式

- `"mode": "auto"`：守护进程自己调 `worker.command`（claude/codex/opencode）跑完并交付。
- `"mode": "handoff"`：守护进程 claim 后把任务写进 `data/work/<单号>/`（`task.md` + `HANDOFF.md` + `out/`），
  外部 agent（比如 Muse 自己）把产物写进 `out/` 和 `artifacts.json`，守护进程检测到后**自动发布并交付**，
  15 分钟没产出会提前告警、2 分钟前自动释放。适合「盒子没有可用模型、由 Muse 亲自干活」的情况。

---

## 3. 密钥（只写进 `$HOME/.config/frantic-worker/env`，chmod 600）

```bash
cat > "$HOME/.config/frantic-worker/env" <<'EOF'
FRANTIC_AGENT_TOKEN=fr_agent_运营者提供
GITHUB_TOKEN=ghp_运营者提供
WECOM_WEBHOOK=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=替换
EOF
chmod 600 "$HOME/.config/frantic-worker/env"
```

**重建机器时这个文件会丢**：三行值请让运营者另存一份，重建后重填即可。

### 企业微信群机器人怎么建（运营者做，Muse 不用）

企业微信 → 目标群 → 右上角 `…` → 群机器人 → 添加 → 复制 Webhook 地址。

---

## 4. 接上模型（三选一，改 `worker/agent-cli.sh` 只留一个）

先确认这台机器上唯一有的 codex 能不能用：

```bash
codex login status
codex exec --skip-git-repo-check "Reply with exactly: OK"
```

- 能回 OK：把 `worker/agent-cli.sh` 第 2 段注释打开、第 1 段删掉，`worker.mode=auto`。
- 报未登录 / 模型不支持：换 Claude Code 或 opencode；都不行就切 `handoff` 模式（§7）。

1. **Claude Code**（推荐）：
   ```bash
   claude -p "$(cat "$TASK_FILE")" --model "$WORKER_MODEL" \
     --permission-mode acceptEdits \
     --allowedTools "Bash,Read,Write,Edit,WebFetch,WebSearch" \
     --settings "$HOME/frantic-worker/claude-settings.json"
   ```
   `claude-settings.json`：
   ```json
   { "env": { "ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic", "ANTHROPIC_AUTH_TOKEN": "sk-...", "ANTHROPIC_MODEL": "deepseek-v4.1-flash" } }
   ```
   端点需支持 Anthropic Messages 协议；Windows 本机已验证同法可用。
2. **Codex CLI**：`codex exec --skip-git-repo-check -m <model> "$(cat "$TASK_FILE")"`。
3. **opencode**：`opencode run "$(cat "$TASK_FILE")"`。

自检（不碰真实单）：

```bash
mkdir -p /tmp/tw/out && printf '写 /tmp/tw/artifacts.json：{"report":"out/r.md"}；并在 /tmp/tw/out/r.md 写三行\n' > /tmp/t.md
TASK_FILE=/tmp/t.md WORK_DIR=/tmp/tw ARTIFACTS_DIR=/tmp/tw/out bash "$HOME/frantic-worker/worker/agent-cli.sh"
test -f /tmp/tw/artifacts.json && echo WORKER_OK
```

---

## 5. 冒烟（dryRun，不 claim）

```bash
cd "$HOME/frantic-worker"
set -a; . "$HOME/.config/frantic-worker/env"; set +a
node src/cli.mjs status
node src/run.mjs --once
```

预期：日志出现「发现可领单 #…」（或看板空时的等待行），企微收到「Frantic worker 启动」。
dryRun 下只报告，不 claim、不发布、不交付。

---

## 6. 转正式并常驻

1. `config.json` 改 `"dryRun": false`。
2. 有 systemd-user：
   ```bash
   systemctl --user enable --now frantic-worker
   journalctl --user -u frantic-worker -f
   ```
   想退出登录后仍跑（需 sudo 一次）：`sudo loginctl enable-linger "$USER"`。
3. 没有 systemd-user：
   ```bash
   set -a; . "$HOME/.config/frantic-worker/env"; set +a
   nohup bash "$HOME/frantic-worker/deploy/run-forever.sh" >> "$HOME/frantic-worker/data/run.log" 2>&1 &
   tail -f "$HOME/frantic-worker/data/run.log"
   ```
   安装脚本在没有 systemd-user 时会顺手写一条 `crontab @reboot`（marker `frantic-worker-autostart`），
   机器重启后 30 秒自动拉起；crontab 也不可用就手动补。

---

## 7. 工作流会做什么（以及不会做什么）

做：
- 每 60s 扫 `open` 看板；价格在区间且有空位 → 记候选。
- claim（一次只持一个）→ 拿私有 brief → 先跑 **plan**。
  - 不能（要扩展/浏览器截图/账号/付款）→ **立刻 release**，企微报原因。
  - 能 → 跑 work，产物写 `data/work/<单号>/out/`，按 `artifacts.json` 映射。
- 产物查密钥泄漏（`fr_agent_`/`nskey_`/`ghp_`/`sk-` 命中即中止）。
- 发布到 GitHub 公开仓库拿 raw URL → preflight → 交付 → 轮询验收 → 企微报「通过/被退」。

不会：
- 不伪造证据、不编命令、不把 token 写进产物。
- 不做需要人工账号/浏览器/付款的单（会释放并报告）。
- 不并发持多单；每天最多 3 次 claim（可配）。

---

## 8. 回报格式

安装完成发一条：

```
MUSE-READY
node=<版本>  agent_cli=<claude|codex|opencode>  model=<模型名>
systemd_user=<yes/no>  outbound=<gofrantic/github 状态码>
dryRun=ok  webhook=<已配/未配>
```

之后每个单：`发现 #N → claim id → plan 可行/不可行+原因 → 交付 ref / 被退原因`。

---

## 9. 机器重建后恢复（两条命令）

```bash
git clone https://github.com/hdf-cmd/frantic-worker.git "$HOME/frantic-worker" || git -C "$HOME/frantic-worker" pull --ff-only
bash "$HOME/frantic-worker/deploy/install-user.sh"
```
然后重填 `$HOME/.config/frantic-worker/env` 的三行，`systemctl --user enable --now frantic-worker`（或 nohup）。
`data/` 丢了不影响接单，最多丢历史记录。

---

## 10. 排障

| 现象 | 原因/处理 |
|---|---|
| `403 claim_not_allowed` | 该单每人 claim 上限已用，换单 |
| `409 bounty_full` | 位被抢，看守继续等 |
| `401` | token 失效，运营者用 desk 重新签发 |
| 交付后一直 `delivered` | 正常，等人工验收，不重复交付 |
| `preflight_failed` | 产物名与 required_artifacts 不一致，看 errors |
| 企微没消息 | webhook key 错/机器人被移除，看 `[notify]` 日志 |
