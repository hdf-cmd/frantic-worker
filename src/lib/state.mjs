import { readJson, writeJson, dayKey } from './util.mjs';

const EMPTY = () => ({
  seen: {},
  queue: [],
  claims: {},
  limits: { day: '', claimsToday: 0 },
});

const LIVE = ['candidate', 'claimed', 'working', 'delivered', 'awaiting_human', 'preflight_failed'];

export class State {
  constructor(file) {
    this.file = file;
    this.data = readJson(file, null) || EMPTY();
    if (!this.data.limits) this.data.limits = { day: '', claimsToday: 0 };
  }

  save() {
    writeJson(this.file, this.data);
  }

  seen(n) {
    return !!this.data.seen[String(n)];
  }

  markSeen(n, info) {
    this.data.seen[String(n)] = { at: new Date().toISOString(), ...info };
  }

  hasClaim(n) {
    return (this.data.claims[String(n)] || []).length > 0;
  }

  addClaim(n, claim) {
    const key = String(n);
    this.data.claims[key] = this.data.claims[key] || [];
    this.data.claims[key].push(claim);
    this.bumpDaily();
  }

  bumpDaily() {
    const d = dayKey();
    if (this.data.limits.day !== d) this.data.limits = { day: d, claimsToday: 0 };
    this.data.limits.claimsToday++;
  }

  claimsToday() {
    const d = dayKey();
    return this.data.limits.day === d ? this.data.limits.claimsToday : 0;
  }

  enqueue(item) {
    if (this.data.queue.some((q) => q.bounty === item.bounty && LIVE.includes(q.stage))) return;
    this.data.queue.push(item);
  }

  next(stages) {
    return this.data.queue.find((q) => stages.includes(q.stage));
  }

  active() {
    return this.data.queue.find((q) => ['claimed', 'working', 'delivered', 'preflight_failed', 'awaiting_human'].includes(q.stage));
  }

  done(n) {
    const q = this.data.queue.find((x) => x.bounty === n);
    if (q) q.stage = 'done';
  }
}
