// 上传管理器:分片(默认 8MB,适配 Cloudflare 免费版 100MB 限制)、并发、重试、断点续传;手机本地文件浏览器可选文件/文件夹
import { h, icon, api, fmtSize, toast } from './util.js';
import { store } from './store.js';

const CONC_FILES = 2, CONC_CHUNKS = 3;
let panel, listEl, titleEl, items = [], running = 0, seq = 0, collapsed = false;
const dirCache = new Set();

async function ensureDir(root, path) {
  const parts = path.split('/').filter(Boolean); let cur = '';
  for (const p of parts) {
    cur = cur ? cur + '/' + p : p; const key = root + ':' + cur;
    if (dirCache.has(key)) continue;
    try { await api('/fs/mkdir', { method: 'POST', body: { root, path: cur } }); } catch (e) { if (e.status !== 409) throw e; }
    dirCache.add(key);
  }
}

function ui() {
  if (panel) return;
  titleEl = h('span', { class: 'grow' }, '上传');
  listEl = h('div', { class: 'uplist' });
  panel = h('div', { class: 'uppanel hidden' },
    h('div', { class: 'uphead' }, titleEl,
      h('button', { class: 'icon-btn', title: '折叠', onclick: () => { collapsed = !collapsed; listEl.classList.toggle('hidden', collapsed); } }, icon('chev', 16)),
      h('button', { class: 'icon-btn', title: '清除已完成', onclick: clearDone }, icon('x', 16))), listEl);
  document.body.append(panel);
}
function clearDone() { items = items.filter(i => i.state === 'wait' || i.state === 'run'); render(); if (!items.length) panel.classList.add('hidden'); }
function render() {
  const active = items.filter(i => i.state === 'run' || i.state === 'wait').length;
  titleEl.textContent = active ? `上传中 · 剩余 ${active} 个` : `上传完成 (${items.length})`;
  for (const it of items) {
    if (!it.el) { it.bar = h('i'); it.txt = h('span', { class: 'muted' }); it.el = h('div', { class: 'upit' }, h('div', { class: 'row' }, h('span', { class: 'grow ellipsis' }, it.name), it.txt,
      h('button', { class: 'icon-btn', style: { width: '24px', height: '24px' }, onclick: () => cancel(it) }, icon('x', 14))), h('div', { class: 'bar' }, it.bar)); listEl.append(it.el); }
    const pct = it.size ? Math.min(100, it.sent / it.size * 100) : (it.state === 'done' ? 100 : 0);
    it.bar.style.width = pct + '%';
    it.el.className = 'upit ' + (it.state === 'done' ? 'done' : it.state === 'err' ? 'err' : '');
    it.txt.textContent = it.state === 'done' ? '✓ ' + fmtSize(it.size) : it.state === 'err' ? '失败: ' + it.err : it.state === 'wait' ? '排队中' : `${pct.toFixed(0)}% · ${fmtSize(it.size)}`;
  }
}
function cancel(it) {
  it.cancelled = true; if (it.xhrs) it.xhrs.forEach(x => x.abort());
  if (it.uid) api('/upload/' + it.uid, { method: 'DELETE' }).catch(() => {});
  items = items.filter(x => x !== it); it.el?.remove(); render(); pump();
}

export function add(files, root, dir) {
  ui(); panel.classList.remove('hidden');
  for (const f of files) {
    const rel = f.webkitRelativePath || ''; let d = dir, name = f.name;
    if (rel.includes('/')) { const parts = rel.split('/'); name = parts.pop(); d = [dir, ...parts].filter(Boolean).join('/'); }
    items.push({ id: ++seq, file: f, root, dir: d, rel: rel.includes('/'), name, size: f.size, sent: 0, state: 'wait' });
  }
  render(); pump();
}

function pump() {
  while (running < CONC_FILES) {
    const it = items.find(i => i.state === 'wait'); if (!it) break;
    it.state = 'run'; running++; run(it).finally(() => { running--; render(); pump(); });
  }
}

function putChunk(it, uid, idx, blob) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(); (it.xhrs ||= new Set()).add(x);
    x.open('PUT', `/api/upload/${uid}/${idx}`); let last = 0;
    x.upload.onprogress = (e) => { it.sent += e.loaded - last; last = e.loaded; render(); };
    x.onload = () => { it.xhrs.delete(x); if (x.status >= 200 && x.status < 300) res(); else { it.sent -= last; let m = ''; try { m = JSON.parse(x.responseText).error; } catch { } const er = new Error(m || 'HTTP ' + x.status); er.status = x.status; rej(er); } };
    x.onerror = () => { it.xhrs.delete(x); it.sent -= last; rej(new Error('网络中断')); };
    x.onabort = () => { it.xhrs.delete(x); rej(new Error('已取消')); };
    x.send(blob);
  });
}

async function run(it) {
  try {
    if (it.rel && it.dir) await ensureDir(it.root, it.dir); // 仅文件夹上传时需要先建目录
    const init = await api('/upload/init', { method: 'POST', body: { root: it.root, dir: it.dir, name: it.name, size: it.size } });
    it.uid = init.id; const cs = init.chunk_size; const have = new Set(init.received);
    it.sent = 0; have.forEach(i => { it.sent += Math.min(cs, it.size - i * cs); });
    const todo = []; for (let i = 0; i < init.total; i++) if (!have.has(i)) todo.push(i);
    let fail = null;
    const worker = async () => {
      while (todo.length && !fail && !it.cancelled) {
        const idx = todo.shift(); const blob = it.file.slice(idx * cs, Math.min(it.size, (idx + 1) * cs));
        for (let a = 0; ; a++) {
          try { await putChunk(it, it.uid, idx, blob); break; }
          catch (e) { if (it.cancelled) return; if (a >= 3 || (e.status && e.status < 500 && e.status !== 408)) { fail = e; return; } await new Promise(r => setTimeout(r, 800 * (a + 1))); }
        }
      }
    };
    await Promise.all(Array.from({ length: CONC_CHUNKS }, worker));
    if (it.cancelled) return;
    if (fail) throw fail;
    await api(`/upload/${it.uid}/finish`, { method: 'POST' });
    it.state = 'done'; it.sent = it.size;
    window.dispatchEvent(new CustomEvent('fs:uploaded', { detail: { root: it.root, dir: it.dir } }));
  } catch (e) { if (!it.cancelled) { it.state = 'err'; it.err = e.message; toast(`${it.name}: ${e.message}`, 'err'); } }
}

/** 弹出系统文件选择器(手机即本地文件浏览器)。folder=true 选择整个文件夹 */
export function pick({ folder = false, accept = '', onfiles }) {
  const inp = h('input', { type: 'file', multiple: true, accept, style: { display: 'none' } });
  if (folder) inp.webkitdirectory = true;
  inp.onchange = () => { if (inp.files.length) onfiles([...inp.files]); inp.remove(); };
  document.body.append(inp); inp.click();
}
