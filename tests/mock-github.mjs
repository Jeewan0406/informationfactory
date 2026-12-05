// A small in-memory imitation of the GitHub REST endpoints the app uses. Test use only.
import http from 'node:http';
import crypto from 'node:crypto';

const TOKEN = 'test-token-0123456789abcdef';
let blobs, trees, commits, ref, calls;
let throttle = 0;
function reset() {
  blobs = new Map(); trees = new Map(); commits = new Map(); ref = null; calls = [];
}
reset();
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const blobSha = (text) => { const b = Buffer.from(text, 'utf8'); return sha1(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])); };
function putBlob(text) { const s = blobSha(text); blobs.set(s, text); return s; }
function putTree(entries) { const s = sha1('tree' + JSON.stringify(entries)); trees.set(s, entries); return s; }
function flatten(treeSha, prefix = '', out = new Map()) {
  for (const e of trees.get(treeSha) || []) {
    const p = prefix + e.path;
    if (e.type === 'tree') flatten(e.sha, p + '/', out);
    else out.set(p, e.sha);
  }
  return out;
}
function build(flat) {
  const root = {};
  for (const [p, s] of flat) {
    const parts = p.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) node = node[part] ||= {};
    node[parts.at(-1)] = s;
  }
  const make = (node) => {
    const entries = Object.entries(node).sort(([a], [b]) => a.localeCompare(b)).map(([name, v]) =>
      typeof v === 'string' ? { path: name, mode: '100644', type: 'blob', sha: v } : { path: name, mode: '040000', type: 'tree', sha: make(v) });
    return putTree(entries);
  };
  return make(root);
}
function isAncestor(anc, sha) {
  const stack = [sha];
  const seen = new Set();
  while (stack.length) {
    const s = stack.pop();
    if (s === anc) return true;
    if (seen.has(s)) continue;
    seen.add(s);
    for (const p of commits.get(s)?.parents || []) stack.push(p);
  }
  return false;
}
function fileAt(commitSha, path) {
  const c = commits.get(commitSha);
  if (!c) return null;
  const s = flatten(c.tree).get(path);
  return s ? blobs.get(s) : null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = '';
  for await (const ch of req) body += ch;
  const json = body ? JSON.parse(body) : null;
  const send = (status, data, raw = false) => {
    res.writeHead(status, { 'Content-Type': raw ? 'text/plain' : 'application/json', 'x-ratelimit-remaining': '4999' });
    res.end(raw ? data : JSON.stringify(data));
  };
  if (url.pathname === '/__state') {
    const files = ref ? Object.fromEntries([...flatten(commits.get(ref).tree)].map(([p, s]) => [p, blobs.get(s)])) : {};
    return send(200, { ref, commits: commits.size, files, calls: calls.length });
  }
  if (url.pathname === '/__reset') { reset(); return send(200, { ok: true }); }
  if (url.pathname === '/__throttle') { throttle = Number(url.searchParams.get('n') || 1); return send(200, { throttle }); }
  if (url.pathname === '/__rewind') { // simulate another device pushing first
    return send(200, { ref });
  }
  calls.push(req.method + ' ' + url.pathname);
  if (req.headers.authorization !== 'Bearer ' + TOKEN) return send(401, { message: 'Bad credentials' });
  const m = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
  if (!m) return send(404, { message: 'Not Found' });
  const [, owner, repo, rest = ''] = m;
  if (repo !== 'jif-vault') return send(404, { message: 'Not Found' });
  const raw = (req.headers.accept || '').includes('raw');
  let r;
  if (rest === '' && req.method === 'GET') return send(200, { full_name: `${owner}/${repo}`, private: true, permissions: { push: true, admin: true }, default_branch: 'main' });
  if ((r = rest.match(/^\/git\/ref\/heads\/(.+)$/)) && req.method === 'GET') return ref ? send(200, { ref: 'refs/heads/main', object: { sha: ref, type: 'commit' } }) : send(409, { message: 'Git Repository is empty.' });
  if ((r = rest.match(/^\/git\/commits\/(\w+)$/)) && req.method === 'GET') {
    const c = commits.get(r[1]);
    return c ? send(200, { sha: r[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })) }) : send(404, { message: 'Not Found' });
  }
  if ((r = rest.match(/^\/git\/trees\/(\w+)$/)) && req.method === 'GET') {
    const t = trees.get(r[1]);
    return t ? send(200, { sha: r[1], tree: t, truncated: false }) : send(404, { message: 'Not Found' });
  }
  if ((r = rest.match(/^\/git\/blobs\/(\w+)$/)) && req.method === 'GET') {
    const b = blobs.get(r[1]);
    if (b == null) return send(404, { message: 'Not Found' });
    return raw ? send(200, b, true) : send(200, { sha: r[1], content: Buffer.from(b).toString('base64'), encoding: 'base64' });
  }
  if ((r = rest.match(/^\/contents\/(.+)$/))) {
    const path = decodeURIComponent(r[1]);
    if (req.method === 'GET') {
      let at = url.searchParams.get('ref') || ref;
      if (at === 'main') at = ref;
      const f = at ? fileAt(at, path) : null;
      if (f == null) return send(404, { message: 'Not Found' });
      return raw ? send(200, f, true) : send(200, { content: Buffer.from(f).toString('base64') });
    }
    if (req.method === 'PUT') {
      const text = Buffer.from(json.content, 'base64').toString('utf8');
      const flat = ref ? flatten(commits.get(ref).tree) : new Map();
      flat.set(path, putBlob(text));
      const tree = build(flat);
      const sha = sha1('commit' + tree + Date.now() + Math.random());
      commits.set(sha, { tree, parents: ref ? [ref] : [], message: json.message });
      ref = sha;
      return send(201, { content: { sha: blobSha(text) }, commit: { sha } });
    }
  }
  if (rest === '/git/trees' && req.method === 'POST' && throttle > 0) {
    throttle--;
    res.writeHead(403, { 'Content-Type': 'application/json', 'retry-after': '1' });
    return res.end(JSON.stringify({ message: 'You have exceeded a secondary rate limit.' }));
  }
  if (rest === '/git/trees' && req.method === 'POST') {
    const flat = json.base_tree ? flatten(json.base_tree) : new Map();
    for (const e of json.tree) {
      if (e.sha === null) {
        if (!flat.has(e.path)) return send(422, { message: 'GitTree: tree.path does not exist' });
        flat.delete(e.path);
      } else if (e.content != null) flat.set(e.path, putBlob(e.content));
      else flat.set(e.path, e.sha);
    }
    const sha = build(flat);
    return send(201, { sha, tree: trees.get(sha) });
  }
  if (rest === '/git/commits' && req.method === 'POST') {
    const sha = sha1('commit' + json.tree + JSON.stringify(json.parents) + Date.now() + Math.random());
    commits.set(sha, { tree: json.tree, parents: json.parents, message: json.message });
    return send(201, { sha });
  }
  if ((r = rest.match(/^\/git\/refs\/heads\/(.+)$/)) && req.method === 'PATCH') {
    if (!json.force && ref && !isAncestor(ref, json.sha)) return send(422, { message: 'Update is not a fast forward' });
    ref = json.sha;
    return send(200, { object: { sha: ref } });
  }
  send(404, { message: 'Not Found: ' + req.method + ' ' + rest });
});
const port = Number(process.env.PORT || 4600);
server.listen(port, '127.0.0.1', () => console.log('mock github on', port));
