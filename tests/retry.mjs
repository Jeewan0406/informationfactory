// Checks that sync waits and retries when GitHub answers "slow down".
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
await fetch('http://127.0.0.1:4600/__reset');
const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addInitScript(() => localStorage.setItem('jif:testApiBase', 'http://localhost:4173/mockapi'));
const page = await ctx.newPage();
await page.goto('http://localhost:4173/');
await page.getByText('Create a new vault').click();
await page.locator('#p1').fill('correct horse battery staple 42');
await page.locator('#p2').fill('correct horse battery staple 42');
await page.locator('#ack').check();
await page.getByRole('button', { name: 'Create my vault' }).click();
await page.getByText('Skip for now').click();
await page.locator('.topbar').waitFor();
await page.evaluate(async () => {
  const s = window.__jif;
  for (let i = 0; i < 5; i++) await s.createNote({ title: 'n' + i, html: '<p>x</p>', text: 'x' });
  await s.saveGitHubConfig({ owner: 'tester', repo: 'jif-vault', branch: 'main', token: 'test-token-0123456789abcdef' });
});
await fetch('http://127.0.0.1:4600/__throttle?n=2');
const t = Date.now();
await page.evaluate(() => window.__jif.syncNow());
const st = await (await fetch('http://127.0.0.1:4600/__state')).json();
console.log(`${Date.now() - t >= 2000 ? 'PASS' : 'FAIL'} waited ${Date.now() - t} ms through 2 slow-down answers; files on remote: ${Object.keys(st.files).length}`);
console.log('sync pill:', await page.locator('.sync-pill').innerText());
await browser.close();
