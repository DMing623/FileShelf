// 通用工具:DOM 辅助、API、弹窗、Toast、格式化、图标
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c.nodeType ? c : document.createTextNode(String(c))); };
  kids.forEach(add);
  return el;
}

/** 清空并填充:与 h() 一样接受数组/null/false(原生 replaceChildren 会把它们当字符串) */
export function fill(el, ...kids) {
  el.replaceChildren();
  const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c.nodeType ? c : document.createTextNode(String(c))); };
  kids.forEach(add); return el;
}

const P = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-9 9"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  archive: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M12 3v8M10 7h4M10 11h4"/>',
  text: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M9 7h6"/>',
  files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  notes: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  reader: '<path d="M2 5.5A1.5 1.5 0 0 1 3.5 4H10a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H3.5A1.5 1.5 0 0 1 2 16.5z"/><path d="M22 5.5A1.5 1.5 0 0 0 20.5 4H14a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6.5a1.5 1.5 0 0 0 1.5-1.5z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>', check: '<path d="m5 13 4 4L19 7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>', more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>', edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  move: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  back: '<path d="M15 18l-6-6 6-6"/>', chev: '<path d="m9 18 6-6-6-6"/>', list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>', logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>', calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  type: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>', sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
};
export function icon(name, size = 20) {
  const s = document.createElement('span'); s.className = 'ic';
  s.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || P.file}</svg>`;
  return s;
}

export class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
export async function api(path, { method = 'GET', body, query, raw } = {}) {
  let url = '/api' + path;
  if (query) { const q = new URLSearchParams(); for (const [k, v] of Object.entries(query)) if (v != null && v !== '') q.set(k, v); const qs = q.toString(); if (qs) url += (url.includes('?') ? '&' : '?') + qs; }
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(url, opt); } catch (e) { throw new ApiError('网络连接失败', 0); }
  if (raw) return r;
  let data = null; const txt = await r.text();
  try { data = txt ? JSON.parse(txt) : null; } catch { data = { error: txt.slice(0, 200) }; }
  if (!r.ok) {
    if (r.status === 401 && !path.startsWith('/login')) window.dispatchEvent(new Event('fs:unauth'));
    throw new ApiError((data && data.error) || `请求失败 (${r.status})`, r.status);
  }
  return data;
}
export const rawUrl = (root, path, dl) => `/api/fs/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}${dl ? '&dl=1' : ''}`;

let toastBox;
export function toast(msg, type = 'info', ms = 2600) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts' }); document.body.append(toastBox); }
  const t = h('div', { class: 'toast ' + type }, msg);
  toastBox.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

export function modal({ title, body, actions = [], wide = false, onclose } = {}) {
  const close = () => { ov.classList.remove('show'); setTimeout(() => ov.remove(), 180); document.removeEventListener('keydown', esc); onclose && onclose(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const foot = actions.length ? h('div', { class: 'modal-foot' }, actions.map(a => h('button', {
    class: 'btn ' + (a.primary ? 'primary' : '') + (a.danger ? ' danger' : ''), onclick: async (e) => {
      if (a.onclick) { const r = await a.onclick(e, close); if (r === false) return; }
      if (!a.keep) close();
    }
  }, a.label))) : null;
  const box = h('div', { class: 'modal' + (wide ? ' wide' : '') },
    h('div', { class: 'modal-head' }, h('h3', {}, title || ''), h('button', { class: 'icon-btn', onclick: close, 'aria-label': '关闭' }, icon('x'))),
    h('div', { class: 'modal-body' }, body), foot);
  const ov = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === ov) close(); } }, box);
  document.body.append(ov); document.addEventListener('keydown', esc);
  requestAnimationFrame(() => ov.classList.add('show'));
  const first = $('input,textarea', box); if (first) setTimeout(() => first.focus(), 60);
  return { close, box };
}
export function ask(title, value = '', { label = '', placeholder = '', ok = '确定' } = {}) {
  return new Promise((res) => {
    const inp = h('input', { class: 'input', value, placeholder, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } } });
    let finished = false; const m = modal({ title, body: h('div', {}, label && h('label', { class: 'lbl' }, label), inp), onclose: () => { if (!finished) res(null); },
      actions: [{ label: '取消' }, { label: ok, primary: true, onclick: () => { finished = true; res(inp.value.trim() || null); } }] });
    function done() { finished = true; res(inp.value.trim() || null); m.close(); }
    setTimeout(() => { inp.focus(); inp.select(); }, 80);
  });
}
export function confirmBox(msg, { title = '请确认', ok = '确定', danger = false } = {}) {
  return new Promise((res) => {
    let fin = false;
    modal({ title, body: h('p', { class: 'pre-wrap' }, msg), onclose: () => { if (!fin) res(false); },
      actions: [{ label: '取消' }, { label: ok, primary: !danger, danger, onclick: () => { fin = true; res(true); } }] });
  });
}
export function menu(anchor, items, { x, y } = {}) {
  closeMenus();
  const m = h('div', { class: 'ctx-menu' }, items.filter(Boolean).map(it => it === '-' ? h('div', { class: 'sep' }) :
    h('button', { class: 'ctx-item' + (it.danger ? ' danger' : ''), onclick: () => { closeMenus(); it.onclick(); } }, it.icon ? icon(it.icon, 16) : null, h('span', {}, it.label))));
  document.body.append(m);
  const r = anchor ? anchor.getBoundingClientRect() : { left: x, right: x, bottom: y, top: y };
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(r.right - mw + (anchor ? 0 : mw), innerWidth - mw - 8); left = Math.max(8, anchor ? Math.min(r.right - mw, innerWidth - mw - 8) : Math.min(x, innerWidth - mw - 8));
  let top = r.bottom + 4; if (top + mh > innerHeight - 8) top = Math.max(8, (anchor ? r.top : y) - mh - 4);
  m.style.left = left + 'px'; m.style.top = top + 'px';
  requestAnimationFrame(() => m.classList.add('show'));
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('touchstart', outside, true); }, 0);
  function outside(e) { if (!m.contains(e.target)) closeMenus(); }
  m._off = () => { document.removeEventListener('mousedown', outside, true); document.removeEventListener('touchstart', outside, true); };
}
export function closeMenus() { $$('.ctx-menu').forEach(m => { m._off && m._off(); m.remove(); }); }

export function fmtSize(n) {
  if (n == null) return ''; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
}
export function fmtTime(t) {
  if (!t) return ''; const d = new Date(t * 1000), n = new Date();
  const p = (x) => String(x).padStart(2, '0');
  if (d.toDateString() === n.toDateString()) return `今天 ${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.getFullYear() === n.getFullYear()) return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function fmtDateTime(t) { const d = new Date(t * 1000), p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }
export function todayStr() { const d = new Date(), p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
export const debounce = (fn, ms) => { let t; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.flush = () => { clearTimeout(t); fn(); }; return f; };

export function kindOf(name, isDir) {
  if (isDir) return 'folder';
  const e = (name.split('.').pop() || '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'].includes(e)) return 'image';
  if (['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'ogv'].includes(e)) return 'video';
  if (['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus'].includes(e)) return 'audio';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'xz', 'bz2', 'zst'].includes(e)) return 'archive';
  if (['epub', 'pdf', 'mobi'].includes(e)) return 'book';
  if (['md', 'markdown', 'txt', 'log', 'json', 'yaml', 'yml', 'toml', 'ini', 'csv', 'xml', 'html', 'css', 'js', 'ts', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'sh', 'sql', 'conf', 'env'].includes(e)) return 'text';
  return 'file';
}
export const isText = (n) => kindOf(n) === 'text';
export function tagColor(name, color) {
  if (color) return color; let hsh = 0; for (const c of name) hsh = (hsh * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${hsh} 60% 52%)`;
}
export function loadScript(src) {
  return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)?.dataset.ok) return res(); const s = document.createElement('script'); s.src = src; s.onload = () => { s.dataset.ok = 1; res(); }; s.onerror = () => rej(new Error('加载失败 ' + src)); document.head.append(s); });
}
export function loadCss(href) { if (!document.querySelector(`link[href="${href}"]`)) document.head.append(h('link', { rel: 'stylesheet', href })); }
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('已复制', 'ok'); }
  catch { const ta = h('textarea', { value: t, style: { position: 'fixed', opacity: 0 } }); document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast('已复制', 'ok'); } catch { toast('复制失败,请手动复制', 'err'); } ta.remove(); }
}
