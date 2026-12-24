// 极简测试框架(零依赖):t(name, fn) 注册,run() 顺序执行并汇总
const tests = []; export const t = (name, fn) => tests.push({ name, fn });
export const assert = (c, m = '断言失败') => { if (!c) throw new Error(m); };
export const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`); };
export async function run(title) {
  let ok = 0, bad = 0; const t0 = Date.now(); console.log(`\n▶ ${title}`);
  for (const x of tests) { try { await x.fn(); ok++; console.log(`  ✓ ${x.name}`); } catch (e) { bad++; console.log(`  ✗ ${x.name}\n      ${e.message.split('\n').join('\n      ')}`); } }
  console.log(`\n${bad ? '❌' : '✅'} ${ok} 通过, ${bad} 失败 (${((Date.now() - t0) / 1000).toFixed(1)}s)`); return bad;
}
export class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, path, { body, headers = {}, raw = false, noCookie = false } = {}) {
    const h = { ...headers }; if (this.cookie && !noCookie) h.cookie = this.cookie;
    let b = body; if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string' && !(body instanceof Blob)) { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const r = await fetch(this.base + path, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc && !noCookie) { const c = sc.split(';')[0]; this.cookie = c.endsWith('=') ? '' : c; }
    if (raw) return r; const txt = await r.text(); let json = null; try { json = JSON.parse(txt); } catch { }
    return { status: r.status, json, text: txt, headers: r.headers };
  }
  get(p, o) { return this.req('GET', p, o); } post(p, body, o) { return this.req('POST', p, { body, ...o }); } put(p, body, o) { return this.req('PUT', p, { body, ...o }); } del(p, body, o) { return this.req('DELETE', p, { body, ...o }); }
}
