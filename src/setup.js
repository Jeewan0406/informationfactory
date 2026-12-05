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

// On <name>.github.io the notes must live in that same person's GitHub account,
// so a visitor cannot use this website with their own account.
export function siteOwner() {
  const m = location.hostname.match(/^([a-z0-9-]{1,39})\.github\.io$/i);
  return m ? m[1].toLowerCase() : '';
}

function rememberBox() {
  const input = h('input', { type: 'checkbox', id: 'remember', checked: true });
  return {
    input,
    el: h('label', { class: 'check' }, input, h('span', {}, 'Stay logged in on this device. Untick this on a shared or public computer.')),
  };
}

async function finish(remember, onReady) {
  if (remember.input.checked) await store.rememberDevice();
  onReady();
}

function friendly(err, cfg) {
  if (err.message === 'WRONG_PASSPHRASE') return 'Wrong passphrase.';
  if (err.status === 404) return `GitHub could not find ${cfg.owner}/${cfg.repo}, or this access key cannot see it.`;
  if (err.status === 403) return 'This access key is not allowed to use that repository.';
  return err.message;
}

// GitHub's own forms, opened already filled in. GitHub supports these address settings for
// new repositories (name, visibility, owner) and for new fine-grained access keys (name, description,
// expiry in days, permissions). The repository itself still has to be picked on GitHub's page.
const repoFormUrl = (repo) => 'https://github.com/new?' + new URLSearchParams({ name: repo || 'jif-vault', visibility: 'private', owner: '@me' });
const KEY_FORM_URL = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
  name: 'Jeewan Information Factory',
  description: 'Saves encrypted notes for Jeewan Information Factory',
  expires_in: '366',
  contents: 'write',
});

function githubSteps(getRepo, title) {
  const out = (cls, ic, label, href) => h('a', { class: 'btn wide gh-step ' + cls, href, target: '_blank', rel: 'noopener noreferrer', html: icon(ic) }, h('span', {}, label));
  const repoLink = out('gh-repo', 'github', '1. Create my notes repository ↗', repoFormUrl(getRepo()));
  const keyLink = out('gh-key', 'key', '2. Get my access key ↗', KEY_FORM_URL);
  const name = () => h('code', { class: 'repo-name' }, getRepo() || 'jif-vault');
  const box = h('div', { class: 'gh-steps' },
    h('p', { class: 'gh-steps-title' }, title),
    repoLink,
    keyLink,
    h('p', { class: 'muted small' }, 'On the key page, under ', h('strong', {}, 'Repository access'), ' choose ', h('strong', {}, 'Only select repositories'), ' and pick ', name(), '. Then press ', h('strong', {}, 'Generate token'), ', copy the key and paste it into ', h('strong', {}, 'GitHub access key'), '. The key works for 366 days.'),
    h('details', { class: 'help' },
      h('summary', {}, 'The buttons did not work? Do it by hand'),
      h('ol', {},
        h('li', {}, 'On github.com, click ', h('strong', {}, '+'), ' (top right), then ', h('strong', {}, 'New repository'), '. Name it ', name(), ', choose ', h('strong', {}, 'Private'), ' and click ', h('strong', {}, 'Create repository'), '.'),
        h('li', {}, 'Click your profile picture, then ', h('strong', {}, 'Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token'), '.'),
        h('li', {}, 'Under ', h('strong', {}, 'Repository access'), ' choose ', h('strong', {}, 'Only select repositories'), ' and pick ', name(), '. Under ', h('strong', {}, 'Permissions'), ' set ', h('strong', {}, 'Contents'), ' to ', h('strong', {}, 'Read and write'), '. Click ', h('strong', {}, 'Generate token'), '.'))));
  box.update = () => {
    repoLink.href = repoFormUrl(getRepo());
    box.querySelectorAll('.repo-name').forEach((c) => (c.textContent = getRepo() || 'jif-vault'));
  };
  return box;
}

// ---------------------------------------------------------------- new device: log in (or set up the first time)
export function showStart(onReady, link = null) {
  if (link) return showLinkLogin(onReady, link);
  const fixedOwner = siteOwner();
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const ownerIn = h('input', { class: 'input', name: 'owner', value: fixedOwner, placeholder: 'your-username', spellcheck: 'false', autocomplete: 'off' });
  const repoIn = h('input', { class: 'input', name: 'repo', value: 'jif-vault', spellcheck: 'false', autocomplete: 'off' });
  const tokenIn = h('input', { class: 'input', name: 'token', type: 'password', placeholder: 'github_pat_…', spellcheck: 'false', autocomplete: 'off' });
  const pass = passField('Passphrase', 'sp', 'current-password');
  const pass2 = passField('Type the same passphrase again', 'sp2');
  const meter = h('div', { class: 'meter' }, h('div', { class: 'meter-bar' }));
  const meterText = h('small', { class: 'muted' }, '');
  const remember = rememberBox();
  const go = h('button', { class: 'btn primary wide', type: 'submit', html: icon('lock') }, h('span', {}, 'Log in'));
  const createBox = h('div', { class: 'create-box', hidden: true },
    h('div', { class: 'tr-line info', html: icon('info') }, h('span', {}, 'This repository has no notes yet, so a new library will be made. If you forget the passphrase, nobody can recover your notes, so write it down somewhere safe.')),
    meter, meterText, pass2.el);
  const where = h('p', { class: 'muted small' });
  const showWhere = () => (where.textContent = `Notes are stored in ${ownerIn.value.trim() || '…'}/${repoIn.value.trim() || '…'} on GitHub.`);
  showWhere();

  let creating = false;
  const reset = () => {
    showWhere();
    if (!creating) return;
    creating = false;
    createBox.hidden = true;
    go.lastChild.textContent = 'Log in';
  };
  for (const el of [ownerIn, repoIn, tokenIn]) el.addEventListener('input', reset);
  pass.input.addEventListener('input', () => {
    const bits = passphraseBits(pass.input.value);
    meter.firstChild.style.width = Math.min(100, (bits / 90) * 100) + '%';
    meter.dataset.level = bits < 45 ? 'weak' : bits < 70 ? 'ok' : 'strong';
    meterText.textContent = bits < 45 ? 'Weak: use at least 12 characters, for example a short sentence.' : bits < 70 ? 'Fair: a few more words would make it stronger.' : 'Strong passphrase.';
  });

  const more = h('details', { class: 'help' },
    h('summary', {}, 'More options'),
    fixedOwner ? null : field('GitHub username', ownerIn),
    field('Notes repository name', repoIn),
    h('button', { type: 'button', class: 'btn wide', html: icon('archive'), onclick: () => showRestore(onReady) }, h('span', {}, 'Restore from a backup file')),
    h('p', { class: 'muted small' }, 'Adding a new phone? On a device you already use, open Settings → Security → Show sign-in code and scan it. Then you only need your passphrase.'));

  // novalidate: the hidden "again" field must not block the first step; every field is checked below.
  const steps = githubSteps(() => repoIn.value.trim(), 'No access key yet? Do these two steps on GitHub. Each opens in a new tab.');
  repoIn.addEventListener('input', () => steps.update());
  const form = h('form', { class: 'auth-form', novalidate: true },
    h('h2', {}, 'Log in'),
    h('p', { class: 'muted' }, 'This is a private library. Only its owner can open it.'),
    steps,
    field('GitHub access key', tokenIn),
    pass.el,
    createBox,
    remember.el,
    where,
    go,
    more);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cfg = { owner: ownerIn.value.trim(), repo: repoIn.value.trim(), branch: 'main', token: tokenIn.value.trim() };
    const pw = pass.input.value;
    if (!/^[A-Za-z0-9-]{1,39}$/.test(cfg.owner)) return toast('Please enter your GitHub username under "More options".', 'error');
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(cfg.repo)) return toast('Please enter a valid repository name under "More options".', 'error');
    if (cfg.token.length < 20) return toast('Please paste the full GitHub access key.', 'error');
    if (!pw) return toast('Please enter your passphrase.', 'error');
    if (creating) {
      if (pw.length < 12 || passphraseBits(pw) < 45) return toast('This passphrase is too easy to guess. Please use at least 12 characters.', 'error');
      if (pw !== pass2.input.value) return toast('The two passphrases do not match.', 'error');
    }
    const done = busy(go, creating ? 'Creating your library…' : 'Logging in…');
    try {
      if (!creating) {
        const r = await store.testGitHub(cfg);
        if (!r.canPush) throw new Error('This access key cannot save to the repository. Give it "Contents: Read and write".');
        if (!r.private) toast(`${r.fullName} is public. Your notes stay encrypted, but a private repository is strongly recommended.`, 'error', 7000);
        cfg.branch = r.defaultBranch || 'main';
        if (r.hasVault) {
          await store.joinFromGitHub(cfg, pw);
          return finish(remember, onReady);
        }
        creating = true;
        createBox.hidden = false;
        done();
        go.lastChild.textContent = 'Create my library';
        pass.input.dispatchEvent(new Event('input'));
        pass2.input.focus();
        return;
      }
      await store.createNewVault(pw);
      await store.saveGitHubConfig(cfg);
      await store.syncNow();
      await finish(remember, onReady);
    } catch (err) {
      done();
      toast(friendly(err, cfg), 'error', 6000);
    }
  });
  screen(form);
  tokenIn.focus();
}

// ---------------------------------------------------------------- new device opened with a sign-in link
function showLinkLogin(onReady, link) {
  const pass = passField('Passphrase', 'kp', 'current-password');
  const remember = rememberBox();
  const go = h('button', { class: 'btn primary wide', type: 'submit', html: icon('lock') }, h('span', {}, 'Log in'));
  const form = h('form', { class: 'auth-form' },
    h('h2', {}, 'Log in on this device'),
    h('p', { class: 'muted' }, 'You opened a sign-in link. Enter your passphrase to open your notes here.'),
    pass.el, remember.el, go,
    h('button', { type: 'button', class: 'link-btn', onclick: () => showStart(onReady) }, 'Log in another way'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pass.input.value) return;
    const done = busy(go, 'Logging in…');
    try {
      await store.joinWithLink(link, pass.input.value);
      await finish(remember, onReady);
    } catch (err) {
      done();
      pass.input.select();
      const msg = err.message === 'WRONG_PASSPHRASE'
        ? 'Wrong passphrase. If you changed your passphrase after making this link, make a new link.'
        : err.message === 'DECRYPT_FAILED' ? 'This sign-in link is damaged. Please make a new one.' : err.message;
      toast(msg, 'error', 6000);
    }
  });
  screen(form);
  pass.input.focus();
}

// ---------------------------------------------------------------- this device has notes but is not remembered
export function showLogin(onReady) {
  const pass = passField('Passphrase', 'lp', 'current-password');
  const remember = rememberBox();
  const go = h('button', { class: 'btn primary wide', type: 'submit', html: icon('lock') }, h('span', {}, 'Log in'));
  let fails = 0;
  const form = h('form', { class: 'auth-form' }, h('h2', {}, 'Welcome back'), h('p', { class: 'muted' }, 'Enter your passphrase to open your notes.'), pass.el, remember.el, go,
    h('button', {
      type: 'button',
      class: 'link-btn',
      onclick: async () => {
        if (await confirmBox('Erase this device?', 'This deletes the notes stored in this browser. Notes already saved to GitHub stay safe there, and you can log in again later. Notes not yet saved to GitHub will be lost.', 'Erase this device', true)) store.eraseDevice();
      },
    }, 'Not your device? Erase the notes from this browser'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pass.input.value) return;
    const done = busy(go, 'Logging in…');
    try {
      await store.unlock(pass.input.value);
      await finish(remember, onReady);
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

function showConnectStep(onReady) {
  const wrap = h('div', { class: 'auth-form' },
    h('h2', {}, 'Connect GitHub (recommended)'),
    h('p', { class: 'muted' }, 'Your encrypted notes will be saved to your own private GitHub repository, so they are backed up and appear on all your devices.'));
  wrap.append(githubForm({ onSaved: () => onReady(), submitLabel: 'Connect and continue' }));
  wrap.append(h('button', { type: 'button', class: 'btn ghost wide', onclick: () => onReady() }, 'Skip for now (keep notes on this device only)'));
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
  const remember = rememberBox();
  const go = h('button', { class: 'btn primary wide', type: 'submit' }, 'Restore');
  const form = h('form', { class: 'auth-form' }, h('h2', {}, 'Restore from backup'), h('p', { class: 'muted' }, file.name), pass.el, remember.el, go,
    h('button', { type: 'button', class: 'btn ghost wide', onclick: () => showStart(onReady) }, 'Back'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const done = busy(go, 'Restoring…');
    try {
      await store.restoreBackupToNewDevice(files, pass.input.value);
      if (remember.input.checked) await store.rememberDevice();
      showConnectStep(onReady);
    } catch (err) {
      done();
      toast(err.message === 'WRONG_PASSPHRASE' ? 'Wrong passphrase for this backup.' : err.message, 'error');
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
  const fixedOwner = siteOwner();
  const owner = f('GitHub username', 'owner', fixedOwner || cfg.owner, { placeholder: 'your-username', required: true, readonly: !!fixedOwner });
  const repo = f('Private repository name', 'repo', cfg.repo, { placeholder: 'jif-vault', required: true });
  const branch = f('Branch', 'branch', cfg.branch || 'main');
  const advanced = h('details', { class: 'help' }, h('summary', {}, 'Advanced'), branch.el);
  const token = f('GitHub access key', 'token', cfg.token, { type: 'password', placeholder: 'github_pat_…', required: true });
  const result = h('div', { class: 'test-result', role: 'status' });
  const go = h('button', { class: 'btn primary wide', type: 'submit' }, submitLabel);
  const test = h('button', { class: 'btn wide', type: 'button' }, 'Test connection');

  const help = githubSteps(() => repo.input.value.trim(), 'Need a notes repository or a new access key? Each button opens GitHub in a new tab.');
  repo.input.addEventListener('input', () => help.update());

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

  const form = h('form', { class: 'gh-form' }, fixedOwner ? null : owner.el, repo.el, token.el, extra, help, advanced, result, test, go);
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
