// Scale test: many notes, list speed, search speed, unlock speed, sync of a large first push.
import { createRequire } from 'node:module';
import { firstLogin } from './helpers.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const N = Number(process.env.N || 20000);
const PASS = 'correct horse battery staple 42';
const SHOTS = process.env.SHOTS || process.env.TMPDIR || '/tmp';
await fetch('http://127.0.0.1:4600/__reset');
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => localStorage.setItem('jif:testApiBase', 'http://localhost:4173/mockapi'));
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('console', (m) => { if (m.text().startsWith('notes ')) console.log(m.text()); });
await page.goto('http://localhost:4173/');
await firstLogin(page, { pass: PASS });
await page.evaluate(() => window.__jif.disconnectGitHub());

const t1 = await page.evaluate(async (N) => {
  const s = window.__jif;
  const f1 = s.createFolder('Science'); const f2 = s.createFolder('History'); const f3 = s.createFolder('Physics', f1.id);
  const folders = [null, f1.id, f2.id, f3.id];
  const words = 'energy solar quantum river mountain history battery voltage protein market climate ocean planet theory engine data'.split(' ');
  const t = performance.now();
  let lap = t;
  for (let i = 0; i < N; i++) {
    if (i && i % 1000 === 0) { console.log(`notes ${i}: last 1000 took ${(performance.now() - lap).toFixed(0)} ms`); lap = performance.now(); }
    const w = Array.from({ length: 160 }, (_, k) => words[(i * 7 + k * 13) % words.length]).join(' ');
    const text = `Note number ${i}. ${w}. Unique marker zq${i}x.`;
    await s.createNote({ title: `Collected item ${i}`, html: `<p>${text}</p>`, text, folder: folders[i % 4], tags: [words[i % words.length]], created: Date.now() - (i % 730) * 86400000 });
  }
  await s.flushNow();
  return performance.now() - t;
}, N);
console.log(`created ${N} notes in ${(t1 / 1000).toFixed(1)} s (${(t1 / N).toFixed(2)} ms per note)`);
await page.waitForTimeout(800);
console.log('list says:', await page.locator('.list-title .muted').innerText(), '| rows in DOM:', await page.locator('.note-row').count());

for (const q of ['zq12345x', 'quantum battery', 'collected item 19999']) {
  const t = await page.evaluate((q) => { const s = performance.now(); const r = window.__jif.query({ search: q }); return [performance.now() - s, r.length]; }, q);
  console.log(`search "${q}": ${t[1]} results in ${t[0].toFixed(1)} ms`);
}
const scroll = await page.evaluate(async () => {
  const el = document.querySelector('.list-scroll');
  const s = performance.now();
  for (let i = 0; i < 50; i++) { el.scrollTop = i * 4000; await new Promise((r) => requestAnimationFrame(r)); }
  return performance.now() - s;
});
console.log(`50 scroll frames through the list: ${scroll.toFixed(0)} ms`);
await page.screenshot({ path: SHOTS + '/09-scale.png' });

// Reopen on a remembered device, then log out and log in (both load and decrypt the whole index)
await page.evaluate(() => window.__jif.flushNow());
const tr = Date.now();
await page.reload();
await page.locator('.note-row').first().waitFor({ timeout: 60000 });
console.log(`open on a remembered device with ${N} notes (no passphrase): ${Date.now() - tr} ms`);
await page.evaluate(() => window.__jif.logOut());
await page.locator('#lp').waitFor();
await page.locator('#lp').fill(PASS);
const tu = Date.now();
await page.getByRole('button', { name: 'Log in', exact: true }).click();
await page.locator('.note-row').first().waitFor({ timeout: 60000 });
console.log(`log in with passphrase with ${N} notes: ${Date.now() - tu} ms`);
const est = await page.evaluate(async () => { const e = await navigator.storage.estimate(); return (e.usage / 1048576).toFixed(1); });
console.log(`browser storage used: ${est} MB`);

// First push of everything to (fake) GitHub
await page.evaluate(() => window.__jif.saveGitHubConfig({ owner: 'tester', repo: 'jif-vault', branch: 'main', token: 'test-token-0123456789abcdef' }));
const ts = Date.now();
await page.evaluate(() => window.__jif.syncNow());
const st = await (await fetch('http://127.0.0.1:4600/__state')).json();
console.log(`first sync of ${N} notes: ${((Date.now() - ts) / 1000).toFixed(1)} s, ${st.commits} commits, ${Object.keys(st.files).length} files, ${st.calls} API calls`);
// An incremental sync after one edit
const id = await page.evaluate(() => window.__jif.query({ search: 'zq77x' })[0].id);
await page.evaluate(async (id) => { await window.__jif.saveContent(id, '<p>changed</p>', 'changed'); }, id);
const before = (await (await fetch('http://127.0.0.1:4600/__state')).json()).calls;
const ti = Date.now();
await page.evaluate(() => window.__jif.syncNow());
const after = (await (await fetch('http://127.0.0.1:4600/__state')).json()).calls;
console.log(`incremental sync after 1 edit: ${Date.now() - ti} ms, ${after - before} API calls`);
await browser.close();
