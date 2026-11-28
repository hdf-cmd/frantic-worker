import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { log } from './util.mjs';

const MAX = 3800;

export function makeNotifier(cfg = {}) {
  const webhook = cfg.webhook || process.env.WECOM_WEBHOOK || '';
  const command = cfg.command || process.env.NOTIFY_COMMAND || '';
  const dryRun = !!cfg.dryRun;

  return async function notify(title, lines = []) {
    const body = [`**${title}**`, ...lines.filter(Boolean)].join('\n');
    log('[notify]', title.replace(/\n/g, ' '));
    if (dryRun) {
      console.log(body);
      return;
    }
    if (webhook) {
      try {
        const content = body.length > MAX ? `${body.slice(0, MAX)}…` : body;
        const res = await fetch(webhook, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ msgtype: 'markdown', markdown: { content } }),
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) log('[notify] webhook http', res.status, (await res.text()).slice(0, 200));
      } catch (e) {
        log('[notify] webhook error', e.message);
      }
    }
    if (command) {
      try {
        const file = path.join(os.tmpdir(), `notify-${Date.now()}.txt`);
        fs.writeFileSync(file, body);
        const line = command.includes('{file}') ? command.replaceAll('{file}', file) : `${command} ${file}`;
        await new Promise((resolve) => {
          const p = spawn('bash', ['-lc', line], { stdio: 'ignore' });
          p.on('exit', resolve);
          p.on('error', resolve);
        });
        fs.rmSync(file, { force: true });
      } catch (e) {
        log('[notify] command error', e.message);
      }
    }
  };
}
