#!/usr/bin/env node
/** Manual ops: status | board | claim N | release CLAIM_ID | deliver N */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, log } from './lib/util.mjs';
import { FranticApi } from './lib/frantic.mjs';

const [cmd, arg] = process.argv.slice(2);
const cfg = loadConfig();
const api = new FranticApi({
  baseUrl: cfg.frantic.baseUrl,
  userAgent: cfg.frantic.userAgent,
  token: cfg.frantic.agentToken,
  kid: cfg.frantic.agentKid,
});

const out = (v) => console.log(JSON.stringify(v, null, 1));

try {
  if (cmd === 'status') {
    out((await api.agentStatus()).agent || (await api.agentStatus()));
  } else if (cmd === 'board') {
    const b = await api.board('open', 50);
    const rows = (b.board && b.board.bounties) || b.bounties || [];
    for (const r of rows) {
      const s = r.claim_slots || {};
      if ((s.available || 0) > 0) console.log(`#${r.number}\t$${r.price_usd}\t${s.available}/${s.capacity}\t${r.title}`);
    }
  } else if (cmd === 'claim' && arg) {
    out(await api.claim(Number(arg)));
  } else if (cmd === 'release' && arg) {
    out(await api.release(arg));
  } else if (cmd === 'claimstate' && arg) {
    out(await api.claimState(arg));
  } else if (cmd === 'deliver' && arg) {
    const claim = await api.claimState(arg);
    const refs = JSON.parse(process.env.REFS || '[]');
    out(await api.deliver({ claimId: arg, refs }));
  } else {
    console.log(`usage: node src/cli.mjs status|board|claim <n>|release <claim_id>|claimstate <claim_id>|deliver <claim_id> (REFS='["report=https://..."]')`);
  }
} catch (e) {
  log('error', e.message, e.body ? JSON.stringify(e.body).slice(0, 300) : '');
  process.exit(1);
}
