// 文件页:浏览/搜索/上传/预览/重命名/移动复制/删除/分享/标签分类
import { $, h, icon, fill, api, rawUrl, toast, modal, ask, confirmBox, menu, fmtSize, fmtTime, fmtDateTime, kindOf, isText, tagColor, debounce, copyText } from './util.js';
import { store, refreshMeta, tagById, colById, colTree, colPath } from './store.js';
import * as uploader from './upload.js';
import { tagDialog } from './tagdlg.js';

let V, st, listEl, crumbEl, sideEl, selBar, toolbar, onUp, dragCount = 0, dz, keyH;
const prefs = { view: localStorage.getItem('fs_view') || 'list', sort: localStorage.getItem('fs_sort') || 'name' };
const isWritable = (root) => !!store.session.roots.find(r => r.name === root)?.writable;
const joinp = (a, b) => (a ? a + '/' + b : b);
const parentp = (p) => p.split('/').slice(0, -1).join('/');

export async function mount(view, params) {
  V = view; st = { mode: 'dir', root: 'files', path: '', entries: [], sel: new Set(), q: '', selMode: false, loading: true };
  build();
  onUp = (e) => { if (st.mode === 'dir' && e.detail.root === st.root) load(); };
  window.addEventListener('fs:uploaded', onUp);
  window.addEventListener('dragenter', dragIn); window.addEventListener('dragleave', dragOut); window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); }); window.addEventListener('drop', dropH);
  keyH = (e) => { if (e.key === 'Escape' && st.sel.size && !document.querySelector('.overlay,.viewer')) { st.sel.clear(); st.selMode = false; paint(); } };
  window.addEventListener('keydown', keyH);
  await navigate(params);
  return { unmount() { window.removeEventListener('fs:uploaded', onUp); window.removeEventListener('dragenter', dragIn); window.removeEventListener('dragleave', dragOut); window.removeEventListener('drop', dropH); window.removeEventListener('keydown', keyH); } };
}
export function update(params) { navigate(params); }

function dragIn(e) { if (!e.dataTransfer?.types?.includes('Files') || st.mode !== 'dir' || !isWritable(st.root)) return; dragCount++; if (!dz) { dz = h('div', { class: 'dropzone' }, '松开以上传到当前目录'); document.body.append(dz); } }
function dragOut() { dragCount = Math.max(0, dragCount - 1); if (!dragCount && dz) { dz.remove(); dz = null; } }
function dropH(e) { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); dragCount = 0; if (dz) { dz.remove(); dz = null; } if (st.mode === 'dir' && isWritable(st.root)) uploader.add([...e.dataTransfer.files], st.root, st.path); }

async function navigate(params) {
  st.sel.clear(); st.selMode = false; st.q = '';
  const [a, b, ...rest] = params;
  if (a === '@tag' || a === '@col') { st.mode = a === '@tag' ? 'tag' : 'col'; st.id = +b; }
  else { st.mode = 'dir'; st.root = a || st.root || 'files'; st.path = [b, ...rest].filter(x => x != null && x !== '').join('/'); if (!store.session.roots.find(r => r.name === st.root)) st.root = 'files'; }
  await Promise.all([load(), refreshMeta('files').then(drawSide)]);
}
const go = (root, path = '') => { location.hash = '#/files/' + encodeURIComponent(root) + (path ? '/' + path.split('/').map(encodeURIComponent).join('/') : ''); };

function build() {
  sideEl = h('aside', { class: 'side' });
  crumbEl = h('div', { class: 'crumbs' });
  const search = h('input', { class: 'input', placeholder: '搜索当前目录…', oninput: debounce((e) => { st.q = e.target.value.trim(); load(); }, 300) });
  toolbar = h('div', { class: 'topbar' },
    h('button', { class: 'icon-btn hide-d', id: 'sidebtn', onclick: () => toggleSide(true) }, icon('menu')),
    crumbEl,
    h('div', { class: 'search hide-m' }, icon('search', 16), search),
    h('button', { class: 'icon-btn', title: '视图', onclick: () => { prefs.view = prefs.view === 'list' ? 'grid' : 'list'; localStorage.setItem('fs_view', prefs.view); paint(); } }, icon('grid')),
    h('button', { class: 'icon-btn', title: '排序', onclick: (e) => menu(e.currentTarget, [['name', '名称'], ['mtime', '修改时间'], ['size', '大小']].map(([k, l]) => ({ label: (prefs.sort === k ? '✓ ' : '') + l, onclick: () => { prefs.sort = k; localStorage.setItem('fs_sort', k); paint(); } }))) }, icon('list')),
    h('button', { class: 'icon-btn', title: '多选', onclick: () => { st.selMode = !st.selMode; if (!st.selMode) st.sel.clear(); paint(); } }, icon('check')),
    h('button', { class: 'btn primary hide-m', id: 'upbtn', onclick: (e) => upMenu(e.currentTarget) }, icon('upload', 16), '上传'));
  listEl = h('div', { class: 'list' });
  selBar = h('div', { class: 'selbar hidden' });
  const fab = h('div', { class: 'fab' }, h('button', { class: 'btn primary hide-d', onclick: (e) => upMenu(e.currentTarget) }, icon('plus', 18), '上传'));
  const mask = h('div', { class: 'side-mask hidden', onclick: () => toggleSide(false) });
  V.append(h('div', { class: 'files-wrap' }, mask, sideEl, h('div', { class: 'content' }, toolbar, listEl, selBar, fab)));
  const style = document.getElementById('files-style') || h('style', { id: 'files-style' }, '@media(min-width:761px){.hide-d{display:none!important}}');
  document.head.append(style);
}
function toggleSide(open) { sideEl.classList.toggle('open', open); $('.side-mask', V).classList.toggle('hidden', !open); }

function upMenu(anchor) {
  if (st.mode !== 'dir') return toast('请先进入一个目录再上传', 'err');
  if (!isWritable(st.root)) return toast('该目录为只读挂载', 'err');
  menu(anchor, [
    { label: '上传文件', icon: 'file', onclick: () => uploader.pick({ onfiles: (f) => uploader.add(f, st.root, st.path) }) },
    { label: '上传文件夹', icon: 'folder', onclick: () => uploader.pick({ folder: true, onfiles: (f) => uploader.add(f, st.root, st.path) }) },
    '-', { label: '新建文件夹', icon: 'plus', onclick: newFolder }, { label: '新建文本文件', icon: 'text', onclick: newText }]);
}

function drawSide() {
  fill(sideEl,
    h('h4', {}, '位置'),
    store.session.roots.map(r => h('a', { class: 'it' + (st.mode === 'dir' && st.root === r.name ? ' active' : ''), href: '#/files/' + r.name, onclick: () => toggleSide(false) }, icon(r.kind === 'mount' ? 'folder' : 'files', 18), r.label, !r.writable && h('span', { class: 'n' }, '只读'))),
    h('h4', {}, '分类'),
    store.cols.length ? colList(null) : h('div', { class: 'muted', style: { padding: '4px 10px', fontSize: '13px' } }, '用「标签与分类」把文件归入多个虚拟文件夹'),
    h('h4', {}, '标签'),
    store.tags.length ? store.tags.map(t => h('a', { class: 'it' + (st.mode === 'tag' && st.id === t.id ? ' active' : ''), href: '#/files/@tag/' + t.id, onclick: () => toggleSide(false) }, h('i', { class: 'dot', style: { background: tagColor(t.name, t.color) } }), t.name, h('span', { class: 'n' }, t.count))) : h('div', { class: 'muted', style: { padding: '4px 10px', fontSize: '13px' } }, '暂无标签'));
}
function colList(pid) {
  const kids = colTree(pid); if (!kids.length) return null;
  return h('div', { class: pid == null ? '' : 'sub' }, kids.map(c => h('div', {}, h('a', { class: 'it' + (st.mode === 'col' && st.id === c.id ? ' active' : ''), href: '#/files/@col/' + c.id, onclick: () => toggleSide(false) }, icon('folder', 16), c.name, h('span', { class: 'n' }, c.count)), colList(c.id))));
}

const afterTag = () => { load(); refreshMeta('files').then(drawSide); };
async function load() {
  st.loading = true; paint();
  try {
    if (st.mode === 'dir') {
      if (st.q) { const r = await api('/fs/search', { query: { root: st.root, path: st.path, q: st.q } }); st.entries = r.entries; st.writable = isWritable(st.root); }
      else { const r = await api('/fs/list', { query: { root: st.root, path: st.path } }); st.entries = r.entries; st.writable = r.writable; }
    } else {
      const r = await api('/items', { query: st.mode === 'tag' ? { tag: st.id, scope: 'files' } : { collection: st.id, scope: 'files' } }); st.entries = r.entries; st.writable = false;
    }
  } catch (e) { st.entries = []; toast(e.message, 'err'); }
  st.loading = false; paint();
}

function sorted() {
  const k = prefs.sort; const arr = [...st.entries];
  arr.sort((a, b) => (b.is_dir - a.is_dir) || (k === 'size' ? b.size - a.size : k === 'mtime' ? b.mtime - a.mtime : a.name.localeCompare(b.name, 'zh', { numeric: true, sensitivity: 'base' })));
  return arr;
}

function paint() {
  // 面包屑
  crumbEl.replaceChildren();
  if (st.mode === 'dir') {
    const r = store.session.roots.find(x => x.name === st.root);
    crumbEl.append(h('button', { class: 'crumb', onclick: () => go(st.root) }, r ? r.label : st.root));
    let acc = ''; st.path.split('/').filter(Boolean).forEach(p => { acc = joinp(acc, p); const a = acc; crumbEl.append(icon('chev', 14), h('button', { class: 'crumb', onclick: () => go(st.root, a) }, p)); });
    if (st.q) crumbEl.append(icon('chev', 14), h('span', { class: 'crumb' }, `搜索“${st.q}”`));
  } else {
    crumbEl.append(h('span', { class: 'crumb' }, st.mode === 'tag' ? '标签: ' + (tagById(st.id)?.name || '') : '分类: ' + (colById(st.id) ? colPath(st.id) : '')));
  }
  listEl.replaceChildren();
  if (st.loading) { listEl.append(h('div', { class: 'spinner' })); return drawSel(); }
  const arr = sorted();
  if (!arr.length) listEl.append(h('div', { class: 'empty' }, icon('folder', 44), h('p', {}, st.q ? '没有匹配的文件' : st.mode === 'dir' ? '这里还是空的' : '没有内容'), st.mode === 'dir' && st.writable && !st.q ? h('button', { class: 'btn primary', onclick: (e) => upMenu(e.currentTarget) }, '上传文件') : null));
  else if (prefs.view === 'grid') listEl.append(h('div', { class: 'grid' }, arr.map(gcard)));
  else arr.forEach(e => listEl.append(row(e)));
  drawSel();
}

function thumb(e, big) {
  const k = kindOf(e.name, e.is_dir);
  if (k === 'image' && e.size < 4 * 1024 * 1024 && !e.name.toLowerCase().endsWith('.svg')) return h('img', { src: rawUrl(e.root, e.path), loading: 'lazy', decoding: 'async', alt: '' });
  return icon(k, big ? 34 : 20);
}
function tagDots(e) { return e.tags?.length ? h('span', { class: 'tagdots' }, e.tags.map(id => { const t = tagById(id); return t && h('i', { title: t.name, style: { background: tagColor(t.name, t.color) } }); })) : null; }
const key = (e) => e.root + '\u0000' + e.path;
let pressT;
function bindEntry(el, e) {
  el.addEventListener('click', (ev) => {
    if (ev.target.closest('.more')) return;
    if (st.selMode || ev.ctrlKey || ev.metaKey) { toggleSel(e); return; }
    openEntry(e);
  });
  el.addEventListener('contextmenu', (ev) => { ev.preventDefault(); entryMenu(null, e, ev.clientX, ev.clientY); });
  el.addEventListener('touchstart', () => { pressT = setTimeout(() => { st.selMode = true; toggleSel(e); navigator.vibrate?.(15); }, 500); }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach(n => el.addEventListener(n, () => clearTimeout(pressT), { passive: true }));
}
function toggleSel(e) { const k = key(e); st.sel.has(k) ? st.sel.delete(k) : st.sel.add(k); if (!st.sel.size) st.selMode = false; paint(); }
function row(e) {
  const sel = st.sel.has(key(e));
  const el = h('div', { class: 'frow' + (sel ? ' sel' : '') },
    st.selMode && h('div', { class: 'check' }, sel && icon('check', 14)),
    h('div', { class: 'fico ' + kindOf(e.name, e.is_dir) }, thumb(e)),
    h('div', { class: 'grow' }, h('div', { class: 'fname ellipsis' }, e.name),
      h('div', { class: 'fmeta' }, e.is_dir ? '文件夹' : fmtSize(e.size), h('span', {}, fmtTime(e.mtime)), (st.mode !== 'dir' || st.q) && h('span', { class: 'ellipsis' }, `${e.root}/${e.path}`), tagDots(e), e.cols?.length ? h('span', { title: e.cols.map(colPath).join('\n') }, `📁${e.cols.length}`) : null)),
    h('button', { class: 'icon-btn more', onclick: (ev) => { ev.stopPropagation(); entryMenu(ev.currentTarget, e); } }, icon('more')));
  bindEntry(el, e); return el;
}
function gcard(e) {
  const sel = st.sel.has(key(e));
  const el = h('div', { class: 'gcard' + (sel ? ' sel' : '') }, h('div', { class: 'gthumb' }, thumb(e, true)), h('div', { class: 'gname ellipsis' }, e.name));
  bindEntry(el, e); return el;
}
function drawSel() {
  const n = st.sel.size; selBar.classList.toggle('hidden', !n); if (!n) return;
  const ents = selected(); const w = ents.every(e => isWritable(e.root));
  fill(selBar, h('span', { style: { padding: '0 6px', fontWeight: 600 } }, `已选 ${n}`),
    h('button', { class: 'btn sm', onclick: () => { st.entries.forEach(e => st.sel.add(key(e))); paint(); } }, '全选'),
    h('button', { class: 'btn sm', onclick: () => tagDialog(ents, afterTag) }, icon('tag', 14), '标签/分类'),
    h('button', { class: 'btn sm', onclick: () => moveDialog(ents, true) }, icon('copy', 14), '复制'),
    w && h('button', { class: 'btn sm', onclick: () => moveDialog(ents, false) }, icon('move', 14), '移动'),
    w && h('button', { class: 'btn sm danger', onclick: () => del(ents) }, icon('trash', 14), '删除'),
    h('button', { class: 'icon-btn', onclick: () => { st.sel.clear(); st.selMode = false; paint(); } }, icon('x', 16)));
}
const selected = () => st.entries.filter(e => st.sel.has(key(e)));

function entryMenu(anchor, e, x, y) {
  const w = isWritable(e.root); const k = kindOf(e.name, e.is_dir); const ext = e.name.split('.').pop().toLowerCase();
  const items = [
    { label: e.is_dir ? '打开' : '预览', icon: 'eye', onclick: () => openEntry(e) },
    !e.is_dir && { label: '下载', icon: 'download', onclick: () => dl(e) },
    { label: '分享链接…', icon: 'share', onclick: () => shareDialog(e) },
    { label: '标签与分类…', icon: 'tag', onclick: () => tagDialog([e], afterTag) },
    ['txt', 'epub', 'pdf'].includes(ext) && !e.is_dir && { label: e.book ? '在阅读器中打开' : '加入书架', icon: 'reader', onclick: async () => { try { await api('/books/add', { method: 'POST', body: { root: e.root, path: e.path } }); toast('已加入书架', 'ok'); location.hash = '#/reader'; } catch (er) { toast(er.message, 'err'); } } },
    (st.mode !== 'dir' || st.q) && { label: '打开所在目录', icon: 'folder', onclick: () => go(e.root, parentp(e.path)) },
    '-',
    w && { label: '重命名', icon: 'edit', onclick: () => rename(e) },
    { label: '复制到…', icon: 'copy', onclick: () => moveDialog([e], true) },
    w && { label: '移动到…', icon: 'move', onclick: () => moveDialog([e], false) },
    w && '-', w && { label: '删除', icon: 'trash', danger: true, onclick: () => del([e]) }];
  menu(anchor, items, { x, y });
}
function dl(e) { const a = h('a', { href: rawUrl(e.root, e.path, true), download: e.name }); document.body.append(a); a.click(); a.remove(); }

async function newFolder() { const n = await ask('新建文件夹', '', { placeholder: '文件夹名称' }); if (!n) return; try { await api('/fs/mkdir', { method: 'POST', body: { root: st.root, path: joinp(st.path, n) } }); load(); } catch (e) { toast(e.message, 'err'); } }
async function newText() { const n = await ask('新建文本文件', 'untitled.txt', { placeholder: '文件名(含扩展名)' }); if (!n) return; try { await api('/fs/text', { method: 'PUT', body: { root: st.root, path: joinp(st.path, n), content: '', create_only: true } }); load(); } catch (e) { toast(e.message, 'err'); } }
async function rename(e) { const n = await ask('重命名', e.name); if (!n || n === e.name) return; try { await api('/fs/rename', { method: 'POST', body: { root: e.root, path: e.path, new_name: n } }); load(); } catch (er) { toast(er.message, 'err'); } }
async function del(ents) {
  const perm = ents.some(e => store.session.roots.find(r => r.name === e.root)?.kind === 'mount');
  if (!await confirmBox(`确定删除 ${ents.length === 1 ? '“' + ents[0].name + '”' : ents.length + ' 项'}?` + (perm ? '\n⚠ 挂载目录没有回收站,将永久删除。' : '\n文件会先进入回收站(data/.system/trash,保留 30 天)。'), { danger: true, ok: '删除' })) return;
  try { const by = {}; ents.forEach(e => (by[e.root] ||= []).push(e.path)); for (const [root, paths] of Object.entries(by)) await api('/fs/delete', { method: 'POST', body: { root, paths } }); st.sel.clear(); st.selMode = false; toast('已删除', 'ok'); load(); refreshMeta('files').then(drawSide); } catch (e) { toast(e.message, 'err'); }
}

function moveDialog(ents, copy) {
  let root = ents[0].root, dir = st.mode === 'dir' ? st.path : parentp(ents[0].path);
  const wr = store.session.roots.filter(r => r.writable); if (!wr.some(r => r.name === root)) { root = wr[0].name; dir = ''; }
  const box = h('div', {}); const crumbs = h('div', { class: 'row wrap', style: { marginBottom: '8px' } });
  const sel = h('select', { class: 'input', onchange: () => { root = sel.value; dir = ''; draw(); } }, wr.map(r => h('option', { value: r.name, selected: r.name === root }, r.label)));
  async function draw() {
    crumbs.replaceChildren(h('button', { class: 'chip ghost', onclick: () => { dir = ''; draw(); } }, '根'), ...dir.split('/').filter(Boolean).map((p, i, a) => h('button', { class: 'chip ghost', onclick: () => { dir = a.slice(0, i + 1).join('/'); draw(); } }, p)));
    box.replaceChildren(h('div', { class: 'spinner' }));
    try { const r = await api('/fs/list', { query: { root, path: dir } }); const ds = r.entries.filter(e => e.is_dir).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      box.replaceChildren(...(ds.length ? ds.map(d => h('div', { class: 'frow', onclick: () => { dir = d.path; draw(); } }, h('div', { class: 'fico folder' }, icon('folder')), h('span', { class: 'grow' }, d.name))) : [h('div', { class: 'muted', style: { padding: '14px' } }, '没有子文件夹')])); } catch (e) { box.replaceChildren(h('div', { class: 'muted' }, e.message)); }
  }
  modal({ title: (copy ? '复制' : '移动') + ` ${ents.length} 项到…`, body: h('div', {}, sel, h('div', { style: { height: '8px' } }), crumbs, h('div', { style: { maxHeight: '38dvh', overflow: 'auto' } }, box)), actions: [{ label: '取消' }, { label: `${copy ? '复制' : '移动'}到此处`, primary: true, onclick: async () => {
    try { const by = {}; ents.forEach(e => (by[e.root] ||= []).push(e.path)); for (const [src, paths] of Object.entries(by)) await api('/fs/move', { method: 'POST', body: { root: src, paths, dest_root: root, dest_dir: dir, copy } });
      toast(copy ? '已复制' : '已移动', 'ok'); st.sel.clear(); st.selMode = false; load(); } catch (e) { toast(e.message, 'err'); return false; } } }] });
  draw();
}

// ---- 分享 ----
export function shareDialog(e) {
  const exp = h('select', { class: 'input' }, [['3600', '1 小时'], ['86400', '1 天'], ['604800', '7 天'], ['2592000', '30 天'], ['0', '永久有效']].map(([v, l], i) => h('option', { value: v, selected: i === 2 }, l)));
  const max = h('input', { class: 'input', type: 'number', min: 0, placeholder: '不限制', inputmode: 'numeric' });
  const spd = h('input', { class: 'input', type: 'number', min: 0, placeholder: '不限速', inputmode: 'numeric' });
  const key = h('input', { class: 'input', placeholder: '留空=无需密钥' });
  const gen = h('button', { class: 'btn sm', onclick: () => { const a = new Uint8Array(4); crypto.getRandomValues(a); key.value = [...a].map(x => x.toString(36).padStart(2, '0')).join('').slice(0, 6); } }, '随机');
  const body = h('div', {}, h('p', { class: 'muted ellipsis' }, (e.is_dir ? '文件夹:' : '文件:') + e.name),
    h('label', { class: 'lbl' }, '有效期'), exp, h('label', { class: 'lbl' }, '最多下载次数'), max, h('label', { class: 'lbl' }, '限速(KB/s,对每个下载连接生效)'), spd,
    h('label', { class: 'lbl' }, '访问密钥(可选)'), h('div', { class: 'row' }, key, gen));
  modal({ title: '创建分享链接', body, actions: [{ label: '取消' }, { label: '生成链接', primary: true, keep: true, onclick: async (ev, close) => {
    try {
      const k = key.value.trim();
      const r = await api('/shares', { method: 'POST', body: { root: e.root, path: e.path, expires_in: +exp.value || null, max_downloads: +max.value || null, speed_kbps: +spd.value || null, key: k || null } });
      close(); showShare(r, k, e);
    } catch (er) { toast(er.message, 'err'); }
  } }] });
}
export function showShare(r, k, e) {
  const page = location.origin + r.url, direct = location.origin + r.direct + (k ? '?key=' + encodeURIComponent(k) : '');
  const line = (label, v) => h('div', {}, h('label', { class: 'lbl' }, label), h('div', { class: 'row' }, h('input', { class: 'input', readOnly: true, value: v, onfocus: (ev) => ev.target.select() }), h('button', { class: 'btn', onclick: () => copyText(v) }, icon('copy', 16))));
  modal({ title: '分享已创建', body: h('div', {}, line('分享页面(对方可预览/下载)', page + (k ? '' : '')), !e.is_dir && line('直链(可用于 curl / 下载器)', direct), k && h('p', {}, '访问密钥:', h('b', {}, ' ' + k), h('button', { class: 'btn sm', style: { marginLeft: '8px' }, onclick: () => copyText(k) }, '复制'))), actions: [{ label: '完成', primary: true }] });
}

// ---- 预览 ----
function openEntry(e) {
  if (e.is_dir) return go(e.root, e.path);
  const k = kindOf(e.name);
  const sibs = sorted().filter(x => !x.is_dir && ['image', 'video', 'audio'].includes(kindOf(x.name)) && kindOf(x.name) === k);
  if (['image', 'video', 'audio', 'text'].includes(k) || e.name.toLowerCase().endsWith('.pdf')) return preview(e, sibs);
  if (['epub'].includes(e.name.split('.').pop().toLowerCase())) return entryMenu(null, e, innerWidth / 2 - 80, innerHeight / 2 - 100);
  dl(e);
}
function preview(e, sibs) {
  let idx = Math.max(0, sibs.findIndex(x => key(x) === key(e))); let cur = e;
  const title = h('div', { class: 'grow ellipsis', style: { fontWeight: 600 } });
  const body = h('div', { class: 'vbody' });
  const bar = h('div', { class: 'vbar' }, h('button', { class: 'icon-btn', onclick: close }, icon('x')), title,
    h('button', { class: 'icon-btn', title: '分享', onclick: () => shareDialog(cur) }, icon('share')), h('button', { class: 'icon-btn', title: '下载', onclick: () => dl(cur) }, icon('download')));
  const ov = h('div', { class: 'viewer' }, bar, body);
  function close() { document.removeEventListener('keydown', kd); history.state?.pv && 0; ov.remove(); }
  function kd(ev) { if (ev.key === 'Escape') close(); if (ev.key === 'ArrowRight') step(1); if (ev.key === 'ArrowLeft') step(-1); }
  function step(d) { if (sibs.length < 2) return; idx = (idx + d + sibs.length) % sibs.length; show(sibs[idx]); }
  async function show(x) {
    cur = x; title.textContent = x.name; body.replaceChildren(); const k = kindOf(x.name); const url = rawUrl(x.root, x.path);
    if (k === 'image') body.append(h('img', { class: 'pv', src: url, alt: x.name }));
    else if (k === 'video') body.append(h('video', { src: url, controls: true, autoplay: true, playsInline: true }));
    else if (k === 'audio') body.append(h('div', { style: { textAlign: 'center' } }, icon('audio', 64), h('p', {}, x.name), h('audio', { src: url, controls: true, autoplay: true })));
    else if (x.name.toLowerCase().endsWith('.pdf')) { body.append(h('div', { class: 'empty', style: { color: '#fff' } }, h('p', {}, 'PDF 请使用阅读器打开(支持进度记忆)'), h('button', { class: 'btn primary', onclick: async () => { try { await api('/books/add', { method: 'POST', body: { root: x.root, path: x.path } }); close(); location.hash = '#/reader'; } catch (er) { toast(er.message, 'err'); } } }, '加入书架并阅读'))); }
    else {
      body.append(h('div', { class: 'spinner' }));
      try { const r = await api('/fs/text', { query: { root: x.root, path: x.path } }); const pre = h('pre', { class: 'code' }, r.content); body.replaceChildren(pre);
        if (r.writable) { const eb = h('button', { class: 'btn sm', style: { position: 'absolute', right: '14px', top: '10px', zIndex: 2 }, onclick: () => editText(x, r, body) }, icon('edit', 14), '编辑'); body.append(eb); }
      } catch (er) { body.replaceChildren(h('div', { class: 'empty', style: { color: '#fff' } }, er.message, h('p', {}, h('button', { class: 'btn', onclick: () => dl(x) }, '下载文件')))); }
    }
    if (sibs.length > 1 && !body.querySelector('.nav') && ['image', 'video', 'audio'].includes(k)) body.append(h('button', { class: 'icon-btn nav l', onclick: () => step(-1) }, icon('back')), h('button', { class: 'icon-btn nav r', onclick: () => step(1) }, icon('chev')));
  }
  document.addEventListener('keydown', kd); document.body.append(ov); show(e);
}
function editText(x, r, body) {
  const ta = h('textarea', { class: 'input', style: { height: '100%', fontFamily: 'var(--mono)', background: '#12141b', color: '#dfe3ee', border: 0, borderRadius: 0 } }); ta.value = r.content;
  const save = h('button', { class: 'btn primary sm', style: { position: 'absolute', right: '14px', top: '10px', zIndex: 2 }, onclick: async () => { try { const o = await api('/fs/text', { method: 'PUT', body: { root: x.root, path: x.path, content: ta.value, mtime: r.mtime } }); r.mtime = o.mtime; toast('已保存', 'ok'); } catch (e) { toast(e.message, 'err'); } } }, '保存');
  body.replaceChildren(ta, save); ta.focus();
}
