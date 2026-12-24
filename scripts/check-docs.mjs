#!/usr/bin/env node
// 文档一致性检查:project.md 必须覆盖所有源文件与所有 REST 路由;VERSION 格式正确且没有被写死在别处。
import { readFileSync, readdirSync, statSync } from 'node:fs'; import { join, relative } from 'node:path';
const root = new URL('..', import.meta.url).pathname; const read = (p) => readFileSync(join(root, p), 'utf8'); let bad = 0;
const fail = (m) => { console.log('✗ ' + m); bad++; };
const walk = (d) => readdirSync(join(root, d)).flatMap(n => { const p = join(d, n); return statSync(join(root, p)).isDirectory() ? (n === 'vendor' ? [] : walk(p)) : [p]; });
const doc = read('project.md');
for (const f of ['src', 'web', 'scripts', '.github'].flatMap(walk)) { if (/\.(png|svg)$/.test(f) || f.endsWith('.keep')) continue; if (!doc.includes(f.replace(/^.*\//, ''))) fail(`project.md 未提及文件 ${f}`); }
const main = read('src/main.rs'); for (const m of main.matchAll(/\.route\("([^"]+)"/g)) { const path = m[1]; if (!doc.includes(path)) fail(`project.md 未记录路由 ${path}`); }
const v = read('VERSION').trim(); if (!/^\d+\.\d+\.\d+$/.test(v)) fail('VERSION 格式应为 x.y.z');
for (const f of ['README.md', 'project.md', 'docker-compose.yml', 'Cargo.toml', '.env.example']) { if (new RegExp('fileshelf:' + v.replace(/\./g, '\\.') + '\\b').test(read(f))) fail(`${f} 不应写死版本号 ${v}`); }
if (!/version = "0\.0\.0"/.test(read('Cargo.toml'))) fail('Cargo.toml 的 version 应保持占位 0.0.0');
const cfg = read('src/config.rs'); for (const m of cfg.matchAll(/"(FILESHELF_[A-Z_]+)"/g)) if (!read('.env.example').includes(m[1])) fail(`.env.example 缺少环境变量 ${m[1]}`);
console.log(bad ? `\n❌ ${bad} 个问题` : '✅ 文档检查通过'); process.exit(bad ? 1 : 0);
