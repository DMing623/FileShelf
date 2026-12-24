// 共享状态:会话信息、标签/分类缓存
import { api } from './util.js';
export const store = { session: null, tags: [], cols: [] };
export async function refreshMeta(scope = '') {
  const [t, c] = await Promise.all([api('/tags', { query: { scope } }), api('/collections', { query: { scope } })]);
  store.tags = t.tags; store.cols = c.collections; return store;
}
export const tagById = (id) => store.tags.find(t => t.id === id);
export const colById = (id) => store.cols.find(c => c.id === id);
export function colTree(parent = null, cols = store.cols) { return cols.filter(c => (c.parent_id ?? null) === parent); }
export function colDescendants(id) { const out = new Set([id]); let ch = true; while (ch) { ch = false; for (const c of store.cols) if (c.parent_id != null && out.has(c.parent_id) && !out.has(c.id)) { out.add(c.id); ch = true; } } return out; }
export function colPath(id) { const p = []; let c = colById(id); while (c) { p.unshift(c.name); c = c.parent_id != null ? colById(c.parent_id) : null; } return p.join(' / '); }
