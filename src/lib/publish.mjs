import fs from 'node:fs';
import path from 'node:path';
import { log } from './util.mjs';

const API = 'https://api.github.com';

export class GitHubPublisher {
  constructor({ owner, repo, branch = 'main', token, privateRepo = true }) {
    if (!owner || !repo || !token) throw new Error('publish.owner/repo and GITHUB_TOKEN are required');
    this.owner = owner;
    this.repo = repo;
    this.branch = branch;
    this.token = token;
    this.privateRepo = privateRepo;
  }

  async gh(p, { method = 'GET', body } = {}) {
    const res = await fetch(API + p, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.token}`,
        'user-agent': 'frantic-worker/1.0',
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
    return { status: res.status, json };
  }

  async ensureRepo() {
    const got = await this.gh(`/repos/${this.owner}/${this.repo}`);
    if (got.status === 200) return;
    if (got.status !== 404) throw new Error(`repo check failed: ${got.status} ${JSON.stringify(got.json).slice(0, 200)}`);
    const created = await this.gh('/user/repos', {
      method: 'POST',
      body: {
        name: this.repo,
        private: this.privateRepo,
        auto_init: true,
        description: 'Automated task artifacts',
      },
    });
    if (created.status >= 300) throw new Error(`repo create failed: ${created.status} ${JSON.stringify(created.json).slice(0, 200)}`);
    log('[publish] repo created', `${this.owner}/${this.repo}`);
  }

  async putFile(repoPath, content, message) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    const existing = await this.gh(`/repos/${this.owner}/${this.repo}/contents/${encodeURI(repoPath)}?ref=${this.branch}`);
    const body = {
      message: message || `update ${repoPath}`,
      content: buf.toString('base64'),
      branch: this.branch,
    };
    if (existing.status === 200 && existing.json.sha) body.sha = existing.json.sha;
    const put = await this.gh(`/repos/${this.owner}/${this.repo}/contents/${encodeURI(repoPath)}`, {
      method: 'PUT',
      body,
    });
    if (put.status >= 300) throw new Error(`put ${repoPath} failed: ${put.status} ${JSON.stringify(put.json).slice(0, 200)}`);
    return this.rawUrl(repoPath);
  }

  rawUrl(repoPath) {
    return `https://raw.githubusercontent.com/${this.owner}/${this.repo}/${this.branch}/${repoPath}`;
  }

  async putDir(localDir, repoDir, { exclude = ['task.md'] } = {}) {
    const out = {};
    const walk = (dir, rel = '') => {
      for (const name of fs.readdirSync(dir)) {
        const abs = path.join(dir, name);
        const r = rel ? `${rel}/${name}` : name;
        if (fs.statSync(abs).isDirectory()) walk(abs, r);
        else if (!exclude.includes(r)) out[r] = abs;
      }
    };
    walk(localDir);
    const urls = {};
    for (const [rel, abs] of Object.entries(out)) {
      const repoPath = `${repoDir}/${rel}`.replace(/\/+/g, '/');
      urls[rel] = await this.putFile(repoPath, fs.readFileSync(abs));
    }
    return urls;
  }
}
