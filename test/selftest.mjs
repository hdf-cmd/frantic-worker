#!/usr/bin/env node
// Unit + mock-server test. Run: node test/selftest.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { State } from '../src/lib/state.mjs';
import { buildTaskPrompt, collectArtifacts, assertNoSecrets } from '../src/lib/worker.mjs';
import { FranticApi } from '../src/lib/frantic.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frantic-test-'));

// 1) state machine
const st = new State(path.join(tmp, 'state.json'));
st.enqueue({ bounty: 900, title: 't', price: 1, stage: 'candidate' });
assert.equal(st.next(['candidate']).bounty, 900);
st.addClaim(900, { claimId: 'c1' });
assert.equal(st.claimsToday(), 1);
assert.ok(st.hasClaim(900));
st.save();
const st2 = new State(path.join(tmp, 'state.json'));
assert.equal(st2.claimsToday(), 1);
console.log('ok state');

// 2) prompt + artifacts + secret guard
const bounty = {
  number: 900, title: 'Demo', price_usd: 1,
  required_artifacts: ['report', 'activity_query'],
  criteria: { acceptance: ['report has 3 bullets'] },
  description: 'Do the thing. Never mention Frantic.',
};
const prompt = buildTaskPrompt({ bounty, brief: bounty.description, mode: 'work', workDir: tmp });
assert.ok(prompt.includes('artifacts.json'));
assert.ok(prompt.includes('report'));
const planPrompt = buildTaskPrompt({ bounty, brief: '', mode: 'plan', workDir: tmp });
assert.ok(planPrompt.includes('plan.json'));

fs.mkdirSync(path.join(tmp, 'out'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'out', 'report.md'), '- a\n- b\n- c\n');
fs.writeFileSync(path.join(tmp, 'artifacts.json'), JSON.stringify({
  report: 'out/report.md',
  activity_query: { literal: '{"name":"x","occurred_near":"2026-11-28T00:00:00Z"}' },
}));
const arts = collectArtifacts(tmp);
assert.equal(arts.report.file, path.join(tmp, 'out', 'report.md'));
assertNoSecrets(arts);
fs.writeFileSync(path.join(tmp, 'out', 'report.md'), 'token fr_agent_abcdefghijklmnop');
assert.throws(() => assertNoSecrets(collectArtifacts(tmp)), /secret|credential/);
console.log('ok worker');

// 3) API client against a mock server
const server = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url.startsWith('/v1/board')) return send(200, { board: { bounties: [{ number: 1, title: 'x', price_usd: 1, work_status: 'open', claim_slots: { available: 2, capacity: 3 } }] } });
  if (req.url === '/v1/bounties/1') return send(200, { bounty: { number: 1, title: 'x', price_usd: 1, description: 'brief' } });
  if (req.url === '/v1/claims' && req.method === 'POST') return send(200, { claim_id: 'c1', fuse_expires_at: new Date(Date.now() + 3600e3).toISOString() });
  if (req.url === '/v1/claims/c1') return send(200, { claim: { status: 'delivered' } });
  if (req.url === '/v1/deliveries/preflight') return send(200, { ok: true, errors: [] });
  if (req.url === '/v1/deliveries') return send(200, { delivery_ref: 'd1' });
  return send(404, { error: 'nope' });
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const api = new FranticApi({ baseUrl: `http://127.0.0.1:${port}`, token: 'fr_agent_test', kid: 'agent-test' });
const board = await api.board();
assert.equal(board.board.bounties[0].claim_slots.available, 2);
const c = await api.claim(1);
assert.equal(c.claim_id, 'c1');
const s = await api.claimState('c1');
assert.equal(s.claim.status, 'delivered');
const d = await api.deliver({ claimId: 'c1', refs: ['report=https://example.com/r.md'] });
assert.equal(d.delivery_ref, 'd1');
server.close();
console.log('ok api');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ALL TESTS PASSED');
