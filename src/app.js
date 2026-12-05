// The main workspace: sidebar, note list, editor.
import * as store from './store.js';
import { createEditor, htmlToJson } from './editor.js';
import { h, toast, menu, promptBox, confirmBox, fmtDate, debounce, download, safeFileName, closePopover } from './ui.js';
import { icon, LOGO } from './icons.js';
import { toDocx, toMarkdown, toHtmlDocument, printNote } from './export.js';
import { openSettings } from './settings.js';
import { cleanUrl } from './paste.js';

const ROW_H = 92;

export function startApp() {
  const ui = {
    view: localStorage.getItem('jif:view') || 'all',
    sort: localStorage.getItem('jif:sort') || 'updated',
    search: '',
    currentId: null,
    results: [],
    editorDirty: false,
    titleDirty: false,
    expanded: new Set(JSON.parse(localStorage.getItem('jif:expanded') || '[]')),
    mobilePane: 'list',
  };
  if (ui.view.startsWith('folder:') && !store.folders().some((f) => 'folder:' + f.id === ui.view)) ui.view = 'all';

  // ------------------------------------------------------------ layout
  const root = document.getElementById('app');
  const searchInput = h('input', { class: 'search-input', type: 'search', placeholder: 'Search all notes…  ( / )', 'aria-label': 'Search notes', spellcheck: 'false' });
  const syncPill = h('button', { class: 'sync-pill', type: 'button', title: 'Sync status' });
  const newBtn = h('button', { class: 'btn primary new-btn', type: 'button', html: icon('plus') }, h('span', {}, 'New note'));
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn only-mobile', 'aria-label': 'Menu', html: icon('menu'), onclick: () => document.body.classList.toggle('nav-open') }),
    h('div', { class: 'brand', html: LOGO }, h('span', { class: 'brand-name' }, 'Jeewan ', h('b', {}, 'Information Factory'))),
    h('div', { class: 'search-box', html: icon('search') }, searchInput),
    syncPill,
    newBtn,
    h('button', { class: 'icon-btn', title: 'Settings, backup and export', 'aria-label': 'Settings', html: icon('settings'), onclick: () => openSettings() }),
    h('button', { class: 'icon-btn', title: 'Log out of this device', 'aria-label': 'Log out', html: icon('logout'), onclick: confirmLogOut })
  );

  const sidebar = h('aside', { class: 'sidebar', 'aria-label': 'Library' });
  const listHead = h('div', { class: 'list-head' });
  const listScroll = h('div', { class: 'list-scroll', tabindex: '0', 'aria-label': 'Notes' });
  const listInner = h('div', { class: 'list-inner' });
  listScroll.append(listInner);
  const listPane = h('section', { class: 'listpane' }, listHead, listScroll);

  const editorPane = h('main', { class: 'editorpane' });
  const empty = h('div', { class: 'empty-state' },
    h('div', { class: 'empty-art', html: LOGO }),
    h('h2', {}, 'Your information factory is ready'),
    h('p', {}, 'Create a note, then write or paste anything from the web. Formatting is kept, and everything is encrypted before it is saved.'),
    h('button', { class: 'btn primary', html: icon('plus'), onclick: () => newNote() }, h('span', {}, 'New note')),
    h('div', { class: 'shortcuts' },
      h('span', {}, h('kbd', {}, 'Alt'), '+', h('kbd', {}, 'N'), ' new note'),
      h('span', {}, h('kbd', {}, '/'), ' search'),
      h('span', {}, h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'S'), ' save and sync')));

  const titleInput = h('textarea', { class: 'title-input', rows: '1', placeholder: 'Untitled note', 'aria-label': 'Note title', spellcheck: 'true', maxlength: '300' });
  const starBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Favourite', 'aria-label': 'Favourite', html: icon('star') });
  const pinBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Pin to top', 'aria-label': 'Pin', html: icon('pin') });
  const moreBtn = h('button', { class: 'icon-btn', type: 'button', title: 'More actions', 'aria-label': 'More actions', html: icon('more') });
  const backBtn = h('button', { class: 'icon-btn only-mobile', type: 'button', 'aria-label': 'Back to list', html: icon('chevronLeft'), onclick: () => setMobilePane('list') });
  const folderBtn = h('button', { class: 'chip chip-btn', type: 'button', title: 'Move to folder' });
  const tagsWrap = h('div', { class: 'tags-edit' });
  const tagInput = h('input', { class: 'tag-input', placeholder: 'Add tag…', 'aria-label': 'Add tag', list: 'tag-suggest', maxlength: '40' });
  const tagSuggest = h('datalist', { id: 'tag-suggest' });
  const sourceChip = h('div', { class: 'source-chip' });
  const pasteBar = h('div', { class: 'paste-bar', hidden: true });
  const trashBar = h('div', { class: 'trash-bar', hidden: true });
  const toolbarMount = h('div', { class: 'toolbar-wrap' });
  const pageMount = h('div', { class: 'page' });
  const statusBar = h('div', { class: 'status-bar' });
  const noteView = h('div', { class: 'note-view', hidden: true },
    h('div', { class: 'note-head' }, backBtn, titleInput, h('div', { class: 'note-actions' }, starBtn, pinBtn, moreBtn)),
    h('div', { class: 'note-meta' }, folderBtn, tagsWrap, tagSuggest, sourceChip),
    trashBar,
    pasteBar,
    toolbarMount,
    h('div', { class: 'page-scroll' }, pageMount),
    statusBar);
  editorPane.append(empty, noteView);

  root.replaceChildren(h('div', { class: 'shell' }, topbar, h('div', { class: 'body' }, sidebar, h('div', { class: 'scrim', onclick: () => document.body.classList.remove('nav-open') }), listPane, editorPane)));

  // ------------------------------------------------------------ editor
  const ed = createEditor({
    mount: pageMount,
    toolbarMount,
    onChange: () => {
      if (!ui.currentId) return;
      ui.editorDirty = true;
      setSaveState('typing');
      saveSoon();
      updateCounts();
    },
    onPasteFromWeb: ({ source, urlOnly }) => showPasteBar(source, urlOnly),
  });

  const saveSoon = debounce(() => saveCurrent(), 700);
  async function saveCurrent() {
    saveSoon.cancel();
    const id = ui.currentId;
    if (!id) return;
    if (ui.titleDirty) {
      ui.titleDirty = false;
      store.updateNote(id, { title: titleInput.value.replace(/\n/g, ' ').trim() });
    }
    if (ui.editorDirty) {
      ui.editorDirty = false;
      setSaveState('saving');
      await store.saveContent(id, ed.getHTML(), ed.getText());
      setSaveState('saved');
    }
  }
  store.setBeforeSync(saveCurrent);

  titleInput.addEventListener('input', () => {
    autoGrow(titleInput);
    ui.titleDirty = true;
    saveSoon();
  });
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveCurrent();
      ed.focus();
    }
  });
  function autoGrow(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 'px';
  }

  let saveState = 'saved';
  function setSaveState(s) {
    saveState = s;
    updateStatus();
  }
  function updateCounts() {
    updateStatus();
  }
  function updateStatus() {
    const e = ui.currentId && store.getNote(ui.currentId);
    if (!e) return;
    const info = store.syncInfo();
    const label = saveState === 'typing' || saveState === 'saving' ? 'Saving…' : info.connected ? (info.status === 'synced' && !info.pending ? 'Saved and synced' : 'Saved on this device') : 'Saved on this device';
    statusBar.replaceChildren(
      h('span', {}, `${ed.words().toLocaleString()} words`),
      h('span', {}, `${ed.chars().toLocaleString()} characters`),
      h('span', { class: 'grow' }),
      h('span', {}, `Created ${fmtDate(e.created, true)}`),
      h('span', { class: 'save-state ' + saveState, html: icon(saveState === 'saved' ? 'check' : 'refresh') }, h('span', {}, label))
    );
  }

  // ------------------------------------------------------------ sidebar
  function renderSidebar() {
    const c = store.counts();
    const nav = (view, ic, label, count) => {
      const b = h('button', { class: 'nav-item' + (ui.view === view ? ' active' : ''), type: 'button', html: icon(ic) }, h('span', { class: 'nav-label' }, label), h('span', { class: 'count' }, count ? count.toLocaleString() : ''));
      b.addEventListener('click', () => setView(view));
      if (view !== 'trash' && view !== 'starred') dropTarget(b, view === 'unfiled' ? null : undefined);
      return b;
    };
    const foldersHead = h('div', { class: 'side-head' }, h('span', {}, 'Folders'),
      h('button', { class: 'icon-btn sm', title: 'New folder', 'aria-label': 'New folder', html: icon('folderPlus'), onclick: () => newFolder(null) }));
    const tree = h('div', { class: 'tree' });
    const all = store.folders().sort((a, b) => a.name.localeCompare(b.name));
    const kids = new Map();
    for (const f of all) {
      const p = f.parent && store.folders().some((x) => x.id === f.parent) ? f.parent : null;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(f);
    }
    const subtotal = (id) => {
      let n = c.byFolder.get(id) || 0;
      for (const k of kids.get(id) || []) n += subtotal(k.id);
      return n;
    };
    const renderLevel = (pid, depth) => {
      for (const f of kids.get(pid) || []) {
        const has = kids.has(f.id);
        const open = ui.expanded.has(f.id);
        const row = h('div', { class: 'folder-row' + (ui.view === 'folder:' + f.id ? ' active' : ''), style: { paddingLeft: 8 + depth * 14 + 'px' } });
        const tw = h('button', { class: 'twisty' + (has ? '' : ' hidden'), type: 'button', 'aria-label': open ? 'Collapse' : 'Expand', html: icon(open ? 'chevronDown' : 'chevronRight') });
        tw.addEventListener('click', (e) => {
          e.stopPropagation();
          open ? ui.expanded.delete(f.id) : ui.expanded.add(f.id);
          localStorage.setItem('jif:expanded', JSON.stringify([...ui.expanded]));
          renderSidebar();
        });
        const label = h('button', { class: 'folder-label', type: 'button', html: icon('folder') }, h('span', { class: 'nav-label' }, f.name), h('span', { class: 'count' }, subtotal(f.id) || ''));
        label.addEventListener('click', () => setView('folder:' + f.id));
        const more = h('button', { class: 'icon-btn sm row-more', type: 'button', 'aria-label': 'Folder actions', html: icon('more') });
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          menu(more, [
            { label: 'New note here', icon: 'plus', onClick: () => newNote({ folder: f.id }) },
            { label: 'New sub-folder', icon: 'folderPlus', onClick: () => newFolder(f.id) },
            { label: 'Rename', icon: 'edit', onClick: () => renameFolder(f) },
            { label: 'Move to top level', icon: 'move', disabled: !f.parent, onClick: () => { store.moveFolder(f.id, null); } },
            'sep',
            { label: 'Delete folder', icon: 'trash', danger: true, onClick: () => deleteFolder(f) },
          ]);
        });
        row.append(tw, label, more);
        dropTarget(row, f.id);
        tree.append(row);
        if (has && open) renderLevel(f.id, depth + 1);
      }
    };
    renderLevel(null, 0);
    if (!all.length) tree.append(h('p', { class: 'side-empty' }, 'No folders yet.'));

    const tags = store.allTags();
    tagSuggest.replaceChildren(...tags.map((t) => h('option', { value: t.name })));
    const tagList = h('div', { class: 'tag-list' });
    for (const t of tags) {
      const b = h('button', { class: 'tag-row' + (ui.view === 'tag:' + t.name.toLowerCase() ? ' active' : ''), type: 'button' }, h('span', { class: 'hash' }, '#'), h('span', { class: 'nav-label' }, t.name), h('span', { class: 'count' }, t.count));
      b.addEventListener('click', () => setView('tag:' + t.name.toLowerCase()));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        tagMenu(b, t.name);
      });
      tagList.append(b);
    }
    if (!tags.length) tagList.append(h('p', { class: 'side-empty' }, 'Tags you add to notes appear here.'));

    const st = store.stats();
    sidebar.replaceChildren(
      h('nav', { class: 'nav' },
        nav('all', 'notes', 'All notes', c.all),
        nav('starred', 'star', 'Favourites', c.starred),
        nav('unfiled', 'inbox', 'Unfiled', c.unfiled),
        nav('trash', 'trash', 'Trash', c.trash)),
      foldersHead, tree,
      h('div', { class: 'side-head' }, h('span', {}, 'Tags')), tagList,
      h('div', { class: 'side-foot', html: icon('shield') }, h('span', {}, `${st.notes.toLocaleString()} notes · ${st.words.toLocaleString()} words · AES-256 encrypted`)));
  }

  function dropTarget(el, folderId) {
    el.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-jif-note')) {
        e.preventDefault();
        el.classList.add('drop');
      }
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      el.classList.remove('drop');
      const id = e.dataTransfer.getData('application/x-jif-note');
      if (!id || folderId === undefined) return;
      e.preventDefault();
      store.updateNote(id, { folder: folderId });
      toast(folderId ? `Moved to ${store.folderPath(folderId)}` : 'Moved to Unfiled', 'ok');
    });
  }

  function tagMenu(anchor, name) {
    menu(anchor, [
      { label: 'Rename tag everywhere', icon: 'edit', onClick: async () => {
        const n = await promptBox('Rename tag', 'New name', name);
        if (!n || !n.trim()) return;
        for (const e of store.liveNotes()) if ((e.tags || []).some((t) => t.toLowerCase() === name.toLowerCase())) store.updateNote(e.id, { tags: e.tags.map((t) => (t.toLowerCase() === name.toLowerCase() ? n.trim() : t)) });
        if (ui.view === 'tag:' + name.toLowerCase()) setView('tag:' + n.trim().toLowerCase());
      } },
      { label: 'Remove tag from all notes', icon: 'trash', danger: true, onClick: async () => {
        if (!(await confirmBox('Remove tag', `Remove the tag "${name}" from every note? The notes are kept.`, 'Remove', true))) return;
        for (const e of store.liveNotes()) if ((e.tags || []).some((t) => t.toLowerCase() === name.toLowerCase())) store.updateNote(e.id, { tags: e.tags.filter((t) => t.toLowerCase() !== name.toLowerCase()) });
        if (ui.view === 'tag:' + name.toLowerCase()) setView('all');
      } },
    ]);
  }

  async function newFolder(parent) {
    const name = await promptBox(parent ? 'New sub-folder' : 'New folder', 'Folder name', '', { placeholder: 'For example: Research, Recipes, Work', okLabel: 'Create' });
    if (!name || !name.trim()) return;
    const f = store.createFolder(name, parent);
    if (parent) ui.expanded.add(parent);
    setView('folder:' + f.id);
  }
  async function renameFolder(f) {
    const name = await promptBox('Rename folder', 'Folder name', f.name);
    if (name && name.trim()) store.renameFolder(f.id, name);
  }
  async function deleteFolder(f) {
    if (!(await confirmBox('Delete folder', `Delete "${f.name}"? Its notes and sub-folders are not deleted: they move up one level.`, 'Delete folder', true))) return;
    store.deleteFolder(f.id);
    if (ui.view === 'folder:' + f.id) setView(f.parent ? 'folder:' + f.parent : 'all');
  }

  // ------------------------------------------------------------ list
  function viewTitle() {
    const v = ui.view;
    if (v === 'all') return 'All notes';
    if (v === 'starred') return 'Favourites';
    if (v === 'unfiled') return 'Unfiled';
    if (v === 'trash') return 'Trash';
    if (v.startsWith('folder:')) return store.folderPath(v.slice(7)) || 'Folder';
    if (v.startsWith('tag:')) {
      const t = store.allTags().find((x) => x.name.toLowerCase() === v.slice(4));
      return '#' + (t ? t.name : v.slice(4));
    }
    return '';
  }

  function renderListHead() {
    const sortNames = { updated: 'Last edited', created: 'Newest first', oldest: 'Oldest first', title: 'Title A–Z' };
    const sortBtn = h('button', { class: 'btn sm ghost', type: 'button', html: icon('sortDesc') }, h('span', {}, sortNames[ui.sort]));
    sortBtn.addEventListener('click', () =>
      menu(sortBtn, Object.entries(sortNames).map(([k, l]) => ({ label: (ui.sort === k ? '✓ ' : '    ') + l, onClick: () => {
        ui.sort = k;
        localStorage.setItem('jif:sort', k);
        refreshList();
      } })), { align: 'right' }));
    const extra = [];
    if (ui.view === 'trash' && ui.results.length) {
      const b = h('button', { class: 'btn sm danger-ghost', type: 'button' }, 'Empty trash');
      b.addEventListener('click', async () => {
        if (!(await confirmBox('Empty trash', `Permanently delete ${ui.results.length.toLocaleString()} note(s)? This cannot be undone.`, 'Delete forever', true))) return;
        const n = await store.emptyTrash();
        if (ui.currentId && !store.getNote(ui.currentId)?.id) closeNote();
        toast(`${n} note(s) deleted forever.`, 'ok');
      });
      extra.push(b);
    }
    listHead.replaceChildren(
      h('div', { class: 'list-title' }, h('h2', {}, viewTitle()), h('span', { class: 'muted' }, `${ui.results.length.toLocaleString()} ${ui.results.length === 1 ? 'note' : 'notes'}${ui.search ? ' found' : ''}`)),
      h('div', { class: 'list-tools' }, ...extra, sortBtn));
  }

  function refreshList(keepScroll = true) {
    ui.results = store.query({ view: ui.view, search: ui.search, sort: ui.sort });
    renderListHead();
    if (!keepScroll) listScroll.scrollTop = 0;
    renderRows(true);
  }

  let lastRange = '';
  function renderRows(force) {
    const n = ui.results.length;
    listInner.style.height = Math.max(n * ROW_H, 1) + 'px';
    const top = listScroll.scrollTop;
    const hgt = listScroll.clientHeight || 600;
    const start = Math.max(0, Math.floor(top / ROW_H) - 6);
    const end = Math.min(n, Math.ceil((top + hgt) / ROW_H) + 6);
    const key = `${start}-${end}-${n}`;
    if (!force && key === lastRange) return;
    lastRange = key;
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.append(noteRow(ui.results[i], i));
    listInner.replaceChildren(frag);
    if (!n) {
      listInner.append(h('div', { class: 'list-empty' },
        ui.search ? `No notes match "${ui.search}".` : ui.view === 'trash' ? 'Trash is empty.' : 'No notes here yet.',
        !ui.search && ui.view !== 'trash' ? h('button', { class: 'btn sm', onclick: () => newNote() }, 'Create a note') : null));
    }
  }
  listScroll.addEventListener('scroll', () => requestAnimationFrame(() => renderRows(false)), { passive: true });
  new ResizeObserver(() => renderRows(true)).observe(listScroll);

  function noteRow(e, i) {
    const title = e.title || firstLine(e.snippet) || 'Untitled note';
    const row = h('div', {
      class: 'note-row' + (e.id === ui.currentId ? ' active' : ''),
      style: { top: i * ROW_H + 'px' },
      role: 'button',
      tabindex: '-1',
      draggable: ui.view !== 'trash' ? 'true' : null,
      dataset: { id: e.id },
    });
    const icons = [];
    if (e.pinned) icons.push(h('span', { class: 'row-ic pin', title: 'Pinned', html: icon('pin') }));
    if (e.starred) icons.push(h('span', { class: 'row-ic star', title: 'Favourite', html: icon('star') }));
    row.append(
      h('div', { class: 'row-top' }, h('div', { class: 'row-title' }, highlightText(title)), ...icons),
      h('div', { class: 'row-snippet' }, highlightText(e.snippet && e.title ? e.snippet : (e.snippet || '').slice(firstLine(e.snippet).length).trim() || (e.snippet ? '' : 'Empty note'))),
      h('div', { class: 'row-meta' },
        h('span', {}, fmtDate(Math.max(e.mtime || 0, e.crev || 0))),
        e.folder && ui.view !== 'folder:' + e.folder ? h('span', { class: 'row-folder', html: icon('folder') }, store.folderPath(e.folder).split(' / ').pop()) : null,
        ...(e.tags || []).slice(0, 3).map((t) => h('span', { class: 'row-tag' }, '#' + t)),
        e.source ? h('span', { class: 'row-src', title: e.source, html: icon('globe') }) : null)
    );
    row.addEventListener('click', () => openNote(e.id));
    row.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('application/x-jif-note', e.id);
      ev.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      noteMenu(row, e.id);
    });
    return row;
  }
  const firstLine = (s) => (s || '').split(/(?<=[.!?])\s|\n/)[0].slice(0, 90);

  function highlightText(text) {
    const frag = document.createDocumentFragment();
    const terms = ui.search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !text) {
      frag.append(text || '');
      return frag;
    }
    const lower = text.toLowerCase();
    let i = 0;
    while (i < text.length) {
      let best = -1, len = 0;
      for (const t of terms) {
        const p = lower.indexOf(t, i);
        if (p !== -1 && (best === -1 || p < best)) {
          best = p;
          len = t.length;
        }
      }
      if (best === -1) {
        frag.append(text.slice(i));
        break;
      }
      frag.append(text.slice(i, best), h('mark', {}, text.slice(best, best + len)));
      i = best + len;
    }
    return frag;
  }

  // keyboard navigation in the list
  listScroll.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const idx = ui.results.findIndex((x) => x.id === ui.currentId);
    const next = ui.results[Math.max(0, Math.min(ui.results.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      openNote(next.id, { focusEditor: false });
      const y = ui.results.indexOf(next) * ROW_H;
      if (y < listScroll.scrollTop) listScroll.scrollTop = y;
      else if (y + ROW_H > listScroll.scrollTop + listScroll.clientHeight) listScroll.scrollTop = y + ROW_H - listScroll.clientHeight;
    }
  });

  // ------------------------------------------------------------ views
  function setView(v) {
    ui.view = v;
    // Tag names are private, so only non-revealing views are remembered between visits.
    localStorage.setItem('jif:view', v.startsWith('tag:') ? 'all' : v);
    document.body.classList.remove('nav-open');
    renderSidebar();
    refreshList(false);
    setMobilePane('list');
  }
  function setMobilePane(p) {
    ui.mobilePane = p;
    document.body.dataset.pane = p;
  }

  const onSearch = debounce(() => {
    ui.search = searchInput.value.trim();
    refreshList(false);
  }, 150);
  searchInput.addEventListener('input', onSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      searchInput.value = '';
      onSearch();
      searchInput.blur();
    }
    if (e.key === 'Enter' && ui.results[0]) openNote(ui.results[0].id);
  });

  // ------------------------------------------------------------ notes
  async function newNote(opts = {}) {
    // Take a snapshot of the open note's edits now; the rest of this runs without waiting,
    // so anything typed next goes into the new note.
    const saving = saveCurrent();
    let folder = opts.folder ?? null;
    let tags = [];
    if (!('folder' in opts) && ui.view.startsWith('folder:')) folder = ui.view.slice(7);
    if (ui.view.startsWith('tag:')) {
      const t = store.allTags().find((x) => x.name.toLowerCase() === ui.view.slice(4));
      if (t) tags = [t.name];
    }
    if (ui.view === 'trash' || ui.view === 'starred') setView(folder ? 'folder:' + folder : 'all');
    if (ui.search) {
      searchInput.value = '';
      ui.search = '';
    }
    const { entry, saved } = store.createNoteNow({ folder, tags });
    refreshList();
    const opening = openNote(entry.id, { focusTitle: true });
    await Promise.all([saving, saved, opening]);
  }

  let openToken = 0;
  async function openNote(id, { focusTitle = false, focusEditor = true } = {}) {
    const token = ++openToken;
    const saving = ui.currentId && ui.currentId !== id ? saveCurrent() : null;
    let e = store.getNote(id);
    if (!e || e.deleted) return;
    // Load first, then switch everything at once, so nothing typed during loading is lost.
    let c = store.peekContent(id);
    if (!c) {
      ed.setEditable(false);
      pageMount.classList.add('loading');
      c = await store.getContent(id);
      pageMount.classList.remove('loading');
      if (token !== openToken) return;
      if (ui.currentId && ui.currentId !== id) saveCurrent();
      e = store.getNote(id);
      if (!e || e.deleted) return;
    }
    ui.currentId = id;
    ui.editorDirty = false;
    ui.titleDirty = false;
    closePopover();
    hidePasteBar();
    empty.hidden = true;
    noteView.hidden = false;
    setMobilePane('editor');
    titleInput.value = e.title || '';
    renderNoteHeader();
    if (c.missing) {
      ed.setContent('<p><em>This note’s content is not on this device yet and could not be downloaded. Check your connection and press Sync.</em></p>');
      ed.setEditable(false);
    } else {
      ed.setContent(c.html);
      ed.setEditable(!e.trashed);
    }
    saveState = 'saved';
    updateStatus();
    listInner.querySelectorAll('.note-row').forEach((r) => r.classList.toggle('active', r.dataset.id === id));
    if (focusTitle) titleInput.focus();
    else if (focusEditor && !e.trashed && matchMedia('(min-width: 900px)').matches) ed.focus();
    if (saving) await saving;
  }

  function closeNote() {
    ui.currentId = null;
    noteView.hidden = true;
    empty.hidden = false;
    setMobilePane('list');
  }

  function renderNoteHeader() {
    const e = store.getNote(ui.currentId);
    if (!e) return;
    if (document.activeElement !== titleInput && !ui.titleDirty) titleInput.value = e.title || '';
    requestAnimationFrame(() => autoGrow(titleInput));
    titleInput.readOnly = !!e.trashed;
    starBtn.classList.toggle('on', !!e.starred);
    starBtn.title = e.starred ? 'Remove from favourites' : 'Add to favourites';
    pinBtn.classList.toggle('on', !!e.pinned);
    pinBtn.title = e.pinned ? 'Unpin' : 'Pin to top';
    folderBtn.innerHTML = icon('folder');
    folderBtn.append(h('span', {}, e.folder ? store.folderPath(e.folder) || 'Unfiled' : 'Unfiled'), h('span', { html: icon('chevronDown') }));
    // tags
    tagsWrap.replaceChildren(
      ...(e.tags || []).map((t) => {
        const x = h('button', { class: 'tag-x', type: 'button', 'aria-label': `Remove tag ${t}`, html: icon('x') });
        x.addEventListener('click', () => store.updateNote(e.id, { tags: e.tags.filter((y) => y !== t) }));
        return h('span', { class: 'chip tag-chip' }, '#' + t, x);
      }),
      tagInput
    );
    tagInput.hidden = !!e.trashed;
    // source
    sourceChip.replaceChildren();
    if (e.source) {
      let host = e.source;
      try {
        host = new URL(e.source).hostname.replace(/^www\./, '');
      } catch {}
      const a = h('a', { href: e.source, target: '_blank', rel: 'noopener noreferrer nofollow', class: 'chip source', title: e.source, html: icon('globe') }, h('span', {}, host));
      const x = h('button', { class: 'tag-x', type: 'button', 'aria-label': 'Remove source link', html: icon('x'), onclick: () => store.updateNote(e.id, { source: '' }) });
      sourceChip.append(h('span', { class: 'source-wrap' }, a, x));
    } else if (!e.trashed) {
      sourceChip.append(h('button', { class: 'chip chip-btn ghost', type: 'button', html: icon('globe'), onclick: () => editSource() }, h('span', {}, 'Add source link')));
    }
    // trash bar
    trashBar.hidden = !e.trashed;
    if (e.trashed) {
      trashBar.replaceChildren(h('span', { html: icon('trash') }), h('span', {}, `This note is in the Trash (since ${fmtDate(e.trashed, true)}).`),
        h('button', { class: 'btn sm', onclick: () => { store.restoreNote(e.id); openNote(e.id); } }, 'Restore'),
        h('button', { class: 'btn sm danger-ghost', onclick: () => destroy(e.id) }, 'Delete forever'));
    }
  }

  async function editSource() {
    const e = store.getNote(ui.currentId);
    const v = await promptBox('Source link', 'Where did this information come from?', e.source || '', { placeholder: 'https://…', okLabel: 'Save' });
    if (v === null) return;
    if (!v.trim()) return store.updateNote(e.id, { source: '' });
    const c = cleanUrl(/^https?:/i.test(v.trim()) ? v.trim() : 'https://' + v.trim());
    if (!c) return toast('Please enter a valid web address.', 'error');
    store.updateNote(e.id, { source: c });
  }

  tagInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ',') {
      ev.preventDefault();
      addTag();
    } else if (ev.key === 'Backspace' && !tagInput.value) {
      const e = store.getNote(ui.currentId);
      if (e && e.tags?.length) store.updateNote(e.id, { tags: e.tags.slice(0, -1) });
    }
  });
  tagInput.addEventListener('change', () => addTag());
  function addTag() {
    const v = tagInput.value.trim();
    if (!v) return;
    const e = store.getNote(ui.currentId);
    store.updateNote(e.id, { tags: [...(e.tags || []), v] });
    tagInput.value = '';
    requestAnimationFrame(() => tagInput.focus());
  }

  folderBtn.addEventListener('click', () => {
    const e = store.getNote(ui.currentId);
    if (!e || e.trashed) return;
    const items = [{ label: (e.folder ? '    ' : '✓ ') + 'Unfiled', icon: 'inbox', onClick: () => store.updateNote(e.id, { folder: null }) }];
    const all = store.folders();
    const walk = (pid, depth) => {
      for (const f of all.filter((x) => (x.parent || null) === pid).sort((a, b) => a.name.localeCompare(b.name))) {
        items.push({ label: (e.folder === f.id ? '✓ ' : '    ') + '  '.repeat(depth) + f.name, icon: 'folder', onClick: () => store.updateNote(e.id, { folder: f.id }) });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    items.push('sep', { label: 'New folder…', icon: 'folderPlus', onClick: async () => {
      const name = await promptBox('New folder', 'Folder name', '', { okLabel: 'Create' });
      if (name && name.trim()) {
        const f = store.createFolder(name, null);
        store.updateNote(e.id, { folder: f.id });
      }
    } });
    menu(folderBtn, items);
  });

  starBtn.addEventListener('click', () => {
    const e = store.getNote(ui.currentId);
    if (e) store.updateNote(e.id, { starred: !e.starred });
  });
  pinBtn.addEventListener('click', () => {
    const e = store.getNote(ui.currentId);
    if (e) store.updateNote(e.id, { pinned: !e.pinned });
  });
  moreBtn.addEventListener('click', () => noteMenu(moreBtn, ui.currentId, 'right'));

  function noteMenu(anchor, id, align) {
    const e = store.getNote(id);
    if (!e) return;
    if (e.trashed) {
      return menu(anchor, [
        { label: 'Restore', icon: 'restore', onClick: () => store.restoreNote(id) },
        { label: 'Delete forever', icon: 'trash', danger: true, onClick: () => destroy(id) },
      ], { align });
    }
    menu(anchor, [
      { heading: 'Export' },
      { label: 'Word document (.docx)', icon: 'word', onClick: () => exportNote(id, 'docx') },
      { label: 'PDF (print)', icon: 'printer', onClick: () => exportNote(id, 'pdf') },
      { label: 'Markdown (.md)', icon: 'markdown', onClick: () => exportNote(id, 'md') },
      { label: 'Web page (.html)', icon: 'html', onClick: () => exportNote(id, 'html') },
      'sep',
      { label: e.starred ? 'Remove from favourites' : 'Add to favourites', icon: 'star', onClick: () => store.updateNote(id, { starred: !e.starred }) },
      { label: e.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', onClick: () => store.updateNote(id, { pinned: !e.pinned }) },
      { label: 'Duplicate', icon: 'copy', onClick: async () => {
        const d = await store.duplicateNote(id);
        if (d) openNote(d.id);
      } },
      { label: 'Copy as plain text', icon: 'copy', onClick: async () => {
        const c = await store.getContent(id);
        if (c.missing) return toast('Content not available.', 'error');
        await navigator.clipboard.writeText(((e.title ? e.title + '\n\n' : '') + c.text).trim());
        toast('Copied to the clipboard.', 'ok');
      } },
      'sep',
      { label: 'Move to Trash', icon: 'trash', danger: true, onClick: () => trash(id) },
    ], { align });
  }

  async function trash(id) {
    await saveCurrent();
    store.trashNote(id);
    if (ui.currentId === id) {
      const idx = ui.results.findIndex((x) => x.id === id);
      const next = ui.results[idx + 1] || ui.results[idx - 1];
      closeNote();
      toast('Moved to Trash.', 'ok');
      if (next && next.id !== id && matchMedia('(min-width: 900px)').matches) openNote(next.id, { focusEditor: false });
    }
  }
  async function destroy(id) {
    if (!(await confirmBox('Delete forever', 'Permanently delete this note? This cannot be undone.', 'Delete forever', true))) return;
    await store.destroyNote(id);
    if (ui.currentId === id) closeNote();
  }

  async function exportNote(id, kind) {
    if (id === ui.currentId) await saveCurrent();
    const e = store.getNote(id);
    const c = await store.getContent(id);
    if (c.missing) return toast('This note is not on this device yet.', 'error');
    const title = e.title || firstLine(e.snippet) || 'Untitled note';
    const meta = { folder: e.folder ? store.folderPath(e.folder) : '', tags: e.tags, source: e.source, created: e.created, updated: Math.max(e.mtime, e.crev) };
    const name = safeFileName(title);
    try {
      if (kind === 'pdf') return printNote({ title, html: c.html, meta });
      if (kind === 'html') return download(name + '.html', toHtmlDocument({ title, html: c.html, meta }), 'text/html');
      const json = jsonFromHtml(c.html);
      if (kind === 'md') return download(name + '.md', toMarkdown({ title, json, meta }), 'text/markdown');
      if (kind === 'docx') {
        toast('Preparing Word document…');
        download(name + '.docx', await toDocx({ title, json, meta }));
      }
    } catch (err) {
      console.error(err);
      toast('Export failed: ' + err.message, 'error');
    }
  }
  function jsonFromHtml(html) {
    if (ui.currentId && store.getNote(ui.currentId) && ed.getHTML() === html) return ed.getJSON();
    return htmlToJson(html);
  }

  // ------------------------------------------------------------ smart paste bar
  function showPasteBar(detected, urlOnly) {
    const e = store.getNote(ui.currentId);
    if (!e || e.source) return;
    const input = h('input', { class: 'input sm', placeholder: 'Paste the page address (https://…)', value: detected || '' });
    const save = h('button', { class: 'btn sm primary', type: 'button' }, 'Save source');
    const no = h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Dismiss', html: icon('x'), onclick: hidePasteBar });
    save.addEventListener('click', () => {
      const c = cleanUrl(input.value.trim());
      if (!c) return toast('Please enter a valid web address.', 'error');
      store.updateNote(e.id, { source: c });
      hidePasteBar();
      toast('Source saved with this note.', 'ok');
    });
    input.addEventListener('keydown', (ev) => ev.key === 'Enter' && save.click());
    pasteBar.replaceChildren(h('span', { class: 'pb-ic', html: icon('globe') }),
      h('span', { class: 'pb-text' }, urlOnly ? 'Save this link as the note’s source?' : 'Pasted from the web. Formatting kept and unsafe code removed. Save where it came from?'),
      input, save, no);
    pasteBar.hidden = false;
    clearTimeout(pasteBarTimer);
    pasteBarTimer = setTimeout(hidePasteBar, 25000);
  }
  let pasteBarTimer;
  function hidePasteBar() {
    pasteBar.hidden = true;
    clearTimeout(pasteBarTimer);
  }

  // ------------------------------------------------------------ sync pill
  function renderSync(info = store.syncInfo()) {
    let ic = 'cloudOff', text = 'This device only', cls = 'local';
    if (info.connected) {
      if (info.status === 'syncing') [ic, text, cls] = ['refresh', 'Syncing…', 'busy'];
      else if (info.status === 'error') [ic, text, cls] = ['alert', 'Sync problem', 'error'];
      else if (info.pending) [ic, text, cls] = ['cloud', `${info.pending} change${info.pending > 1 ? 's' : ''} to sync`, 'pending'];
      else [ic, text, cls] = ['cloudCheck', 'Synced', 'ok'];
    }
    syncPill.className = 'sync-pill ' + cls;
    syncPill.innerHTML = icon(ic);
    syncPill.append(h('span', {}, text));
    syncPill.title = info.status === 'error' ? info.message : info.lastSync ? 'Last sync: ' + new Date(info.lastSync).toLocaleString() : 'Click to sync';
    if (ui.currentId) updateStatus();
  }
  syncPill.addEventListener('click', async () => {
    const info = store.syncInfo();
    if (!info.connected) return openSettings('sync');
    if (info.status === 'error') toast(info.message, 'error', 6000);
    try {
      await store.syncNow();
    } catch {}
  });

  // ------------------------------------------------------------ store events
  const refreshAll = debounce(() => {
    renderSidebar();
    refreshList();
    if (ui.currentId) {
      const e = store.getNote(ui.currentId);
      if (!e || e.deleted) closeNote();
      else renderNoteHeader();
    }
  }, 60);
  store.on('change', async (ev) => {
    if (ev.type === 'remote' && ui.currentId && ev.ids.includes(ui.currentId) && !ui.editorDirty) {
      const e = store.getNote(ui.currentId);
      if (e && !e.deleted) {
        const c = await store.getContent(ui.currentId);
        if (!c.missing && c.html !== ed.getHTML()) {
          ed.setContent(c.html);
          toast('This note was updated from another device.');
        }
      }
    }
    refreshAll();
  });
  store.on('sync', (info) => renderSync(info));

  // ------------------------------------------------------------ keyboard
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newNote();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrent().then(() => store.syncNow().catch(() => {}));
      toast(store.syncInfo().connected ? 'Saved. Syncing…' : 'Saved on this device.', 'ok', 1500);
    } else if (!typing && e.key === '/') {
      e.preventDefault();
      searchInput.focus();
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchInput.focus();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (ui.editorDirty || ui.titleDirty) {
      saveCurrent();
      e.preventDefault();
      e.returnValue = '';
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveCurrent().then(() => store.flushNow());
    else store.scheduleSync(800);
  });
  window.addEventListener('online', () => store.scheduleSync(500));
  setInterval(() => {
    if (document.visibilityState === 'visible') store.scheduleSync(0);
  }, 3 * 60 * 1000);

  newBtn.addEventListener('click', () => newNote());

  // ------------------------------------------------------------ start
  renderSidebar();
  refreshList(false);
  renderSync();
  setMobilePane('list');
  const last = localStorage.getItem('jif:lastNote');
  if (last && store.getNote(last) && !store.getNote(last).deleted && matchMedia('(min-width: 900px)').matches) openNote(last, { focusEditor: false });
  store.on('change', () => {
    if (ui.currentId) localStorage.setItem('jif:lastNote', ui.currentId);
  });
  return { newNote, openNote, saveCurrent };
}

// Logging out forgets this device, so the passphrase is needed here next time.
async function confirmLogOut() {
  const msg = store.isRemembered()
    ? 'This device will forget you. Your notes stay saved, but you will need your passphrase to open them here again.'
    : 'Your notes stay saved. You will need your passphrase to open them again.';
  if (await confirmBox('Log out?', msg, 'Log out')) store.logOut();
}
