import './styles.css';
import * as store from './store.js';
import { showStart, showLogin, showOtherTab } from './setup.js';
import { startApp } from './app.js';
import { toast } from './ui.js';

// Refuse to run inside another site's frame (protects against click-jacking).
if (window.top !== window.self) {
  document.body.textContent = 'For your security, Jeewan Information Factory cannot be shown inside another website.';
  throw new Error('framed');
}

function checkBrowser() {
  const missing = [];
  if (!window.crypto || !crypto.subtle) missing.push('Web Crypto');
  if (!window.indexedDB) missing.push('IndexedDB');
  if (typeof CompressionStream === 'undefined') missing.push('CompressionStream');
  if (typeof WebAssembly === 'undefined') missing.push('WebAssembly');
  if (!window.isSecureContext) missing.push('a secure (https) connection');
  return missing;
}

function ready() {
  startApp();
  startAutoLock();
}

// Locks after a period without keyboard, mouse or touch activity.
function startAutoLock() {
  let timer;
  const arm = () => {
    clearTimeout(timer);
    if (store.isRemembered()) return; // a remembered device stays logged in until you log out
    const mins = Number(localStorage.getItem('jif:autolock') ?? '15');
    if (mins > 0) timer = setTimeout(() => store.lock(), mins * 60 * 1000);
  };
  for (const ev of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart']) window.addEventListener(ev, throttle(arm, 5000), { passive: true });
  window.addEventListener('jif-autolock', arm);
  arm();
}
function throttle(fn, ms) {
  let last = 0;
  return () => {
    const t = Date.now();
    if (t - last > ms) {
      last = t;
      fn();
    }
  };
}

// Test hook: only on this computer during automated tests, never on the public site.
if ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && localStorage.getItem('jif:testApiBase')) window.__jif = store;

async function boot() {
  const missing = checkBrowser();
  if (missing.length) {
    document.getElementById('app').innerHTML = '';
    const p = document.createElement('p');
    p.className = 'fatal';
    p.textContent = 'This browser is missing features the vault needs: ' + missing.join(', ') + '. Please use a current version of Chrome, Edge, Firefox or Safari.';
    document.getElementById('app').append(p);
    return;
  }
  const link = takeSignInLink();
  if (await store.hasLocalVault()) {
    if (await store.unlockRemembered()) return ready();
    if (link) toast('This device already has notes. Log in with your passphrase.', 'info', 6000);
    return showLogin(ready);
  }
  showStart(ready, link);
}

// A sign-in link pasted into a tab that already shows the site only changes the address's #part: reload to read it.
window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#login=')) location.reload();
});

// Reads a sign-in link (#login=...) and removes it from the address bar and history straight away.
function takeSignInLink() {
  const m = location.hash.match(/^#login=([A-Za-z0-9_.-]{20,4000})$/);
  if (!location.hash) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (!m) return null;
  const link = store.readSignInLink(m[1]);
  if (!link) toast('This sign-in link is damaged. Please make a new one.', 'error', 6000);
  return link;
}

window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  if (e.reason && e.reason.message && !/framed/.test(e.reason.message)) toast(e.reason.message, 'error');
});

// Only one tab may use the vault at a time, so two tabs cannot overwrite each other.
if (navigator.locks && navigator.locks.request) {
  navigator.locks.request('jeewan-information-factory', { ifAvailable: true }, async (lock) => {
    if (!lock) {
      showOtherTab();
      return;
    }
    await boot();
    await new Promise(() => {}); // hold the lock while the tab is open
  });
} else boot();
