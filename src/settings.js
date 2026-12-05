// Settings: GitHub sync, security, backup/export/import, and device information.
import * as store from './store.js';
import { h, modal, toast, confirmBox, download, pickFile, safeFileName } from './ui.js';
import { icon } from './icons.js';
import { githubForm } from './setup.js';
import { passphraseBits } from './crypto.js';
import { makeZip, readZip, toHtmlDocument, toMarkdown, importFile } from './export.js';
import { htmlToJson } from './editor.js';
import { storageEstimate } from './db.js';
import { renderSVG } from 'uqr';

export function openSettings(tab = 'sync') {
  const tabs = [
    ['sync', 'github', 'GitHub sync'],
    ['security', 'shield', 'Security'],
    ['backup', 'archive', 'Backup and export'],
    ['about', 'info', 'Storage and about'],
  ];
  const side = h('div', { class: 'set-tabs', role: 'tablist' });
  const panel = h('div', { class: 'set-panel' });
  const show = (id) => {
    side.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
    panel.replaceChildren(...{ sync: syncTab, security: securityTab, backup: backupTab, about: aboutTab }[id]());
  };
  for (const [id, ic, label] of tabs) {
    const b = h('button', { type: 'button', role: 'tab', dataset: { id }, html: icon(ic) }, h('span', {}, label));
    b.addEventListener('click', () => show(id));
    side.append(b);
  }
  const m = modal({ title: 'Settings', body: h('div', { class: 'settings' }, side, panel), wide: true });
  show(tab);
  return m;
}

const section = (title, ...children) => h('section', { class: 'set-section' }, h('h3', {}, title), ...children);
const p = (t, cls = 'muted') => h('p', { class: cls }, t);

function progressLine() {
  const bar = h('div', { class: 'progress', hidden: true }, h('div', { class: 'progress-bar' }), h('span', {}));
  return {
    el: bar,
    set(done, total, label = '') {
      bar.hidden = false;
      bar.firstChild.style.width = total ? (done / total) * 100 + '%' : '0';
      bar.lastChild.textContent = `${label} ${done.toLocaleString()} / ${total.toLocaleString()}`;
    },
    hide() {
      bar.hidden = true;
    },
  };
}

// ---------------------------------------------------------------- sync
function syncTab() {
  const info = store.syncInfo();
  const cfg = store.getGitHubConfig();
  const out = [];
  if (cfg) {
    const status = h('div', { class: 'status-card ' + (info.status === 'error' ? 'error' : 'ok') },
      h('div', { html: icon(info.status === 'error' ? 'alert' : 'cloudCheck') }),
      h('div', {},
        h('strong', {}, `${cfg.owner}/${cfg.repo}`, h('span', { class: 'muted' }, ` · branch ${cfg.branch}`)),
        h('div', { class: 'muted' }, info.status === 'error' ? info.message : info.lastSync ? `Last synced ${new Date(info.lastSync).toLocaleString()}` : 'Not synced yet'),
        h('div', { class: 'muted' }, info.pending ? `${info.pending} change(s) waiting to sync` : 'Everything is synced')));
    const syncBtn = h('button', { class: 'btn primary', html: icon('refresh') }, h('span', {}, 'Sync now'));
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      try {
        await store.syncNow();
        toast('Synced.', 'ok');
      } catch (e) {
        toast(e.message, 'error', 6000);
      }
      syncBtn.disabled = false;
    });
    const prog = progressLine();
    const dlBtn = h('button', { class: 'btn', html: icon('download') }, h('span', {}, 'Download all notes to this device'));
    dlBtn.addEventListener('click', async () => {
      dlBtn.disabled = true;
      try {
        const r = await store.downloadAll((d, t) => prog.set(d, t, 'Downloading'));
        toast(r.missing ? `${r.missing} note(s) could not be downloaded.` : 'All notes are on this device. Full-text search now covers everything.', r.missing ? 'error' : 'ok', 5000);
      } catch (e) {
        toast(e.message, 'error');
      }
      dlBtn.disabled = false;
    });
    const disc = h('button', { class: 'btn danger-ghost' }, 'Disconnect GitHub');
    disc.addEventListener('click', async () => {
      if (await confirmBox('Disconnect GitHub', 'Stop syncing on this device? Notes stay on this device and in GitHub. You can connect again later.', 'Disconnect', true)) {
        await store.disconnectGitHub();
        toast('GitHub disconnected on this device.');
      }
    });
    out.push(section('Connection', status, h('div', { class: 'btn-row' }, syncBtn, dlBtn, disc), prog.el,
      p('Sync runs automatically a few seconds after you stop typing, when you come back to the tab, and every 3 minutes. Notes open on other devices update automatically.')));
    out.push(section('Change repository or token', githubForm({ submitLabel: 'Save and sync' })));
  } else {
    out.push(section('Connect your private GitHub repository',
      p('Your notes are encrypted on this device first. GitHub only ever receives scrambled data that it cannot read. This gives you an off-device backup with full history, and lets you open your notes on other devices.'),
      githubForm({ submitLabel: 'Connect and sync' })));
  }
  return out;
}

// ---------------------------------------------------------------- security
function securityTab() {
  const out = [];
  const stay = h('input', { type: 'checkbox', checked: store.isRemembered() });
  stay.addEventListener('change', async () => {
    if (stay.checked) await store.rememberDevice();
    else await store.forgetDevice();
    window.dispatchEvent(new Event('jif-autolock'));
    toast(stay.checked ? 'This device will keep you logged in.' : 'This device will ask for your passphrase next time.', 'ok');
  });
  out.push(section('This device',
    p('When you stay logged in, this browser opens your notes without asking for the passphrase. Anyone who can use this device can then read your notes, so untick this on a shared computer.'),
    h('label', { class: 'check' }, stay, h('span', {}, 'Stay logged in on this device')),
    h('button', { class: 'btn', html: icon('logout'), onclick: async () => { if (await confirmBox('Log out?', 'Your notes stay saved. You will need your passphrase to open them on this device again.', 'Log out')) store.logOut(); } }, h('span', {}, 'Log out of this device'))));

  out.push(section('Log in on another device', p('Open your notes on a new phone or computer without typing the GitHub access key. Show the code here, scan it with the other device, then enter your passphrase there.'), signInBox()));

  out.push(section('How your notes are protected',
    h('ul', { class: 'shield-list' },
      li('lock', 'Every note, folder name, tag and title is encrypted with AES-256-GCM in your browser before it is stored on this device or sent to GitHub.'),
      li('key', 'Your key is made from your passphrase with Argon2id (64 MiB of memory per guess), which makes guessing the passphrase slow and expensive.'),
      li('shield', 'AES-256 is a symmetric cipher with a 256-bit key, which is the type of encryption generally treated as resistant to quantum computers.'),
      li('globe', 'The site loads no outside scripts, fonts or trackers. A strict security policy blocks any code that is not part of this site.'),
      li('check', 'Pasted web content is cleaned: scripts, frames, forms, hidden tracking codes and unsafe links are removed.'),
      li('eye', 'AI crawlers and search engines are asked not to index or collect the site, and the stored notes are unreadable to them anyway.'),
      li('phone', 'On a device where you stay logged in, the key is kept in the browser in a form this site can use but no code can copy out. Visitors on any other device only see the log-in screen.'))));

  const old = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Change passphrase');
  const form = h('form', { class: 'set-form' },
    h('label', { class: 'field' }, h('span', {}, 'Current passphrase'), old),
    h('label', { class: 'field' }, h('span', {}, 'New passphrase (12+ characters)'), n1),
    h('label', { class: 'field' }, h('span', {}, 'New passphrase again'), n2), go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (n1.value.length < 12 || passphraseBits(n1.value) < 45) return toast('Please choose a longer new passphrase (12+ characters).', 'error');
    if (n1.value !== n2.value) return toast('The new passphrases do not match.', 'error');
    go.disabled = true;
    go.textContent = 'Changing…';
    try {
      await store.changePassphrase(old.value, n1.value);
      toast('Passphrase changed. Other devices will ask for the new one next time they unlock.', 'ok', 6000);
      form.reset();
    } catch (err) {
      toast(err.message === 'WRONG_PASSPHRASE' ? 'The current passphrase is wrong.' : err.message, 'error');
    }
    go.disabled = false;
    go.textContent = 'Change passphrase';
  });
  out.push(section('Change passphrase', p('Your notes are not re-encrypted: only the key that unlocks them is re-locked with the new passphrase.'), form));

  const sel = h('select', { class: 'input' }, ...[[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [240, '4 hours'], [0, 'Never']].map(([v, l]) => h('option', { value: v }, l)));
  sel.value = localStorage.getItem('jif:autolock') || '15';
  sel.addEventListener('change', () => {
    localStorage.setItem('jif:autolock', sel.value);
    window.dispatchEvent(new Event('jif-autolock'));
    toast('Saved.', 'ok');
  });
  out.push(section('Automatic lock', p('Only used when "Stay logged in" is off: the notes lock after this much time without activity, and the passphrase is needed again.'), h('label', { class: 'field inline' }, h('span', {}, 'Lock after'), sel)));
  return out;
}
const li = (ic, text) => h('li', { html: icon(ic) }, h('span', {}, text));

// A QR code and link that let another device log in with the passphrase only.
function signInBox() {
  const box = h('div', { class: 'signin-box' });
  const showBtn = h('button', { class: 'btn primary', type: 'button', html: icon('phone') }, h('span', {}, 'Show sign-in code'));
  showBtn.addEventListener('click', async () => {
    let url;
    try {
      url = await store.makeSignInLink();
    } catch (e) {
      return toast(e.message, 'error', 6000);
    }
    const qr = h('div', { class: 'qr', role: 'img', 'aria-label': 'Sign-in QR code', html: renderSVG(url, { ecc: 'L', border: 2 }) });
    const copy = h('button', { class: 'btn', type: 'button', html: icon('copy') }, h('span', {}, 'Copy link'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast('Link copied. Open it on your other device.', 'ok');
      } catch {
        toast('Copying is blocked in this browser. Scan the code instead.', 'error');
      }
    });
    const hide = h('button', { class: 'btn ghost', type: 'button' }, 'Hide');
    hide.addEventListener('click', () => box.replaceChildren(showBtn));
    box.replaceChildren(qr, h('div', { class: 'qr-side' },
      p('Scan this with the camera of your other device, or copy the link and open it there. Then enter your passphrase.'),
      h('div', { class: 'tr-line alert', html: icon('alert') }, h('span', {}, 'Keep this code private, like a house key. Do not post it anywhere. It only works together with your passphrase.')),
      h('div', { class: 'row-btns' }, copy, hide)));
  });
  box.append(showBtn);
  return box;
}

// ---------------------------------------------------------------- backup, export, import
function backupTab() {
  const out = [];
  const prog = progressLine();
  const today = new Date().toISOString().slice(0, 10);

  const bk = h('button', { class: 'btn primary', html: icon('archive') }, h('span', {}, 'Download encrypted backup'));
  bk.addEventListener('click', async () => {
    bk.disabled = true;
    try {
      const files = await store.backupFiles((d, t) => prog.set(d, t, 'Collecting'));
      download(`jeewan-vault-backup-${today}.zip`, makeZip(files), 'application/zip');
      toast('Backup downloaded. It can only be opened with your passphrase.', 'ok', 5000);
    } catch (e) {
      toast(e.message, 'error');
    }
    prog.hide();
    bk.disabled = false;
  });
  const rs = h('button', { class: 'btn', html: icon('upload') }, h('span', {}, 'Restore from a backup…'));
  rs.addEventListener('click', async () => {
    const [file] = await pickFile('.zip,application/zip');
    if (!file) return;
    try {
      const files = await readZip(file);
      const n = await store.restoreBackupIntoVault(files);
      toast(`${n.toLocaleString()} note(s) restored or updated from the backup.`, 'ok', 5000);
    } catch (e) {
      toast(e.message || 'This file is not a valid backup.', 'error', 6000);
    }
  });
  out.push(section('Encrypted backup', p('A single .zip file with every note, still encrypted. Keep it somewhere safe, such as a USB drive. Restoring merges it with your current notes, and newer versions win.'), h('div', { class: 'btn-row' }, bk, rs), prog.el));

  const exp = (kind) => async (ev) => {
    const b = ev.currentTarget;
    b.disabled = true;
    try {
      await store.downloadAll((d, t) => prog.set(d, t, 'Collecting'));
      const files = {};
      const used = new Set();
      const notes = store.liveNotes();
      let i = 0;
      for (const e of notes) {
        const c = await store.getContent(e.id);
        if (c.missing) continue;
        const title = e.title || (e.snippet || '').slice(0, 60) || 'Untitled note';
        const dir = e.folder ? store.folderPath(e.folder).split(' / ').map(safeFileName).join('/') + '/' : 'Unfiled/';
        let base = dir + safeFileName(title);
        let name = base;
        let k = 2;
        while (used.has(name.toLowerCase())) name = `${base} (${k++})`;
        used.add(name.toLowerCase());
        const meta = { folder: e.folder ? store.folderPath(e.folder) : '', tags: e.tags, source: e.source, created: e.created, updated: Math.max(e.mtime, e.crev) };
        if (kind === 'html') files[name + '.html'] = toHtmlDocument({ title, html: c.html, meta });
        else files[name + '.md'] = toMarkdown({ title, json: htmlToJson(c.html), meta });
        if (++i % 25 === 0) {
          prog.set(i, notes.length, 'Exporting');
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      download(`jeewan-notes-${kind}-${today}.zip`, makeZip(files), 'application/zip');
      toast(`${Object.keys(files).length.toLocaleString()} notes exported. This file is NOT encrypted: keep it private.`, 'ok', 6000);
    } catch (e) {
      toast(e.message, 'error');
    }
    prog.hide();
    b.disabled = false;
  };
  out.push(section('Export all notes (readable copy)',
    p('Creates a normal, unencrypted .zip with one file per note, in folders that match yours. HTML keeps colours, fonts and tables. Markdown keeps structure (headings, lists, tables, links) but not colours. To export one note as Word or PDF, use the ⋯ menu on that note.'),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', html: icon('html'), onclick: exp('html') }, h('span', {}, 'Export as HTML (.zip)')),
      h('button', { class: 'btn', html: icon('markdown'), onclick: exp('md') }, h('span', {}, 'Export as Markdown (.zip)')))));

  const imp = h('button', { class: 'btn', html: icon('filePlus') }, h('span', {}, 'Import files…'));
  imp.addEventListener('click', async () => {
    const files = await pickFile('.txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html', true);
    if (!files.length) return;
    let n = 0;
    for (const f of files) {
      try {
        if (f.size > 15_000_000) throw new Error(`${f.name} is too large (over 15 MB).`);
        const r = await importFile(f);
        await store.createNote({ title: r.title, html: r.html, text: r.text, tags: ['imported'], created: f.lastModified || undefined });
        n++;
      } catch (e) {
        toast(e.message, 'error');
      }
    }
    toast(`${n} file(s) imported. They are tagged #imported.`, 'ok');
  });
  out.push(section('Import', p('Turn text (.txt), Markdown (.md) or web page (.html) files into notes. Unsafe code is removed during import.'), imp));
  return out;
}

// ---------------------------------------------------------------- about
function aboutTab() {
  const s = store.stats();
  const tiles = h('div', { class: 'tiles' },
    tile(s.notes.toLocaleString(), 'notes'),
    tile(s.words.toLocaleString(), 'words'),
    tile(s.folders.toLocaleString(), 'folders'),
    tile(s.tags.toLocaleString(), 'tags'));
  const storage = h('p', { class: 'muted' }, 'Checking storage…');
  storageEstimate().then((est) => {
    if (!est) return (storage.textContent = 'Storage information is not available in this browser.');
    const mb = (x) => (x / 1048576).toFixed(1) + ' MB';
    storage.textContent = `This browser is using ${mb(est.usage || 0)} of about ${mb(est.quota || 0)} available to this site.`;
  });
  const searchInfo = p(`${s.searchable.toLocaleString()} of ${s.notes.toLocaleString()} notes are stored on this device, so full-text search covers them. Titles, tags and previews of all notes are always searched.`);
  const erase = h('button', { class: 'btn danger' }, 'Erase this device');
  erase.addEventListener('click', async () => {
    const pending = store.syncInfo().pending;
    const msg = (pending ? `WARNING: ${pending} change(s) are not synced yet and will be lost. ` : '') + 'This deletes the vault from this browser only. Notes in GitHub and in your backups are not touched.';
    if (await confirmBox('Erase this device?', msg, 'Erase', true)) store.eraseDevice();
  });
  return [
    section('Your library', tiles, searchInfo, storage),
    section('About',
      p('Jeewan Information Factory 1.0. A private notes workspace that runs fully in your browser. The website is served by GitHub Pages, and your encrypted notes are stored in your own private GitHub repository.'),
      p('Open-source building blocks: TipTap and ProseMirror (editor), DOMPurify (cleaning pasted content), hash-wasm (Argon2id), docx (Word export), fflate (zip), marked (Markdown import).')),
    section('Danger zone', erase),
  ];
}
const tile = (n, l) => h('div', { class: 'tile' }, h('strong', {}, n), h('span', {}, l));
