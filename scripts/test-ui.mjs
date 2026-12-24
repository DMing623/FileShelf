#!/usr/bin/env node
// FileShelf WebUI 端到端测试(Playwright + 系统 Chromium)。
// 依赖: npm i playwright-core(装在任意目录并设置 NODE_PATH,或在 scripts/ 下安装);CHROMIUM=/usr/bin/chromium
// 用法: node scripts/test-ui.mjs   (自动起一个临时实例并播种数据;截图保存到 $SHOTS,默认 /tmp/fs-shots)
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { createServer } from 'node:net';
import { createRequire } from 'node:module'; import { t, assert, eq, run } from './lib/harness.mjs';
const require = createRequire(import.meta.url); const { chromium } = require('playwright-core');
const PW = 'ui-test-pass-1'; const SHOTS = process.env.SHOTS || '/tmp/fs-shots'; mkdirSync(SHOTS, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'fs-ui-')); const data = join(tmp, 'data'); mkdirSync(data);
const port = await new Promise(r => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); }); const base = `http://127.0.0.1:${port}`;
const bin = process.env.FILESHELF_BIN || new URL('../target/release/fileshelf', import.meta.url).pathname;
const proc = spawn(bin, [], { env: { ...process.env, FILESHELF_DATA: data, FILESHELF_PORT: String(port), FILESHELF_BIND: '127.0.0.1', FILESHELF_PASSWORD: PW, FILESHELF_CHUNK_MB: '1' }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/session')).ok) break; } catch { } await new Promise(r => setTimeout(r, 100)); }
// 播种
let cookie = ''; const api = async (m, p, body, raw) => { const r = await fetch(base + p, { method: m, headers: { cookie, ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ? body : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json().catch(() => ({})); };
await api('POST', '/api/login', { password: PW });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64');
await api('PUT', '/api/upload/direct?root=files&dir=相册&name=pic.png', png, true); await api('PUT', '/api/upload/direct?root=files&dir=&name=readme.txt', 'hello file', true);
const chapters = Array.from({ length: 12 }, (_, i) => `第${i + 1}章 测试章节${i + 1}\n` + ('这是第' + (i + 1) + '章的正文内容,用来测试阅读器的滚动与翻页效果。').repeat(60) + '\n').join('\n');
await api('PUT', '/api/upload/direct?root=books&dir=&name=小说.txt', chapters, true);
const d = join(tmp, 'e'); mkdirSync(join(d, 'META-INF'), { recursive: true }); mkdirSync(join(d, 'OEBPS'), { recursive: true }); writeFileSync(join(d, 'mimetype'), 'application/epub+zip');
writeFileSync(join(d, 'META-INF/container.xml'), '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>');
writeFileSync(join(d, 'OEBPS/content.opf'), '<package><metadata><dc:title>示例电子书</dc:title></metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>');
writeFileSync(join(d, 'OEBPS/nav.xhtml'), '<html><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">序言</a></li><li><a href="c2.xhtml">正文</a></li></ol></nav></body></html>');
writeFileSync(join(d, 'OEBPS/c1.xhtml'), '<html><body><h1>序言</h1>' + '<p>EPUB 第一章内容。</p>'.repeat(80) + '</body></html>'); writeFileSync(join(d, 'OEBPS/c2.xhtml'), '<html><body><h1>正文</h1><p>EPUB 第二章。</p></body></html>');
execSync(`cd ${d} && zip -q -X0 ../e.epub mimetype && zip -q -Xr9 ../e.epub META-INF OEBPS`); await api('PUT', '/api/upload/direct?root=books&dir=&name=示例.epub', readFileSync(join(tmp, 'e.epub')), true);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
async function newPage(opts = {}) { const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, ...opts }); const p = await ctx.newPage(); p.on('pageerror', e => errors.push('pageerror: ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/status of 401|Blocked script execution/.test(m.text())) errors.push('console: ' + m.text()); }); p.on('requestfailed', r => { if (!/\/d\//.test(r.url())) errors.push('requestfailed: ' + r.url()); }); return p; }
const shot = (p, n) => p.screenshot({ path: join(SHOTS, n + '.png') });
const page = await newPage(); page.setDefaultTimeout(10000);

t('登录页与登录', async () => {
  await page.goto(base + '/'); await page.waitForSelector('.login'); await shot(page, '01-login');
  await page.fill('input[type=password]', 'wrong'); await page.click('.login .btn.primary'); await page.waitForFunction(() => document.body.innerText.includes('密码错误'));
  await page.fill('input[type=password]', PW); await page.keyboard.press('Enter'); await page.waitForSelector('.rail'); eq(new URL(page.url()).hash, '#/files');
});
t('文件页:列表、进入文件夹、图片预览', async () => {
  await page.waitForSelector('.frow'); const names = await page.$$eval('.fname', e => e.map(x => x.textContent)); assert(names.includes('相册') && names.includes('readme.txt'), names.join());
  await shot(page, '02-files'); await page.click('.fname:text("相册")'); await page.waitForSelector('.fname:text("pic.png")'); await page.click('.fname:text("pic.png")'); await page.waitForSelector('.viewer img.pv'); await shot(page, '03-preview'); await page.keyboard.press('Escape');
});
t('上传:通过系统文件选择器分片上传', async () => {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), (async () => { await page.click('#upbtn'); await page.click('.ctx-item:has-text("上传文件")'); })()]);
  writeFileSync(join(tmp, 'up.bin'), Buffer.alloc(2.2 * 1024 * 1024, 7)); await fc.setFiles(join(tmp, 'up.bin')); await page.waitForSelector('.upit.done', { timeout: 15000 }); await page.waitForSelector('.fname:text("up.bin")'); await shot(page, '04-upload');
  eq(readFileSync(join(data, 'files/相册/up.bin')).length, Math.floor(2.2 * 1024 * 1024));
});
t('标签与分类对话框', async () => {
  await page.click('.frow:has-text("up.bin") .more'); await page.click('.ctx-item:has-text("标签与分类")'); await page.fill('.modal input[list]', '测试标签'); await page.keyboard.press('Enter');
  await page.fill('.modal input[placeholder="新建分类名称"]', '我的分类'); await page.click('.modal .btn:text-is("新建")'); await page.waitForSelector('.modal label:has-text("我的分类") input:checked'); await shot(page, '05-tagdlg');
  await page.click('.modal .btn.primary:text("保存")'); await page.waitForSelector('.side .it:has-text("测试标签")'); await page.waitForSelector('.side .it:has-text("我的分类")'); await page.click('.side .it:has-text("我的分类")'); await page.waitForSelector('.fname:text("up.bin")');
});
t('新建文件夹 / 重命名 / 删除', async () => {
  await page.click('.side .it:has-text("我的文件")'); await page.waitForSelector('.frow'); await page.click('#upbtn'); await page.click('.ctx-item:has-text("新建文件夹")'); await page.fill('.modal input', '新目录'); await page.keyboard.press('Enter'); await page.waitForSelector('.fname:text("新目录")');
  await page.click('.frow:has-text("新目录") .more'); await page.click('.ctx-item:has-text("重命名")'); await page.fill('.modal input', '新目录2'); await page.keyboard.press('Enter'); await page.waitForSelector('.fname:text("新目录2")');
  await page.click('.frow:has-text("新目录2") .more'); await page.click('.ctx-item:has-text("删除")'); await page.click('.modal .btn.danger'); await page.waitForFunction(() => !document.body.innerText.includes('新目录2'));
});
t('分享对话框生成链接,匿名访问分享页', async () => {
  await page.click('.frow:has-text("readme.txt") .more'); await page.click('.ctx-item:has-text("分享链接")'); await page.selectOption('.modal select', '3600'); await page.fill('.modal input[placeholder="不限制"]', '3'); await page.fill('.modal input[placeholder="留空=无需密钥"]', 'abc123'); await page.click('.modal .btn.primary:text("生成链接")');
  await page.waitForSelector('.modal input[readonly]'); const url = await page.$eval('.modal input[readonly]', e => e.value); assert(url.includes('/s/')); await page.click('.modal .btn.primary:text("完成")');
  const anon = await newPage(); await anon.goto(url); await anon.waitForSelector('input[placeholder*="密钥"]'); await anon.fill('input', 'abc123'); await anon.click('.btn.primary:text("确定")'); await anon.waitForSelector('a.btn:has-text("下载")'); await shot(anon, '06-sharepage');
  const [dl] = await Promise.all([anon.waitForEvent('download'), anon.click('a.btn:has-text("下载")')]); eq(readFileSync(await dl.path(), 'utf8'), 'hello file'); await anon.context().close();
});
t('笔记:新建、Markdown + LaTeX 渲染、自动保存、双链', async () => {
  await page.goto(base + '/#/notes'); await page.waitForSelector('.nside'); await page.click('.nside .icon-btn[title="新建笔记"]'); await page.fill('.modal input', '数学笔记'); await page.keyboard.press('Enter'); await page.waitForSelector('textarea.md');
  await page.fill('textarea.md', '# 公式\n\n行内 $E=mc^2$ 与块:\n\n$$\\int_0^1 x^2\\,dx=\\frac13$$\n\n- [ ] 待办\n\n[[不存在的笔记]] <script>window.__xss=1</script>\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  await page.waitForSelector('.preview .katex', { timeout: 8000 }); await page.waitForSelector('.preview .katex-display'); await page.waitForFunction(() => document.querySelector('.status').textContent.includes('已保存'), null, { timeout: 8000 });
  assert(!(await page.evaluate(() => window.__xss)), 'XSS 被执行!'); assert((await page.$$('.preview script')).length === 0); await shot(page, '07-notes');
  assert(readFileSync(join(data, 'notes/数学笔记.md'), 'utf8').includes('E=mc^2'), '明文应落盘');
  await page.click('.etitle .icon-btn[title="标签与分类"]'); await page.fill('.modal input[list]', '学习'); await page.keyboard.press('Enter'); await page.click('.modal .btn.primary:text("保存")'); await page.waitForSelector('.etags .chip:has-text("学习")');
  await page.click('.nside .chip:has-text("标签")'); await page.click('.ctx-item:has-text("学习")'); await page.waitForSelector('.nside .tree-it:has-text("数学笔记")');
});
t('笔记:日记与搜索', async () => {
  await page.click('.nside .icon-btn[title="今日日记"]'); await page.waitForFunction(() => /^\d{4}-\d{2}-\d{2}$/.test(document.querySelector('.etitle input').value), null, { timeout: 8000 });
  await page.fill('.nside input[placeholder*="搜索"]', 'mc^2'); await page.waitForSelector('.nside .tree-it:has-text("数学笔记")');
});
t('阅读器:书架、TXT 滚动翻页、目录、设置、进度记忆', async () => {
  await page.goto(base + '/#/reader'); await page.waitForSelector('.book'); await shot(page, '08-shelf'); eq((await page.$$('.book')).length, 2);
  await page.click('.book:has-text("小说")'); await page.waitForSelector('.rd-page p'); await page.waitForSelector('.rd-page h2:text("第1章")'); await shot(page, '09-reader');
  const top0 = await page.$eval('.rd-scroll', e => e.scrollTop); await page.keyboard.press('ArrowRight'); await page.waitForFunction((t) => document.querySelector('.rd-scroll').scrollTop > t, top0);
  await page.mouse.click(640, 400); await page.waitForFunction(() => !document.querySelector('.rd').classList.contains('hide-bars')); await page.click('.rd .bar.bot .icon-btn[title="目录"]'); await page.waitForSelector('.rd-toc .tit'); await page.click('.rd-toc .tit:has-text("第5章")'); await page.waitForSelector('.rd-page h2:text("第5章")'); await shot(page, '10-toc');
  await page.click('.rd .bar.bot .icon-btn[title="阅读设置"]'); await page.waitForSelector('.rd-set'); await page.click('.rd-set .swatch[title=night]'); await shot(page, '11-night'); const fs0 = await page.$eval('.rd-page', e => getComputedStyle(e).fontSize); await page.fill('.rd-set input[type=range] >> nth=0', '26'); await page.waitForFunction((f) => getComputedStyle(document.querySelector('.rd-page')).fontSize !== f, fs0);
  await page.waitForTimeout(1800); await page.goBack().catch(() => { }); await page.goto(base + '/#/reader'); await page.waitForSelector('.book'); await page.click('.book:has-text("小说")'); await page.waitForSelector('.rd-page h2:text("第5章")'); 
});
t('阅读器:EPUB', async () => {
  await page.goto(base + '/#/reader'); await page.waitForSelector('.book'); await page.click('.book:has-text("示例")'); await page.waitForSelector('.rd iframe'); const fr = page.frameLocator('.rd iframe'); await fr.locator('h1:text("序言")').waitFor(); await shot(page, '12-epub');
  const color = await fr.locator('body').evaluate(e => getComputedStyle(e).fontSize); assert(parseFloat(color) >= 19, '应注入阅读样式: ' + color);
  await page.mouse.click(640, 400); await page.click('.rd .bar.bot .icon-btn[title="下一章"]'); await fr.locator('h1:text("正文")').waitFor();
});
t('设置页:主题切换(白天/系统/黑夜)', async () => {
  await page.goto(base + '/#/settings'); await page.waitForSelector('.seg'); await page.click('.seg button:has-text("黑夜")'); eq(await page.getAttribute('html', 'data-theme'), 'dark'); await shot(page, '13-settings-dark');
  await page.click('.seg button:has-text("白天")'); eq(await page.getAttribute('html', 'data-theme'), 'light'); await page.click('.seg button:has-text("跟随系统")'); assert((await page.$$('.set-row')).length > 4);
  await page.waitForSelector('text=分享链接 (1)');
});
t('PWA:manifest、图标与 Service Worker', async () => {
  const m = await (await fetch(base + '/manifest.webmanifest')).json(); eq(m.display, 'standalone'); for (const i of m.icons) assert((await fetch(base + i.src)).ok, i.src);
  const ok = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active; }); assert(ok, 'SW 未激活');
});
t('手机视口:底部标签栏、侧栏抽屉、笔记列表/编辑切换', async () => {
  const mp = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await mp.goto(base + '/'); await mp.fill('input[type=password]', PW); await mp.keyboard.press('Enter'); await mp.waitForSelector('.tabbar'); await mp.waitForSelector('.frow'); await shot(mp, '14-mobile-files');
  assert(await mp.isVisible('.tabbar')); assert(!(await mp.isVisible('.rail'))); await mp.click('#sidebtn'); await mp.waitForSelector('.side.open'); await shot(mp, '15-mobile-side'); await mp.click('.side-mask');
  await mp.click('.tabbar a[data-k=notes]'); await mp.waitForSelector('.nside'); await mp.click('.tree-it:has-text("数学笔记")'); await mp.waitForSelector('textarea.md'); await shot(mp, '16-mobile-note'); await mp.click('.etoolbar .icon-btn[title="返回列表"]'); await mp.waitForSelector('.nside');
  await mp.click('.tabbar a[data-k=reader]'); await mp.waitForSelector('.book'); await shot(mp, '17-mobile-shelf'); await mp.close();
});
t('页面无控制台错误 / 请求失败', async () => { const real = errors.filter(e => !/favicon/.test(e)); assert(!real.length, real.slice(0, 8).join('\n')); });

const code = await run('FileShelf WebUI 测试');
await browser.close(); proc.kill('SIGTERM'); console.log('截图目录:', SHOTS); process.exit(code ? 1 : 0);
