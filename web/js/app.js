// 入口:登录、外壳布局(桌面侧栏 / 手机底部标签)、哈希路由、主题、PWA
import { $, h, icon, api, toast, modal } from './util.js';
import { store } from './store.js';

const VIEWS = { files: () => import('./files.js'), notes: () => import('./notes.js'), reader: () => import('./reader.js'), settings: () => import('./settings.js') };
const NAV = [['files', '文件', 'files'], ['notes', '笔记', 'notes'], ['reader', '阅读', 'reader'], ['settings', '设置', 'settings']];
const app = $('#app');
let current = null, mainEl = null, navEls = [], navToken = 0;

export function applyTheme() {
  const pref = localStorage.getItem('fs_theme') || 'system';
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = dark ? '#14161c' : '#f6f7fb';
  window.dispatchEvent(new Event('fs:theme'));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ((localStorage.getItem('fs_theme') || 'system') === 'system') applyTheme(); });
window.__applyTheme = applyTheme;

function loginView() {
  const pw = h('input', { class: 'input', type: 'password', placeholder: '访问密码', autocomplete: 'current-password', autofocus: true });
  const err = h('div', { style: { color: 'var(--danger)', minHeight: '22px', margin: '8px 0' } });
  const go = async () => {
    try { await api('/login', { method: 'POST', body: { password: pw.value } }); await boot(); }
    catch (e) { err.textContent = e.message; pw.select(); }
  };
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  app.replaceChildren(h('div', { class: 'shell', style: { alignItems: 'center' } }, h('div', { class: 'login card' },
    h('div', { class: 'logo' }, 'F'), h('h2', { style: { margin: '0 0 4px' } }, 'FileShelf'), h('p', { class: 'muted', style: { marginTop: 0 } }, '你的私人文件、笔记与书架'),
    pw, err, h('button', { class: 'btn primary', style: { width: '100%', justifyContent: 'center' }, onclick: go }, '登录'))));
  setTimeout(() => pw.focus(), 50);
}

function shell() {
  navEls = [];
  const mk = (cls) => NAV.map(([k, label, ic]) => { const a = h('a', { class: 'nav-btn', href: '#/' + k, 'data-k': k }, icon(ic, 22), label); navEls.push(a); return a; });
  mainEl = h('main', { class: 'main' });
  app.replaceChildren(h('div', { class: 'shell' },
    h('nav', { class: 'rail' }, h('div', { class: 'logo' }, 'F'), mk(), h('div', { class: 'sp' }),
      h('button', { class: 'nav-btn', title: '切换主题', onclick: cycleTheme, id: 'themebtn' }, icon('sun', 22), '主题')),
    mainEl,
    h('nav', { class: 'tabbar' }, mk())));
  updateThemeBtn();
}
function cycleTheme() {
  const order = ['light', 'system', 'dark']; const cur = localStorage.getItem('fs_theme') || 'system';
  const next = order[(order.indexOf(cur) + 1) % 3]; localStorage.setItem('fs_theme', next); applyTheme(); updateThemeBtn();
  toast({ light: '白天模式', system: '跟随系统', dark: '夜间模式' }[next]);
}
function updateThemeBtn() {
  const b = $('#themebtn'); if (!b) return; const cur = localStorage.getItem('fs_theme') || 'system';
  b.replaceChildren(icon({ light: 'sun', system: 'monitor', dark: 'moon' }[cur], 22), { light: '白天', system: '系统', dark: '夜间' }[cur]);
}
window.addEventListener('fs:themechanged', updateThemeBtn);

async function route() {
  if (!store.session?.authenticated) return;
  const hash = location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = hash.split('/');
  const key = VIEWS[name] ? name : 'files';
  if (!VIEWS[name]) { history.replaceState(null, '', '#/files'); }
  navEls.forEach(a => a.classList.toggle('active', a.dataset.k === key));
  const tok = ++navToken;
  const mod = await VIEWS[key]();
  if (tok !== navToken) return;
  const params = rest.map(decodeURIComponent);
  if (current && current.key === key && mod.update && current.mod === mod) { mod.update(params); return; }
  if (current?.unmount) { try { current.unmount(); } catch (e) { console.error(e); } }
  mainEl.replaceChildren();
  const view = h('div', { class: 'view' }); mainEl.append(view);
  current = { key, mod, unmount: null };
  try { const r = await mod.mount(view, params); current.unmount = r?.unmount || null; } catch (e) { console.error(e); view.replaceChildren(h('div', { class: 'empty' }, '加载失败:' + e.message)); }
}

export async function boot() {
  const s = await api('/session');
  store.session = s;
  if (!s.authenticated) { loginView(); return; }
  if (!mainEl || !mainEl.isConnected) { shell(); }
  current = null;
  await route();
}
window.addEventListener('hashchange', route);
window.addEventListener('fs:unauth', () => { if (store.session?.authenticated) { store.session = { authenticated: false }; mainEl = null; loginView(); toast('登录已过期,请重新登录', 'err'); } });
export async function logout() { await api('/logout', { method: 'POST' }); store.session = null; mainEl = null; current = null; await boot(); }
window.__logout = logout;

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
boot().catch(e => { app.replaceChildren(h('div', { class: 'empty' }, '无法连接服务器:' + e.message, h('p', {}, h('button', { class: 'btn', onclick: () => location.reload() }, '重试')))); });
