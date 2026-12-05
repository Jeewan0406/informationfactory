// Phone layout check and a rich Word export check.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const pw = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.SHOTS || process.env.TMPDIR || '/tmp';
const PASS = 'correct horse battery staple 42';
const browser = await pw.chromium.launch();
const ctx = await browser.newContext({ ...pw.devices['Pixel 7'], acceptDownloads: true });
await ctx.addInitScript(() => localStorage.setItem('jif:testApiBase', 'http://localhost:4173/mockapi'));
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://localhost:4173/');
await page.screenshot({ path: SHOTS + '/10-mobile-welcome.png' });
await page.getByText('Create a new vault').click();
await page.locator('#p1').fill(PASS);
await page.locator('#p2').fill(PASS);
await page.locator('#ack').check();
await page.getByRole('button', { name: 'Create my vault' }).click();
await page.getByText('Skip for now').click();
await page.locator('.topbar').waitFor();
await page.locator('.new-btn').click();
await page.locator('.title-input').fill('Phone note');
await page.locator('.page .doc').click();
await page.keyboard.type('Typed on a phone.');
await page.waitForTimeout(900);
await page.screenshot({ path: SHOTS + '/11-mobile-editor.png' });
await page.locator('button[aria-label="Back to list"]').click();
await page.screenshot({ path: SHOTS + '/12-mobile-list.png' });

// Rich content for the Word export
const html = `<h1>Report</h1><p>Normal <strong>bold</strong> <em>italic</em> <u>under</u> <span style="color: #cc0000; font-size: 18pt; font-family: Georgia">red Georgia 18</span> <mark data-color="#bbf7d0" style="background-color: #bbf7d0">green highlight</mark> H<sub>2</sub>O x<sup>2</sup> <a href="https://example.org">link</a></p>
<p style="text-align: center">Centred</p><ul><li><p>One</p><ul><li><p>Nested</p></li></ul></li><li><p>Two</p></li></ul><ol><li><p>First</p></li><li><p>Second</p></li></ol>
<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done task</p></li><li data-type="taskItem" data-checked="false"><p>Open task</p></li></ul>
<blockquote><p>A quote</p></blockquote><pre><code>code line 1\ncode line 2</code></pre><hr>
<table><tbody><tr><th><p>H1</p></th><th><p>H2</p></th></tr><tr><td style="background-color: #fde68a"><p>a</p></td><td><p>b</p></td></tr></tbody></table>
<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==">`;
await page.evaluate(async (html) => {
  const s = window.__jif;
  const e = await s.createNote({ title: 'Rich export test', html, text: 'Report' });
  localStorage.setItem('rich', e.id);
}, html);
await page.locator('button[aria-label="Back to list"]').click().catch(() => {});
await page.locator('.note-row', { hasText: 'Rich export test' }).click();
await page.waitForTimeout(400);
await page.locator('button[aria-label="More actions"]').click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.popover .menu-item', { hasText: 'Word document' }).click()]);
await dl.saveAs(SHOTS + '/rich.docx');
console.log('docx bytes', fs.statSync(SHOTS + '/rich.docx').size, 'errors', errs);
await browser.close();
