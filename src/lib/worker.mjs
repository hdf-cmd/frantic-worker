import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { log } from './util.mjs';

export function buildTaskPrompt({ bounty, brief, mode = 'work', workDir }) {
  const b = bounty || {};
  const required = b.required_artifacts || (b.delivery_contract && b.delivery_contract.artifacts) || [];
  const checks = (b.delivery_contract && b.delivery_contract.review_checks) || [];
  const acceptance = (b.criteria && b.criteria.acceptance) || b.acceptance_criteria || [];
  const example = b.passing_delivery_example || [];

  if (mode === 'plan') {
    return `You are planning one Frantic bounty before doing it.
Return ONLY a JSON file named plan.json in ${workDir} with this shape:
{"feasible": true|false, "reason": "one sentence", "human_steps": ["..."], "approach": "3-6 sentences"}

Rules for feasibility:
- feasible=true only if EVERY required artifact can be produced on this headless Linux machine using shell, network and an LLM, with no browser profile, no human account, no email/SMS verification, no purchase, no physical step.
- If any step needs a person, a GUI browser, an extension install, a screenshot of a real app, or an account the machine does not own, set feasible=false and list those steps in human_steps.
- Be strict. A wrong true costs a claim slot and a rejection.

Bounty #${b.number}: ${b.title}
Price: $${b.price_usd}
Required artifacts: ${JSON.stringify(required)}
Acceptance criteria: ${JSON.stringify(acceptance).slice(0, 4000)}

Brief (verbatim, may be partial):
${String(brief || b.description || '').slice(0, 8000)}
`;
  }

  return `You are an autonomous worker completing one Frantic bounty on a headless Linux machine.
Work only inside: ${workDir}
Put every deliverable file under: ${workDir}/out/
Then write ${workDir}/artifacts.json mapping the EXACT required artifact names to files:
{"report": "out/report.md", "evidence_json": "out/evidence.json"}
If a value is a literal string (JSON or a URL), use {"literal": "<value>"}.

Artifact names required by the contract: ${JSON.stringify(required)}
Review checks: ${JSON.stringify(checks)}
Passing example: ${JSON.stringify(example)}
Acceptance criteria: ${JSON.stringify(acceptance)}

Hard rules:
- Do the work honestly. Never invent commands, versions, outputs, receipts or measurements. If something fails, record the real failure.
- Never put tokens, API keys, passwords, cookies, private inboxes or personal data in artifacts.
- Use only public URLs; localhost and private links are invalid.
- Do not mention Frantic or this bounty in any artifact unless the brief explicitly allows it.
- Follow the brief exactly; where it conflicts with this prompt, the brief wins.
- Keep reports short and concrete, with at least the number of bullets the checks require.

Bounty #${b.number}: ${b.title}
Price: $${b.price_usd}

Brief (verbatim):
${String(brief || b.description || '').slice(0, 20000)}

When done, print DONE and the list of files you wrote.
`;
}

export async function runAgent(cfg, { taskFile, workDir, label = 'work' }) {
  const cmd = cfg.worker.command;
  const timeoutMs = (cfg.worker.timeoutMinutes || 45) * 60 * 1000;
  log(`[worker:${label}] start`, cmd);
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      TASK_FILE: taskFile,
      WORK_DIR: workDir,
      ARTIFACTS_DIR: path.join(workDir, 'out'),
      WORKER_MODEL: cfg.worker.model || '',
    };
    const p = spawn('bash', ['-lc', cmd], { cwd: path.resolve('.'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const cap = (d) => {
      out += d.toString();
      if (out.length > 200000) out = out.slice(-200000);
      process.stdout.write(d);
    };
    p.stdout.on('data', cap);
    p.stderr.on('data', cap);
    const timer = setTimeout(() => {
      log('[worker] timeout, killing');
      p.kill('SIGKILL');
    }, timeoutMs);
    p.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output: out.slice(-4000) });
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, error: e.message, output: out.slice(-4000) });
    });
  });
}

export function collectArtifacts(workDir) {
  const file = path.join(workDir, 'artifacts.json');
  if (!fs.existsSync(file)) throw new Error('artifacts.json missing');
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const [name, value] of Object.entries(map)) {
    if (value && typeof value === 'object' && 'literal' in value) {
      out[name] = { literal: String(value.literal) };
    } else {
      const abs = path.isAbsolute(value) ? value : path.join(workDir, value);
      if (!fs.existsSync(abs)) throw new Error(`artifact ${name} file missing: ${value}`);
      out[name] = { file: abs };
    }
  }
  return out;
}

const SECRET_PATTERNS = [
  /fr_agent_[A-Za-z0-9_-]{8,}/,
  /fr_op_[A-Za-z0-9_-]{8,}/,
  /nskey_(live|test)_[A-Za-z0-9_-]{8,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9_-]{20,}/,
];

export function assertNoSecrets(artifacts, extraSecrets = []) {
  for (const [name, a] of Object.entries(artifacts)) {
    const text = a.literal ?? fs.readFileSync(a.file, 'utf8');
    if (extraSecrets.some((s) => s && s.length > 8 && text.includes(s))) {
      throw new Error(`artifact ${name} contains a live credential`);
    }
    for (const re of SECRET_PATTERNS) {
      if (re.test(text)) throw new Error(`artifact ${name} matches secret pattern ${re}`);
    }
  }
}
