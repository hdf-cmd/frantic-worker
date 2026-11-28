#!/usr/bin/env node
// Cross-platform supervisor: restart src/run.mjs on exit, log to data/supervise.log.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const dir = path.resolve('.');
fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
const logFile = path.join(dir, 'data', 'supervise.log');
const log = (s) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${s}\n`);

log(`supervisor start pid=${process.pid} cwd=${dir}`);
while (true) {
  const child = spawn(process.execPath, ['src/run.mjs'], { cwd: dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => fs.appendFileSync(logFile, d));
  child.stderr.on('data', (d) => fs.appendFileSync(logFile, d));
  const code = await new Promise((resolve) => {
    child.on('exit', (c, s) => resolve(`${c}/${s || ''}`));
    child.on('error', (e) => resolve(`spawn-error:${e.message}`));
  });
  log(`worker exited (${code}); restart in 20s`);
  await new Promise((r) => setTimeout(r, 20000));
}
