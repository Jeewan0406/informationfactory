// The Word-style editor: TipTap (ProseMirror) plus a formatting toolbar.
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyleKit } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Image from '@tiptap/extension-image';
import { TableKit, TableCell, TableHeader } from '@tiptap/extension-table';
import { EditorState } from '@tiptap/pm/state';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Placeholder, CharacterCount } from '@tiptap/extensions';
import { h, popover, closePopover, promptBox, toast, modal } from './ui.js';
import { icon } from './icons.js';
import { sanitizeHtml, detectSource, imageFileToDataUrl, cleanUrl } from './paste.js';

// Table cells can carry a background colour.
const cellBg = {
  backgroundColor: {
    default: null,
    parseHTML: (el) => el.style.backgroundColor || null,
    renderHTML: (a) => (a.backgroundColor ? { style: `background-color: ${a.backgroundColor}` } : {}),
  },
};
const Cell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...cellBg }; } });
const HeaderCell = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...cellBg }; } });

export const FONTS = [
  ['Default', ''],
  ['Arial', 'Arial, Helvetica, sans-serif'],
  ['Calibri', 'Calibri, Carlito, sans-serif'],
  ['Cambria', 'Cambria, Caladea, serif'],
  ['Georgia', 'Georgia, serif'],
  ['Times New Roman', '"Times New Roman", Times, serif'],
  ['Garamond', 'Garamond, "EB Garamond", serif'],
  ['Verdana', 'Verdana, Geneva, sans-serif'],
  ['Tahoma', 'Tahoma, Geneva, sans-serif'],
  ['Trebuchet MS', '"Trebuchet MS", sans-serif'],
  ['Segoe UI', '"Segoe UI", system-ui, sans-serif'],
  ['Helvetica', 'Helvetica, Arial, sans-serif'],
  ['Courier New', '"Courier New", Courier, monospace'],
  ['Consolas', 'Consolas, "Liberation Mono", monospace'],
  ['Comic Sans MS', '"Comic Sans MS", "Comic Neue", cursive'],
];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 48, 60, 72, 96];
const COLORS = [
  ['#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#d9d9d9', '#efefef', '#ffffff'],
  ['#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff'],
  ['#9900ff', '#ff00ff', '#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3'],
  ['#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc', '#cc4125', '#e06666', '#f6b26b', '#ffd966'],
  ['#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0', '#a61c00', '#cc0000'],
  ['#e69138', '#f1c232', '#6aa84f', '#45818e', '#3c78d8', '#3d85c6', '#674ea7', '#a64d79'],
  ['#1c4587', '#073763', '#20124d', '#4c1130', '#274e13', '#0c343d', '#7f6000', '#783f04'],
];
const HIGHLIGHTS = ['#fff59d', '#fde68a', '#bbf7d0', '#a5f3fc', '#bfdbfe', '#ddd6fe', '#fbcfe8', '#fecaca', '#fed7aa', '#e5e7eb'];
const LINE_HEIGHTS = [['Single', '1.15'], ['1.0', '1'], ['1.5', '1.5'], ['Double', '2'], ['2.5', '2.5'], ['3.0', '3']];

function buildExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      undoRedo: { depth: 300 },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
        isAllowedUri: (url, ctx) => /^(https?:|mailto:|tel:)/i.test(url) && ctx.defaultValidate(url),
      },
    }),
    TextStyleKit,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Subscript,
    Superscript,
    Image.configure({ allowBase64: true, inline: false, resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 40, minHeight: 30 } }),
    TableKit.configure({ table: { resizable: true, allowTableNodeSelection: true }, tableCell: false, tableHeader: false }),
    Cell,
    HeaderCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({ placeholder: 'Start writing, or paste anything from the web…' }),
    CharacterCount,
  ];
}

// A hidden editor used to turn stored HTML into structured content for exports.
let parser = null;
export function htmlToJson(html) {
  if (!parser) parser = new Editor({ element: document.createElement('div'), extensions: buildExtensions(), content: '<p></p>' });
  parser.commands.setContent(sanitizeHtml(html || '<p></p>'), { emitUpdate: false });
  return parser.getJSON();
}

export function createEditor({ mount, toolbarMount, onChange, onPasteFromWeb, onSelection }) {
  let pastedHtml = null;

  const editor = new Editor({
    element: mount,
    extensions: buildExtensions(),
    content: '<p></p>',
    editorProps: {
      attributes: { class: 'doc', spellcheck: 'true', 'aria-label': 'Note content' },
      transformPastedHTML(html) {
        pastedHtml = html;
        return sanitizeHtml(html);
      },
      handlePaste(view, event) {
        const files = [...(event.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (files.length) {
          event.preventDefault();
          insertImages(files);
          return true;
        }
        const html = event.clipboardData?.getData('text/html');
        if (html && onPasteFromWeb) {
          const src = detectSource(html);
          setTimeout(() => onPasteFromWeb({ source: src, html }), 0);
        } else {
          const txt = (event.clipboardData?.getData('text/plain') || '').trim();
          if (/^https?:\/\/\S+$/.test(txt) && onPasteFromWeb) setTimeout(() => onPasteFromWeb({ source: cleanUrl(txt), urlOnly: true }), 0);
        }
        return false;
      },
      handleDrop(view, event, slice, moved) {
        if (moved) return false;
        const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (pos) editor.commands.setTextSelection(pos.pos);
        insertImages(files);
        return true;
      },
    },
    onUpdate: () => onChange && onChange(),
    onSelectionUpdate: () => {
      scheduleToolbar();
      onSelection && onSelection();
    },
    onTransaction: () => scheduleToolbar(),
  });

  async function insertImages(files) {
    for (const f of files) {
      try {
        const src = await imageFileToDataUrl(f);
        editor.chain().focus().setImage({ src, alt: f.name.replace(/\.[^.]+$/, '') }).run();
      } catch (e) {
        toast(e.message, 'error');
      }
    }
  }

  // ---------------- toolbar ----------------
  const tb = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Formatting' });
  const controls = [];
  const btn = (name, title, run, isActive, isDisabled) => {
    const b = h('button', { class: 'tb', type: 'button', title, 'aria-label': title, html: icon(name) });
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => run(b));
    controls.push(() => {
      if (isActive) b.classList.toggle('on', !!isActive());
      if (isDisabled) b.disabled = !!isDisabled();
    });
    return b;
  };
  const group = (...els) => h('div', { class: 'tb-group' }, ...els);
  const ch = () => editor.chain().focus();

  // Block style
  const styleSel = h('select', { class: 'tb-select style-sel', title: 'Text style', 'aria-label': 'Text style' },
    ...[['p', 'Normal text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['h4', 'Heading 4'], ['quote', 'Quote'], ['code', 'Code block']].map(([v, l]) => h('option', { value: v }, l)));
  styleSel.addEventListener('change', () => {
    const v = styleSel.value;
    const c = ch();
    if (v === 'p') c.setParagraph().run();
    else if (v.startsWith('h')) c.setHeading({ level: Number(v[1]) }).run();
    else if (v === 'quote') c.setParagraph().setBlockquote().run();
    else if (v === 'code') c.setCodeBlock().run();
  });
  controls.push(() => {
    let v = 'p';
    for (const l of [1, 2, 3, 4]) if (editor.isActive('heading', { level: l })) v = 'h' + l;
    if (editor.isActive('codeBlock')) v = 'code';
    else if (editor.isActive('blockquote') && v === 'p') v = 'quote';
    styleSel.value = v;
  });

  // Font family
  const fontSel = h('select', { class: 'tb-select font-sel', title: 'Font', 'aria-label': 'Font' }, ...FONTS.map(([l, v]) => h('option', { value: v, style: v ? `font-family:${v}` : '' }, l)));
  fontSel.addEventListener('change', () => {
    if (fontSel.value) ch().setFontFamily(fontSel.value).run();
    else ch().unsetFontFamily().run();
  });
  controls.push(() => {
    const f = editor.getAttributes('textStyle').fontFamily || '';
    const match = FONTS.find(([, v]) => v === f);
    if (match) fontSel.value = f;
    else if (f) {
      let opt = fontSel.querySelector('option[data-custom]');
      if (!opt) {
        opt = h('option', { 'data-custom': '1' });
        fontSel.append(opt);
      }
      opt.value = f;
      opt.textContent = f.split(',')[0].replace(/"/g, '');
      fontSel.value = f;
    } else fontSel.value = '';
  });

  // Font size (points, like Word)
  const sizeInput = h('input', { class: 'tb-size', type: 'text', inputmode: 'decimal', title: 'Font size (pt)', 'aria-label': 'Font size in points', value: '12' });
  const sizeList = h('button', { class: 'tb tb-caret', type: 'button', title: 'Choose size', 'aria-label': 'Choose font size', html: icon('chevronDown') });
  const applySize = (n) => {
    n = Math.max(1, Math.min(400, Number(n)));
    if (!n || Number.isNaN(n)) return;
    ch().setFontSize(`${n}pt`).run();
  };
  const curSize = () => {
    const fs = editor.getAttributes('textStyle').fontSize;
    if (!fs) {
      for (const [l, s] of [[1, 24], [2, 18], [3, 15], [4, 13]]) if (editor.isActive('heading', { level: l })) return s;
      return 12;
    }
    const n = parseFloat(fs);
    if (fs.endsWith('px')) return Math.round(n * 0.75 * 10) / 10;
    return n;
  };
  sizeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applySize(sizeInput.value);
    }
  });
  sizeInput.addEventListener('change', () => applySize(sizeInput.value));
  sizeList.addEventListener('mousedown', (e) => e.preventDefault());
  sizeList.addEventListener('click', () => {
    const list = h('div', { class: 'size-list' });
    for (const s of SIZES) {
      const b = h('button', { type: 'button', class: 'menu-item' }, String(s));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        closePopover();
        applySize(s);
      });
      list.append(b);
    }
    popover(sizeList, list);
  });
  const grow = btn('plus', 'Bigger text', () => applySize(nextSize(curSize(), 1)));
  const shrink = btn('minus', 'Smaller text', () => applySize(nextSize(curSize(), -1)));
  controls.push(() => {
    if (document.activeElement !== sizeInput) sizeInput.value = String(curSize());
  });

  // Colours
  const colorBtn = btn('textColor', 'Text colour', (b) => colorPicker(b, 'Text colour', COLORS.flat(), (c) => (c ? ch().setColor(c).run() : ch().unsetColor().run()), true));
  const colorBar = h('span', { class: 'color-bar' });
  colorBtn.append(colorBar);
  controls.push(() => (colorBar.style.background = editor.getAttributes('textStyle').color || '#111827'));
  const hlBtn = btn('highlight', 'Highlight colour', (b) => colorPicker(b, 'Highlight', HIGHLIGHTS, (c) => (c ? ch().setHighlight({ color: c }).run() : ch().unsetHighlight().run()), false, true), () => editor.isActive('highlight'));
  const hlBar = h('span', { class: 'color-bar' });
  hlBtn.append(hlBar);
  controls.push(() => (hlBar.style.background = editor.getAttributes('highlight').color || 'transparent'));

  function colorPicker(anchor, title, colors, apply, allowCustom, isHighlight) {
    const wrap = h('div', { class: 'color-pop' }, h('div', { class: 'pop-title' }, title));
    const none = h('button', { type: 'button', class: 'menu-item' }, isHighlight ? 'No highlight' : 'Automatic (default)');
    none.addEventListener('mousedown', (e) => e.preventDefault());
    none.addEventListener('click', () => {
      closePopover();
      apply(null);
    });
    wrap.append(none);
    const grid = h('div', { class: 'swatches' + (isHighlight ? ' big' : '') });
    for (const c of colors) {
      const s = h('button', { type: 'button', class: 'swatch', title: c, 'aria-label': c, style: { background: c } });
      s.addEventListener('mousedown', (e) => e.preventDefault());
      s.addEventListener('click', () => {
        closePopover();
        apply(c);
      });
      grid.append(s);
    }
    wrap.append(grid);
    const custom = h('label', { class: 'custom-color' }, 'Custom colour ', h('input', { type: 'color', value: '#2563eb' }));
    custom.querySelector('input').addEventListener('change', (e) => {
      closePopover();
      apply(e.target.value);
    });
    wrap.append(custom);
    popover(anchor, wrap);
  }

  // Alignment and spacing
  const align = (a, ic, t) => btn(ic, t, () => ch().setTextAlign(a).run(), () => editor.isActive({ textAlign: a }));
  const lhBtn = btn('lineHeight', 'Line spacing', (b) => {
    const list = h('div', { class: 'menu' }, h('div', { class: 'menu-heading' }, 'Line spacing'));
    for (const [l, v] of LINE_HEIGHTS) {
      const it = h('button', { type: 'button', class: 'menu-item' }, l);
      it.addEventListener('mousedown', (e) => e.preventDefault());
      it.addEventListener('click', () => {
        closePopover();
        applyLineHeight(v);
      });
      list.append(it);
    }
    popover(b, list);
  });
  function applyLineHeight(v) {
    // Line height is stored on text; select the whole paragraph(s) first so it applies to full lines.
    const { state } = editor;
    const { from, to } = state.selection;
    let start = from, end = to;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) {
        start = Math.min(start, pos + 1);
        end = Math.max(end, pos + node.nodeSize - 1);
      }
    });
    editor.chain().focus().setTextSelection({ from: start, to: end }).setLineHeight(v).setTextSelection({ from, to }).run();
  }

  // Link
  const linkBtn = btn('link', 'Add or edit link (Ctrl+K). Ctrl+click a link to open it.', async () => {
    const prev = editor.getAttributes('link').href || '';
    const url = await promptBox('Link', 'Web address', prev, { placeholder: 'https://example.com', okLabel: 'Apply' });
    if (url === null) return;
    if (!url.trim()) {
      ch().extendMarkRange('link').unsetLink().run();
      return;
    }
    const clean = cleanUrl(/^(https?:|mailto:|tel:)/i.test(url.trim()) ? url.trim() : 'https://' + url.trim());
    if (!clean) {
      toast('That link is not a safe web address.', 'error');
      return;
    }
    if (editor.state.selection.empty && !editor.isActive('link')) {
      ch().insertContent({ type: 'text', text: clean, marks: [{ type: 'link', attrs: { href: clean } }] }).run();
    } else ch().extendMarkRange('link').setLink({ href: clean }).run();
  }, () => editor.isActive('link'));

  // Image
  const imgBtn = btn('image', 'Insert picture', (b) => {
    const wrap = h('div', { class: 'menu' });
    const fromFile = h('button', { type: 'button', class: 'menu-item', html: icon('upload') }, h('span', {}, 'From this device…'));
    const fromUrl = h('button', { type: 'button', class: 'menu-item', html: icon('globe') }, h('span', {}, 'From a web address…'));
    fromFile.addEventListener('click', () => {
      closePopover();
      const inp = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
      inp.addEventListener('change', () => {
        insertImages([...inp.files]);
        inp.remove();
      });
      document.body.append(inp);
      inp.click();
    });
    fromUrl.addEventListener('click', async () => {
      closePopover();
      const u = await promptBox('Picture from the web', 'Picture address', '', { placeholder: 'https://…/picture.jpg', okLabel: 'Insert' });
      const clean = cleanUrl(u || '');
      if (clean) ch().setImage({ src: clean }).run();
      else if (u) toast('That is not a safe web address.', 'error');
    });
    wrap.append(fromFile, fromUrl);
    popover(b, wrap);
  });

  // Table
  const tableBtn = btn('table', 'Table', (b) => {
    if (editor.isActive('table')) return tableMenu(b);
    const wrap = h('div', { class: 'table-pick' });
    const label = h('div', { class: 'pop-title' }, 'Insert table');
    const grid = h('div', { class: 'tp-grid' });
    for (let r = 1; r <= 8; r++)
      for (let c = 1; c <= 8; c++) {
        const cell = h('button', { type: 'button', class: 'tp-cell', dataset: { r, c }, 'aria-label': `${r} by ${c}` });
        cell.addEventListener('mouseenter', () => {
          label.textContent = `${r} × ${c} table`;
          grid.querySelectorAll('.tp-cell').forEach((x) => x.classList.toggle('on', x.dataset.r <= r && x.dataset.c <= c));
        });
        cell.addEventListener('mousedown', (e) => e.preventDefault());
        cell.addEventListener('click', () => {
          closePopover();
          ch().insertTable({ rows: r, cols: c, withHeaderRow: true }).run();
        });
        grid.append(cell);
      }
    wrap.append(label, grid);
    popover(b, wrap);
  }, () => editor.isActive('table'));

  function tableMenu(anchor) {
    const items = [
      ['Insert row above', () => ch().addRowBefore().run()],
      ['Insert row below', () => ch().addRowAfter().run()],
      ['Insert column left', () => ch().addColumnBefore().run()],
      ['Insert column right', () => ch().addColumnAfter().run()],
      'sep',
      ['Delete row', () => ch().deleteRow().run()],
      ['Delete column', () => ch().deleteColumn().run()],
      'sep',
      ['Merge or split cells', () => ch().mergeOrSplit().run()],
      ['Header row on/off', () => ch().toggleHeaderRow().run()],
      ['Cell colour…', null],
      'sep',
      ['Delete table', () => ch().deleteTable().run(), true],
    ];
    const list = h('div', { class: 'menu' }, h('div', { class: 'menu-heading' }, 'Table'));
    for (const it of items) {
      if (it === 'sep') {
        list.append(h('div', { class: 'menu-sep' }));
        continue;
      }
      const b = h('button', { type: 'button', class: 'menu-item' + (it[2] ? ' danger' : '') }, it[0]);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        if (!it[1]) {
          colorPicker(anchor, 'Cell colour', HIGHLIGHTS, (c) => ch().setCellAttribute('backgroundColor', c).run(), false, true);
          return;
        }
        closePopover();
        it[1]();
      });
      list.append(b);
    }
    popover(anchor, list);
  }

  tb.append(
    group(btn('undo', 'Undo (Ctrl+Z)', () => ch().undo().run(), null, () => !editor.can().undo()), btn('redo', 'Redo (Ctrl+Y)', () => ch().redo().run(), null, () => !editor.can().redo())),
    group(styleSel),
    group(fontSel),
    group(shrink, h('div', { class: 'size-box' }, sizeInput, sizeList), grow),
    group(
      btn('bold', 'Bold (Ctrl+B)', () => ch().toggleBold().run(), () => editor.isActive('bold')),
      btn('italic', 'Italic (Ctrl+I)', () => ch().toggleItalic().run(), () => editor.isActive('italic')),
      btn('underline', 'Underline (Ctrl+U)', () => ch().toggleUnderline().run(), () => editor.isActive('underline')),
      btn('strike', 'Strikethrough', () => ch().toggleStrike().run(), () => editor.isActive('strike')),
      btn('sub', 'Subscript', () => ch().toggleSubscript().run(), () => editor.isActive('subscript')),
      btn('sup', 'Superscript', () => ch().toggleSuperscript().run(), () => editor.isActive('superscript')),
      btn('code', 'Inline code', () => ch().toggleCode().run(), () => editor.isActive('code'))
    ),
    group(colorBtn, hlBtn),
    group(align('left', 'alignLeft', 'Align left'), align('center', 'alignCenter', 'Centre'), align('right', 'alignRight', 'Align right'), align('justify', 'alignJustify', 'Justify'), lhBtn),
    group(
      btn('bulletList', 'Bulleted list', () => ch().toggleBulletList().run(), () => editor.isActive('bulletList')),
      btn('orderedList', 'Numbered list', () => ch().toggleOrderedList().run(), () => editor.isActive('orderedList')),
      btn('checklist', 'Checklist', () => ch().toggleTaskList().run(), () => editor.isActive('taskList')),
      btn('quote', 'Quote', () => ch().toggleBlockquote().run(), () => editor.isActive('blockquote')),
      btn('hr', 'Horizontal line', () => ch().setHorizontalRule().run())
    ),
    group(linkBtn, imgBtn, tableBtn),
    group(btn('clear', 'Clear formatting', () => ch().unsetAllMarks().clearNodes().unsetTextAlign().run()))
  );
  toolbarMount.append(tb);

  let raf = 0;
  function scheduleToolbar() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      for (const c of controls) c();
    });
  }
  scheduleToolbar();

  // Ctrl+click (Cmd+click on Mac) opens a link in a new tab, like Word.
  mount.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || !(e.ctrlKey || e.metaKey)) return;
    const url = cleanUrl(a.getAttribute('href'));
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    e.preventDefault();
  });
  mount.title = '';

  // Ctrl+K for link inside the editor
  mount.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      linkBtn.click();
    }
  });

  return {
    editor,
    setContent(html) {
      editor.commands.setContent(sanitizeHtml(html || '<p></p>'), { emitUpdate: false });
      // A fresh state so "undo" cannot go back into the previously opened note.
      const st = editor.state;
      editor.view.updateState(EditorState.create({ doc: st.doc, plugins: st.plugins, schema: st.schema }));
      scheduleToolbar();
    },
    getHTML: () => editor.getHTML(),
    getText: () => editor.getText({ blockSeparator: '\n' }),
    getJSON: () => editor.getJSON(),
    words: () => editor.storage.characterCount.words(),
    chars: () => editor.storage.characterCount.characters(),
    focus: () => {
      editor.view.focus();
      editor.commands.focus();
    },
    setEditable: (v) => editor.setEditable(v),
    destroy: () => editor.destroy(),
  };
}

function nextSize(cur, dir) {
  if (dir > 0) return SIZES.find((s) => s > cur) || cur + 12;
  const smaller = SIZES.filter((s) => s < cur);
  return smaller.length ? smaller[smaller.length - 1] : Math.max(1, cur - 1);
}
