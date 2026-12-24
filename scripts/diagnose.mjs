#!/usr/bin/env node
// 诊断运行中的实例。用法: BASE_URL=http://127.0.0.1:8080 FILESHELF_PASSWORD=xxx node scripts/diagnose.mjs
import { Client } from './lib/harness.mjs';
const base = process.env.BASE_URL || 'http://127.0.0.1:8080', pw = process.env.FILESHELF_PASSWORD;
const c = new Client(base); const ok = (m) => console.log('  ✓ ' + m), no = (m) => console.log('  ✗ ' + m);
console.log('诊断 ' + base);
try { const s = await c.get('/api/session'); s.status === 200 ? ok(`服务可达,版本 ${s.json.version}`) : no('/api/session 状态 ' + s.status); } catch (e) { no('无法连接: ' + e.message); process.exit(1); }
const hh = await c.get('/'); /script-src 'self'/.test(hh.headers.get('content-security-policy') || '') ? ok('CSP 头存在') : no('缺少 CSP 头');
if (!pw) { console.log('未提供 FILESHELF_PASSWORD,跳过登录后的检查'); process.exit(0); }
const l = await c.post('/api/login', { password: pw }); if (l.status !== 200) { no('登录失败: ' + (l.json?.error || l.status)); process.exit(1); } ok('登录成功');
const st = (await c.get('/api/stats')).json;
for (const r of st.roots) console.log(`  · 根目录 ${r.name.padEnd(8)} ${r.writable ? 'rw' : 'ro'} ${String(r.files).padStart(6)} 个文件 ${(r.bytes / 1048576).toFixed(1)} MB${r.truncated ? ' (统计被截断)' : ''}`);
console.log(`  · 标签 ${st.tags} · 分类 ${st.collections} · 分享 ${st.shares}`);
const w = await c.put('/api/upload/direct?root=files&dir=&name=.diagnose-probe', 'x'); if (w.status === 200) { ok('data/files 可写'); await c.post('/api/fs/delete', { root: 'files', paths: [w.json.path], permanent: true }); } else no('data/files 不可写: ' + (w.json?.error || w.status) + ' (检查 ./data 的属主与 PUID/PGID)');
const sh = (await c.get('/api/shares')).json.shares; const now = Math.floor(Date.now() / 1000);
console.log(`  · 分享 ${sh.length} 个,其中已过期 ${sh.filter(s => s.expires && s.expires <= now).length},次数用完 ${sh.filter(s => s.max_downloads && s.downloads >= s.max_downloads).length}`);
