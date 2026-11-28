#!/usr/bin/env node
/**
 * Frantic autonomous worker.
 * Loop: poll board -> claim -> plan -> work -> publish -> deliver -> watch judgment -> notify.
 *
 * worker.mode:
 *   "auto"    run an agent CLI (worker.command) on the task
 *   "handoff" prepare the task dir, wait for an external agent to write artifacts.json,
 *             then publish + deliver automatically
 *
 * Usage:
 *   node src/run.mjs            # loop forever
 *   node src/run.mjs --once     # one pass
 *   node src/run.mjs --watch-only
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, log, now, sleep, trim } from './lib/util.mjs';
import { FranticApi } from './lib/frantic.mjs';
import { State } from './lib/state.mjs';
import { makeNotifier } from './lib/notify.mjs';
import { GitHubPublisher } from './lib/publish.mjs';
import { buildTaskPrompt, runAgent, collectArtifacts, assertNoSecrets } from './lib/worker.mjs';

const argv = new Set(process.argv.slice(2));
const ONCE = argv.has('--once');
const WATCH_ONLY = argv.has('--watch-only');

const cfg = loadConfig();
const WORKER_MODE = cfg.worker.mode || 'auto';
const api = new FranticApi({
  baseUrl: cfg.frantic.baseUrl,
  userAgent: cfg.frantic.userAgent,
  token: cfg.frantic.agentToken,
  kid: cfg.frantic.agentKid,
});
const notify = makeNotifier({ ...cfg.notify, dryRun: cfg.dryRun });
const state = new State(path.join(cfg.dataDir, 'state.json'));
const publisher = !cfg.dryRun && cfg.publish.token
  ? new GitHubPublisher({
      owner: cfg.publish.owner,
      repo: cfg.publish.repo,
      branch: cfg.publish.branch || 'main',
      token: cfg.publish.token,
      privateRepo: cfg.publish.private !== false,
    })
  : null;

const policy = {
  minPriceUsd: 0, maxPriceUsd: 10, maxClaimsPerDay: 3, pollSeconds: 60,
  planFirst: false, allowProfiles: [], denyProfiles: [], skipTitleKeywords: [],
  watchBounties: [],
  ...cfg.policy,
};

const workDirOf = (n) => path.join(cfg.dataDir, 'work', String(n));

// Stages that must not be re-enqueued by discovery: in-flight or already decided.
const SKIP_STAGES = new Set([
  'candidate', 'claimed', 'working', 'delivered', 'awaiting_human', 'preflight_failed',
  'unavailable', 'released', 'skip_profile', 'skip_plan', 'rejected',
]);
const queuedFor = (n) => state.data.queue.some((q) => q.bounty === n && SKIP_STAGES.has(q.stage));

function bountyRows(board) {
  return (board && board.board && board.board.bounties) || (board && board.bounties) || [];
}

function slotsOf(row) {
  return row.claim_slots || row.claim_progress || {};
}

function priceOf(row) {
  return Number(row.price_usd ?? (row.price_cents ? row.price_cents / 100 : 0));
}

function titleBlocked(title) {
  const t = String(title || '').toLowerCase();
  return policy.skipTitleKeywords.some((k) => t.includes(String(k).toLowerCase()));
}

async function discover() {
  const board = await api.board('open', 50);
  for (const row of bountyRows(board)) {
    const n = row.number;
    const slots = slotsOf(row);
    if (row.work_status && row.work_status !== 'open') continue;
    if (!(Number(slots.available) > 0)) continue;
    if (state.hasClaim(n)) continue;
    const price = priceOf(row);
    if (price < policy.minPriceUsd || price > policy.maxPriceUsd) continue;
    if (titleBlocked(row.title)) continue;
    if (queuedFor(n)) continue;

    state.enqueue({ bounty: n, title: row.title, price, slots: slots.available, stage: 'candidate', at: now() });
    if (!state.seen(n)) {
      state.markSeen(n, { title: row.title, price, at: now() });
      await notify(`发现可领单 #${n} · $${price}`, [
        trim(row.title, 120),
        `空位 ${slots.available}/${slots.capacity}`,
        `${cfg.frantic.baseUrl}/bounties/${n}`,
      ]);
    }
  }
  await discoverWatched();
  state.save();
}

/** Poll specific bounties directly, even when they are full and absent from the open board. */
async function discoverWatched() {
  for (const n of policy.watchBounties || []) {
    if (state.hasClaim(n)) continue;
    if (queuedFor(n)) continue;
    try {
      const b = (await api.bounty(n)).bounty;
      const slots = slotsOf(b);
      if (b.work_status === 'open' && Number(slots.available) > 0) {
        state.enqueue({ bounty: n, title: b.title, price: b.price_usd, slots: slots.available, stage: 'candidate', at: now() });
        if (!state.seen(n)) {
          state.markSeen(n, { title: b.title, price: b.price_usd, at: now() });
          await notify(`盯的单放位 #${n} · $${b.price_usd}`, [
            trim(b.title, 120),
            `空位 ${slots.available}/${slots.capacity}`,
          ]);
        }
      }
    } catch (e) {
      log(`watched #${n}`, e.message);
    }
  }
}

async function claimBounty(item) {
  try {
    const claim = await api.claim(item.bounty);
    item.stage = 'claimed';
    item.claimId = claim.claim_id;
    item.claimRef = claim.claim_ref;
    item.fuseExpiresAt = claim.fuse_expires_at;
    item.claimStatus = 'claimed';
    state.addClaim(item.bounty, { claimId: claim.claim_id, at: now(), price: item.price });
    state.save();
    await notify(`已 Claim #${item.bounty} · $${item.price}`, [
      trim(item.title, 120),
      `claim_id ${claim.claim_id}`,
      `fuse ${claim.fuse_expires_at}`,
    ]);
    return claim;
  } catch (e) {
    item.stage = 'unavailable';
    item.reason = `${e.status || ''} ${e.body?.error || e.message}`.trim();
    state.save();
    await notify(`Claim 失败 #${item.bounty}`, [item.reason.slice(0, 300)]);
    return null;
  }
}

function claimBody(res) {
  return (res && res.claim) || res || {};
}

async function readBrief(n, claimId, fallback) {
  try {
    const st = claimBody(await api.claimState(claimId));
    const brief = st.brief;
    const text = typeof brief === 'string'
      ? brief
      : (brief && (brief.description || brief.text)) || st.description || '';
    if (text) return text;
  } catch (e) {
    log('readBrief failed', e.message);
  }
  return fallback || '';
}

async function planWork(item, bounty, brief) {
  const planDir = path.join(workDirOf(item.bounty), 'plan');
  fs.rmSync(planDir, { recursive: true, force: true });
  fs.mkdirSync(planDir, { recursive: true });
  const taskFile = path.join(planDir, 'task.md');
  fs.writeFileSync(taskFile, buildTaskPrompt({ bounty, brief, mode: 'plan', workDir: planDir }));
  const res = await runAgent(cfg, { taskFile, workDir: planDir, label: 'plan' });
  const planFile = path.join(planDir, 'plan.json');
  let plan = null;
  if (fs.existsSync(planFile)) {
    try { plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); } catch {}
  }
  item.plan = plan;
  item.planExit = res.code;
  state.save();
  if (!plan) return { feasible: false, reason: 'planner produced no plan.json', human_steps: [] };
  return plan;
}

function prepareWorkDir(item, bounty, brief, { handoff = false, fresh = false } = {}) {
  const workDir = workDirOf(item.bounty);
  if (fresh) fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(workDir, 'out'), { recursive: true });
  if (handoff) fs.rmSync(path.join(workDir, 'artifacts.json'), { force: true });
  const taskFile = path.join(workDir, 'task.md');
  if (!fs.existsSync(taskFile)) {
    fs.writeFileSync(taskFile, buildTaskPrompt({ bounty, brief, mode: 'work', workDir }));
  }
  if (handoff) {
    const handoffFile = path.join(workDir, 'HANDOFF.md');
    if (!fs.existsSync(handoffFile)) {
      fs.writeFileSync(handoffFile, [
        `# 待执行单 #${item.bounty} — ${bounty.title}`,
        '',
        '0. 先判断：只靠命令行+网络能不能做完？做不了就写 `abort.json`：',
        '   `{"reason":"为什么做不了","human_steps":["需要人做什么"]}` —— 守护进程会立刻释放该 claim 并上报原因。',
        '1. 能做：先读同目录 `task.md`（bounty 原文与硬规则），产物写到 `out/`。',
        '2. 写 `artifacts.json`：`{"report":"out/report.md", ...}`，名字必须与 required_artifacts 完全一致；',
        '   纯文本/JSON 值用 `{"literal":"..."}`。',
        '3. 不需要手动交付：守护进程检测到 artifacts.json 后会自动发布并提交（约 60 秒内）。',
        '4. 不要放 token、密钥、私人数据。',
        '',
        '完成后企业微信会收到「已交付」。',
      ].join('\n'));
    }
  }
  return workDir;
}

async function finishWork(item) {
  const workDir = workDirOf(item.bounty);
  const artifacts = collectArtifacts(workDir);
  assertNoSecrets(artifacts, [cfg.frantic.agentToken, cfg.publish.token]);

  const urls = {};
  for (const [name, a] of Object.entries(artifacts)) {
    if (a.literal !== undefined) { urls[name] = a.literal; continue; }
    const repoPath = `bounties/${item.bounty}/${path.basename(a.file)}`;
    urls[name] = await publisher.putFile(repoPath, fs.readFileSync(a.file), `#${item.bounty} ${name}`);
  }

  const refs = Object.entries(urls).map(([k, v]) => `${k}=${v}`);
  item.artifacts = urls;
  state.save();

  const pf = await api.preflight({ claim_id: item.claimId, artifact_refs: refs });
  const pfErrors = (pf && (pf.errors || (pf.preflight && pf.preflight.errors))) || [];
  const pfOk = pf.ok !== false && pfErrors.length === 0;
  item.preflight = { ok: pfOk, errors: pfErrors };
  if (!pfOk) {
    item.stage = 'preflight_failed';
    state.save();
    await notify(`Preflight 不通过 #${item.bounty}`, pfErrors.slice(0, 5).map((e) => String(e.message || e)));
    return null;
  }

  const d = await api.deliver({ claimId: item.claimId, refs });
  item.stage = 'delivered';
  item.deliveryRef = d.delivery_ref || d.receipt_ref;
  item.deliveredAt = now();
  state.save();
  await notify(`已交付 #${item.bounty}`, [trim(item.title, 100), `delivery ${item.deliveryRef || ''}`, '等验收']);
  return d;
}

async function doWork(item, bounty, brief) {
  prepareWorkDir(item, bounty, brief, { fresh: true });
  item.stage = 'working';
  state.save();
  const taskFile = path.join(workDirOf(item.bounty), 'task.md');
  const res = await runAgent(cfg, { taskFile, workDir: workDirOf(item.bounty), label: 'work' });
  item.workExit = res.code;
  if (res.code !== 0) {
    item.stage = 'work_failed';
    item.reason = `worker exit ${res.code} ${res.signal || ''}`;
    state.save();
    await notify(`干活失败 #${item.bounty}`, [item.reason, res.output.slice(-500)]);
    return null;
  }
  return finishWork(item);
}

async function workTick() {
  if (WATCH_ONLY) return;
  if (state.active()) return;
  if (state.claimsToday() >= policy.maxClaimsPerDay && !state.data.limitsWarned) {
    state.data.limitsWarned = true;
    await notify('今日 claim 配额已用完', [`${state.claimsToday()}/${policy.maxClaimsPerDay}`]);
    state.save();
    return;
  }
  if (state.claimsToday() >= policy.maxClaimsPerDay) return;

  const item = state.next(['candidate']);
  if (!item) return;

  let b;
  try {
    b = (await api.bounty(item.bounty)).bounty;
  } catch (e) {
    log(`detail fetch failed #${item.bounty}`, e.message);
    return;
  }

  if (cfg.dryRun) {
    item.stage = 'dry';
    item.detail = { title: b.title, visibility: b.visibility, required: b.required_artifacts };
    state.save();
    await notify(`[dry-run] 候选 #${item.bounty}`, [
      trim(b.title, 120),
      `required: ${JSON.stringify(b.required_artifacts || [])}`,
    ]);
    return;
  }

  const profile = (b.verification && b.verification.profile) || '';
  const publicBrief = !!(b.description || b.brief);
  if (publicBrief && profile) {
    const denied = policy.denyProfiles.includes(profile);
    const notAllowed = policy.allowProfiles.length > 0 && !policy.allowProfiles.includes(profile);
    if (denied || notAllowed) {
      item.stage = 'skip_profile';
      item.reason = `profile ${profile} not allowed`;
      state.save();
      await notify(`跳过 #${item.bounty}（类型不在白名单）`, [trim(b.title, 100), item.reason]);
      return;
    }
  }

  let prePlan = null;
  if (policy.planFirst && publicBrief) {
    prePlan = await planWork(item, b, b.brief || b.description || '');
    if (!prePlan.feasible) {
      item.stage = 'skip_plan';
      item.reason = prePlan.reason;
      state.save();
      await notify(`跳过 #${item.bounty}（预判做不了）`, [trim(prePlan.reason || '', 200)]);
      return;
    }
  }

  const claim = await claimBounty(item);
  if (!claim) return;

  const brief = await readBrief(item.bounty, item.claimId, b.brief || b.description || '');

  // Handoff mode: no local model needed. The external agent judges feasibility itself
  // (writes abort.json to release) and produces artifacts.json to deliver.
  if (WORKER_MODE === 'handoff') {
    const workDir = prepareWorkDir(item, b, brief, { handoff: true, fresh: true });
    item.stage = 'awaiting_human';
    state.save();
    await notify(`待执行 #${item.bounty} · $${item.price}`, [
      trim(b.title, 100),
      `任务目录 ${workDir}`,
      '产物写 out/ + artifacts.json；做不了写 abort.json；守护进程自动交付/释放',
    ]);
    return;
  }

  const plan = prePlan || (await planWork(item, b, brief));
  item.plan = plan;
  state.save();
  if (!plan.feasible) {
    try { await api.release(item.claimId); } catch (e) { log('release failed', e.message); }
    item.stage = 'released';
    item.reason = plan.reason;
    state.save();
    await notify(`放弃 #${item.bounty}（已释放）`, [
      trim(plan.reason || '', 200),
      ...(plan.human_steps || []).slice(0, 5).map((s) => `人工：${s}`),
    ]);
    return;
  }

  if (WORKER_MODE === 'handoff') {
    const workDir = prepareWorkDir(item, b, brief, { handoff: true, fresh: true });
    item.stage = 'awaiting_human';
    state.save();
    await notify(`待执行 #${item.bounty} · $${item.price}`, [
      trim(b.title, 100),
      `任务目录 ${workDir}`,
      '把产物写进 out/ 与 artifacts.json，守护进程会自动交付',
    ]);
    return;
  }

  await doWork(item, b, brief);
}

async function finishPending() {
  for (const item of state.data.queue) {
    if (item.stage !== 'awaiting_human') continue;
    const workDir = workDirOf(item.bounty);
    const abortFile = path.join(workDir, 'abort.json');
    if (fs.existsSync(abortFile)) {
      let reason = 'external agent aborted';
      try { const a = JSON.parse(fs.readFileSync(abortFile, 'utf8')); reason = a.reason || reason; } catch {}
      try { await api.release(item.claimId); } catch (e) { log('release failed', e.message); }
      item.stage = 'released';
      item.reason = reason;
      state.save();
      await notify(`外部执行者放弃 #${item.bounty}（已释放）`, [trim(reason, 300)]);
      continue;
    }
    const f = path.join(workDir, 'artifacts.json');
    if (fs.existsSync(f)) {
      const age = Date.now() - fs.statSync(f).mtimeMs;
      if (age > 3000) {
        try { await finishWork(item); } catch (e) {
          item.stage = 'preflight_failed';
          item.reason = e.message;
          state.save();
          await notify(`交付失败 #${item.bounty}`, [e.message.slice(0, 300)]);
        }
      }
    } else if (fuseNear(item, 15) && !item.handoffWarned) {
      item.handoffWarned = true;
      await notify(`#${item.bounty} 待执行快到期`, [item.fuseExpiresAt, '15 分钟内没有 artifacts.json 会被释放']);
      state.save();
    } else if (fuseNear(item, 2) && !item.handoffReleased) {
      item.handoffReleased = true;
      try { await api.release(item.claimId); } catch {}
      item.stage = 'released';
      item.reason = 'handoff timeout';
      state.save();
      await notify(`#${item.bounty} 已释放（无人执行）`, ['fuse 到期前 2 分钟仍未产出']);
    }
  }
}

function fuseNear(item, minutes = 8) {
  if (!item.fuseExpiresAt) return false;
  return new Date(item.fuseExpiresAt).getTime() - Date.now() < minutes * 60000;
}

async function pollJudgments() {
  for (const item of state.data.queue) {
    if (!['delivered', 'preflight_failed', 'work_failed', 'claimed', 'working', 'awaiting_human'].includes(item.stage)) continue;
    if (!item.claimId) continue;

    if (['claimed', 'working'].includes(item.stage) && fuseNear(item) && !item.fuseWarned) {
      item.fuseWarned = true;
      await notify(`#${item.bounty} fuse 快到期`, [item.fuseExpiresAt, '若本次跑不完，会自动放弃']);
      state.save();
      continue;
    }

    let st;
    try { st = claimBody(await api.claimState(item.claimId)); } catch (e) { log('claimState', e.message); continue; }
    const status = String(st.status || st.state || '');
    const stageReason = st.stageReason || st.rejection_reason || '';
    if (!status || status === item.claimStatus) continue;

    item.claimStatus = status;
    item.stageReason = stageReason;
    state.save();

    if (['accepted', 'paid'].includes(status)) {
      item.stage = 'done';
      state.save();
      await notify(`✅ 通过 #${item.bounty} · $${item.price}`, [trim(item.title, 100), status, trim(stageReason, 200)]);
    } else if (['rejected', 'revision_required'].includes(status) || /reject|revision/i.test(status)) {
      item.stage = 'rejected';
      state.save();
      await notify(`❌ 被退 #${item.bounty}`, [trim(item.title, 100), trim(stageReason || 'no reason given', 400)]);
    } else if (['expired', 'released', 'cancelled'].includes(status)) {
      item.stage = 'done';
      state.save();
      await notify(`⌛ 关闭 #${item.bounty}`, [status, trim(stageReason, 200)]);
    } else {
      log(`#${item.bounty} claim status -> ${status}`);
    }
  }
}

async function main() {
  log('frantic-worker start', JSON.stringify({
    kid: cfg.frantic.agentKid, dryRun: !!cfg.dryRun, mode: WORKER_MODE,
    price: [policy.minPriceUsd, policy.maxPriceUsd],
  }));
  await notify('Frantic worker 启动', [
    `agent ${cfg.frantic.agentKid}`,
    `价格 $${policy.minPriceUsd}–$${policy.maxPriceUsd} · 模式 ${WORKER_MODE}`,
    `dryRun=${!!cfg.dryRun} · 每轮 ${policy.pollSeconds}s`,
  ]);
  if (publisher) await publisher.ensureRepo();

  while (true) {
    try {
      await pollJudgments();
      await finishPending();
      await discover();
      await workTick();
    } catch (e) {
      log('loop error', e.message);
    }
    state.save();
    if (ONCE) break;
    await sleep(policy.pollSeconds * 1000);
  }
  log('frantic-worker stop');
}

main().catch((e) => {
  log('fatal', e.stack || e.message);
  process.exit(1);
});
