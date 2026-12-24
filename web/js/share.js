// 公开分享页(无需登录):输入密钥 → 查看/下载;目录分享可浏览子目录
import { h, icon, fmtSize, fmtDateTime, kindOf, copyText } from './util.js';

const token = location.pathname.split('/')[2] || '';
const app = document.getElementById('app');
let key = sessionStorage.getItem('sk_' + token) || '';
const q = (extra = {}) => { const p = new URLSearchParams(); if (key) p.set('key', key); for (const [k, v] of Object.entries(extra)) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };
const direct = (name, extra) => `/d/${token}/${name.split('/').map(encodeURIComponent).join('/')}` + q(extra);

async function j(url) { const r = await fetch(url); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || '请求失败'), { status: r.status }); return d; }
function card(...c) { app.replaceChildren(h('div', { class: 'sharepage' }, h('div', { class: 'card', style: { padding: '24px' } }, ...c), h('p', { class: 'muted', style: { textAlign: 'center', fontSize: '12px', marginTop: '14px' } }, 'FileShelf · 自托管文件分享'))); }

async function main() {
  let info;
  try { info = await j(`/api/s/${token}/info` + q()); } catch (e) { return card(h('h2', {}, '链接无效'), h('p', { class: 'muted' }, e.message)); }
  if (info.requires_key && !info.key_ok) {
    const inp = h('input', { class: 'input', placeholder: '请输入访问密钥', autofocus: true, onkeydown: (e) => { if (e.key === 'Enter') go(); } });
    const err = h('div', { style: { color: 'var(--danger)', minHeight: '22px', margin: '6px 0' } }, key ? '密钥不正确' : '');
    const go = () => { key = inp.value.trim(); sessionStorage.setItem('sk_' + token, key); main(); };
    return card(h('h2', { style: { marginTop: 0 } }, '🔑 需要访问密钥'), h('p', { class: 'muted' }, '这个分享受密钥保护。'), inp, err, h('button', { class: 'btn primary', onclick: go }, '确定'));
  }
  if (info.expired) return card(h('h2', {}, '分享已过期'), h('p', { class: 'muted' }, '请联系分享者重新生成链接。'));
  if (info.exhausted) return card(h('h2', {}, '下载次数已用完'), h('p', { class: 'muted' }, '请联系分享者重新生成链接。'));
  const meta = h('div', { class: 'muted', style: { fontSize: '13px', margin: '6px 0 14px' } }, [info.expires ? '有效至 ' + fmtDateTime(info.expires) : '永久有效', info.max_downloads ? `剩余下载 ${Math.max(0, info.max_downloads - info.downloads)} 次` : null, info.speed_kbps ? `限速 ${info.speed_kbps} KB/s` : null].filter(Boolean).join(' · '));
  if (!info.is_dir) {
    const k = kindOf(info.name); const box = h('div', {});
    const url = direct(info.name);
    card(h('div', { class: 'row' }, h('div', { class: 'fico ' + k, style: { width: '56px', height: '56px' } }, icon(k, 28)), h('div', { class: 'grow' }, h('h2', { style: { margin: 0, wordBreak: 'break-all' } }, info.name), h('div', { class: 'muted' }, fmtSize(info.size)))), meta, box,
      h('div', { class: 'row wrap' }, h('a', { class: 'btn primary', href: url, style: { textDecoration: 'none' } }, icon('download', 16), '下载'),
        h('button', { class: 'btn', onclick: () => copyText(location.origin + url) }, icon('link', 16), '复制直链')));
    return;
  }
  const list = h('div', {}); let cur = '';
  const crumbs = h('div', { class: 'row wrap', style: { marginBottom: '8px' } });
  async function open(path) {
    cur = path; list.replaceChildren(h('div', { class: 'spinner' }));
    try { const r = await j(`/api/s/${token}/list` + q({ path })); const es = r.entries.sort((a, b) => (b.is_dir - a.is_dir) || a.name.localeCompare(b.name, 'zh', { numeric: true }));
      crumbs.replaceChildren(h('button', { class: 'chip ghost', onclick: () => open('') }, '根目录'), ...path.split('/').filter(Boolean).map((p, i, a) => h('button', { class: 'chip ghost', onclick: () => open(a.slice(0, i + 1).join('/')) }, p)));
      list.replaceChildren(...(es.length ? es.map(e => h('div', { class: 'frow', onclick: () => e.is_dir ? open(e.path) : (location.href = direct(e.path)) }, h('div', { class: 'fico ' + kindOf(e.name, e.is_dir) }, icon(kindOf(e.name, e.is_dir))), h('div', { class: 'grow' }, h('div', { class: 'fname ellipsis' }, e.name), h('div', { class: 'fmeta' }, e.is_dir ? '文件夹' : fmtSize(e.size))), !e.is_dir && icon('download', 18))) : [h('div', { class: 'muted', style: { padding: '14px' } }, '空文件夹')]));
    } catch (e) { list.replaceChildren(h('div', { style: { color: 'var(--danger)' } }, e.message)); }
  }
  card(h('div', { class: 'row' }, icon('folder', 28), h('h2', { style: { margin: 0 } }, info.name)), meta, crumbs, list);
  open('');
}
main();
