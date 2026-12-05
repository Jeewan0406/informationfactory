// Exports: Word (.docx), Markdown, standalone HTML, print/PDF, and zip archives.
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, ExternalHyperlink,
  Table, TableRow, TableCell, WidthType, ImageRun, ShadingType, LevelFormat, BorderStyle,
} from 'docx';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { marked } from 'marked';
import { sanitizeHtml, htmlToText } from './paste.js';
import { esc } from './ui.js';

// ---------------------------------------------------------------- helpers
let colorCtx = null;
function toHex(color) {
  if (!color) return null;
  if (!colorCtx) colorCtx = document.createElement('canvas').getContext('2d');
  colorCtx.fillStyle = '#000001';
  colorCtx.fillStyle = color;
  const v = colorCtx.fillStyle;
  if (v === '#000001' && color.toLowerCase() !== '#000001') return null;
  if (v.startsWith('#')) return v.slice(1).toUpperCase();
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(v);
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
  return [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function toPt(size) {
  if (!size) return null;
  const n = parseFloat(size);
  if (!n) return null;
  if (/px$/.test(size)) return n * 0.75;
  if (/em$|rem$/.test(size)) return n * 12;
  return n;
}
function firstFont(f) {
  return f ? f.split(',')[0].replace(/["']/g, '').trim() : null;
}

// Converts any image (data URL) into PNG/JPEG bytes Word can show.
async function imageForWord(src, maxWidthPx = 600) {
  if (!src || !src.startsWith('data:image/')) return null;
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const w = img.naturalWidth || 1;
  const hgt = img.naturalHeight || 1;
  const scale = Math.min(1, maxWidthPx / w);
  let bytes, type;
  if (/^data:image\/(png|jpe?g|gif|bmp);/.test(src)) {
    const b64 = src.split(',')[1];
    const s = atob(b64);
    bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    type = /jpe?g/.test(src.slice(0, 20)) ? 'jpg' : src.slice(11, 14) === 'gif' ? 'gif' : src.slice(11, 14) === 'bmp' ? 'bmp' : 'png';
  } else {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hgt;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    bytes = new Uint8Array(await blob.arrayBuffer());
    type = 'png';
  }
  return { data: bytes, type, width: Math.round(w * scale), height: Math.round(hgt * scale) };
}

// ---------------------------------------------------------------- Word (.docx)
export async function toDocx({ title, json, meta = {} }) {
  const children = [];
  let listCounter = 0;

  const runsFrom = async (nodes = [], base = {}) => {
    const out = [];
    for (const n of nodes) {
      if (n.type === 'hardBreak') {
        out.push(new TextRun({ break: 1 }));
        continue;
      }
      if (n.type === 'image') {
        const im = await imageForWord(n.attrs?.src);
        if (im) out.push(new ImageRun({ type: im.type, data: im.data, transformation: { width: im.width, height: im.height } }));
        else out.push(new TextRun({ text: `[Picture: ${n.attrs?.src?.startsWith('http') ? n.attrs.src : 'not included'}]`, italics: true }));
        continue;
      }
      if (n.type !== 'text') continue;
      const o = { ...base, text: n.text };
      let href = null;
      for (const m of n.marks || []) {
        const a = m.attrs || {};
        if (m.type === 'bold') o.bold = true;
        else if (m.type === 'italic') o.italics = true;
        else if (m.type === 'underline') o.underline = {};
        else if (m.type === 'strike') o.strike = true;
        else if (m.type === 'subscript') o.subScript = true;
        else if (m.type === 'superscript') o.superScript = true;
        else if (m.type === 'code') {
          o.font = 'Consolas';
          o.shading = { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' };
        } else if (m.type === 'highlight') {
          const hx = toHex(a.color || '#fff59d');
          if (hx) o.shading = { type: ShadingType.CLEAR, fill: hx, color: 'auto' };
        } else if (m.type === 'textStyle') {
          const c = toHex(a.color);
          if (c) o.color = c;
          const bg = toHex(a.backgroundColor);
          if (bg) o.shading = { type: ShadingType.CLEAR, fill: bg, color: 'auto' };
          const pt = toPt(a.fontSize);
          if (pt) o.size = Math.round(pt * 2);
          const f = firstFont(a.fontFamily);
          if (f) o.font = f;
        } else if (m.type === 'link') href = a.href;
      }
      if (href) {
        out.push(new ExternalHyperlink({ link: href, children: [new TextRun({ ...o, style: 'Hyperlink', color: o.color || '1D4ED8', underline: {} })] }));
      } else out.push(new TextRun(o));
    }
    return out;
  };

  const lineSpacing = (content) => {
    for (const n of content || []) for (const m of n.marks || []) if (m.type === 'textStyle' && m.attrs?.lineHeight) return Math.round(parseFloat(m.attrs.lineHeight) * 240);
    return null;
  };
  const alignOf = (a) =>
    ({ center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED, left: AlignmentType.LEFT })[a] || undefined;

  const block = async (node, ctx = {}) => {
    const out = [];
    const a = node.attrs || {};
    switch (node.type) {
      case 'paragraph': {
        const line = lineSpacing(node.content);
        out.push(new Paragraph({
          children: [...(ctx.prefix ? [new TextRun({ text: ctx.prefix })] : []), ...(await runsFrom(node.content, ctx.runBase))],
          alignment: alignOf(a.textAlign),
          spacing: { after: 120, ...(line ? { line } : {}) },
          ...(ctx.numbering ? { numbering: ctx.numbering } : {}),
          ...(ctx.indent ? { indent: { left: ctx.indent } } : {}),
          ...(ctx.quote ? { border: { left: { style: BorderStyle.SINGLE, size: 12, color: '94A3B8', space: 8 } } } : {}),
        }));
        break;
      }
      case 'heading': {
        const lv = [null, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][a.level] || HeadingLevel.HEADING_4;
        out.push(new Paragraph({ heading: lv, alignment: alignOf(a.textAlign), children: await runsFrom(node.content) }));
        break;
      }
      case 'blockquote':
        for (const c of node.content || []) out.push(...(await block(c, { ...ctx, quote: true, indent: (ctx.indent || 0) + 360, runBase: { italics: true, color: '475569' } })));
        break;
      case 'codeBlock': {
        const text = (node.content || []).map((t) => t.text).join('');
        const lines = text.split('\n');
        out.push(new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' },
          children: lines.map((l, i) => new TextRun({ text: l, font: 'Consolas', size: 19, break: i ? 1 : 0 })),
        }));
        break;
      }
      case 'horizontalRule':
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1', space: 1 } }, children: [] }));
        break;
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        const level = ctx.level == null ? 0 : ctx.level + 1;
        const instance = node.type === 'orderedList' && level === 0 ? ++listCounter : ctx.instance;
        for (const item of node.content || []) {
          let first = true;
          for (const c of item.content || []) {
            if (['bulletList', 'orderedList', 'taskList'].includes(c.type)) {
              out.push(...(await block(c, { level, instance })));
              continue;
            }
            const sub = { ...ctx, level: undefined, numbering: undefined, prefix: undefined };
            if (first) {
              if (node.type === 'taskList') {
                sub.prefix = item.attrs?.checked ? '☑ ' : '☐ ';
                sub.indent = 360 * (level + 1);
              } else sub.numbering = { reference: node.type === 'orderedList' ? 'jif-numbers' : 'jif-bullets', level: Math.min(level, 8), ...(node.type === 'orderedList' ? { instance: instance || 1 } : {}) };
            } else sub.indent = 360 * (level + 1) + 360;
            first = false;
            out.push(...(await block(c, sub)));
          }
        }
        break;
      }
      case 'table': {
        const rows = [];
        for (const r of node.content || []) {
          const cells = [];
          for (const c of r.content || []) {
            const paras = [];
            for (const b of c.content || []) paras.push(...(await block(b, c.type === 'tableHeader' ? { runBase: { bold: true } } : {})));
            const bg = toHex(c.attrs?.backgroundColor) || (c.type === 'tableHeader' ? 'F1F5F9' : null);
            cells.push(new TableCell({
              children: paras.length ? paras : [new Paragraph('')],
              columnSpan: c.attrs?.colspan || 1,
              rowSpan: c.attrs?.rowspan || 1,
              ...(bg ? { shading: { type: ShadingType.CLEAR, fill: bg, color: 'auto' } } : {}),
            }));
          }
          rows.push(new TableRow({ children: cells }));
        }
        if (rows.length) out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }), new Paragraph(''));
        break;
      }
      case 'image': {
        out.push(new Paragraph({ children: await runsFrom([node]) }));
        break;
      }
      default:
        if (node.content) for (const c of node.content) out.push(...(await block(c, ctx)));
    }
    return out;
  };

  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: title || 'Untitled' })] }));
  const metaLine = [meta.folder && `Folder: ${meta.folder}`, meta.tags?.length && `Tags: ${meta.tags.join(', ')}`, meta.source && `Source: ${meta.source}`, meta.updated && `Updated: ${new Date(meta.updated).toLocaleString()}`].filter(Boolean).join('   ·   ');
  if (metaLine) children.push(new Paragraph({ children: [new TextRun({ text: metaLine, color: '64748B', size: 18 })], spacing: { after: 240 } }));
  for (const n of json.content || []) children.push(...(await block(n)));

  const bulletLevels = Array.from({ length: 9 }, (_, i) => ({
    level: i, format: LevelFormat.BULLET, text: ['•', '◦', '▪'][i % 3], alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 * (i + 1), hanging: 260 } } },
  }));
  const numberLevels = Array.from({ length: 9 }, (_, i) => ({
    level: i, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][i % 3], text: `%${i + 1}.`, alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 360 * (i + 1), hanging: 300 } } },
  }));
  const doc = new Document({
    creator: 'Jeewan Information Factory',
    title: title || 'Untitled',
    styles: { default: { document: { run: { font: 'Calibri', size: 24 } } } },
    numbering: { config: [{ reference: 'jif-bullets', levels: bulletLevels }, { reference: 'jif-numbers', levels: numberLevels }] },
    sections: [{ children }],
  });
  return Packer.toBlob(doc);
}

// ---------------------------------------------------------------- Markdown
export function toMarkdown({ title, json, meta = {} }) {
  const inline = (nodes = []) =>
    nodes.map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type === 'image') return `![${n.attrs?.alt || ''}](${n.attrs?.src || ''})`;
      if (n.type !== 'text') return '';
      let t = n.text.replace(/([\\`*_[\]])/g, '\\$1');
      const marks = (n.marks || []).map((m) => m.type);
      if (marks.includes('code')) t = '`' + n.text + '`';
      if (marks.includes('bold')) t = `**${t}**`;
      if (marks.includes('italic')) t = `*${t}*`;
      if (marks.includes('strike')) t = `~~${t}~~`;
      if (marks.includes('superscript')) t = `<sup>${t}</sup>`;
      if (marks.includes('subscript')) t = `<sub>${t}</sub>`;
      const link = (n.marks || []).find((m) => m.type === 'link');
      if (link) t = `[${t}](${link.attrs.href})`;
      return t;
    }).join('');
  const lines = [];
  const walk = (node, indent = '', prefix = null) => {
    const a = node.attrs || {};
    switch (node.type) {
      case 'paragraph':
        lines.push(indent + (prefix || '') + inline(node.content));
        if (!prefix) lines.push('');
        break;
      case 'heading':
        lines.push('#'.repeat(a.level || 1) + ' ' + inline(node.content), '');
        break;
      case 'blockquote': {
        const start = lines.length;
        for (const c of node.content || []) walk(c, indent);
        for (let i = start; i < lines.length; i++) lines[i] = '> ' + lines[i];
        lines.push('');
        break;
      }
      case 'codeBlock':
        lines.push('```' + (a.language || ''), (node.content || []).map((t) => t.text).join(''), '```', '');
        break;
      case 'horizontalRule':
        lines.push('---', '');
        break;
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        let i = a.start || 1;
        for (const item of node.content || []) {
          const mark = node.type === 'orderedList' ? `${i++}. ` : node.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : '- ';
          let first = true;
          for (const c of item.content || []) {
            if (['bulletList', 'orderedList', 'taskList'].includes(c.type)) walk(c, indent + '   ');
            else {
              walk(c, first ? indent : indent + '   ', first ? mark : '');
              first = false;
            }
          }
        }
        lines.push('');
        break;
      }
      case 'table': {
        const rows = (node.content || []).map((r) => (r.content || []).map((c) => (c.content || []).map((p) => inline(p.content)).join(' ').replace(/\|/g, '\\|')));
        if (rows.length) {
          const w = Math.max(...rows.map((r) => r.length));
          const fix = (r) => '| ' + [...r, ...Array(w - r.length).fill('')].join(' | ') + ' |';
          lines.push(fix(rows[0]), '|' + ' --- |'.repeat(w));
          for (const r of rows.slice(1)) lines.push(fix(r));
          lines.push('');
        }
        break;
      }
      case 'image':
        lines.push(inline([node]), '');
        break;
      default:
        for (const c of node.content || []) walk(c, indent);
    }
  };
  for (const n of json.content || []) walk(n);
  const front = ['---', `title: ${JSON.stringify(title || 'Untitled')}`];
  if (meta.folder) front.push(`folder: ${JSON.stringify(meta.folder)}`);
  if (meta.tags?.length) front.push(`tags: [${meta.tags.map((t) => JSON.stringify(t)).join(', ')}]`);
  if (meta.source) front.push(`source: ${meta.source}`);
  if (meta.created) front.push(`created: ${new Date(meta.created).toISOString()}`);
  if (meta.updated) front.push(`updated: ${new Date(meta.updated).toISOString()}`);
  front.push('---', '', `# ${title || 'Untitled'}`, '');
  return front.join('\n') + '\n' + lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ---------------------------------------------------------------- HTML
const DOC_CSS = `body{font-family:Calibri,Carlito,"Segoe UI",Arial,sans-serif;font-size:12pt;line-height:1.5;color:#111827;max-width:780px;margin:40px auto;padding:0 24px}
h1,h2,h3,h4{line-height:1.25}img{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;margin:12px 0}
td,th{border:1px solid #cbd5e1;padding:6px 8px;vertical-align:top}th{background:#f1f5f9}blockquote{border-left:4px solid #94a3b8;margin:12px 0;padding:4px 16px;color:#475569}
pre{background:#f1f5f9;padding:12px;border-radius:6px;overflow:auto}code{font-family:Consolas,monospace}ul[data-type=taskList]{list-style:none;padding-left:4px}
ul[data-type=taskList] li{display:flex;gap:8px}ul[data-type=taskList] li>label{flex:0 0 auto}.meta{color:#64748b;font-size:10pt;border-bottom:1px solid #e2e8f0;padding-bottom:10px;margin-bottom:20px}`;

export function toHtmlDocument({ title, html, meta = {} }) {
  const m = [];
  if (meta.folder) m.push(`Folder: ${esc(meta.folder)}`);
  if (meta.tags?.length) m.push(`Tags: ${esc(meta.tags.join(', '))}`);
  if (meta.source) m.push(`Source: <a href="${esc(meta.source)}">${esc(meta.source)}</a>`);
  if (meta.updated) m.push(`Updated: ${esc(new Date(meta.updated).toLocaleString())}`);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noai, noimageai">
<title>${esc(title || 'Untitled')}</title><style>${DOC_CSS}</style></head>
<body><h1>${esc(title || 'Untitled')}</h1>${m.length ? `<div class="meta">${m.join(' &nbsp;·&nbsp; ')}</div>` : ''}
${sanitizeHtml(html)}
</body></html>`;
}

// ---------------------------------------------------------------- print / PDF
export function printNote({ title, html, meta = {} }) {
  let area = document.getElementById('print-area');
  if (!area) {
    area = document.createElement('div');
    area.id = 'print-area';
    document.body.append(area);
  }
  const head = document.createElement('div');
  const h1 = document.createElement('h1');
  h1.textContent = title || 'Untitled';
  head.append(h1);
  const metaBits = [meta.folder && `Folder: ${meta.folder}`, meta.tags?.length && `Tags: ${meta.tags.join(', ')}`, meta.source && `Source: ${meta.source}`].filter(Boolean);
  if (metaBits.length) {
    const p = document.createElement('div');
    p.className = 'meta';
    p.textContent = metaBits.join('  ·  ');
    head.append(p);
  }
  const body = document.createElement('div');
  body.className = 'doc';
  body.innerHTML = sanitizeHtml(html);
  area.replaceChildren(head, body);
  const prevTitle = document.title;
  document.title = title || 'Untitled';
  const done = () => {
    document.title = prevTitle;
    area.replaceChildren();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

// ---------------------------------------------------------------- zip
export function makeZip(files) {
  const data = {};
  for (const [name, content] of Object.entries(files)) data[name] = typeof content === 'string' ? strToU8(content) : content;
  return new Blob([zipSync(data, { level: 6 })], { type: 'application/zip' });
}
export async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const raw = unzipSync(buf);
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = strFromU8(v);
  return out;
}

// ---------------------------------------------------------------- import
export async function importFile(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const text = await file.text();
  let html;
  if (/\.(md|markdown)$/i.test(file.name)) {
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
    html = sanitizeHtml(await marked.parse(body, { gfm: true }));
  } else if (/\.html?$/i.test(file.name)) {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    html = sanitizeHtml(doc.body ? doc.body.innerHTML : text);
  } else {
    html = text
      .split(/\r?\n\r?\n/)
      .map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`)
      .join('');
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const h = doc.querySelector('h1');
  let title = name;
  if (h && h.textContent.trim()) {
    title = h.textContent.trim();
    h.remove();
    html = doc.body.innerHTML;
  }
  return { title, html, text: htmlToText(html) };
}
