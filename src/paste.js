// Cleaning content that comes from outside (web pages, files, other apps).
// Pasted HTML keeps its visible formatting, but scripts, frames, forms, event
// handlers, tracking parameters and unsafe links are removed before it reaches the editor.

import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'div', 'span', 'section', 'article', 'header', 'footer', 'main', 'aside', 'figure', 'figcaption',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'mark', 'sub', 'sup', 'small', 'big', 'font',
  'code', 'pre', 'kbd', 'samp', 'blockquote', 'q', 'cite', 'abbr',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'label', 'input',
];
const ALLOWED_ATTR = [
  'href', 'src', 'alt', 'title', 'style', 'colspan', 'rowspan', 'colwidth', 'width', 'height',
  'data-type', 'data-checked', 'type', 'checked', 'start', 'align', 'color', 'face', 'size', 'data-text-align',
];
const SAFE_STYLE = new Set([
  'color', 'background-color', 'background', 'font-size', 'font-family', 'font-weight', 'font-style',
  'text-decoration', 'text-decoration-line', 'text-align', 'line-height', 'vertical-align', 'width',
]);
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_eid|mc_cid|igshid|_hsenc|_hsmi|yclid|si|ref_src|spm|scid)$/i;

export function cleanUrl(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^(mailto|tel):/i.test(s)) return s;
  let u;
  try {
    u = new URL(s);
  } catch {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.toString();
}

function safeImageSrc(src) {
  if (!src) return '';
  if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(src)) return src;
  const c = cleanUrl(src);
  return c.startsWith('http') ? c : '';
}

let hooked = false;
function installHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    const name = data.attrName;
    if (name === 'style') {
      const kept = [];
      for (const decl of String(data.attrValue).split(';')) {
        const i = decl.indexOf(':');
        if (i < 0) continue;
        const prop = decl.slice(0, i).trim().toLowerCase();
        const val = decl.slice(i + 1).trim();
        if (!SAFE_STYLE.has(prop)) continue;
        if (/url\s*\(|expression\s*\(|javascript:|@import|var\s*\(/i.test(val)) continue;
        if (prop === 'background' && !/^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|[a-z]+)$/i.test(val)) continue;
        kept.push(`${prop === 'background' ? 'background-color' : prop}: ${val}`);
      }
      data.attrValue = kept.join('; ');
      if (!kept.length) data.keepAttr = false;
    }
    if (name === 'href') {
      const c = cleanUrl(data.attrValue);
      if (c) data.attrValue = c;
      else data.keepAttr = false;
    }
    if (name === 'src') {
      const c = safeImageSrc(data.attrValue);
      if (c) data.attrValue = c;
      else data.keepAttr = false;
    }
    if (name === 'type' && node.nodeName !== 'INPUT') data.keepAttr = false;
  });
  DOMPurify.addHook('afterSanitizeElements', (node) => {
    if (node.nodeName === 'INPUT' && node.getAttribute && node.getAttribute('type') !== 'checkbox') node.remove();
    if (node.nodeName === 'IMG' && !node.getAttribute('src')) node.remove();
  });
}

export function sanitizeHtml(html) {
  installHooks();
  return DOMPurify.sanitize(String(html || ''), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'button', 'select', 'textarea', 'svg', 'math', 'link', 'meta', 'base'],
    KEEP_CONTENT: true,
  });
}

// Some browsers include the page address in copied HTML. Returns it when present.
export function detectSource(html) {
  if (!html) return '';
  const m = /SourceURL:\s*(\S+)/i.exec(html) || /<base[^>]+href=["']([^"']+)["']/i.exec(html) || /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i.exec(html);
  return m ? cleanUrl(m[1]) : '';
}

// Turns HTML into plain text (for previews, word counts and search).
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(sanitizeHtml(html), 'text/html');
  const blocks = doc.body.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,blockquote,pre,br');
  blocks.forEach((b) => b.append(doc.createTextNode('\n')));
  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

// Shrinks a pasted or dropped image and returns it as a data URL kept inside the note.
export function imageFileToDataUrl(file, maxDim = 1600) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.type)) {
      reject(new Error('Only PNG, JPEG, GIF, WebP, AVIF or BMP images can be added.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      if (file.type === 'image/gif' && scale === 1 && file.size < 1_500_000) {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
        return;
      }
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const type = file.type === 'image/png' && file.size < 400_000 ? 'image/png' : 'image/webp';
      resolve(c.toDataURL(type, 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This image could not be read.'));
    };
    img.src = url;
  });
}
