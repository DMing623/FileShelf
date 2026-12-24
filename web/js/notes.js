// 笔记页:Markdown 明文存放在 data/notes;支持 KaTeX 数学公式、[[双链]]、标签与分类、全文搜索、自动保存、粘贴图片
import { $, h, icon, api, rawUrl, toast, modal, ask, confirmBox, menu, fmtTime, tagColor, debounce, loadScript, loadCss, todayStr } from './util.js';
import { store, refreshMeta, tagById, colById, colPath, colDescendants } from './store.js';
import { tagDialog } from './tagdlg.js';
import { shareDialog } from './files.js';

let V, S, el = {};
let libsP = null;
function libs() {
  return libsP ||= (async () => {
    loadCss('/vendor/katex/katex.min.css');
    await Promise.all([loadScript('/vendor/marked.min.js'), loadScript('/vendor/purify.min.js'), loadScript('/vendor/katex/katex.min.js')]);
    const kx = (t, d) => window.katex.renderToString(t, { displayMode: d, throwOnError: false, output: 'html', strict: 'ignore' });
    window.marked.use({ gfm: true, extensions: [
      { name: 'blockMath', level: 'block', start: (s) => s.search(/(\$\$|\\\[)/), tokenizer(src) { const m = /^(?:\$\$|\\\[)\n?([\s\S]+?)\n?(?:\$\$|\\\])(?:\n|$)/.exec(src); if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() }; }, renderer: (t) => kx(t.text, true) },
      { name: 'inlineMath', level: 'inline', start: (s) => s.search(/[$\\]/), tokenizer(src) { const m = /^(?:\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?!\d)|\\\((.+?)\\\))/.exec(src); if (m) return { type: 'inlineMath', raw: m[0], text: m[1] || m[2] }; }, renderer: (t) => kx(t.text, false) },
      { name: 'wikilink', level: 'inline', start: (s) => s.indexOf('[['), tokenizer(src) { const m = /^\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/.exec(src); if (m) return { type: 'wikilink', raw: m[0], target: m[1].trim(), text: (m[2] || m[1]).trim() }; }, renderer: (t) => `<a class="wikilink" data-wiki="${esc(t.target)}">${esc(t.text)}</a>` },
    ] });
  })();
}
const esc = (s) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stem = (p) => p.split('/').pop().replace(/\.(md|markdown|txt)$/i, '');
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const joinp = (a, b) => (a ? a + '/' + b : b);
function resolveRel(base, src) { const parts = base ? base.split('/') : []; for (const seg of src.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); } return parts.join('/'); }

export async function mount(view, params) {
  V = view; S = { notes: [], dirs: [], cur: null, text: '', mtime: 0, dirty: false, mode: localStorage.getItem('fs_nmode') || 'split', open: new Set(JSON.parse(localStorage.getItem('fs_nopen') || '[]')), ftag: null, fcol: null, q: '', results: null, saving: false };
  build(); await loadList();
  if (params[0]) await openNote(params.join('/'), true);
  const bu = (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', bu);
  const vis = () => { if (document.hidden) flush(); }; document.addEventListener('visibilitychange', vis);
  return { unmount() { flush(); window.removeEventListener('beforeunload', bu); document.removeEventListener('visibilitychange', vis); } };
}
export function update(params) { const p = params.join('/'); if (p && p !== S.cur) openNote(p, true); else if (!p && S.cur) closeNote(); }

function build() {
  el.tree = h('div', { class: 'scroll' }); el.filters = h('div', { class: 'row wrap', style: { padding: '0 10px 6px' } });
  const search = h('input', { class: 'input', placeholder: '搜索笔记内容…', oninput: debounce(async (e) => { S.q = e.target.value.trim(); if (!S.q) { S.results = null; drawTree(); return; } try { S.results = (await api('/notes/search', { query: { q: S.q } })).results; } catch (er) { toast(er.message, 'err'); } drawTree(); }, 300) });
  el.side = h('div', { class: 'nside' },
    h('div', { class: 'topbar' }, h('h2', { class: 'grow' }, '笔记'),
      h('button', { class: 'icon-btn', title: '今日日记', onclick: daily }, icon('calendar')), h('button', { class: 'icon-btn', title: '新建文件夹', onclick: () => newFolder('') }, icon('folder')), h('button', { class: 'icon-btn on', title: '新建笔记', onclick: () => newNote('') }, icon('plus'))),
    h('div', { style: { padding: '8px 10px' } }, h('div', { class: 'search', style: { maxWidth: 'none' } }, icon('search', 16), search)), el.filters, el.tree);
  el.title = h('input', { placeholder: '无标题', onchange: renameCur, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
  el.status = h('span', { class: 'status' }); el.tags = h('div', { class: 'etags' });
  el.ta = h('textarea', { class: 'md', spellcheck: false, placeholder: '开始写点什么… 支持 Markdown、$数学公式$、[[双链]];粘贴图片会自动保存到 _assets', oninput: onInput, onkeydown: onKey, onpaste: onPaste, ondrop: onDrop });
  el.prev = h('div', { class: 'preview md-body', onclick: onPrevClick });
  el.split = h('div', { class: 'esplit ' + S.mode }, el.ta, el.prev);
  const tb = (ic, tip, fn) => h('button', { class: 'icon-btn', title: tip, onclick: fn }, icon(ic, 18));
  const tx = (label, tip, fn) => h('button', { class: 'icon-btn', title: tip, style: { fontWeight: 700, fontSize: '14px' }, onclick: fn }, label);
  el.toolbar = h('div', { class: 'etoolbar' },
    h('button', { class: 'icon-btn hide-w', title: '返回列表', onclick: closeNote }, icon('back')),
    tx('B', '加粗', () => wrap('**', '**', '粗体')), tx('I', '斜体', () => wrap('*', '*', '斜体')), tx('H', '标题', () => linePre('## ')), tx('“', '引用', () => linePre('> ')),
    tx('•', '列表', () => linePre('- ')), tx('☑', '待办', () => linePre('- [ ] ')), tx('</>', '代码', () => wrap('`', '`', 'code')), tx('🔗', '链接', () => wrap('[', '](https://)', '文字')),
    tx('Σ', '行内公式', () => wrap('$', '$', 'x^2')), tx('∬', '公式块', () => wrap('\n$$\n', '\n$$\n', '\\int_0^1 x\\,dx')), tx('▦', '表格', () => insert('\n| 列1 | 列2 |\n| --- | --- |\n| a | b |\n')),
    tb('image', '插入图片', pickImage), h('span', { class: 'sepv' }),
    h('div', { class: 'seg' }, [['edit', '编辑'], ['split', '分屏'], ['view', '预览']].map(([m, l]) => h('button', { 'data-m': m, class: S.mode === m ? 'on' : '', onclick: () => setMode(m) }, l))),
    el.status);
  el.empty = h('div', { class: 'empty' }, icon('notes', 48), h('p', {}, '选择或新建一篇笔记'), h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { class: 'btn primary', onclick: () => newNote('') }, '新建笔记'), h('button', { class: 'btn', onclick: daily }, '今日日记')));
  el.editor = h('div', { class: 'editor-pane' }, el.empty);
  el.body = h('div', { class: 'editor-pane hidden' },
    el.toolbar,
    h('div', { class: 'etitle' }, el.title, h('button', { class: 'icon-btn', title: '标签与分类', onclick: editTags }, icon('tag')), h('button', { class: 'icon-btn', title: '更多', onclick: (e) => noteMenu(e.currentTarget) }, icon('more'))),
    el.tags, el.split);
  el.wrap = h('div', { class: 'notes-wrap' }, el.side, el.editor, el.body);
  V.append(el.wrap);
  const st = document.getElementById('notes-style') || h('style', { id: 'notes-style' }, '@media(min-width:901px){.hide-w{display:none!important}}');
  document.head.append(st);
}
function setMode(m) { S.mode = m; localStorage.setItem('fs_nmode', m); el.split.className = 'esplit ' + m; $$btn(); if (m !== 'edit') renderPrev(); }
function $$btn() { el.toolbar.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.m === S.mode)); }

async function loadList() {
  try { const [r] = await Promise.all([api('/notes/list'), refreshMeta('notes')]); S.notes = r.notes; S.dirs = r.dirs; } catch (e) { toast(e.message, 'err'); }
  drawFilters(); drawTree();
}
function drawFilters() {
  el.filters.replaceChildren(
    h('button', { class: 'chip ghost' + (S.ftag ? ' on' : ''), onclick: (e) => menu(e.currentTarget, store.tags.length ? [{ label: '全部标签', onclick: () => { S.ftag = null; drawFilters(); drawTree(); } }, '-', ...store.tags.map(t => ({ label: `${t.name} (${t.count})`, onclick: () => { S.ftag = t.id; drawFilters(); drawTree(); } }))] : [{ label: '还没有标签', onclick() { } }]) }, S.ftag ? '# ' + tagById(S.ftag)?.name : '# 标签 ▾'),
    h('button', { class: 'chip ghost' + (S.fcol ? ' on' : ''), onclick: (e) => menu(e.currentTarget, store.cols.length ? [{ label: '全部分类', onclick: () => { S.fcol = null; drawFilters(); drawTree(); } }, '-', ...store.cols.map(c => ({ label: `${colPath(c.id)} (${c.count})`, onclick: () => { S.fcol = c.id; drawFilters(); drawTree(); } }))] : [{ label: '还没有分类', onclick() { } }]) }, S.fcol ? '📁 ' + (colById(S.fcol) ? colPath(S.fcol) : '') : '📁 分类 ▾'));
}
function visibleNotes() {
  let arr = S.notes;
  if (S.ftag) arr = arr.filter(n => n.tags?.includes(S.ftag));
  if (S.fcol) { const set = colDescendants(S.fcol); arr = arr.filter(n => n.cols?.some(c => set.has(c))); }
  return arr;
}
function drawTree() {
  el.tree.replaceChildren();
  if (S.results) {
    if (!S.results.length) el.tree.append(h('div', { class: 'empty' }, '没有找到'));
    S.results.forEach(r => el.tree.append(h('div', { class: 'tree-it' + (r.path === S.cur ? ' active' : ''), style: { flexDirection: 'column', alignItems: 'flex-start', gap: 0 }, onclick: () => openNote(r.path) }, h('b', { class: 'ellipsis', style: { maxWidth: '100%' } }, stem(r.path)), h('span', { class: 'muted ellipsis', style: { fontSize: '12px', maxWidth: '100%' } }, r.snippet || r.path))));
    return;
  }
  const notes = visibleNotes(); const flat = S.ftag || S.fcol;
  if (flat) { notes.sort((a, b) => b.mtime - a.mtime).forEach(n => el.tree.append(noteRow(n, 0, true))); if (!notes.length) el.tree.append(h('div', { class: 'empty' }, '没有符合条件的笔记')); return; }
  const root = { dirs: {}, notes: [] };
  const node = (path) => path.split('/').filter(Boolean).reduce((n, p) => (n.dirs[p] ||= { dirs: {}, notes: [] }), root);
  S.dirs.forEach(d => node(d)); notes.forEach(n => node(dirOf(n.path)).notes.push(n));
  const walk = (n, base, depth) => {
    Object.keys(n.dirs).sort((a, b) => a.localeCompare(b, 'zh')).forEach(name => {
      const p = joinp(base, name), open = S.open.has(p);
      const row = h('div', { class: 'tree-it', style: { paddingLeft: 8 + depth * 14 + 'px' }, onclick: () => { open ? S.open.delete(p) : S.open.add(p); localStorage.setItem('fs_nopen', JSON.stringify([...S.open])); drawTree(); }, oncontextmenu: (e) => { e.preventDefault(); folderMenu(null, p, e.clientX, e.clientY); } },
        h('span', { class: 'tw' + (open ? ' open' : '') }, icon('chev', 14)), icon('folder', 16), h('span', { class: 'grow ellipsis' }, name), h('button', { class: 'icon-btn', style: { width: '26px', height: '26px' }, onclick: (e) => { e.stopPropagation(); folderMenu(e.currentTarget, p); } }, icon('more', 16)));
      el.tree.append(row); if (open) walk(n.dirs[name], p, depth + 1);
    });
    n.notes.sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true })).forEach(nt => el.tree.append(noteRow(nt, depth)));
  };
  walk(root, '', 0);
  if (!S.notes.length && !S.dirs.length) el.tree.append(h('div', { class: 'empty' }, '还没有笔记', h('p', {}, h('button', { class: 'btn primary', onclick: () => newNote('') }, '写第一篇'))));
}
function noteRow(n, depth, showPath) {
  return h('div', { class: 'tree-it' + (n.path === S.cur ? ' active' : ''), style: { paddingLeft: 8 + depth * 14 + 18 + 'px' }, onclick: () => openNote(n.path) },
    icon('text', 16), h('span', { class: 'grow ellipsis' }, stem(n.path), showPath && h('span', { class: 'muted', style: { fontSize: '12px' } }, '  ' + dirOf(n.path))),
    n.tags?.slice(0, 3).map(id => { const t = tagById(id); return t && h('i', { class: 'dot', style: { background: tagColor(t.name, t.color), width: '8px', height: '8px', borderRadius: '50%' } }); }));
}
function folderMenu(anchor, p, x, y) {
  menu(anchor, [{ label: '在此新建笔记', icon: 'plus', onclick: () => newNote(p) }, { label: '新建子文件夹', icon: 'folder', onclick: () => newFolder(p) }, '-',
    { label: '重命名文件夹', icon: 'edit', onclick: async () => { const n = await ask('重命名文件夹', p.split('/').pop()); if (n) try { await api('/fs/rename', { method: 'POST', body: { root: 'notes', path: p, new_name: n } }); S.cur && S.cur.startsWith(p + '/') && (S.cur = null); await loadList(); } catch (e) { toast(e.message, 'err'); } } },
    { label: '删除文件夹', icon: 'trash', danger: true, onclick: async () => { if (await confirmBox(`删除文件夹“${p}”及其中所有笔记?(进入回收站)`, { danger: true, ok: '删除' })) try { await api('/fs/delete', { method: 'POST', body: { root: 'notes', paths: [p] } }); if (S.cur?.startsWith(p + '/')) closeNote(); await loadList(); } catch (e) { toast(e.message, 'err'); } } }], { x, y });
}
function noteMenu(anchor) {
  menu(anchor, [{ label: '标签与分类…', icon: 'tag', onclick: editTags }, { label: '分享…', icon: 'share', onclick: () => shareDialog({ root: 'notes', path: S.cur, name: stem(S.cur) + '.md', is_dir: false }) },
    { label: '移动到文件夹…', icon: 'move', onclick: moveNote }, { label: '下载 .md', icon: 'download', onclick: () => { const a = h('a', { href: rawUrl('notes', S.cur, true) }); document.body.append(a); a.click(); a.remove(); } }, '-',
    { label: '删除笔记', icon: 'trash', danger: true, onclick: delNote }]);
}
async function moveNote() {
  const d = await ask('移动到文件夹', dirOf(S.cur), { label: '相对 notes 目录的路径,留空为根目录;不存在会自动创建' }); if (d == null) return;
  try { await flush(); await api('/fs/text', { method: 'PUT', body: { root: 'notes', path: joinp(d, 'x'), content: '', create_only: true } }).catch(() => { }); await api('/fs/delete', { method: 'POST', body: { root: 'notes', paths: [joinp(d, 'x')], permanent: true } }).catch(() => { });
    const r = await api('/fs/move', { method: 'POST', body: { root: 'notes', paths: [S.cur], dest_root: 'notes', dest_dir: d } }); await loadList(); await openNote(r.paths[0], true); } catch (e) { toast(e.message, 'err'); }
}
async function delNote() {
  if (!await confirmBox(`删除笔记“${stem(S.cur)}”?(进入回收站)`, { danger: true, ok: '删除' })) return;
  try { S.dirty = false; await api('/fs/delete', { method: 'POST', body: { root: 'notes', paths: [S.cur] } }); closeNote(); await loadList(); } catch (e) { toast(e.message, 'err'); }
}
async function newFolder(base) { const n = await ask('新建文件夹', '', { placeholder: '文件夹名称' }); if (!n) return; try { await api('/fs/mkdir', { method: 'POST', body: { root: 'notes', path: joinp(base, n) } }); if (base) S.open.add(base); S.open.add(joinp(base, n)); await loadList(); } catch (e) { toast(e.message, 'err'); } }
async function newNote(base) {
  const n = await ask('新建笔记', '', { placeholder: '笔记标题' }); if (!n) return;
  const path = joinp(base, n.replace(/[\/\\]/g, '-') + '.md');
  try { await api('/fs/text', { method: 'PUT', body: { root: 'notes', path, content: `# ${n}\n\n`, create_only: true } }); if (base) S.open.add(base); await loadList(); await openNote(path, true, true); } catch (e) { toast(e.message, 'err'); }
}
async function daily() {
  const d = todayStr(), path = `日记/${d}.md`;
  if (!S.notes.some(n => n.path === path)) { try { await api('/fs/text', { method: 'PUT', body: { root: 'notes', path, content: `# ${d}\n\n## 今日记录\n\n`, create_only: true } }); } catch (e) { if (e.status !== 409) return toast(e.message, 'err'); } S.open.add('日记'); await loadList(); }
  openNote(path, true, true);
}

async function openNote(path, silent, focus) {
  await flush();
  try {
    const r = await api('/fs/text', { query: { root: 'notes', path } });
    S.cur = path; S.text = r.content; S.mtime = r.mtime; S.dirty = false; S.writable = r.writable;
    el.ta.value = r.content; el.title.value = stem(path); el.status.textContent = '已保存';
    el.editor.classList.add('hidden'); el.body.classList.remove('hidden'); el.wrap.classList.add('in-editor');
    if (location.hash !== '#/notes/' + path.split('/').map(encodeURIComponent).join('/')) history.replaceState(null, '', '#/notes/' + path.split('/').map(encodeURIComponent).join('/'));
    let acc = ''; dirOf(path).split('/').filter(Boolean).forEach(p => { acc = joinp(acc, p); S.open.add(acc); });
    drawTags(); drawTree(); renderPrev(); if (focus) { el.ta.focus(); el.ta.setSelectionRange(el.ta.value.length, el.ta.value.length); }
  } catch (e) { toast(e.message, 'err'); }
}
function closeNote() { flush(); S.cur = null; el.body.classList.add('hidden'); el.editor.classList.remove('hidden'); el.wrap.classList.remove('in-editor'); history.replaceState(null, '', '#/notes'); drawTree(); }
function curEntry() { const n = S.notes.find(x => x.path === S.cur); return n ? { ...n } : { root: 'notes', path: S.cur, name: stem(S.cur) + '.md', tags: [], cols: [] }; }
function drawTags() {
  const n = curEntry();
  el.tags.replaceChildren(...(n.tags || []).map(id => tagById(id)).filter(Boolean).map(t => h('span', { class: 'chip', style: { background: tagColor(t.name, t.color) } }, '#' + t.name)),
    ...(n.cols || []).map(id => colById(id)).filter(Boolean).map(c => h('span', { class: 'chip ghost' }, '📁 ' + colPath(c.id))),
    !(n.tags?.length || n.cols?.length) && h('span', { class: 'muted', style: { fontSize: '13px', cursor: 'pointer' }, onclick: editTags }, '+ 添加标签 / 分类'));
}
function editTags() { if (!S.cur) return; flush().then(() => tagDialog([curEntry()], async () => { await loadList(); drawTags(); })); }
async function renameCur() {
  if (!S.cur) return; const n = el.title.value.trim().replace(/[\/\\]/g, '-'); if (!n || n === stem(S.cur)) { el.title.value = stem(S.cur); return; }
  await flush(); const ext = S.cur.match(/\.(md|markdown|txt)$/i)?.[0] || '.md';
  try { const r = await api('/fs/rename', { method: 'POST', body: { root: 'notes', path: S.cur, new_name: n + ext } }); S.cur = r.path; await loadList(); history.replaceState(null, '', '#/notes/' + r.path.split('/').map(encodeURIComponent).join('/')); } catch (e) { toast(e.message, 'err'); el.title.value = stem(S.cur); }
}

// ---- 编辑与保存 ----
const autosave = debounce(() => save(), 900), renderSoon = debounce(() => renderPrev(), 160);
function onInput() { S.text = el.ta.value; S.dirty = true; el.status.textContent = '未保存…'; autosave(); if (S.mode !== 'edit') renderSoon(); }
async function save() {
  if (!S.cur || !S.dirty || S.saving) return; S.saving = true; const text = S.text, path = S.cur;
  try { const r = await api('/fs/text', { method: 'PUT', body: { root: 'notes', path, content: text, mtime: S.mtime } }); S.mtime = r.mtime; if (S.text === text) { S.dirty = false; el.status.textContent = '已保存 ' + new Date().toTimeString().slice(0, 5); } else { S.saving = false; return save(); } }
  catch (e) { el.status.textContent = '保存失败'; toast(e.message, 'err', 4000); }
  S.saving = false;
}
async function flush() { autosave.flush && clearTimeout(0); if (S && S.dirty) { await save(); } }
function onKey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'b') { e.preventDefault(); wrap('**', '**', '粗体'); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'i') { e.preventDefault(); wrap('*', '*', '斜体'); return; }
  if (e.key === 'Tab') { e.preventDefault(); insert('    '); return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { // 列表续写
    const t = el.ta, pos = t.selectionStart, ls = t.value.lastIndexOf('\n', pos - 1) + 1, line = t.value.slice(ls, pos);
    const m = /^(\s*)([-*+] \[[ x]\] |[-*+] |\d+\. |> )/.exec(line);
    if (m) { e.preventDefault(); if (line.trim() === m[2].trim()) { t.setRangeText('', ls, pos, 'end'); } else { let p = m[2].replace(/\[x\]/, '[ ]'); const num = /^(\d+)\. $/.exec(p); if (num) p = (+num[1] + 1) + '. '; insert('\n' + m[1] + p); } onInput(); }
  }
}
function insert(s) { const t = el.ta; t.setRangeText(s, t.selectionStart, t.selectionEnd, 'end'); t.focus(); onInput(); }
function wrap(a, b, ph) { const t = el.ta, s = t.selectionStart, e = t.selectionEnd, sel = t.value.slice(s, e) || ph; t.setRangeText(a + sel + b, s, e, 'end'); t.setSelectionRange(s + a.length, s + a.length + sel.length); t.focus(); onInput(); }
function linePre(p) { const t = el.ta, ls = t.value.lastIndexOf('\n', t.selectionStart - 1) + 1; t.setRangeText(p, ls, ls, 'end'); t.focus(); onInput(); }

async function uploadImage(file) {
  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  const name = `img-${Date.now().toString(36)}.${ext}`;
  const r = await fetch(`/api/upload/direct?root=notes&dir=_assets&name=${encodeURIComponent(name)}`, { method: 'PUT', body: file, credentials: 'same-origin' });
  const j = await r.json(); if (!r.ok) throw new Error(j.error);
  const depth = dirOf(S.cur).split('/').filter(Boolean).length;
  insert(`![](${'../'.repeat(depth)}_assets/${j.name})\n`);
}
function pickImage() { const i = h('input', { type: 'file', accept: 'image/*', multiple: true }); i.onchange = async () => { for (const f of i.files) try { await uploadImage(f); } catch (e) { toast(e.message, 'err'); } }; i.click(); }
async function onPaste(e) { const fs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/')); if (!fs.length) return; e.preventDefault(); for (const f of fs) try { await uploadImage(f); } catch (er) { toast(er.message, 'err'); } }
async function onDrop(e) { const fs = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/')); if (!fs.length) return; e.preventDefault(); for (const f of fs) try { await uploadImage(f); } catch (er) { toast(er.message, 'err'); } }

// ---- 渲染 ----
let rseq = 0;
export async function renderMarkdown(text, basePath, target) {
  await libs();
  const html = window.DOMPurify.sanitize(window.marked.parse(text), { ADD_ATTR: ['data-wiki'], FORBID_TAGS: ['style', 'form'], ALLOW_DATA_ATTR: false });
  const tpl = document.createElement('template'); tpl.innerHTML = html;
  tpl.content.querySelectorAll('img').forEach(im => { const s = im.getAttribute('src') || ''; if (s && !/^(https?:|data:|blob:|\/)/i.test(s)) im.src = rawUrl('notes', resolveRel(dirOf(basePath), decodeURI(s))); im.loading = 'lazy'; });
  tpl.content.querySelectorAll('a[href]').forEach(a => { if (/^https?:/i.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } });
  tpl.content.querySelectorAll('a.wikilink').forEach(a => { const t = a.dataset.wiki.toLowerCase(); const hit = (S?.notes || []).find(n => stem(n.path).toLowerCase() === t || n.path.toLowerCase() === t + '.md'); if (hit) a.dataset.path = hit.path; else a.classList.add('missing'); });
  tpl.content.querySelectorAll('input[type=checkbox]').forEach(c => { c.disabled = true; });
  target.replaceChildren(tpl.content);
}
async function renderPrev() { const my = ++rseq; if (!S.cur) return; const top = el.prev.scrollTop; try { await renderMarkdown(S.text, S.cur, el.prev); if (my === rseq) el.prev.scrollTop = top; } catch (e) { el.prev.textContent = '预览加载失败:' + e.message; } }
async function onPrevClick(e) {
  const a = e.target.closest('a.wikilink'); if (!a) return; e.preventDefault();
  if (a.dataset.path) return openNote(a.dataset.path);
  const n = a.dataset.wiki; if (await confirmBox(`笔记“${n}”不存在,现在创建?`, { ok: '创建' })) { const path = dirOf(S.cur) ? joinp(dirOf(S.cur), n + '.md') : n + '.md'; try { await api('/fs/text', { method: 'PUT', body: { root: 'notes', path, content: `# ${n}\n\n`, create_only: true } }); await loadList(); openNote(path, true, true); } catch (er) { toast(er.message, 'err'); } }
}
