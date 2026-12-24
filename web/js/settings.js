// 设置页:主题、存储概览、分享管理、标签/分类管理、改密码、PWA 安装
import { h, icon, api, toast, modal, ask, confirmBox, fmtSize, fmtDateTime, copyText, tagColor } from './util.js';
import { store, refreshMeta, colTree } from './store.js';

let V, box, deferredInstall;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });

export async function mount(view) { V = view; box = h('div', { class: 'page' }); V.append(h('div', { class: 'topbar' }, h('h2', {}, '设置')), box); await draw(); }

async function draw() {
  const pref = localStorage.getItem('fs_theme') || 'system';
  const seg = h('div', { class: 'seg' }, [['light', '白天', 'sun'], ['system', '跟随系统', 'monitor'], ['dark', '黑夜', 'moon']].map(([k, l, ic]) => h('button', { class: pref === k ? 'on' : '', onclick: () => { localStorage.setItem('fs_theme', k); window.__applyTheme(); window.dispatchEvent(new Event('fs:themechanged')); draw(); } }, icon(ic, 16), l)));
  const [stats, shares] = await Promise.all([api('/stats'), api('/shares'), refreshMeta('all')]);
  const total = stats.roots.reduce((a, r) => a + r.bytes, 0) || 1;
  box.replaceChildren(
    h('h3', {}, '外观'), h('div', { class: 'card set-row' }, h('span', { class: 'grow' }, '主题'), seg),
    h('h3', {}, '存储概览'), h('div', { class: 'card' }, stats.roots.map(r => h('div', { class: 'set-row', style: { flexDirection: 'column', alignItems: 'stretch', gap: '6px' } },
      h('div', { class: 'row' }, icon(r.kind === 'mount' ? 'folder' : 'files', 18), h('b', {}, r.label), h('span', { class: 'chip ghost', style: { cursor: 'default' } }, r.kind === 'mount' ? (r.writable ? '挂载·可写' : '挂载·只读') : '数据目录'), h('span', { class: 'grow' }), h('span', { class: 'muted' }, `${r.files} 个文件 · ${fmtSize(r.bytes)}${r.truncated ? '+' : ''}`)),
      h('div', { class: 'bar-usage' }, h('i', { style: { width: Math.max(1, r.bytes / total * 100) + '%' } }))))),
    h('h3', {}, `分享链接 (${shares.shares.length})`), sharesCard(shares),
    h('h3', {}, '标签与分类'), tagsCard(),
    h('h3', {}, '安全'), h('div', { class: 'card' },
      h('div', { class: 'set-row' }, h('span', { class: 'grow' }, '修改访问密码', store.session.password_from_env && h('div', { class: 'muted', style: { fontSize: '12px' } }, '当前由环境变量 FILESHELF_PASSWORD 管理')), h('button', { class: 'btn', disabled: store.session.password_from_env, onclick: pwDialog }, '修改')),
      h('div', { class: 'set-row' }, h('span', { class: 'grow' }, '退出登录'), h('button', { class: 'btn danger', onclick: () => window.__logout() }, icon('logout', 16), '退出'))),
    h('h3', {}, '关于'), h('div', { class: 'card' },
      h('div', { class: 'set-row' }, h('span', { class: 'grow' }, 'FileShelf'), h('span', { class: 'muted' }, 'v' + stats.version)),
      h('div', { class: 'set-row' }, h('span', { class: 'grow' }, '安装为应用(PWA)', h('div', { class: 'muted', style: { fontSize: '12px' } }, '浏览器菜单 →“添加到主屏幕 / 安装应用”')), deferredInstall && h('button', { class: 'btn primary', onclick: async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; draw(); } }, '安装')),
      h('div', { class: 'set-row' }, h('span', { class: 'grow' }, '开源地址 · MIT License'), h('a', { href: 'https://github.com/DMing623/FileShelf', target: '_blank', rel: 'noopener' }, 'GitHub'))));
}

function shareState(s, now) { if (s.expires && s.expires <= now) return ['已过期', 'var(--danger)']; if (s.max_downloads && s.downloads >= s.max_downloads) return ['次数用完', 'var(--danger)']; return ['有效', 'var(--ok)']; }
function sharesCard(r) {
  if (!r.shares.length) return h('div', { class: 'card empty', style: { padding: '24px' } }, '还没有分享。在「文件」页点文件右侧 ⋯ →「分享链接」创建。');
  return h('div', { class: 'card' }, r.shares.map(s => { const [lab, col] = shareState(s, r.now); const url = location.origin + '/s/' + s.token;
    return h('div', { class: 'set-row', style: { flexWrap: 'wrap' } }, icon(s.is_dir ? 'folder' : 'file', 20),
      h('div', { class: 'grow' }, h('div', { class: 'ellipsis', style: { fontWeight: 600 } }, s.name), h('div', { class: 'muted', style: { fontSize: '12px' } },
        [`${s.root}/${s.path}`, s.expires ? '到期 ' + fmtDateTime(s.expires) : '永久', `下载 ${s.downloads}${s.max_downloads ? '/' + s.max_downloads : ''} 次`, s.speed_kbps ? `限速 ${s.speed_kbps}KB/s` : null, s.has_key ? '🔑需密钥' : null].filter(Boolean).join(' · '))),
      h('span', { class: 'chip', style: { background: col } }, lab),
      h('button', { class: 'btn sm', onclick: () => copyText(url) }, '复制链接'),
      h('button', { class: 'btn sm danger', onclick: async () => { await api('/shares/' + s.token, { method: 'DELETE' }); toast('已撤销', 'ok'); draw(); } }, '撤销')); }));
}

function tagsCard() {
  const wrap = h('div', { class: 'card', style: { padding: '12px 14px' } });
  wrap.append(h('div', { class: 'lbl' }, '标签(点击重命名,右侧圆点改颜色)'));
  const tl = h('div', { class: 'row wrap' });
  store.tags.forEach(t => tl.append(h('span', { class: 'chip', style: { background: tagColor(t.name, t.color), padding: '3px 6px 3px 10px', gap: '8px' } },
    h('span', { style: { cursor: 'pointer' }, onclick: async () => { const n = await ask('重命名标签', t.name); if (n) try { await api('/tags/' + t.id, { method: 'PATCH', body: { name: n } }); draw(); } catch (e) { toast(e.message, 'err'); } } }, `${t.name} · ${t.count}`),
    h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#4f46e5', style: { width: '16px', height: '16px', border: 0, padding: 0, background: 'none', cursor: 'pointer' }, onchange: async (e) => { await api('/tags/' + t.id, { method: 'PATCH', body: { color: e.target.value } }); draw(); } }),
    h('span', { style: { cursor: 'pointer' }, onclick: async () => { if (await confirmBox(`删除标签“${t.name}”?文件本身不受影响。`, { danger: true, ok: '删除' })) { await api('/tags/' + t.id, { method: 'DELETE' }); draw(); } } }, '×'))));
  if (!store.tags.length) tl.append(h('span', { class: 'muted' }, '还没有标签'));
  wrap.append(tl, h('div', { class: 'lbl', style: { marginTop: '16px' } }, '分类(虚拟文件夹)'));
  const cl = h('div', {});
  const walk = (pid, d) => colTree(pid).forEach(c => { cl.append(h('div', { class: 'row', style: { padding: '4px 0 4px ' + d * 20 + 'px' } }, icon('folder', 16), h('span', { class: 'grow' }, c.name, h('span', { class: 'muted' }, `  ${c.count}`)),
    h('button', { class: 'btn sm', onclick: async () => { const n = await ask('新建子分类', '', { placeholder: '名称' }); if (n) { await api('/collections', { method: 'POST', body: { name: n, parent_id: c.id } }); draw(); } } }, '+子级'),
    h('button', { class: 'btn sm', onclick: async () => { const n = await ask('重命名分类', c.name); if (n) { await api('/collections/' + c.id, { method: 'PATCH', body: { name: n } }); draw(); } } }, '改名'),
    h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`删除分类“${c.name}”及其子分类?文件本身不受影响。`, { danger: true, ok: '删除' })) { await api('/collections/' + c.id, { method: 'DELETE' }); draw(); } } }, '删除'))); walk(c.id, d + 1); });
  walk(null, 0); if (!store.cols.length) cl.append(h('div', { class: 'muted' }, '还没有分类'));
  wrap.append(cl, h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: async () => { const n = await ask('新建分类', '', { placeholder: '名称' }); if (n) { await api('/collections', { method: 'POST', body: { name: n } }); draw(); } } }, icon('plus', 16), '新建分类')));
  return wrap;
}

function pwDialog() {
  const o = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' }), n = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' }), n2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  modal({ title: '修改密码', body: h('div', {}, h('label', { class: 'lbl' }, '当前密码'), o, h('label', { class: 'lbl' }, '新密码(至少 8 位)'), n, h('label', { class: 'lbl' }, '重复新密码'), n2), actions: [{ label: '取消' }, { label: '修改', primary: true, onclick: async () => {
    if (n.value !== n2.value) { toast('两次输入不一致', 'err'); return false; }
    try { await api('/password', { method: 'POST', body: { old: o.value, new: n.value } }); toast('密码已修改,请重新登录', 'ok'); setTimeout(() => location.reload(), 800); } catch (e) { toast(e.message, 'err'); return false; } } }] });
}
