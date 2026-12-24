// 阅读页:书架(标签/分类/进度) + 阅读器(TXT/EPUB 滚动阅读,PDF 用 pdf.js);点击左右区域翻页、中间呼出菜单,类似 Legado
import { $, h, icon, fill, api, rawUrl, toast, menu, confirmBox, debounce, loadScript, fmtTime } from './util.js';
import { store, refreshMeta, tagById, colById, colPath, colDescendants } from './store.js';
import { tagDialog } from './tagdlg.js';
import * as uploader from './upload.js';
import { tagColor } from './util.js';

let V, S, R = null;
const THEMES = { paper: ['#fbfaf6', '#222', 'rgba(251,250,246,.95)'], sepia: ['#f1e5c8', '#4a3b22', 'rgba(241,229,200,.95)'], green: ['#d4e8d0', '#25402a', 'rgba(212,232,208,.95)'], night: ['#15171c', '#b7bcc8', 'rgba(28,31,39,.96)'] };
const FONTS = { serif: '"Songti SC","Noto Serif SC","Source Han Serif SC","SimSun",serif', sans: 'system-ui,-apple-system,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif', kai: '"Kaiti SC","KaiTi","STKaiti","Noto Serif SC",serif' };
const cfg = Object.assign({ fs: 19, lh: 1.85, w: 760, ff: 'serif', theme: 'auto' }, JSON.parse(localStorage.getItem('fs_rd') || '{}'));
const saveCfg = () => localStorage.setItem('fs_rd', JSON.stringify(cfg));

export async function mount(view, params) {
  V = view; S = { books: [], q: '', ftag: null, fcol: null, fmt: '' };
  buildShelf(); await load();
  if (params[0]) openReader(+params[0]);
  return { unmount() { closeReader(true); } };
}
export function update(params) { if (params[0]) openReader(+params[0]); else closeReader(); }

function buildShelf() {
  S.grid = h('div', { class: 'shelf' }); S.filters = h('div', { class: 'row wrap' });
  const search = h('input', { class: 'input', placeholder: '搜索书名…', oninput: debounce((e) => { S.q = e.target.value.trim().toLowerCase(); draw(); }, 200) });
  V.append(h('div', { class: 'topbar' }, h('h2', { class: 'grow' }, '阅读'), h('div', { class: 'search hide-m' }, icon('search', 16), search),
    h('button', { class: 'btn primary', onclick: () => uploader.pick({ accept: '.txt,.epub,.pdf', onfiles: (f) => uploader.add(f, 'books', '') }) }, icon('upload', 16), '上传书籍')),
    h('div', { style: { padding: '8px 16px 0' } }, S.filters), S.grid);
  const onUp = (e) => { if (e.detail.root === 'books') load(); }; window.addEventListener('fs:uploaded', onUp); S.off = () => window.removeEventListener('fs:uploaded', onUp);
}
async function load() {
  try { const [r] = await Promise.all([api('/books'), refreshMeta('books')]); S.books = r.books; } catch (e) { toast(e.message, 'err'); }
  drawFilters(); draw();
}
function drawFilters() {
  fill(S.filters,
    h('button', { class: 'chip ghost' + (S.ftag ? ' on' : ''), onclick: (e) => menu(e.currentTarget, [{ label: '全部标签', onclick: () => { S.ftag = null; drawFilters(); draw(); } }, '-', ...store.tags.map(t => ({ label: `${t.name} (${t.count})`, onclick: () => { S.ftag = t.id; drawFilters(); draw(); } }))]) }, S.ftag ? '# ' + tagById(S.ftag)?.name : '# 标签 ▾'),
    h('button', { class: 'chip ghost' + (S.fcol ? ' on' : ''), onclick: (e) => menu(e.currentTarget, [{ label: '全部分类', onclick: () => { S.fcol = null; drawFilters(); draw(); } }, '-', ...store.cols.map(c => ({ label: `${colPath(c.id)} (${c.count})`, onclick: () => { S.fcol = c.id; drawFilters(); draw(); } }))]) }, S.fcol ? '📁 ' + (colById(S.fcol) ? colPath(S.fcol) : '') : '📁 分类 ▾'),
    ['', 'epub', 'txt', 'pdf'].map(f => h('button', { class: 'chip ghost' + (S.fmt === f ? ' on' : ''), onclick: () => { S.fmt = f; drawFilters(); draw(); } }, f ? f.toUpperCase() : '全部格式')));
}
function covers(name) { let x = 0; for (const c of name) x = (x * 33 + c.charCodeAt(0)) % 360; return [`hsl(${x} 55% 48%)`, `hsl(${(x + 40) % 360} 60% 32%)`]; }
function card(b) {
  const [c1, c2] = covers(b.name); const title = b.name.replace(/\.[^.]+$/, ''); const pct = b.progress?.percent || 0;
  const cv = h('div', { class: 'cover', style: { '--c1': c1, '--c2': c2 } }, h('span', { class: 'fmt' }, b.format), h('span', { class: 'ttl' }, title));
  if (b.format === 'epub') { const im = h('img', { src: `/api/books/${b.id}/cover`, loading: 'lazy', alt: '', onerror: () => im.remove() }); cv.prepend(im); }
  const el = h('div', { class: 'book', onclick: () => { location.hash = '#/reader/' + b.id; }, oncontextmenu: (e) => { e.preventDefault(); bookMenu(null, b, e.clientX, e.clientY); } }, cv,
    h('div', { class: 'bt' }, title), h('div', { class: 'bp row' }, h('span', { class: 'grow' }, pct ? `已读 ${(pct * 100).toFixed(0)}%` : '未读'), h('button', { class: 'icon-btn', style: { width: '26px', height: '26px' }, onclick: (e) => { e.stopPropagation(); bookMenu(e.currentTarget, b); } }, icon('more', 16))),
    pct ? h('div', { class: 'pbar' }, h('i', { style: { width: pct * 100 + '%' } })) : null,
    b.tags?.length ? h('div', { class: 'row wrap', style: { marginTop: '4px', gap: '4px' } }, b.tags.slice(0, 3).map(id => tagById(id)).filter(Boolean).map(t => h('span', { class: 'chip', style: { background: tagColor(t.name, t.color), fontSize: '11px', lineHeight: '17px' } }, t.name))) : null);
  return el;
}
function bookMenu(anchor, b, x, y) {
  menu(anchor, [{ label: '开始阅读', icon: 'reader', onclick: () => { location.hash = '#/reader/' + b.id; } }, { label: '标签与分类…', icon: 'tag', onclick: () => tagDialog([b], load) },
    { label: '在文件中显示', icon: 'folder', onclick: () => { location.hash = '#/files/' + b.root + '/' + b.path.split('/').slice(0, -1).map(encodeURIComponent).join('/'); } },
    b.root !== 'books' && { label: '从书架移除', icon: 'x', onclick: async () => { await api(`/books/${b.id}/remove`, { method: 'POST' }); load(); } },
    b.root === 'books' && { label: '删除书籍文件', icon: 'trash', danger: true, onclick: async () => { if (await confirmBox(`删除“${b.name}”?(进入回收站)`, { danger: true, ok: '删除' })) { await api('/fs/delete', { method: 'POST', body: { root: b.root, paths: [b.path] } }); load(); } } }], { x, y });
}
function draw() {
  let arr = S.books.filter(b => (!S.q || b.name.toLowerCase().includes(S.q)) && (!S.fmt || b.format === S.fmt) && (!S.ftag || b.tags?.includes(S.ftag)) && (!S.fcol || b.cols?.some(c => colDescendants(S.fcol).has(c))));
  S.grid.replaceChildren();
  if (!S.books.length) { S.grid.append(h('div', { class: 'empty' }, icon('reader', 48), h('p', {}, '书架还是空的'), h('p', { class: 'muted' }, '上传 txt / epub / pdf,或在「文件」页对文件选择“加入书架”'))); return; }
  const recent = arr.filter(b => b.progress).sort((a, b) => b.progress.updated - a.progress.updated).slice(0, 6);
  if (recent.length && !S.q && !S.ftag && !S.fcol && !S.fmt) S.grid.append(h('h3', {}, '继续阅读'), h('div', { class: 'bgrid' }, recent.map(card)));
  S.grid.append(h('h3', {}, `全部书籍 (${arr.length})`), h('div', { class: 'bgrid' }, arr.sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true })).map(card)));
}

// ================= 阅读器 =================
function palette() {
  const t = cfg.theme === 'auto' ? (document.documentElement.dataset.theme === 'dark' ? 'night' : 'paper') : cfg.theme; return THEMES[t] || THEMES.paper;
}
async function openReader(id) {
  if (R && R.id === id) return; closeReader(true);
  const meta = S.books.find(b => b.id === id) || (await api('/books')).books.find(b => b.id === id);
  if (!meta) { toast('书籍不存在', 'err'); location.hash = '#/reader'; return; }
  R = { id, meta, idx: 0, pos: 0, total: 1, chapters: [], bars: true, dead: false };
  const el = R.el = h('div', { class: 'rd hide-bars' });
  R.title = h('div', { class: 'grow ellipsis', style: { fontWeight: 600 } }, meta.name);
  R.sub = h('span', { class: 'muted', style: { fontSize: '12px' } });
  R.slider = h('input', { type: 'range', min: 0, max: 0, value: 0, onchange: () => goUnit(+R.slider.value, 0) });
  R.info = h('span', { style: { fontSize: '12px', minWidth: '88px', textAlign: 'right' } });
  const top = h('div', { class: 'bar top' }, h('button', { class: 'icon-btn', onclick: () => { location.hash = '#/reader'; } }, icon('back')), R.title, R.sub,
    h('button', { class: 'icon-btn', title: '标签与分类', onclick: () => tagDialog([meta], load) }, icon('tag')));
  const bot = h('div', { class: 'bar bot' }, h('button', { class: 'icon-btn', title: '目录', onclick: togglePanel.bind(null, 'toc') }, icon('list')),
    h('button', { class: 'icon-btn', title: '上一章', onclick: () => goUnit(R.idx - 1, 0) }, icon('back')), h('div', { class: 'slider' }, R.slider), h('button', { class: 'icon-btn', title: '下一章', onclick: () => goUnit(R.idx + 1, 0) }, icon('chev')), R.info,
    h('button', { class: 'icon-btn', title: '阅读设置', onclick: togglePanel.bind(null, 'set') }, icon('type')));
  R.body = h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' } });
  el.append(R.body, top, bot); document.body.append(el); applyTheme();
  R.kd = onKey; document.addEventListener('keydown', R.kd);
  R.vis = () => { if (document.hidden) saveNow(); }; document.addEventListener('visibilitychange', R.vis);
  R.th = () => applyTheme(true); window.addEventListener('fs:theme', R.th);
  try {
    const [toc, prog] = await Promise.all([api(`/books/${id}/toc`), api(`/books/${id}/progress`)]);
    if (R?.id !== id) return;
    R.fmt = toc.format; R.chapters = toc.chapters; R.toc = toc; R.title.textContent = toc.title || meta.name;
    const start = prog ? { i: prog.chapter, p: prog.pos } : { i: 0, p: 0 };
    if (R.fmt === 'txt') { R.total = toc.chapters.length; await initScroll(); }
    else if (R.fmt === 'epub') { R.total = toc.spine.length; await initEpub(); }
    else if (R.fmt === 'pdf') { await initPdf(); return; }
    R.slider.max = R.total - 1; await goUnit(Math.min(start.i, R.total - 1), start.p);
    setTimeout(() => R && R.el.classList.add('hide-bars'), 1200);
  } catch (e) { toast(e.message, 'err'); R?.body.append(h('div', { class: 'empty' }, e.message)); }
}
function closeReader(silent) {
  if (!R) return; saveNow(); document.removeEventListener('keydown', R.kd); document.removeEventListener('visibilitychange', R.vis); window.removeEventListener('fs:theme', R.th);
  R.dead = true; R.pdfDoc?.destroy?.(); R.el.remove(); R = null; if (!silent) load();
}
function applyTheme() {
  if (!R) return; const [bg, fg, bar] = palette(); const s = R.el.style;
  s.setProperty('--rd-bg', bg); s.setProperty('--rd-fg', fg); s.setProperty('--rd-bar', bar); s.setProperty('--rd-fs', cfg.fs + 'px'); s.setProperty('--rd-lh', cfg.lh); s.setProperty('--rd-w', cfg.w + 'px'); s.setProperty('--rd-ff', FONTS[cfg.ff]);
  if (R.styleEpub) R.styleEpub(); if (R.pdfTheme) R.pdfTheme();
}
function togglePanel(kind) {
  const ex = $('.rd-panel', R.el); const same = ex && ex.dataset.k === kind; ex && ex.remove(); if (same) return;
  const p = h('div', { class: 'rd-panel ' + (kind === 'toc' ? 'rd-toc' : 'rd-set'), 'data-k': kind }); R.el.append(p);
  if (kind === 'toc') {
    const cur = R.fmt === 'pdf' ? R.idx : [...R.chapters].reverse().find(c => c.index <= R.idx)?.index;
    if (!R.chapters.length) p.append(h('div', { class: 'muted', style: { padding: '14px' } }, '此书没有目录'));
    R.chapters.forEach(c => p.append(h('div', { class: 'tit' + (c.index === cur ? ' cur' : ''), onclick: () => { p.remove(); goUnit(c.index, 0); } }, c.title)));
    setTimeout(() => p.querySelector('.cur')?.scrollIntoView({ block: 'center' }), 20);
  } else {
    const row = (label, ...ctl) => h('div', { class: 'srow' }, h('b', {}, label), ...ctl);
    const rng = (min, max, step, key, fmt) => { const i = h('input', { type: 'range', min, max, step, value: cfg[key], oninput: () => { cfg[key] = +i.value; saveCfg(); applyTheme(); } }); return h('div', { style: { flex: 1 } }, i); };
    p.append(row('字号', rng(14, 34, 1, 'fs')), row('行距', rng(1.4, 2.6, 0.05, 'lh')), row('页宽', rng(480, 1100, 20, 'w')),
      row('字体', ...[['serif', '宋体'], ['sans', '黑体'], ['kai', '楷体']].map(([k, l]) => h('button', { class: 'btn sm' + (cfg.ff === k ? ' primary' : ''), onclick: () => { cfg.ff = k; saveCfg(); applyTheme(); togglePanel('set'); togglePanel('set'); } }, l))),
      row('主题', ...[['auto', 'linear-gradient(135deg,#fbfaf6 50%,#15171c 50%)'], ...Object.entries(THEMES).map(([k, v]) => [k, v[0]])].map(([k, bg]) => h('div', { class: 'swatch' + (cfg.theme === k ? ' on' : ''), style: { background: bg, border: '2px solid ' + (cfg.theme === k ? 'var(--accent)' : 'rgba(127,127,127,.4)') }, title: k, onclick: () => { cfg.theme = k; saveCfg(); applyTheme(); togglePanel('set'); togglePanel('set'); } }))));
  }
}
function onKey(e) {
  if (!R || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (e.key === 'Escape') { if ($('.rd-panel', R.el)) $('.rd-panel', R.el).remove(); else location.hash = '#/reader'; }
  else if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); page(1); }
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); page(-1); }
}
function toggleBars() { R.el.classList.toggle('hide-bars'); $('.rd-panel', R.el)?.remove(); }
function tapZone(clientX, width, ev) {
  if (ev && (ev.target.closest?.('a,button') || String(getSelection()).length)) return;
  const f = clientX / width; if (f < 0.3) page(-1); else if (f > 0.7) page(1); else toggleBars();
}
function scroller() { return R.fmt === 'epub' ? R.frame?.contentDocument?.scrollingElement : R.scroll; }
function page(dir) {
  const s = scroller(); if (!s) return; const vh = R.fmt === 'epub' ? R.frame.clientHeight : s.clientHeight;
  if (R.fmt === 'pdf') { s.scrollBy({ top: dir * vh * 0.9, behavior: 'smooth' }); return; }
  if (dir > 0) { if (s.scrollTop + vh >= s.scrollHeight - 6) { if (R.idx + 1 < R.total) goUnit(R.idx + 1, 0); else toast('已经是最后一页'); } else s.scrollBy({ top: vh * 0.9, behavior: 'smooth' }); }
  else { if (s.scrollTop <= 2) { if (R.idx > 0) goUnit(R.idx - 1, 1); else toast('已经是第一页'); } else s.scrollBy({ top: -vh * 0.9, behavior: 'smooth' }); }
}
const posNow = () => { const s = scroller(); if (!s) return 0; const m = s.scrollHeight - (R.fmt === 'epub' ? R.frame.clientHeight : s.clientHeight); return m > 0 ? Math.min(1, Math.max(0, s.scrollTop / m)) : 0; };
function updateInfo() {
  const pct = R.total ? Math.min(1, (R.idx + R.pos) / R.total) : 0; R.pct = pct;
  R.info.textContent = R.fmt === 'pdf' ? `${R.idx + 1}/${R.total} 页` : `${R.idx + 1}/${R.total} · ${(pct * 100).toFixed(1)}%`; R.slider.value = R.idx;
  const ch = [...R.chapters].reverse().find(c => c.index <= R.idx); R.sub.textContent = ch && R.fmt !== 'pdf' ? ch.title.slice(0, 14) : '';
}
const saveSoon = debounce(() => saveNow(), 1500);
function saveNow() {
  if (!R || R.loading || R.total == null || R.noSave) return; const body = JSON.stringify({ chapter: R.idx, pos: R.pos, percent: R.pct || 0 });
  fetch(`/api/books/${R.id}/progress`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body, credentials: 'same-origin', keepalive: true }).catch(() => { });
}
function onScroll() { if (!R || R.loading) return; R.pos = posNow(); updateInfo(); saveSoon(); }

// ---- TXT ----
async function initScroll() {
  R.scroll = h('div', { class: 'rd-scroll', onscroll: onScroll, onclick: (e) => tapZone(e.clientX, R.scroll.clientWidth, e) }); R.page = h('div', { class: 'rd-page' }); R.scroll.append(R.page); R.body.append(R.scroll);
}
async function goUnit(i, pos) {
  if (!R || R.dead) return; i = Math.max(0, Math.min(R.total - 1, i)); R.loading = true; R.idx = i; R.pos = pos; $('.rd-panel', R.el)?.remove();
  if (R.fmt === 'txt') {
    try {
      const c = await api(`/books/${R.id}/chapter/${i}`); if (!R || R.dead || R.idx !== i) return;
      const lines = c.text.split('\n'); R.page.replaceChildren(h('h2', {}, c.title), ...lines.map(l => l.trim() ? h('p', {}, l.trim()) : h('p', { class: 'gap' })),
        i + 1 < R.total ? h('button', { class: 'btn rd-next', onclick: () => goUnit(i + 1, 0) }, '下一章 →') : h('p', { class: 'gap', style: { textAlign: 'center', opacity: .5 } }, '— 全文完 —'));
      await new Promise(r => requestAnimationFrame(r));
      R.scroll.scrollTop = pos >= 1 ? R.scroll.scrollHeight : pos * Math.max(0, R.scroll.scrollHeight - R.scroll.clientHeight);
    } catch (e) { toast(e.message, 'err'); }
    R.loading = false; R.pos = posNow(); updateInfo(); saveSoon();
  } else if (R.fmt === 'epub') {
    R.pendingPos = pos; R.frame.src = `/api/books/${R.id}/epub/${R.toc.spine[i].split('/').map(encodeURIComponent).join('/')}`;
  } else if (R.fmt === 'pdf') { pdfGoto(i, pos); }
}

// ---- EPUB ----
async function initEpub() {
  const f = R.frame = h('iframe', { title: 'epub', onload: epubLoaded });
  R.styleEpub = () => { const d = f.contentDocument; if (!d || !d.head) return; let st = d.getElementById('fs-style'); if (!st) { st = d.createElement('style'); st.id = 'fs-style'; d.head.append(st); }
    const [bg, fg] = palette(); st.textContent = `html{background:${bg}!important}body{margin:0 auto!important;padding:56px 22px 90px!important;max-width:${cfg.w}px!important;box-sizing:border-box!important;font-size:${cfg.fs}px!important;line-height:${cfg.lh}!important;color:${fg}!important;background:${bg}!important;font-family:${FONTS[cfg.ff]}!important;word-break:break-word}body *{color:inherit!important;background-color:transparent!important;font-family:inherit!important}img,svg,video{max-width:100%!important;height:auto!important}a{text-decoration:underline}p{line-height:inherit!important}`; };
  R.body.append(f);
}
function epubLoaded() {
  if (!R || R.dead || R.fmt !== 'epub' || !R.frame.getAttribute('src')) return; const d = R.frame.contentDocument; if (!d) return;
  R.styleEpub(); d.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a && a.getAttribute('href') && !a.getAttribute('href').startsWith('#')) { e.preventDefault(); const u = new URL(a.href); const m = u.pathname.match(/\/epub\/(.*)$/); if (m) { const path = decodeURIComponent(m[1]); const si = R.toc.spine.indexOf(path); if (si >= 0) goUnit(si, 0); } return; } tapZone(e.clientX, R.frame.clientWidth, e); });
  const s = d.scrollingElement; s.addEventListener('scroll', onScroll); d.addEventListener('scroll', onScroll);
  requestAnimationFrame(() => { const p = R.pendingPos || 0; s.scrollTop = p >= 1 ? s.scrollHeight : p * Math.max(0, s.scrollHeight - R.frame.clientHeight); R.loading = false; R.pos = posNow(); updateInfo(); saveSoon(); });
}

// ---- PDF ----
async function initPdf() {
  await loadScript('/vendor/pdf.min.js'); const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
  const doc = R.pdfDoc = await lib.getDocument({ url: rawUrl(R.meta.root, R.meta.path), isEvalSupported: false }).promise;
  R.total = doc.numPages; R.slider.max = R.total - 1; R.zoom = +localStorage.getItem('fs_pdfz') || 1;
  R.scroll = h('div', { class: 'rd-scroll', style: { padding: '56px 0 80px' }, onscroll: () => { if (R.loading) return; const p = currentPage(); R.idx = p.i; R.pos = p.f; updateInfo(); saveSoon(); }, onclick: (e) => { if (e.target.closest('button')) return; tapZone(e.clientX, R.scroll.clientWidth, e); } });
  R.body.append(R.scroll);
  const first = await doc.getPage(1); const base = first.getViewport({ scale: 1 });
  R.pages = []; R.pageW = base.width; R.pageH = base.height;
  const io = R.io = new IntersectionObserver((es) => es.forEach(en => { if (en.isIntersecting) renderPage(+en.target.dataset.i); }), { root: R.scroll, rootMargin: '600px 0px' });
  const build = () => { R.scroll.replaceChildren(); R.pages = []; const w = Math.min(R.scroll.clientWidth - 16, 1000) * R.zoom; const sc = w / R.pageW;
    for (let i = 0; i < R.total; i++) { const c = h('canvas', { class: 'pdfpage', 'data-i': i, width: 10, height: 10 }); c.style.width = w + 'px'; c.style.height = R.pageH * sc + 'px'; c.style.maxWidth = 'none'; R.pages.push({ c, done: false }); R.scroll.append(c); io.observe(c); } R.sc = sc; R.pdfTheme(); };
  R.pdfTheme = () => { const night = palette()[0] === THEMES.night[0]; R.pages.forEach(p => p.c.style.filter = night ? 'invert(.9) hue-rotate(180deg)' : ''); };
  R.build = build;
  R.zbar = h('div', { class: 'row', style: { position: 'absolute', right: '12px', bottom: '70px', zIndex: 2 } }, h('button', { class: 'btn sm', onclick: () => zoom(-0.15) }, '−'), h('button', { class: 'btn sm', onclick: () => zoom(0.15) }, '+'));
  R.el.append(R.zbar);
  build();
  try { const ol = await doc.getOutline(); const out = []; const walk = async (items, d) => { for (const it of items || []) { let idx = 0; try { const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest; idx = await doc.getPageIndex(dest[0]); } catch { } out.push({ title: '　'.repeat(d) + it.title, index: idx }); await walk(it.items, d + 1); } }; await walk(ol, 0); R.chapters = out; } catch { }
  const prog = await api(`/books/${R.id}/progress`).catch(() => null);
  R.loading = false; await pdfGoto(prog ? Math.min(prog.chapter, R.total - 1) : 0, prog ? prog.pos : 0);
  setTimeout(() => R && R.el.classList.add('hide-bars'), 1200);
}
async function renderPage(i) {
  const p = R?.pages?.[i]; if (!p || p.done || p.busy) return; p.busy = true; const doc = R.pdfDoc;
  try { const pg = await doc.getPage(i + 1); const dpr = Math.min(devicePixelRatio || 1, 2); const vp = pg.getViewport({ scale: R.sc * dpr }); p.c.width = vp.width; p.c.height = vp.height; p.c.style.height = vp.height / dpr + 'px'; await pg.render({ canvasContext: p.c.getContext('2d'), viewport: vp }).promise; p.done = true; } catch (e) { }
  p.busy = false;
}
function currentPage() { const top = R.scroll.scrollTop + R.scroll.clientHeight * 0.25; let lo = 0; for (let i = 0; i < R.pages.length; i++) { if (R.pages[i].c.offsetTop <= top) lo = i; else break; } const c = R.pages[lo].c; return { i: lo, f: Math.max(0, Math.min(1, (top - c.offsetTop) / (c.offsetHeight || 1))) }; }
function pdfGoto(i, pos) { if (!R.pages) return; i = Math.max(0, Math.min(R.total - 1, i)); const c = R.pages[i].c; R.loading = true; R.scroll.scrollTop = c.offsetTop + (pos || 0) * c.offsetHeight - R.scroll.clientHeight * 0.25 - (i === 0 ? 0 : 0); R.idx = i; R.pos = pos || 0; setTimeout(() => { R.loading = false; updateInfo(); }, 80); updateInfo(); }
function zoom(d) { const cur = currentPage(); R.zoom = Math.max(0.5, Math.min(3, R.zoom + d)); localStorage.setItem('fs_pdfz', R.zoom); R.build(); pdfGoto(cur.i, cur.f); }
