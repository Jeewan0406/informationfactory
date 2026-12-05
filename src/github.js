// Minimal GitHub REST client used to keep the encrypted vault in a private repository.
// Only encrypted text ever leaves the browser.

import { bytesToB64 } from './crypto.js';

const DEFAULT_API = 'https://api.github.com';

// A different API address is allowed only when running locally (for automated tests).
function apiBase() {
  try {
    const h = location.hostname;
    if (h === 'localhost' || h === '127.0.0.1') {
      const o = localStorage.getItem('jif:testApiBase');
      if (o) return o;
    }
  } catch {}
  return DEFAULT_API;
}

export class GitHubError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export class GitHub {
  constructor({ owner, repo, branch, token }) {
    this.owner = owner;
    this.repo = repo;
    this.branch = branch || 'main';
    this.token = token;
  }

  get base() {
    return `${apiBase()}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  async req(method, path, { body, raw = false, okStatuses = [] } = {}) {
    const headers = {
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(this.base + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
      });
    } catch (e) {
      throw new GitHubError(0, 'Cannot reach GitHub. Check your internet connection.');
    }
    if (res.ok || okStatuses.includes(res.status)) {
      if (res.status === 204) return null;
      if (raw && res.ok) return res.text();
      const t = await res.text();
      try {
        return t ? JSON.parse(t) : null;
      } catch {
        return t;
      }
    }
    let msg = `GitHub error ${res.status}`;
    let data = null;
    try {
      data = await res.json();
      if (data && data.message) msg = data.message;
    } catch {}
    if (res.status === 401) msg = 'GitHub rejected the access token. It may be wrong or expired.';
    // GitHub's "slow down" answer for bursts of requests: wait and try again.
    const retryAfter = Number(res.headers.get('retry-after'));
    if ((res.status === 403 || res.status === 429) && (retryAfter || /secondary rate limit|abuse/i.test(msg))) {
      const err = new GitHubError(res.status, 'GitHub asked to slow down. Sync will continue shortly.', data);
      err.retryAfter = retryAfter || 60;
      throw err;
    }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      msg = 'GitHub request limit reached. Sync will work again after ' + new Date(reset).toLocaleTimeString() + '.';
    }
    throw new GitHubError(res.status, msg, data);
  }

  // Repository details, used by "Test connection".
  repoInfo() {
    return this.req('GET', '');
  }

  // Returns the head commit sha of the branch, or null if the repository is empty.
  async headSha() {
    try {
      const r = await this.req('GET', `/git/ref/heads/${encodeURIComponent(this.branch)}`);
      return r.object.sha;
    } catch (e) {
      if (e.status === 409 || e.status === 404) return null;
      throw e;
    }
  }

  async commit(sha) {
    return this.req('GET', `/git/commits/${sha}`);
  }

  async tree(sha) {
    return this.req('GET', `/git/trees/${sha}`);
  }

  // Lists one directory of the tree (non-recursive) as {name: {sha, type}}.
  async listDir(rootTreeSha, dirPath) {
    let sha = rootTreeSha;
    if (dirPath) {
      for (const part of dirPath.split('/')) {
        const t = await this.tree(sha);
        const e = t.tree.find((x) => x.path === part && x.type === 'tree');
        if (!e) return {};
        sha = e.sha;
      }
    }
    const t = await this.tree(sha);
    const out = {};
    for (const e of t.tree) out[e.path] = { sha: e.sha, type: e.type };
    return out;
  }

  async blobText(sha) {
    return this.req('GET', `/git/blobs/${sha}`, { raw: true });
  }

  // Reads one file at a commit. Returns null when it does not exist.
  async fileText(path, ref) {
    try {
      const q = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      return await this.req('GET', `/contents/${path.split('/').map(encodeURIComponent).join('/')}${q}`, { raw: true });
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  // Creates the first commit in an empty repository.
  async createFirstFile(path, text, message) {
    const content = bytesToB64(new TextEncoder().encode(text));
    return this.req('PUT', `/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
      body: { message, content, branch: this.branch },
    });
  }

  // Writes many files (and deletions) as one commit. Returns the new commit sha,
  // or throws GitHubError with status 409/422 if someone else pushed first.
  async commitFiles(parentSha, changes, message) {
    const parent = await this.commit(parentSha);
    const makeTree = (list) =>
      this.req('POST', '/git/trees', {
        body: {
          base_tree: parent.tree.sha,
          tree: list.map((c) =>
            c.delete
              ? { path: c.path, mode: '100644', type: 'blob', sha: null }
              : { path: c.path, mode: '100644', type: 'blob', content: c.content }
          ),
        },
      });
    let tree;
    try {
      tree = await makeTree(changes);
    } catch (e) {
      // A deletion of a file that is already gone can be refused: retry without deletions.
      const writes = changes.filter((c) => !c.delete);
      if (e.status === 422 && writes.length < changes.length && writes.length) tree = await makeTree(writes);
      else if (e.status === 422 && !writes.length) return parentSha;
      else throw e;
    }
    const commit = await this.req('POST', '/git/commits', {
      body: { message, tree: tree.sha, parents: [parentSha] },
    });
    await this.req('PATCH', `/git/refs/heads/${encodeURIComponent(this.branch)}`, {
      body: { sha: commit.sha, force: false },
    });
    return commit.sha;
  }
}
