// End-to-end test part 2: second device, two-way sync, conflicts, exports, lock, trash, backup.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = 'http://localhost:4173/';
const SHOTS = process.env.SHOTS || process.env.TMPDIR || '/tmp';
const PASS = 'correct horse battery staple 42';
const TOKEN = 'test-token-0123456789abcdef';
const errors = [];
const ok = (cond, msg) => console.log((cond ? 'PASS ' : 'FAIL ') + msg);

const browser = await chromium.launch();
async function device(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(() => localStorage.setItem('jif:testApiBase', 'http://localhost:4173/mockapi'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(name + ' pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/409|Content Security Policy/.test(m.text())) errors.push(name + ': ' + m.text()); });
  await page.goto(BASE);
  return { ctx, page };
}
const sync = (page) => page.evaluate(() => window.__jif.syncNow());

// Device A: fresh vault
await fetch('http://127.0.0.1:4600/__reset');
const A = await device('A');
await A.page.getByText('Create a new vault').click();
await A.page.locator('#p1').fill(PASS);
await A.page.locator('#p2').fill(PASS);
await A.page.locator('#ack').check();
await A.page.getByRole('button', { name: 'Create my vault' }).click();
await A.page.locator('input[name=owner]').fill('tester');
await A.page.locator('input[name=token]').fill(TOKEN);
await A.page.getByRole('button', { name: 'Connect and continue' }).click();
await A.page.locator('.topbar').waitFor();
await A.page.locator('.new-btn').click();
await A.page.locator('.title-input').fill('Shared note');
await A.page.keyboard.press('Enter');
await A.page.keyboard.type('Written on device A.');
await A.page.waitForTimeout(900);
await sync(A.page);

// Device B: join with wrong passphrase, then right one
const B = await device('B');
await B.page.getByText('Open my vault from GitHub').click();
await B.page.locator('input[name=owner]').fill('tester');
await B.page.locator('input[name=token]').fill(TOKEN);
await B.page.locator('#jp').fill('wrong passphrase here!!');
await B.page.getByRole('button', { name: 'Open vault' }).click();
await B.page.locator('.toast', { hasText: 'Wrong passphrase' }).waitFor({ timeout: 10000 });
ok(true, 'wrong passphrase rejected on new device');
await B.page.locator('#jp').fill(PASS);
await B.page.getByRole('button', { name: 'Open vault' }).click();
await B.page.locator('.topbar').waitFor({ timeout: 15000 });
await B.page.waitForTimeout(500);
ok((await B.page.locator('.note-row').count()) === 1, 'device B sees the note from A');
await B.page.locator('.note-row').first().click();
await B.page.waitForTimeout(500);
ok((await B.page.locator('.page .doc').innerText()).includes('Written on device A.'), 'device B downloads and decrypts the content');

// B edits, A receives
await B.page.locator('.page .doc').click();
await B.page.keyboard.press('Control+End');
await B.page.keyboard.type(' Edited on B.');
await B.page.waitForTimeout(900);
await sync(B.page);
await sync(A.page);
await A.page.waitForTimeout(600);
ok((await A.page.locator('.page .doc').innerText()).includes('Edited on B.'), 'device A receives the edit live in the open note');

// Conflict: both edit offline, B syncs first
await A.page.locator('.page .doc').click();
await A.page.keyboard.press('Control+End');
await A.page.keyboard.type(' A offline edit.');
await A.page.waitForTimeout(900);
await A.page.evaluate(() => window.__jif.flushNow());
await B.page.locator('.page .doc').click();
await B.page.keyboard.press('Control+End');
await B.page.keyboard.type(' B later edit.');
await B.page.waitForTimeout(900);
await sync(B.page);
await sync(A.page);
await A.page.waitForTimeout(600);
const titlesA = await A.page.locator('.note-row .row-title').allInnerTexts();
ok(titlesA.some((t) => t.includes('conflict copy')), 'concurrent edits keep both versions: ' + JSON.stringify(titlesA));
await sync(B.page);
await B.page.waitForTimeout(400);
ok((await B.page.locator('.note-row').count()) === 2, 'device B also gets the conflict copy');

// Folders and tags sync
await A.page.locator('button[aria-label="New folder"]').click();
await A.page.locator('.modal input').fill('Projects');
await A.page.keyboard.press('Enter');
await A.page.waitForTimeout(500);
await sync(A.page);
await sync(B.page);
await B.page.waitForTimeout(300);
ok((await B.page.locator('.folder-row').allInnerTexts()).some((t) => t.includes('Projects')), 'folders sync between devices');

// Exports on A
await A.page.locator('.nav-item', { hasText: 'All notes' }).click();
await A.page.locator('.note-row', { hasText: 'Shared note' }).last().click();
await A.page.waitForTimeout(300);
for (const [label, ext] of [['Word document (.docx)', 'docx'], ['Markdown (.md)', 'md'], ['Web page (.html)', 'html']]) {
  await A.page.locator('button[aria-label="More actions"]').click();
  const [dl] = await Promise.all([A.page.waitForEvent('download'), A.page.locator('.popover .menu-item', { hasText: label }).click()]);
  const path = `${SHOTS}/export.${ext}`;
  await dl.saveAs(path);
  const buf = fs.readFileSync(path);
  if (ext === 'docx') ok(buf.slice(0, 2).toString() === 'PK' && buf.length > 3000, `Word export is a real .docx (${buf.length} bytes)`);
  else ok(buf.toString().includes('Written on device A.'), `${ext} export contains the text`);
}

// Trash and restore
await A.page.locator('button[aria-label="More actions"]').click();
await A.page.locator('.popover .menu-item', { hasText: 'Move to Trash' }).click();
await A.page.locator('.nav-item', { hasText: 'Trash' }).click();
ok((await A.page.locator('.note-row').count()) === 1, 'note appears in Trash');
await A.page.locator('.note-row').first().click();
await A.page.locator('.trash-bar .btn', { hasText: 'Restore' }).click();
await A.page.locator('.nav-item', { hasText: 'All notes' }).click();
ok((await A.page.locator('.note-row').count()) === 2, 'note restored from Trash');

// Encrypted backup, then restore into a new device C
await A.page.locator('button[aria-label="Settings"]').click();
await A.page.locator('.set-tabs button', { hasText: 'Backup and export' }).click();
const [bk] = await Promise.all([A.page.waitForEvent('download'), A.page.getByRole('button', { name: 'Download encrypted backup' }).click()]);
const bkPath = SHOTS + '/backup.zip';
await bk.saveAs(bkPath);
await A.page.screenshot({ path: SHOTS + '/07-settings-backup.png' });
const zipText = fs.readFileSync(bkPath).toString('latin1');
ok(!zipText.includes('Written on device A') && !zipText.includes('Shared note'), 'backup file contains no readable note text');
await A.page.keyboard.press('Escape');

const C = await device('C');
const [chooser] = await Promise.all([C.page.waitForEvent('filechooser'), C.page.getByText('Restore from a backup file').click()]);
await chooser.setFiles(bkPath);
await C.page.locator('#rp').fill(PASS);
await C.page.getByRole('button', { name: 'Restore' }).click();
await C.page.getByText('Skip for now').click();
await C.page.locator('.topbar').waitFor();
await C.page.waitForTimeout(400);
ok((await C.page.locator('.note-row').count()) === 2, 'backup restores all notes on a new device');

// Lock and unlock on A
await A.page.locator('button[aria-label="Lock"]').click();
await A.page.locator('#lp').waitFor();
ok((await A.page.evaluate(() => document.body.innerText)).includes('Unlock your vault'), 'lock screen shown, notes hidden');
await A.page.locator('#lp').fill('nope nope nope');
await A.page.getByRole('button', { name: 'Unlock' }).click();
await A.page.locator('.toast', { hasText: 'Wrong passphrase' }).waitFor();
await A.page.locator('#lp').fill(PASS);
await A.page.getByRole('button', { name: 'Unlock' }).click();
await A.page.locator('.topbar').waitFor();
await A.page.waitForTimeout(400);
ok((await A.page.locator('.note-row').count()) === 2, 'unlock restores notes');
await A.page.screenshot({ path: SHOTS + '/08-after-unlock.png' });

// Second tab is refused
const tab2 = await A.ctx.newPage();
await tab2.goto(BASE);
await tab2.waitForTimeout(500);
ok((await tab2.locator('body').innerText()).includes('Already open in another tab'), 'second tab refused (prevents conflicting edits)');

// Passphrase change on A, B must use the new one after pulling
await A.page.locator('button[aria-label="Settings"]').click();
await A.page.locator('.set-tabs button', { hasText: 'Security' }).click();
const pw = A.page.locator('.set-form input');
await pw.nth(0).fill(PASS);
await pw.nth(1).fill('a brand new passphrase 2027');
await pw.nth(2).fill('a brand new passphrase 2027');
await A.page.getByRole('button', { name: 'Change passphrase' }).click();
await A.page.locator('.toast', { hasText: 'Passphrase changed' }).waitFor();
await A.page.keyboard.press('Escape');
await sync(A.page);
await sync(B.page);
await B.page.evaluate(() => window.__jif.lock());
await B.page.locator('#lp').waitFor();
await B.page.locator('#lp').fill('a brand new passphrase 2027');
await B.page.getByRole('button', { name: 'Unlock' }).click();
await B.page.locator('.topbar').waitFor({ timeout: 10000 });
ok(true, 'device B unlocks with the new passphrase after sync');

console.log('errors:', errors);
await browser.close();
