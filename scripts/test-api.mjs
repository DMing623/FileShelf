#!/usr/bin/env node
// FileShelf 后端全链路 API 测试(零依赖,Node ≥ 18)。
// 用法:
//   本地二进制(默认,会起一个临时实例并测试挂载/符号链接越狱等):
//       node scripts/test-api.mjs                      # 使用 target/release/fileshelf
//       FILESHELF_BIN=/path/to/fileshelf node scripts/test-api.mjs
//   已运行的实例(例如 Docker 容器,跳过需要访问磁盘的用例):
//       BASE_URL=http://127.0.0.1:8080 FILESHELF_PASSWORD=xxx node scripts/test-api.mjs
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { t, assert, eq, run, Client } from './lib/harness.mjs';

const PW = process.env.FILESHELF_PASSWORD || 'test-password-123';
let base = process.env.BASE_URL, proc, tmp, LOCAL = !base;
const freePort = () => new Promise(r => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

if (LOCAL) {
  tmp = mkdtempSync(join(tmpdir(), 'fs-api-'));
  const data = join(tmp, 'data'), ro = join(tmp, 'ro'), rw = join(tmp, 'rw'), secret = join(tmp, 'secret');
  [data, ro, rw, secret].forEach(d => mkdirSync(d, { recursive: true }));
  writeFileSync(join(secret, 'passwd.txt'), 'TOP-SECRET'); writeFileSync(join(ro, 'hello.txt'), 'hello-ro'); mkdirSync(join(rw, 'sub'), { recursive: true }); writeFileSync(join(rw, 'sub', 'a.txt'), 'aaa');
  symlinkSync(secret, join(ro, 'escape')); symlinkSync(join(secret, 'passwd.txt'), join(rw, 'link.txt')); symlinkSync(join(rw, 'sub'), join(rw, 'goodlink'));
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  const bin = process.env.FILESHELF_BIN || new URL('../target/release/fileshelf', import.meta.url).pathname;
  proc = spawn(bin, [], { env: { ...process.env, FILESHELF_DATA: data, FILESHELF_PORT: String(port), FILESHELF_BIND: '127.0.0.1', FILESHELF_PASSWORD: PW, FILESHELF_MOUNTS: `ro=${ro}:ro;rw=${rw}:rw;bad=${join(data, '.system')}:rw`, FILESHELF_CHUNK_MB: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', d => log += d); proc.stderr.on('data', d => log += d); globalThis.__log = () => log;
  for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/api/session'); if (r.ok) break; } catch { } await new Promise(r => setTimeout(r, 100)); }
}
const c = new Client(base), anon = new Client(base);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const mk = (n, f = 7) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * f + (i >> 8)) & 255; return b; };

t('静态页面与安全头', async () => {
  const r = await anon.get('/'); eq(r.status, 200); assert(r.text.includes('FileShelf')); assert(!r.text.includes('__VERSION__'), '版本占位符未替换');
  assert((r.headers.get('content-security-policy') || '').includes("script-src 'self'"), '缺少 CSP'); eq(r.headers.get('x-content-type-options'), 'nosniff');
  eq((await anon.get('/manifest.webmanifest')).status, 200); const sw = await anon.get('/sw.js'); assert(sw.text.includes('fileshelf-') && !sw.text.includes('__VERSION__'));
  eq((await anon.get('/vendor/marked.min.js')).status, 200); eq((await anon.get('/s/abc')).status, 200); eq((await anon.get('/no-such.js')).status, 404);
});
t('未登录访问 API 返回 401', async () => { for (const p of ['/api/fs/list?root=files', '/api/tags', '/api/books', '/api/shares', '/api/stats']) eq((await anon.get(p)).status, 401, p); const s = await anon.get('/api/session'); eq(s.json.authenticated, false); assert(!s.json.roots); });
t('错误密码被拒绝,正确密码登录', async () => { eq((await anon.post('/api/login', { password: 'wrong' })).status, 401); eq((await c.post('/api/login', { password: PW })).status, 200); assert(c.cookie.startsWith('fs_session=')); const s = await c.get('/api/session'); eq(s.json.authenticated, true); assert(s.json.roots.length >= 3); });
t('跨站 Origin 的写请求被拒绝', async () => { const r = await c.post('/api/fs/mkdir', { root: 'files', path: 'evil' }, { headers: { origin: 'https://evil.example' } }); eq(r.status, 403); });
t('目录:新建/列出/重命名', async () => {
  eq((await c.post('/api/fs/mkdir', { root: 'files', path: 'docs' })).status, 200); eq((await c.post('/api/fs/mkdir', { root: 'files', path: 'docs' })).status, 409);
  eq((await c.post('/api/fs/mkdir', { root: 'files', path: 'a/b' })).status, 404, '父目录不存在');
  const l = await c.get('/api/fs/list?root=files'); assert(l.json.entries.some(e => e.name === 'docs' && e.is_dir));
  eq((await c.post('/api/fs/rename', { root: 'files', path: 'docs', new_name: 'docs2' })).status, 200); eq((await c.post('/api/fs/rename', { root: 'files', path: 'docs2', new_name: 'a/b' })).status, 400);
});
t('路径穿越全部被拦截', async () => {
  for (const p of ['../notes', '..', 'docs2/../../notes', '%2e%2e/notes', '..%2f..%2fetc']) { const r = await c.get(`/api/fs/list?root=files&path=${encodeURIComponent(p)}`); assert([403, 404].includes(r.status), `${p} -> ${r.status}`); }
  for (const p of ['../../../etc/passwd', '/etc/passwd', 'a/../../x']) { const r = await c.get(`/api/fs/raw?root=files&path=${encodeURIComponent(p)}`); assert(r.status >= 400 && !r.text.includes('root:'), `${p} -> ${r.status}`); }
  eq((await c.get('/api/fs/list?root=nope')).status, 404);
});
t('分片上传 + 断点续传 + 完整性', async () => {
  const data = mk(2.5 * 1024 * 1024 | 0); const init = await c.post('/api/upload/init', { root: 'files', dir: 'docs2', name: 'big.bin', size: data.length }); eq(init.status, 200); eq(init.json.total, 3);
  const cs = init.json.chunk_size; const up = (i) => c.put(`/api/upload/${init.json.id}/${i}`, data.slice(i * cs, Math.min(data.length, (i + 1) * cs)));
  eq((await up(0)).status, 200); eq((await up(2)).status, 200);
  eq((await c.put(`/api/upload/${init.json.id}/1`, data.slice(0, 10))).status, 400, '大小不符应拒绝');
  const re = await c.post('/api/upload/init', { root: 'files', dir: 'docs2', name: 'big.bin', size: data.length }); eq(re.json.id, init.json.id, '应复用上传会话'); eq(re.json.received, [0, 2]);
  eq((await c.post(`/api/upload/${init.json.id}/finish`)).status, 409, '缺分片不能 finish'); eq((await up(1)).status, 200);
  const fin = await c.post(`/api/upload/${init.json.id}/finish`); eq(fin.status, 200); eq(fin.json.path, 'docs2/big.bin');
  const r = await c.get('/api/fs/raw?root=files&path=docs2/big.bin', { raw: true }); const got = new Uint8Array(await r.arrayBuffer()); eq(got.length, data.length); assert(got.every((v, i) => v === data[i]), '内容不一致');
  const i2 = await c.post('/api/upload/init', { root: 'files', dir: 'docs2', name: 'big.bin', size: 4 }); await c.put(`/api/upload/${i2.json.id}/0`, new Uint8Array([1, 2, 3, 4])); const f2 = await c.post(`/api/upload/${i2.json.id}/finish`); eq(f2.json.name, 'big (1).bin', '同名自动改名');
});
t('直传上传 / 空文件 / 文件名校验', async () => {
  const r = await c.put('/api/upload/direct?root=files&dir=docs2&name=hello.txt', 'hello world'); eq(r.status, 200); eq((await c.put('/api/upload/direct?root=files&dir=docs2&name=..%2Fx.txt', 'x')).status, 400);
  const e = await c.post('/api/upload/init', { root: 'files', dir: '', name: 'empty.txt', size: 0 }); eq(e.json.total, 0); eq((await c.post(`/api/upload/${e.json.id}/finish`)).status, 200);
  eq((await c.post('/api/upload/init', { root: 'files', dir: '', name: '../x', size: 1 })).status, 400);
});
t('Range 与下载头', async () => {
  const r = await c.get('/api/fs/raw?root=files&path=docs2/hello.txt', { headers: { range: 'bytes=6-' }, raw: true }); eq(r.status, 206); eq(await r.text(), 'world'); eq(r.headers.get('content-range'), 'bytes 6-10/11');
  eq((await c.get('/api/fs/raw?root=files&path=docs2/hello.txt', { headers: { range: 'bytes=99-' }, raw: true })).status, 416);
  const d = await c.get('/api/fs/raw?root=files&path=docs2/hello.txt&dl=1', { raw: true }); assert(d.headers.get('content-disposition').startsWith('attachment')); assert((d.headers.get('content-security-policy') || '').includes('sandbox'));
});
t('HTML/SVG 文件不会以可执行类型返回(防 XSS)', async () => {
  await c.put('/api/upload/direct?root=files&dir=docs2&name=x.html', '<script>alert(1)</script>'); const r = await c.get('/api/fs/raw?root=files&path=docs2/x.html', { raw: true });
  assert(r.headers.get('content-type').startsWith('text/plain'), r.headers.get('content-type')); assert(r.headers.get('content-security-policy').includes('sandbox'));
});
t('文本读写与并发修改冲突', async () => {
  const w = await c.put('/api/fs/text', { root: 'files', path: 'docs2/n.txt', content: 'v1', create_only: true }); eq(w.status, 200); eq((await c.put('/api/fs/text', { root: 'files', path: 'docs2/n.txt', content: 'x', create_only: true })).status, 409);
  const g = await c.get('/api/fs/text?root=files&path=docs2/n.txt'); eq(g.json.content, 'v1');
  eq((await c.put('/api/fs/text', { root: 'files', path: 'docs2/n.txt', content: 'v2', mtime: g.json.mtime })).status, 200); eq((await c.put('/api/fs/text', { root: 'files', path: 'docs2/n.txt', content: 'v3', mtime: g.json.mtime - 100 })).status, 409);
  await c.put('/api/upload/direct?root=files&dir=docs2&name=bin.dat', new Uint8Array([0xff, 0xfe, 0x80, 0x81])); eq((await c.get('/api/fs/text?root=files&path=docs2/bin.dat')).status, 400);
});
t('标签与分类:一个文件多标签、多分类,本体只有一份', async () => {
  const items = [{ root: 'files', path: 'docs2/hello.txt' }, { root: 'files', path: 'docs2/n.txt' }];
  const c1 = await c.post('/api/collections', { name: '项目A' }); const c2 = await c.post('/api/collections', { name: '子项', parent_id: c1.json.id }); const c3 = await c.post('/api/collections', { name: '归档' });
  eq((await c.post('/api/items/bulk', { items, add_tags: ['重要', 'work'], add_collections: [c2.json.id, c3.json.id] })).status, 200);
  const l = await c.get('/api/fs/list?root=files&path=docs2'); const h = l.json.entries.find(e => e.name === 'hello.txt'); eq(h.tags.length, 2); eq(h.cols.length, 2);
  const tags = (await c.get('/api/tags?scope=files')).json.tags; const tid = tags.find(x => x.name === '重要').id; eq(tags.find(x => x.name === '重要').count, 2);
  eq((await c.get('/api/items?tag=' + tid)).json.entries.length, 2); eq((await c.get('/api/items?collection=' + c1.json.id)).json.entries.length, 2, '父分类应包含子分类的文件');
  eq((await c.get('/api/items?collection=' + c3.json.id + '&tag=' + tid)).json.entries.length, 2);
  eq((await c.req('PATCH', '/api/collections/' + c1.json.id, { body: { parent_id: c2.json.id } })).status, 400, '不能形成环');
  eq((await c.post('/api/items/bulk', { items: [{ root: 'files', path: 'nope.txt' }], add_tags: ['x'] })).status, 404);
  eq((await c.post('/api/items/bulk', { items: [{ root: 'files', path: '../x' }], add_tags: ['x'] })).status, 403);
  eq((await c.post('/api/items/bulk', { items: [items[0]], set_tags: ['only'], set_collections: [] })).status, 200); eq((await c.get('/api/item?root=files&path=docs2/hello.txt')).json.tags.length, 1);
});
t('重命名/移动后标签跟随,删除后清理', async () => {
  await c.post('/api/fs/mkdir', { root: 'files', path: 'moved' }); const r = await c.post('/api/fs/move', { root: 'files', paths: ['docs2/hello.txt'], dest_root: 'files', dest_dir: 'moved' }); eq(r.status, 200);
  eq((await c.get('/api/item?root=files&path=moved/hello.txt')).json.tags.length, 1, '移动后应保留标签');
  const cp = await c.post('/api/fs/move', { root: 'files', paths: ['moved/hello.txt'], dest_root: 'files', dest_dir: 'docs2', copy: true }); eq(cp.status, 200); eq((await c.get('/api/item?root=files&path=docs2/hello.txt')).json.tags.length, 0, '复制不带标签');
  eq((await c.post('/api/fs/move', { root: 'files', paths: ['moved'], dest_root: 'files', dest_dir: 'moved' })).status, 400, '不能移入自身');
  eq((await c.post('/api/fs/rename', { root: 'files', path: 'moved', new_name: 'moved2' })).status, 200); eq((await c.get('/api/item?root=files&path=moved2/hello.txt')).json.tags.length, 1, '目录改名后子项标签保留');
  eq((await c.post('/api/fs/delete', { root: 'files', paths: ['moved2'] })).status, 200); eq((await c.get('/api/item?root=files&path=moved2/hello.txt')).json.tags.length, 0);
  if (LOCAL) assert(readdirSync(join(tmp, 'data', '.system', 'trash')).length >= 1, '应进入回收站');
});
t('搜索', async () => { const r = await c.get('/api/fs/search?root=files&q=BIG'); assert(r.json.entries.some(e => e.name === 'big.bin')); });
t('笔记:创建/列表/搜索/图片资源', async () => {
  eq((await c.put('/api/fs/text', { root: 'notes', path: '日记/2026-01-01.md', content: '# 元旦\n\n公式 $E=mc^2$ 与 [[Other]]', create_only: true })).status, 200);
  await c.put('/api/upload/direct?root=notes&dir=_assets&name=p.png', new Uint8Array([137, 80, 78, 71]));
  const l = await c.get('/api/notes/list'); assert(l.json.notes.some(n => n.path === '日记/2026-01-01.md')); assert(l.json.dirs.includes('日记')); assert(!l.json.notes.some(n => n.path.includes('_assets')));
  const s = await c.get('/api/notes/search?q=' + encodeURIComponent('E=mc')); eq(s.json.results.length, 1); assert(s.json.results[0].snippet.includes('E=mc'));
});
t('阅读器:TXT 分章(GBK)', async () => {
  const body = Array.from({ length: 5 }, (_, i) => `第${['一', '二', '三', '四', '五'][i]}章 标题${i}\n` + '这是正文内容。'.repeat(30) + '\n').join('\n');
  if (LOCAL) { const iconv = execSync('python3 -c "import sys;sys.stdout.buffer.write(sys.stdin.read().encode(\'gb18030\'))"', { input: body }); eq((await c.put('/api/upload/direct?root=books&dir=&name=gbk.txt', iconv)).status, 200); }
  else eq((await c.put('/api/upload/direct?root=books&dir=&name=gbk.txt', body)).status, 200);
  const l = await c.get('/api/books'); const b = l.json.books.find(x => x.name === 'gbk.txt'); assert(b, '书架应自动收录 books 目录'); eq(b.format, 'txt');
  const toc = await c.get(`/api/books/${b.id}/toc`); eq(toc.json.chapters.length, 5); eq(toc.json.chapters[0].title, '第一章 标题0');
  const ch = await c.get(`/api/books/${b.id}/chapter/2`); assert(ch.json.text.includes('这是正文内容'), '应正确解码 GBK'); eq(ch.json.title, '第三章 标题2'); eq((await c.get(`/api/books/${b.id}/chapter/99`)).status, 404);
  eq((await c.put(`/api/books/${b.id}/progress`, { chapter: 2, pos: 0.5, percent: 0.5 })).status, 200); const p = await c.get(`/api/books/${b.id}/progress`); eq(p.json.chapter, 2); eq((await c.get('/api/books')).json.books.find(x => x.id === b.id).progress.percent, 0.5);
});
t('阅读器:EPUB 目录/章节/封面/脚本隔离', async () => {
  if (!LOCAL) return; const d = join(tmp, 'epub'); mkdirSync(join(d, 'META-INF'), { recursive: true }); mkdirSync(join(d, 'OEBPS'), { recursive: true });
  writeFileSync(join(d, 'mimetype'), 'application/epub+zip'); writeFileSync(join(d, 'META-INF/container.xml'), '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  writeFileSync(join(d, 'OEBPS/content.opf'), '<package><metadata><dc:title>测试书</dc:title><meta name="cover" content="cv"/></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="cv" href="cover.png" media-type="image/png"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
  writeFileSync(join(d, 'OEBPS/toc.ncx'), '<ncx><navMap><navPoint id="a"><navLabel><text>开篇</text></navLabel><content src="c1.xhtml"/></navPoint><navPoint id="b"><navLabel><text>终章</text></navLabel><content src="c2.xhtml#x"/></navPoint></navMap></ncx>');
  writeFileSync(join(d, 'OEBPS/c1.xhtml'), '<html><body><h1>开篇</h1><script>alert(1)</script></body></html>'); writeFileSync(join(d, 'OEBPS/c2.xhtml'), '<html><body><p id="x">终章内容</p></body></html>'); writeFileSync(join(d, 'OEBPS/cover.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  execSync(`cd ${d} && zip -q -X0 ../t.epub mimetype && zip -q -Xr9 ../t.epub META-INF OEBPS`); const buf = readFileSync(join(tmp, 't.epub'));
  eq((await c.put('/api/upload/direct?root=books&dir=sub&name=t.epub', buf)).status, 200);
  const b = (await c.get('/api/books')).json.books.find(x => x.name === 't.epub'); assert(b); const toc = await c.get(`/api/books/${b.id}/toc`);
  eq(toc.json.title, '测试书'); eq(toc.json.chapters.map(x => x.title), ['开篇', '终章']); eq(toc.json.spine, ['OEBPS/c1.xhtml', 'OEBPS/c2.xhtml']);
  const r = await c.get(`/api/books/${b.id}/epub/OEBPS/c1.xhtml`); eq(r.status, 200); assert(r.headers.get('content-type').startsWith('text/html')); assert(r.headers.get('content-security-policy').includes('sandbox'), 'EPUB 内容必须沙箱化');
  eq((await c.get(`/api/books/${b.id}/cover`)).status, 200); const gb = (await c.get('/api/books')).json.books.find(x => x.name === 'gbk.txt'); eq((await c.get(`/api/books/${gb.id}/cover`)).status, 204, '无封面返回 204'); eq((await c.get(`/api/books/${b.id}/epub/OEBPS/nope.xhtml`)).status, 404); eq((await c.get(`/api/books/${b.id}/epub/..%2f..%2fetc%2fpasswd`)).status, 404);
});
t('分享:密钥 / 次数 / 过期 / 限速 / Range 绕过', async () => {
  await c.put('/api/upload/direct?root=files&dir=&name=share.bin', mk(64 * 1024));
  const s = await c.post('/api/shares', { root: 'files', path: 'share.bin', max_downloads: 2, key: 'k3y' }); eq(s.status, 200); const tok = s.json.token;
  eq((await anon.get(`/api/s/${tok}/info`)).json.key_ok, false); eq((await anon.get(`/api/s/${tok}/info?key=k3y`)).json.key_ok, true);
  eq((await anon.get(`/d/${tok}/share.bin`)).status, 403); eq((await anon.get(`/d/${tok}/share.bin?key=bad`)).status, 403);
  const d1 = await anon.get(`/d/${tok}/share.bin?key=k3y`, { raw: true }); eq(d1.status, 200); eq((await d1.arrayBuffer()).byteLength, 65536); assert(d1.headers.get('content-disposition').startsWith('attachment'));
  eq((await anon.get(`/d/${tok}/share.bin`, { headers: { 'x-share-key': 'k3y' }, raw: true })).status, 200, '密钥可走请求头');
  eq((await anon.get(`/d/${tok}/share.bin?key=k3y`)).status, 410, '第 3 次应被拒绝(次数用完)');
  const noRange = await anon.get(`/d/${tok}/share.bin?key=k3y`, { headers: { range: 'bytes=1-' } }); assert([403, 410].includes(noRange.status), 'Range 不能绕过次数限制 ' + noRange.status);
  assert((await anon.get(`/api/s/${tok}/info?key=k3y`)).json.exhausted); eq((await anon.get('/api/s/doesnotexist/info')).status, 404);
  const list = (await c.get('/api/shares')).json.shares.find(x => x.token === tok); eq(list.downloads, 2); eq((await c.del('/api/shares/' + tok)).status, 200); eq((await anon.get(`/d/${tok}/share.bin?key=k3y`)).status, 404);
  // 过期
  const ex = await c.post('/api/shares', { root: 'files', path: 'share.bin', expires_in: 1 }); await sleep(2100); eq((await anon.get(`/d/${ex.json.token}/share.bin`)).status, 410); assert((await anon.get(`/api/s/${ex.json.token}/info`)).json.expired);
  // 限速:64KB @ 32KB/s ≥ ~1.5s
  const sp = await c.post('/api/shares', { root: 'files', path: 'share.bin', speed_kbps: 32 }); const t0 = Date.now(); const rr = await anon.get(`/d/${sp.json.token}/share.bin`, { raw: true }); await rr.arrayBuffer(); const el = Date.now() - t0; assert(el > 1200, `限速未生效: ${el}ms`);
  eq((await c.post('/api/shares', { root: 'files', path: '' })).status, 400);
});
t('分享目录:只能访问分享范围内的文件', async () => {
  await c.put('/api/upload/direct?root=files&dir=pub&name=a.txt', 'public-a'); await c.put('/api/upload/direct?root=files&dir=pub/inner&name=b.txt', 'public-b'); await c.put('/api/upload/direct?root=files&dir=&name=private.txt', 'PRIVATE');
  const s = await c.post('/api/shares', { root: 'files', path: 'pub' }); const tok = s.json.token;
  const l = await anon.get(`/api/s/${tok}/list`); eq(l.json.entries.map(e => e.name).sort(), ['a.txt', 'inner']); eq((await anon.get(`/api/s/${tok}/list?path=inner`)).json.entries[0].name, 'b.txt');
  eq((await anon.get(`/d/${tok}/inner/b.txt`)).text, 'public-b'); for (const p of ['../private.txt', '..%2fprivate.txt', 'inner/../../private.txt', '%2e%2e/private.txt']) { const r = await anon.get(`/d/${tok}/${p}`); assert(r.status >= 400 && !r.text.includes('PRIVATE'), p + ' -> ' + r.status); }
  assert((await anon.get(`/api/s/${tok}/list?path=..`)).status >= 400);
});
t('挂载:只读不可写、符号链接越狱被拦截、系统目录不可挂载', async () => {
  if (!LOCAL) return; const roots = (await c.get('/api/session')).json.roots.map(r => r.name); assert(roots.includes('ro') && roots.includes('rw')); assert(!roots.includes('bad'), '包含系统目录的挂载应被拒绝');
  eq((await c.get('/api/fs/raw?root=ro&path=hello.txt')).text, 'hello-ro'); eq((await c.post('/api/fs/mkdir', { root: 'ro', path: 'x' })).status, 403); eq((await c.put('/api/upload/direct?root=ro&dir=&name=x.txt', 'x')).status, 403);
  eq((await c.post('/api/fs/delete', { root: 'ro', paths: ['hello.txt'] })).status, 403); eq((await c.post('/api/fs/rename', { root: 'ro', path: 'hello.txt', new_name: 'z' })).status, 403);
  eq((await c.post('/api/fs/move', { root: 'ro', paths: ['hello.txt'], dest_root: 'files', dest_dir: '' })).status, 403, '只读源不能移动'); eq((await c.post('/api/fs/move', { root: 'ro', paths: ['hello.txt'], dest_root: 'files', dest_dir: '', copy: true })).status, 200, '只读源可以复制');
  for (const p of ['escape', 'escape/passwd.txt']) { const r = await c.get(`/api/fs/raw?root=ro&path=${p}`); assert(r.status >= 400 && !r.text.includes('TOP-SECRET'), p + ' -> ' + r.status); }
  eq((await c.get('/api/fs/list?root=ro')).json.entries.map(e => e.name), ['hello.txt'], '越狱符号链接不应出现在列表');
  eq((await c.get('/api/fs/list?root=rw')).json.entries.map(e => e.name).sort(), ['goodlink', 'sub'], '指向外部的链接隐藏,指向内部的保留');
  assert((await c.get('/api/fs/raw?root=rw&path=link.txt')).status >= 400); eq((await c.get('/api/fs/raw?root=rw&path=goodlink/a.txt')).text, 'aaa');
  const sh = await c.post('/api/shares', { root: 'ro', path: 'escape' }); assert(sh.status >= 400, '不能分享越狱链接');
  eq((await c.post('/api/fs/mkdir', { root: 'rw', path: 'newdir' })).status, 200); eq((await c.post('/api/fs/delete', { root: 'rw', paths: ['link.txt'] })).status, 200, '删除链接本身可以'); assert(existsSync(join(tmp, 'secret', 'passwd.txt')), '删除链接不能删到目标');
  eq((await c.post('/api/fs/delete', { root: 'rw', paths: ['sub'] })).status, 200);
});
t('登录限速、改密码、退出', async () => {
  const bad = new Client(base); let last; for (let i = 0; i < 7; i++) last = await bad.post('/api/login', { password: 'nope' + i }); eq(last.status, 429, '连续失败应被限速');
  const lo = await c.post('/api/logout'); eq(lo.status, 200); eq((await c.get('/api/stats')).status, 401);
  if (!process.env.BASE_URL) { eq((await anon.post('/api/password', { old: PW, new: 'x' })).status, 401); }
});

const code = await run(`FileShelf API 测试 (${LOCAL ? '本地二进制' : base})`);
if (proc) { proc.kill('SIGTERM'); if (code && globalThis.__log) console.log('--- 服务日志 ---\n' + globalThis.__log().slice(-3000)); }
process.exit(code ? 1 : 0);
