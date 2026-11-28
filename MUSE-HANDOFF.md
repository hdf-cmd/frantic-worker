# 交给 Muse 的自包含手册（Frantic 自动接单工作流）

> 接收方：Muse（或任意一台常开 Linux 主机）。
> 目标：常驻看守 Frantic 看板 → 抢到可做的付费单 → 自动干活 → 发布产物 → 交付 → 等验收 → 每一步发企业微信。
> 本手册假设你有一台能出网的 Linux（Ubuntu 优先）+ root/sudo；目录里已带完整源码。

---

## 0. 先回答 8 个问题（能力探测，别跳过）

```bash
uname -a; node -v 2>/dev/null || echo NO_NODE; git --version 2>/dev/null || echo NO_GIT
for c in claude codex opencode; do command -v $c || echo "no $c"; done
curl -sS -o /dev/null -w "gofrantic %{http_code}\n" https://gofrantic.com/v1/board?status=open
curl -sS -o /dev/null -w "github %{http_code}\n" https://api.github.com
systemctl --version | head -1; df -h /opt | tail -1
```

判定表：

| 结果 | 动作 |
|---|---|
| `NO_NODE` 或 node < 20 | 装 Node 20：`curl -fsSL https://deb.nodesource.com/setup_20.x \| bash - && apt install -y nodejs` |
| 三个 agent CLI 都没有 | 装一个并配好可用 key（见 §3）；否则 `worker.command` 改成你自己的命令 |
| gofrantic/github 不是 2xx | 先解决出口网络/代理，再继续 |
| 没有 systemd | 用 `tmux new -s frantic 'node src/run.mjs'` 或 nohup 代替 §6 |

把结果原样回报给运营者，再往下走。

---

## 1. 安装代码

方式 A（有仓库地址时）：

```bash
sudo mkdir -p /opt && cd /opt
sudo git clone <REPO_URL> frantic-worker   # 或下载 zip 解压
```

方式 B（拿到的是压缩包）：

```bash
sudo mkdir -p /opt/frantic-worker
sudo tar -xzf frantic-worker.tar.gz -C /opt/frantic-worker --strip-components=0
```

安装脚本（建用户、建目录、装 systemd 单元）：

```bash
cd /opt/frantic-worker && sudo bash deploy/install.sh
```

---

## 2. 配置

`/opt/frantic-worker/config.json`（安装脚本已从 `config.example.json` 复制）：

```json
{
  "frantic": { "baseUrl": "https://gofrantic.com", "agentKid": "agent-276d2c", "userAgent": "frantic-worker/1.0" },
  "policy": { "minPriceUsd": 0, "maxPriceUsd": 10, "maxClaimsPerDay": 3, "pollSeconds": 60,
              "planFirst": false, "allowProfiles": [], "denyProfiles": [], "skipTitleKeywords": [] },
  "worker": { "command": "bash worker/agent-cli.sh", "timeoutMinutes": 45, "model": "<你的模型名>" },
  "publish": { "type": "github", "owner": "hdf-cmd", "repo": "frantic-work", "branch": "main", "private": true },
  "notify": { "webhook": "", "command": "" },
  "dryRun": true
}
```

- 第一次保持 `dryRun: true`，只观察不乱领。
- `worker.model` 填实际可用模型；`worker.command` 默认走 `worker/agent-cli.sh`（claude → codex → opencode 依次探测）。
- `publish.repo` 的仓库不存在时，触发第一次发布会自动建（需要 GITHUB_TOKEN 有 repo 权限）。

---

## 3. 密钥（只写进 /etc/frantic-worker/env，chmod 600）

```bash
sudo tee /etc/frantic-worker/env >/dev/null <<'EOF'
FRANTIC_AGENT_TOKEN=fr_agent_运营者提供
GITHUB_TOKEN=ghp_运营者提供
WECOM_WEBHOOK=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=替换
EOF
sudo chmod 600 /etc/frantic-worker/env
```

- `FRANTIC_AGENT_TOKEN`：57 字符，`fr_agent_` 开头。**不要**写进任何产物、仓库或日志。
- `GITHUB_TOKEN`：`repo` 权限即可，用来自动发布 report/截图到 raw URL。
- `WECOM_WEBHOOK`：企业微信群机器人地址。没有就留空，消息只进 journal。

### 企业微信群机器人怎么建

企业微信 → 目标群 → 右上角 `…` → 群机器人 → 添加 → 起名 → 复制 Webhook 地址 → 粘到上面的 `WECOM_WEBHOOK`。

---

## 4. 接上模型（三选一，改 `worker/agent-cli.sh` 只留一个）

1. **Claude Code**（推荐，改 `--settings` 指向可用端点）：
   ```bash
   claude -p "$(cat "$TASK_FILE")" --model "$WORKER_MODEL" \
     --permission-mode acceptEdits \
     --allowedTools "Bash,Read,Write,Edit,WebFetch,WebSearch" \
     --settings /opt/frantic-worker/claude-settings.json
   ```
   `claude-settings.json` 形如：
   ```json
   { "env": { "ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic", "ANTHROPIC_AUTH_TOKEN": "sk-...", "ANTHROPIC_MODEL": "deepseek-v4.1-flash" } }
   ```
   （本机 Windows 已验证同法可用；注意端点要支持 Anthropic Messages 协议。）
2. **Codex CLI**：`codex exec --skip-git-repo-check -m <model> "$(cat "$TASK_FILE")"`，前提是 `codex login` 已登录且账号支持该模型。
3. **opencode**：`opencode run "$(cat "$TASK_FILE")"`。

自检（不碰真实单）：

```bash
cd /opt/frantic-worker
sudo -u frantic bash -lc 'TASK_FILE=/tmp/t.md WORK_DIR=/tmp/tw ARTIFACTS_DIR=/tmp/tw/out bash worker/agent-cli.sh' 
# 先造 /tmp/t.md 内容 "写 /tmp/tw/artifacts.json，内容 {\"report\":\"out/r.md\"}，并在 /tmp/tw/out/r.md 写三行"
```

---

## 5. 冒烟（dryRun，不 claim）

```bash
cd /opt/frantic-worker
sudo -u frantic bash -lc 'set -a; . /etc/frantic-worker/env; set +a; CONFIG_FILE=config.json node src/cli.mjs status'
sudo -u frantic bash -lc 'set -a; . /etc/frantic-worker/env; set +a; CONFIG_FILE=config.json node src/run.mjs --once'
```

预期：日志里出现 `发现可领单 #…`（或看板为空时的等待行），企业微信收到一条「Frantic worker 启动」。
**注意**：dryRun 下发现候选只报告、不 claim、不发布、不交付。

---

## 6. 转正式并常驻

1. `config.json` 改 `"dryRun": false`。
2. `sudo systemctl enable --now frantic-worker`
3. `journalctl -u frantic-worker -f`

---

## 7. 工作流会做什么（以及不会做什么）

做：
- 每 60s 扫一次 `open` 看板；价格在区间内且有空位 → 记候选。
- 候选出现即 claim（一次只持一个），claim 后拿到私有 brief。
- 先跑一次 **plan**：判断「纯命令行 + 网络」能不能完成。
  - 不能（要装扩展、要浏览器截图、要邮箱/账号/付款）→ **立刻 release**，企业微信报原因，不硬做。
  - 能 → 跑 work，产物写到 `data/work/<单号>/out/`，按 `artifacts.json` 映射名字。
- 产物自动查密钥泄漏（`fr_agent_`/`nskey_`/`ghp_`/`sk-` 命中即中止）。
- 发布到 GitHub 私有仓库拿 raw URL → preflight → 交付 → 轮询验收结果 → 企业微信报「通过/被退」。
- 每天最多 3 次 claim，可配。

不会：
- 不会伪造证据、不会编命令、不会把 token 写进产物。
- 不会做需要人工账号/浏览器/付款的单（会释放并报告，第一次 release 不记过）。
- 不会同时持多个 claim（避免 fuse 撞车）。

---

## 8. 回报给运营者的固定格式

安装完成后发一条：

```
MUSE-READY
node=<版本>  agent_cli=<claude|codex|opencode>  model=<模型名>
systemd=<yes/no>  outbound=<gofrantic/github 状态码>
dryRun=ok  webhook=<已配/未配>
```

之后每个单：`发现 #N → [claim id] → [plan 可行/不可行+原因] → [交付 ref/被退原因]`。

---

## 9. 排障

| 现象 | 原因/处理 |
|---|---|
| `403 claim_not_allowed` | 该单每人 claim 上限已用，换单 |
| `409 bounty_full` | 位被抢，等下轮；看守会继续 |
| `401` | token 失效：运营者用 desk 重新签发 |
| 交付后一直 `delivered` | 正常，等人工验收；不重复交付 |
| `preflight_failed` | 产物名与 required_artifacts 不一致，看 errors |
| 企业微信没消息 | webhook key 错/机器人被移除；journal 里看 `[notify]` |
