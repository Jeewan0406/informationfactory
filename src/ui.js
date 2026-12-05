// Small UI helpers: element builder, dialogs, menus and toasts.
import { icon } from './icons.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // only ever used with our own trusted markup (icons)
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---------- toasts ----------
let toastWrap;
export function toast(msg, kind = 'info', ms = 3200) {
  if (!toastWrap) {
    toastWrap = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastWrap);
  }
  const t = h('div', { class: `toast toast-${kind}`, html: icon(kind === 'error' ? 'alert' : kind === 'ok' ? 'check' : 'info') });
  t.append(h('span', {}, msg));
  toastWrap.append(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ---------- modal dialogs ----------
export function modal({ title, body, actions = [], wide = false, onClose, dismissable = true }) {
  const prevFocus = document.activeElement;
  const back = h('div', { class: 'modal-back' });
  const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const head = h('div', { class: 'modal-head' }, h('h2', {}, title));
  if (dismissable) head.append(h('button', { class: 'icon-btn', 'aria-label': 'Close', html: icon('x'), onclick: () => close(null) }));
  const content = h('div', { class: 'modal-body' });
  if (typeof body === 'string') content.textContent = body;
  else if (body) content.append(body);
  const foot = h('div', { class: 'modal-foot' });
  let resolveFn;
  const result = new Promise((r) => (resolveFn = r));
  function close(val) {
    back.remove();
    document.removeEventListener('keydown', onKey, true);
    if (onClose) onClose(val);
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    resolveFn(val);
  }
  for (const a of actions) {
    const b = h('button', { class: 'btn ' + (a.kind || ''), type: 'button' }, a.label);
    b.addEventListener('click', async () => {
      if (a.onClick) {
        const r = await a.onClick(b);
        if (r === false) return;
        close(r === undefined ? a.value : r);
      } else close(a.value);
    });
    foot.append(b);
  }
  box.append(head, content);
  if (actions.length) box.append(foot);
  back.append(box);
  if (dismissable) back.addEventListener('mousedown', (e) => e.target === back && close(null));
  function onKey(e) {
    if (e.key === 'Escape' && dismissable) {
      e.stopPropagation();
      close(null);
    }
  }
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  setTimeout(() => {
    const f = box.querySelector('[autofocus], input, select, textarea, .btn.primary');
    if (f) f.focus();
  }, 30);
  return { result, close, box };
}

export function confirmBox(title, message, okLabel = 'OK', danger = false) {
  return modal({
    title,
    body: message,
    actions: [
      { label: 'Cancel', value: false },
      { label: okLabel, value: true, kind: danger ? 'danger' : 'primary' },
    ],
  }).result.then((v) => !!v);
}

export function promptBox(title, label, value = '', { placeholder = '', okLabel = 'Save', type = 'text' } = {}) {
  const input = h('input', { class: 'input', type, value, placeholder, autofocus: true });
  const body = h('label', { class: 'field' }, h('span', {}, label), input);
  const m = modal({
    title,
    body,
    actions: [
      { label: 'Cancel', value: null },
      { label: okLabel, kind: 'primary', onClick: () => input.value },
    ],
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      m.close(input.value);
    }
  });
  return m.result;
}

// ---------- popover menus ----------
let openPop = null;
export function closePopover() {
  if (openPop) {
    openPop.el.remove();
    document.removeEventListener('mousedown', openPop.onDoc, true);
    document.removeEventListener('keydown', openPop.onKey, true);
    openPop = null;
  }
}
export function popover(anchor, content, { align = 'left' } = {}) {
  closePopover();
  const el = h('div', { class: 'popover', role: 'menu' });
  el.append(content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const pw = el.offsetWidth;
  const ph = el.offsetHeight;
  let left = align === 'right' ? r.right - pw : r.left;
  left = Math.max(8, Math.min(left, innerWidth - pw - 8));
  let top = r.bottom + 6;
  if (top + ph > innerHeight - 8) top = Math.max(8, r.top - ph - 6);
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  const onDoc = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) closePopover();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      closePopover();
      anchor.focus();
    }
  };
  document.addEventListener('mousedown', onDoc, true);
  document.addEventListener('keydown', onKey, true);
  openPop = { el, onDoc, onKey };
  return el;
}

// items: [{label, icon, onClick, danger, disabled}] or 'sep'
export function menu(anchor, items, opts) {
  const list = h('div', { class: 'menu' });
  for (const it of items) {
    if (it === 'sep') {
      list.append(h('div', { class: 'menu-sep' }));
      continue;
    }
    if (it.heading) {
      list.append(h('div', { class: 'menu-heading' }, it.heading));
      continue;
    }
    const b = h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), type: 'button', role: 'menuitem', disabled: it.disabled });
    if (it.icon) b.innerHTML = icon(it.icon);
    b.append(h('span', {}, it.label));
    if (it.hint) b.append(h('kbd', {}, it.hint));
    b.addEventListener('click', () => {
      closePopover();
      it.onClick && it.onClick();
    });
    list.append(b);
  }
  return popover(anchor, list, opts);
}

export function download(filename, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    inp.addEventListener('change', () => {
      resolve([...inp.files]);
      inp.remove();
    });
    document.body.append(inp);
    inp.click();
  });
}

export function safeFileName(s) {
  return (String(s || 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)) || 'Untitled';
}

export function fmtDate(ts, withTime = false) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay && !withTime) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
  d.cancel = () => clearTimeout(t);
  return d;
}
