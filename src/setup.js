// First-run setup, lock screen, and the GitHub connection form.
import * as store from './store.js';
import { h, toast, pickFile, modal, confirmBox } from './ui.js';
import { icon, LOGO } from './icons.js';
import { passphraseBits } from './crypto.js';
import { readZip } from './export.js';

const brand = () =>
  h('div', { class: 'auth-brand' },
    h('div', { class: 'auth-logo', html: LOGO }),
    h('h1', {}, 'Jeewan Information Factory'),
    h('p', {}, 'Your private, encrypted information library'));

function screen(...children) {
  const root = document.getElementById('app');
  root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card' }, brand(), ...children), footerNote()));
}
const footerNote = () =>
  h('p', { class: 'auth-foot', html: icon('shield') }, h('span', {}, 'Notes are encrypted with AES-256 in your browser before they are saved anywhere.'));

function busy(button, text) {
  const old = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> ${text}`;
  return () => {
    button.disabled = false;
    button.innerHTML = old;
  };
}

function passField(label, id, autocomplete = 'new-password') {
  const input = h('input', { class: 'input', type: 'password', id, autocomplete, required: true, spellcheck: 'false' });
  const eye = h('button', { type: 'button', class: 'icon-btn eye', 'aria-label': 'Show or hide', html: icon('eye') });
  eye.addEventListener('click', () => (input.type = input.type === 'password' ? 'text' : 'password'));
  return { input, el: h('label', { class: 'field' }, h('span', {}, label), h('div', { class: 'pass-wrap' }, input, eye)) };
}

// ---------------------------------------------------------------- welcome
export function showWelcome(onReady) {
  const choice = (ic, title, text, fn, primary) => {
    const b = h('button', { type: 'button', class: 'choice' + (primary ? ' primary' : ''), html: icon(ic) }, h('div', {}, h('strong', {}, title), h('span', {}, text)));
    b.addEventListener('click', fn);
    return b;
  };
  screen(
    h('div', { class: 'choices' },
      choice('filePlus', 'Create a new vault', 'Start fresh on this device. You can connect GitHub in the next step.', () => showCreate(onReady), true),
      choice('github', 'Open my vault from GitHub', 'Use this on a new phone or computer with your existing notes.', () => showJoin(onReady)),
      choice('archive', 'Restore from a backup file', 'Open a backup you downloaded earlier.', () => showRestore(onReady)))
  );
}

// ---------------------------------------------------------------- create
function showCreate(onReady) {
  const p1 = passField('Choose a passphrase', 'p1');
  const p2 = passField('Type it again', 'p2');
  const meter = h('div', { class: 'meter' }, h('div', { class: 'meter-bar' }));
  const meterText = h('small', { class: 'muted' }, 'Use at least 12 characters. A short sentence works well.');
  const ack = h('input', { type: 'checkbox', id: 'ack' });
  const go = h('button', { class: 'btn primary wide', type: 'submit' }, 'Create my vault');
  p1.input.addEventListener('input', () => {
    const bits = passphraseBits(p1.input.value);
    const pct = Math.min(100, (bits / 90) * 100);
    meter.firstChild.style.width = pct + '%';
    meter.dataset.level = bits < 45 ? 'weak' : bits < 70 ? 'ok' : 'strong';
    meterText.textContent = bits < 45 ? 'Weak: make it longer.' : bits < 70 ? 'Fair: a few more words would make it stronger.' : 'Strong passphrase.';
  });
  const form = h('form', { class: 'auth-form' },
    h('h2', {}, 'Create your vault'),
    h('p', { class: 'muted' }, 'This passphrase locks all your notes. It never leaves this device and is never sent to GitHub.'),
    p1.el, meter, meterText, p2.el,
    h('label', { class: 'check' }, ack, h('span', {}, 'I understand that if I forget this passphrase, nobody can recover my notes.')),
    go,
    h('button', { type: 'button', class: 'btn ghost wide', onclick: () => showWelcome(onReady) }, 'Back'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = p1.input.value;
    if (a.length < 12) return toast('Please use at least 12 characters.', 'error');
    if (passphraseBits(a) < 45) return toast('This passphrase is too easy to guess. Please make it longer.', 'error');
    if (a !== p2.input.value) return toast('The two passphrases do not match.', 'error');
    if (!ack.checked) return toast('Please tick the box to confirm you understand.', 'error');
    const done = busy(go, 'Creating secure keys…');
    try {
      await store.createNewVault(a);
      showConnectStep(onReady);
    } catch (err) {
      done();
      toast(err.message, 'error');
    }
  });
  screen(form);
  p1.input.focus();
}

function showConnectStep(onReady) {
  const wrap = h('div', { class: 'auth-form' },
    h('h2', {}, 'Connect GitHub (recommended)'),
    h('p', { class: 'muted' }, 'Your encrypted notes will be saved to your own private GitHub repository, so they are backed up and appear on all your devices.'));
  wrap.append(githubForm({ onSaved: () => onReady(), submitLabel: 'Connect and continue' }));
  wrap.append(h('button', { type: 'button', class: 'btn ghost wide', onclick: () => onReady() }, 'Skip for now (keep notes on this device only)'));
  screen(wrap);
}

// ---------------------------------------------------------------- join from GitHub
function showJoin(onReady) {
  const pass = passField('Your vault passphrase', 'jp', 'current-password');
  const wrap = h('div', { class: 'auth-form' },
    h('h2', {}, 'Open my vault from GitHub'),
    h('p', { class: 'muted' }, 'Enter the same repository and passphrase you used on your other device.'));
  const form = githubForm({
    extra: pass.el,
    submitLabel: 'Open vault',
    onSubmit: async (cfg) => {
      if (!pass.input.value) throw new Error('Please enter your passphrase.');
      try {
        await store.joinFromGitHub(cfg, pass.input.value);
      } catch (e) {
        if (e.message === 'WRONG_PASSPHRASE') throw new Error('Wrong passphrase for this vault.');
        throw e;
      }
      onReady();
    },
  });
  wrap.append(form, h('button', { type: 'button', class: 'btn ghost wide', onclick: () => showWelcome(onReady) }, 'Back'));
  screen(wrap);
}

// ---------------------------------------------------------------- restore
async function showRestore(onReady) {
  const [file] = await pickFile('.zip,application/zip');
  if (!file) return;
  let files;
  try {
    files = await readZip(file);
    if (!files['vault.json']) throw new Error();
  } catch {
    toast('This file is not a Jeewan Information Factory backup.', 'error');
    return;
  }
  const pass = passField('Passphrase of this backup', 'rp', 'current-password');
  const go = h('button', { class: 'btn primary wide', type: 'submit' }, 'Restore');
  const form = h('form', { class: 'auth-form' }, h('h2', {}, 'Restore from backup'), h('p', { class: 'muted' }, file.name), pass.el, go,
    h('button', { type: 'button', class: 'btn ghost wide', onclick: () => showWelcome(onReady) }, 'Back'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const done = busy(go, 'Restoring…');
    try {
      await store.restoreBackupToNewDevice(files, pass.input.value);
      showConnectStep(onReady);
    } catch (err) {
      done();
      toast(err.message === 'WRONG_PASSPHRASE' ? 'Wrong passphrase for this backup.' : err.message, 'error');
    }
  });
  screen(form);
  pass.input.focus();
}

// ---------------------------------------------------------------- lock screen
export function showLock(onReady) {
  const pass = passField('Passphrase', 'lp', 'current-password');
  const go = h('button', { class: 'btn primary wide', type: 'submit', html: icon('lock') }, h('span', {}, 'Unlock'));
  let fails = 0;
  const form = h('form', { class: 'auth-form' }, h('h2', {}, 'Unlock your vault'), pass.el, go,
    h('button', {
      type: 'button',
      class: 'link-btn',
      onclick: async () => {
        if (await confirmBox('Erase this device?', 'This deletes the vault stored in this browser. Notes already synced to GitHub stay safe there, and you can open them again with "Open my vault from GitHub". Notes not yet synced will be lost.', 'Erase this device', true)) store.eraseDevice();
      },
    }, 'Use a different vault or erase this device'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pass.input.value) return;
    const done = busy(go, 'Unlocking…');
    try {
      await store.unlock(pass.input.value);
      onReady();
    } catch (err) {
      done();
      fails++;
      pass.input.select();
      const wait = fails >= 3 ? Math.min(30, 2 ** (fails - 2)) : 0;
      toast(err.message === 'WRONG_PASSPHRASE' ? 'Wrong passphrase.' + (wait ? ` Please wait ${wait} s.` : '') : err.message, 'error');
      if (wait) {
        go.disabled = true;
        setTimeout(() => (go.disabled = false), wait * 1000);
      }
    }
  });
  screen(form);
  pass.input.focus();
}

// ---------------------------------------------------------------- GitHub form (also used in Settings)
export function githubForm({ onSaved, onSubmit, submitLabel = 'Save and sync', extra = null, initial = null }) {
  const cfg = initial || store.getGitHubConfig() || { owner: '', repo: 'jif-vault', branch: 'main', token: '' };
  const f = (label, name, value, attrs = {}) => {
    const input = h('input', { class: 'input', name, value: value || '', spellcheck: 'false', autocomplete: 'off', ...attrs });
    return { input, el: h('label', { class: 'field' }, h('span', {}, label), input) };
  };
  const owner = f('GitHub username', 'owner', cfg.owner, { placeholder: 'your-username', required: true });
  const repo = f('Private repository name', 'repo', cfg.repo, { placeholder: 'jif-vault', required: true });
  const branch = f('Branch', 'branch', cfg.branch || 'main');
  const token = f('Fine-grained access token', 'token', cfg.token, { type: 'password', placeholder: 'github_pat_…', required: true });
  const result = h('div', { class: 'test-result', role: 'status' });
  const go = h('button', { class: 'btn primary wide', type: 'submit' }, submitLabel);
  const test = h('button', { class: 'btn wide', type: 'button' }, 'Test connection');

  const help = h('details', { class: 'help' },
    h('summary', {}, 'How do I get a repository and token?'),
    h('ol', {},
      h('li', {}, 'On github.com, create a new repository (for example ', h('code', {}, 'jif-vault'), ') and set it to ', h('strong', {}, 'Private'), '.'),
      h('li', {}, 'Open GitHub ', h('strong', {}, 'Settings → Developer settings → Personal access tokens → Fine-grained tokens'), ' and generate a new token.'),
      h('li', {}, 'Under repository access choose ', h('strong', {}, 'Only select repositories'), ' and pick your vault repository only.'),
      h('li', {}, 'Under permissions give ', h('strong', {}, 'Contents: Read and write'), '. Nothing else is needed.'),
      h('li', {}, 'Copy the token and paste it here. It is stored encrypted on this device and only sent to api.github.com.')),
    h('p', { class: 'muted' }, 'Use a different repository from the one that hosts the website. Renew the token before it expires.'));

  const read = () => ({ owner: owner.input.value.trim(), repo: repo.input.value.trim(), branch: branch.input.value.trim() || 'main', token: token.input.value.trim() });
  const valid = (c) => {
    if (!/^[A-Za-z0-9-]{1,39}$/.test(c.owner)) throw new Error('Please enter a valid GitHub username.');
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(c.repo)) throw new Error('Please enter a valid repository name.');
    if (!/^[\w./-]{1,100}$/.test(c.branch)) throw new Error('Please enter a valid branch name.');
    if (c.token.length < 20) throw new Error('Please paste the full access token.');
  };

  async function runTest() {
    const c = read();
    valid(c);
    const r = await store.testGitHub(c);
    const lines = [];
    let ok = true;
    lines.push([r.private ? 'check' : 'alert', r.private ? `Connected to ${r.fullName} (private).` : `${r.fullName} is PUBLIC. Notes stay encrypted, but a private repository is strongly recommended.`]);
    if (!r.canPush) {
      ok = false;
      lines.push(['alert', 'This token cannot write to the repository. Give it "Contents: Read and write".']);
    }
    if (r.empty) lines.push(['check', 'The repository is empty and ready.']);
    else if (r.hasVault && store.isUnlocked() && store.getHeader() && !r.sameVault && !onSubmit) {
      ok = false;
      lines.push(['alert', 'This repository already holds a different vault. Use an empty repository, or open that vault from the start screen.']);
    } else if (r.hasVault) lines.push(['check', r.sameVault || onSubmit ? 'Found your vault in this repository.' : 'Found a vault.']);
    else lines.push(['info', 'No vault yet: one will be created here.']);
    result.replaceChildren(...lines.map(([i, t]) => h('div', { class: 'tr-line ' + i, html: icon(i) }, h('span', {}, t))));
    return ok;
  }

  test.addEventListener('click', async () => {
    const done = busy(test, 'Testing…');
    try {
      await runTest();
    } catch (e) {
      result.replaceChildren(h('div', { class: 'tr-line alert', html: icon('alert') }, h('span', {}, e.message)));
    } finally {
      done();
    }
  });

  const form = h('form', { class: 'gh-form' }, owner.el, repo.el, branch.el, token.el, extra, help, result, test, go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const done = busy(go, 'Connecting…');
    try {
      const c = read();
      valid(c);
      if (onSubmit) {
        await onSubmit(c);
      } else {
        const ok = await runTest();
        if (!ok) throw new Error('Please fix the problem shown above.');
        await store.saveGitHubConfig(c);
        await store.syncNow();
        toast('Connected. Your notes are synced to GitHub.', 'ok');
        onSaved && onSaved();
      }
    } catch (err) {
      toast(err.message, 'error', 5000);
      result.prepend(h('div', { class: 'tr-line alert', html: icon('alert') }, h('span', {}, err.message)));
    } finally {
      if (go.isConnected) done();
    }
  });
  return form;
}

export function showOtherTab() {
  const root = document.getElementById('app');
  root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card' }, brand(),
    h('div', { class: 'auth-form' }, h('h2', {}, 'Already open in another tab'),
      h('p', { class: 'muted' }, 'To keep your notes safe from conflicting edits, Jeewan Information Factory runs in one tab at a time. Close the other tab, then reload this one.'),
      h('button', { class: 'btn primary wide', onclick: () => location.reload() }, 'Reload')))));
}

export { modal };
