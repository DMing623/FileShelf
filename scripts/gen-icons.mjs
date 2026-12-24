#!/usr/bin/env node
// 生成 PWA 图标(零依赖):web/icons/icon.svg 与 icon-192/512.png、icon-maskable-512.png、apple-touch-icon.png
// 用法: node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
const out = new URL('../web/icons/', import.meta.url).pathname; mkdirSync(out, { recursive: true });
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f46e5"/><stop offset="1" stop-color="#0ea5a4"/></linearGradient></defs><rect width="512" height="512" rx="112" fill="url(#g)"/><g fill="#fff"><rect x="120" y="130" width="64" height="230" rx="12"/><rect x="200" y="100" width="64" height="260" rx="12" opacity=".92"/><rect x="280" y="150" width="64" height="210" rx="12" opacity=".85"/><rect x="352" y="120" width="44" height="240" rx="12" opacity=".78" transform="rotate(8 374 240)"/><rect x="92" y="372" width="328" height="22" rx="11"/></g></svg>`;
writeFileSync(out + 'icon.svg', svg);
function crc32(b) { let c, t = crc32.t ||= Array.from({ length: 256 }, (_, n) => { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); let r = ~0; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return ~r >>> 0; }
function png(w, h, px) { const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]); }
const rr = (x, y, x0, y0, w, h, r) => { const cx = Math.max(x0 + r, Math.min(x, x0 + w - r)), cy = Math.max(y0 + r, Math.min(y, y0 + h - r)); return (x - cx) ** 2 + (y - cy) ** 2 <= r * r; };
function render(size, { maskable = false } = {}) {
  const px = Buffer.alloc(size * size * 4), S = 512, ss = 3; const inset = maskable ? 0.18 : 0; // maskable:内容缩进到安全区
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      let X = (x + (sx + .5) / ss) / size * S, Y = (y + (sy + .5) / ss) / size * S; const bgIn = maskable ? true : rr(X, Y, 0, 0, S, S, 112);
      if (!bgIn) continue; const t = (X + Y) / (2 * S); let cr = 79 + (14 - 79) * t, cg = 70 + (165 - 70) * t, cb = 229 + (164 - 229) * t, ca = 1;
      let u = (X - S / 2) / (1 - inset * 2) + S / 2, v = (Y - S / 2) / (1 - inset * 2) + S / 2; let white = 0;
      if (rr(u, v, 120, 130, 64, 230, 12)) white = 1; if (rr(u, v, 200, 100, 64, 260, 12)) white = .92; if (rr(u, v, 280, 150, 64, 210, 12)) white = .85;
      { const ang = 8 * Math.PI / 180, cx = 374, cy = 240, dx = u - cx, dy = v - cy, ru = dx * Math.cos(-ang) - dy * Math.sin(-ang) + cx, rv = dx * Math.sin(-ang) + dy * Math.cos(-ang) + cy; if (rr(ru, rv, 352, 120, 44, 240, 12)) white = .78; }
      if (rr(u, v, 92, 372, 328, 22, 11)) white = 1;
      cr += (255 - cr) * white; cg += (255 - cg) * white; cb += (255 - cb) * white; r += cr; g += cg; b += cb; a += ca; }
    const n = ss * ss, o = (y * size + x) * 4; px[o] = a ? r / a : 0; px[o + 1] = a ? g / a : 0; px[o + 2] = a ? b / a : 0; px[o + 3] = Math.round(255 * a / n); }
  return png(size, size, px);
}
writeFileSync(out + 'icon-192.png', render(192)); writeFileSync(out + 'icon-512.png', render(512));
writeFileSync(out + 'icon-maskable-512.png', render(512, { maskable: true })); writeFileSync(out + 'apple-touch-icon.png', render(180, { maskable: true }));
console.log('icons written to', out);
