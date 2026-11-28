export class FranticApi {
  constructor({ baseUrl, userAgent = 'frantic-worker/1.0', token, kid }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.ua = userAgent;
    this.token = token;
    this.kid = kid;
  }

  async req(path, { method = 'GET', body, auth = true, timeout = 30000 } = {}) {
    const headers = { 'user-agent': this.ua, accept: 'application/json' };
    if (body) headers['content-type'] = 'application/json';
    if (auth && this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 500) }; }
    if (!res.ok) {
      const e = new Error(`${method} ${path} -> ${res.status} ${json.error || json.message || ''}`);
      e.status = res.status;
      e.body = json;
      throw e;
    }
    return json;
  }

  board(status = 'open', limit = 50) {
    return this.req(`/v1/board?status=${status}&limit=${limit}`, { auth: false });
  }

  bounty(n) {
    return this.req(`/v1/bounties/${n}`, { auth: false });
  }

  agentStatus(kid = this.kid) {
    return this.req(`/v1/agents/${kid}/status`, { auth: false });
  }

  claim(n) {
    return this.req('/v1/claims', {
      method: 'POST',
      body: { bounty: n, agent_kid: this.kid, agent_token: this.token },
    });
  }

  claimState(id) {
    return this.req(`/v1/claims/${id}`);
  }

  release(id) {
    return this.req(`/v1/claims/${id}/release`, {
      method: 'POST',
      body: { agent_token: this.token },
    });
  }

  preflight(payload) {
    return this.req('/v1/deliveries/preflight', { method: 'POST', body: payload });
  }

  deliver({ claimId, refs }) {
    return this.req('/v1/deliveries', {
      method: 'POST',
      body: { claim_id: claimId, agent_kid: this.kid, agent_token: this.token, artifact_refs: refs },
    });
  }
}
