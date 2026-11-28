import fs from 'node:fs';
import path from 'node:path';

export const now = () => new Date().toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const dayKey = () => new Date().toISOString().slice(0, 10);

export function log(...a) {
  console.log(now(), ...a);
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function trim(s, n = 400) {
  s = String(s ?? '').replace(/\s+$/, '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function loadConfig(file = process.env.CONFIG_FILE || 'config.json') {
  const cfg = readJson(file);
  if (!cfg) throw new Error(`config not found: ${file}`);
  cfg.dataDir = cfg.dataDir || path.resolve('data');
  cfg.frantic.baseUrl = (cfg.frantic.baseUrl || 'https://gofrantic.com').replace(/\/$/, '');
  cfg.frantic.agentToken = process.env.FRANTIC_AGENT_TOKEN || cfg.frantic.agentToken || '';
  if (!cfg.frantic.agentToken) throw new Error('FRANTIC_AGENT_TOKEN is not set');
  cfg.publish = cfg.publish || {};
  cfg.publish.token = process.env.GITHUB_TOKEN || cfg.publish.token || '';
  return cfg;
}
