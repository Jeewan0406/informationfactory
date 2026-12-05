// End-to-end test part 1: create vault, connect (fake) GitHub, write and format notes.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = 'http://localhost:4173/';
const SHOTS = process.env.SHOTS || process.env.TMPDIR || '/tmp';
const PASS = 'correct horse battery staple 42';
const errors = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => localStorage.setItem('jif:testApiBase', 'http://localhost:4173/mockapi'));
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(BASE);
await page.getByText('Create a new vault').click();
await page.screenshot({ path: SHOTS + '/01-create.png' });
await page.locator('#p1').fill(PASS);
await page.locator('#p2').fill(PASS);
await page.locator('#ack').check();
const t0 = Date.now();
await page.getByRole('button', { name: 'Create my vault' }).click();
await page.getByText('Connect GitHub (recommended)').waitFor();
console.log('vault created in', Date.now() - t0, 'ms');
await page.locator('input[name=owner]').fill('tester');
await page.locator('input[name=token]').fill('test-token-0123456789abcdef');
await page.getByRole('button', { name: 'Test connection' }).click();
await page.locator('.test-result .tr-line').first().waitFor();
console.log('test result:', await page.locator('.test-result').innerText());
await page.screenshot({ path: SHOTS + '/02-connect.png' });
await page.getByRole('button', { name: 'Connect and continue' }).click();
await page.locator('.topbar').waitFor({ timeout: 15000 });
await page.waitForTimeout(800);
console.log('sync pill:', await page.locator('.sync-pill').innerText());
await page.screenshot({ path: SHOTS + '/03-empty.png' });

// Folder
await page.locator('button[aria-label="New folder"]').click();
await page.locator('.modal input').fill('Research');
await page.keyboard.press('Enter');
await page.waitForTimeout(200);

// New note with formatting
await page.locator('.new-btn').click();
await page.locator('.title-input').fill('Solar panel efficiency notes');
await page.keyboard.press('Enter');
await page.keyboard.type('Key findings', { delay: 2 });
await page.locator('.style-sel').selectOption('h2');
await page.keyboard.press('End');
await page.keyboard.press('Enter');
await page.keyboard.type('Monocrystalline panels are usually the most efficient type. ', { delay: 1 });
// select a word and make it bold + red + bigger
await page.keyboard.down('Shift');
for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
await page.keyboard.up('Shift');
await page.locator('button[aria-label="Bold (Ctrl+B)"]').click();
await page.locator('button[aria-label="Text colour"]').click();
await page.locator('.swatch[title="#cc0000"]').click();
await page.locator('.tb-size').fill('18');
await page.locator('.tb-size').press('Enter');
await page.locator('.font-sel').selectOption({ label: 'Georgia' });
await page.locator('button[aria-label="Highlight colour"]').click();
await page.locator('.swatch').first().click();
await page.keyboard.press('End');
await page.keyboard.press('Enter');
await page.locator('button[aria-label="Bulleted list"]').click();
await page.keyboard.type('First point');
await page.keyboard.press('Enter');
await page.keyboard.type('Second point');
await page.keyboard.press('Enter');
await page.keyboard.press('Enter');
// table
await page.locator('button[aria-label="Table"]').click();
await page.locator('.tp-cell[data-r="2"][data-c="3"]').click();
await page.keyboard.type('Type');
await page.keyboard.press('Tab');
await page.keyboard.type('Efficiency');
// tags
await page.locator('.tag-input').fill('energy');
await page.locator('.tag-input').press('Enter');
await page.locator('.tag-input').fill('solar');
await page.locator('.tag-input').press('Enter');
// folder
await page.locator('.note-meta .chip-btn').first().click();
await page.locator('.popover .menu-item', { hasText: 'Research' }).click();
await page.waitForTimeout(1200);
const html = await page.locator('.page .doc').innerHTML();
console.log('has bold:', html.includes('<strong>'), 'color:', /color: ?(#cc0000|rgb\(204, 0, 0\))/.test(html), 'size:', html.includes('font-size: 18pt'), 'font:', html.includes('Georgia'), 'mark:', html.includes('<mark'), 'table:', html.includes('<table'), 'h2:', html.includes('<h2'));
await page.screenshot({ path: SHOTS + '/04-editor.png' });

// Smart paste: unsafe HTML with tracking link
await page.locator('.new-btn').click();
await page.locator('.title-input').fill('Pasted article');
await page.locator('.page .doc').click();
await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.setData('text/html', '<meta property="og:url" content="https://example.org/article?utm_source=x&id=7"><h1 style="color:#1d4ed8;font-family:Georgia">Web title</h1><p onclick="alert(1)">Hello <b>world</b> <a href="https://example.org/page?utm_medium=y&fbclid=abc&keep=1">link</a> <a href="javascript:alert(1)">bad</a></p><script>window.__pwned=1</script><img src="x" onerror="window.__pwned=2"><iframe src="https://evil.example"></iframe><table><tr><td style="background-color: #fde68a; position:fixed">cell</td></tr></table>');
  dt.setData('text/plain', 'Web title Hello world link bad cell');
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  document.querySelector('.page .doc').dispatchEvent(ev);
});
await page.waitForTimeout(400);
const pasted = await page.locator('.page .doc').innerHTML();
console.log('pasted html:', pasted.slice(0, 700));
console.log('pwned?', await page.evaluate(() => window.__pwned || 0), 'iframe?', pasted.includes('iframe'), 'javascript:?', pasted.includes('javascript:'), 'onclick?', pasted.includes('onclick'), 'utm?', pasted.includes('utm_'), 'fbclid?', pasted.includes('fbclid'), 'keep=1?', pasted.includes('keep=1'), 'fixed?', pasted.includes('fixed'));
console.log('paste bar visible:', await page.locator('.paste-bar').isVisible(), 'value:', await page.locator('.paste-bar input').inputValue().catch(() => '-'));
await page.screenshot({ path: SHOTS + '/05-paste.png' });
await page.locator('.paste-bar .btn.primary').click();
await page.waitForTimeout(300);
console.log('source chip:', await page.locator('.chip.source').innerText().catch(() => 'none'));

// search
await page.locator('.search-input').fill('monocrystalline');
await page.waitForTimeout(400);
console.log('search results:', await page.locator('.list-title .muted').innerText());
await page.screenshot({ path: SHOTS + '/06-search.png' });
await page.locator('.search-input').fill('');
await page.waitForTimeout(300);

// sync and inspect what GitHub received
await page.keyboard.press('Control+s');
await page.waitForTimeout(2500);
console.log('sync pill after save:', await page.locator('.sync-pill').innerText());
const state = await (await fetch('http://127.0.0.1:4600/__state')).json();
const names = Object.keys(state.files);
console.log('remote files:', names.length, names.slice(0, 8));
const all = Object.values(state.files).join('\n');
console.log('plaintext leaked?', ['Solar', 'Monocrystalline', 'energy', 'Research', 'Pasted', 'example.org'].filter((w) => all.includes(w)));
console.log('vault.json:', state.files['vault.json'].slice(0, 300));
console.log('errors:', errors);
await browser.close();
