//! 标签与分类(虚拟文件夹):同一个文件可有多个标签、可出现在多个分类下,磁盘上仍只有一份。
use crate::db;
use crate::error::{AppError, Res};
use crate::files::{entry_json, load_meta};
use crate::fsutil::*;
use crate::state::S;
use axum::extract::{Path, Query, State};
use axum::Json;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};

fn scope_sql(scope: &str) -> &'static str {
    match scope { "notes" => "i.root='notes'", "books" => "i.book=1", "files" => "i.root<>'notes'", _ => "1=1" }
}
#[derive(Deserialize)]
pub struct ScopeQ { #[serde(default)] scope: String }

pub async fn tags_list(State(s): State<S>, Query(q): Query<ScopeQ>) -> Res<Json<Value>> {
    let db = s.db();
    let sql = format!("SELECT t.id,t.name,t.color,(SELECT COUNT(*) FROM item_tags it JOIN items i ON i.id=it.item_id WHERE it.tag_id=t.id AND {}) FROM tags t ORDER BY t.name COLLATE NOCASE", scope_sql(&q.scope));
    let mut st = db.prepare(&sql)?;
    let v: Vec<Value> = st.query_map([], |r| Ok(json!({"id": r.get::<_,i64>(0)?, "name": r.get::<_,String>(1)?, "color": r.get::<_,String>(2)?, "count": r.get::<_,i64>(3)?})))?.flatten().collect();
    Ok(Json(json!({"tags": v})))
}

#[derive(Deserialize)]
pub struct TagReq { #[serde(default)] name: Option<String>, #[serde(default)] color: Option<String> }
fn clean_tag(n: &str) -> Res<String> {
    let n = n.trim().trim_start_matches('#').trim();
    if n.is_empty() || n.chars().count() > 40 { return Err(AppError::bad("标签名需为 1-40 个字符")); }
    Ok(n.to_string())
}
fn clean_color(c: &str) -> String { if c.len() <= 9 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()) { c.to_string() } else { String::new() } }
pub fn tag_id(c: &Connection, name: &str) -> Res<i64> {
    let name = clean_tag(name)?;
    c.execute("INSERT OR IGNORE INTO tags(name) VALUES(?1)", [&name])?;
    Ok(c.query_row("SELECT id FROM tags WHERE name=?1", [&name], |r| r.get(0))?)
}
pub async fn tag_create(State(s): State<S>, Json(b): Json<TagReq>) -> Res<Json<Value>> {
    let db = s.db();
    let id = tag_id(&db, b.name.as_deref().unwrap_or(""))?;
    if let Some(c) = &b.color { db.execute("UPDATE tags SET color=?1 WHERE id=?2", params![clean_color(c), id])?; }
    Ok(Json(json!({"id": id})))
}
pub async fn tag_update(State(s): State<S>, Path(id): Path<i64>, Json(b): Json<TagReq>) -> Res<Json<Value>> {
    let db = s.db();
    if let Some(n) = &b.name {
        db.execute("UPDATE tags SET name=?1 WHERE id=?2", params![clean_tag(n)?, id]).map_err(|_| AppError::conflict("标签名已存在"))?;
    }
    if let Some(c) = &b.color { db.execute("UPDATE tags SET color=?1 WHERE id=?2", params![clean_color(c), id])?; }
    Ok(Json(json!({"ok": true})))
}
pub async fn tag_delete(State(s): State<S>, Path(id): Path<i64>) -> Res<Json<Value>> {
    s.db().execute("DELETE FROM tags WHERE id=?1", [id])?;
    Ok(Json(json!({"ok": true})))
}

pub async fn cols_list(State(s): State<S>, Query(q): Query<ScopeQ>) -> Res<Json<Value>> {
    let db = s.db();
    let sql = format!("SELECT c.id,c.name,c.parent_id,(SELECT COUNT(*) FROM collection_items ci JOIN items i ON i.id=ci.item_id WHERE ci.collection_id=c.id AND {}) FROM collections c ORDER BY c.name COLLATE NOCASE", scope_sql(&q.scope));
    let mut st = db.prepare(&sql)?;
    let v: Vec<Value> = st.query_map([], |r| Ok(json!({"id": r.get::<_,i64>(0)?, "name": r.get::<_,String>(1)?, "parent_id": r.get::<_,Option<i64>>(2)?, "count": r.get::<_,i64>(3)?})))?.flatten().collect();
    Ok(Json(json!({"collections": v})))
}
#[derive(Deserialize)]
pub struct ColReq { #[serde(default)] name: Option<String>, #[serde(default)] parent_id: Option<Option<i64>> }
pub async fn col_create(State(s): State<S>, Json(b): Json<ColReq>) -> Res<Json<Value>> {
    let name = b.name.unwrap_or_default(); let name = name.trim();
    if name.is_empty() || name.chars().count() > 60 { return Err(AppError::bad("分类名需为 1-60 个字符")); }
    let db = s.db();
    let parent = b.parent_id.flatten();
    db.execute("INSERT INTO collections(name,parent_id) VALUES(?1,?2)", params![name, parent])?;
    Ok(Json(json!({"id": db.last_insert_rowid()})))
}
pub async fn col_update(State(s): State<S>, Path(id): Path<i64>, Json(b): Json<ColReq>) -> Res<Json<Value>> {
    let db = s.db();
    if let Some(n) = &b.name {
        let n = n.trim(); if n.is_empty() { return Err(AppError::bad("分类名为空")); }
        db.execute("UPDATE collections SET name=?1 WHERE id=?2", params![n, id])?;
    }
    if let Some(p) = b.parent_id {
        if let Some(pid) = p {
            let cyc: i64 = db.query_row("WITH RECURSIVE d(id) AS (SELECT ?1 UNION SELECT c.id FROM collections c JOIN d ON c.parent_id=d.id) SELECT COUNT(*) FROM d WHERE id=?2", params![id, pid], |r| r.get(0))?;
            if cyc > 0 { return Err(AppError::bad("不能移动到自己或子分类下")); }
        }
        db.execute("UPDATE collections SET parent_id=?1 WHERE id=?2", params![p, id])?;
    }
    Ok(Json(json!({"ok": true})))
}
pub async fn col_delete(State(s): State<S>, Path(id): Path<i64>) -> Res<Json<Value>> {
    s.db().execute("DELETE FROM collections WHERE id=?1", [id])?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct ItemRef { root: String, path: String }
#[derive(Deserialize)]
pub struct BulkReq {
    items: Vec<ItemRef>,
    #[serde(default)] add_tags: Vec<String>, #[serde(default)] remove_tags: Vec<i64>,
    #[serde(default)] add_collections: Vec<i64>, #[serde(default)] remove_collections: Vec<i64>,
    #[serde(default)] set_tags: Option<Vec<String>>, #[serde(default)] set_collections: Option<Vec<i64>>,
    #[serde(default)] book: Option<bool>,
}
pub async fn bulk(State(s): State<S>, Json(b): Json<BulkReq>) -> Res<Json<Value>> {
    if b.items.len() > 2000 { return Err(AppError::bad("一次最多处理 2000 项")); }
    // 先校验所有条目真实存在且在根目录内
    let mut targets = vec![];
    for it in &b.items {
        let root = s.root(&it.root)?;
        let rel = norm(&it.path)?;
        if rel.is_empty() { return Err(AppError::bad("不能给根目录打标签")); }
        let full = resolve(root, &rel, false)?;
        std::fs::symlink_metadata(&full)?;
        targets.push((it.root.clone(), rel));
    }
    let db = s.db();
    db.execute_batch("BEGIN")?;
    let r: Res<()> = (|| {
        for (root, rel) in &targets {
            let id = db::ensure_item(&db, root, rel)?;
            if let Some(set) = &b.set_tags {
                db.execute("DELETE FROM item_tags WHERE item_id=?1", [id])?;
                for n in set { let t = tag_id(&db, n)?; db.execute("INSERT OR IGNORE INTO item_tags VALUES(?1,?2)", params![id, t])?; }
            }
            for n in &b.add_tags { let t = tag_id(&db, n)?; db.execute("INSERT OR IGNORE INTO item_tags VALUES(?1,?2)", params![id, t])?; }
            for t in &b.remove_tags { db.execute("DELETE FROM item_tags WHERE item_id=?1 AND tag_id=?2", params![id, t])?; }
            if let Some(set) = &b.set_collections {
                db.execute("DELETE FROM collection_items WHERE item_id=?1", [id])?;
                for c in set { db.execute("INSERT OR IGNORE INTO collection_items SELECT id, ?2 FROM collections WHERE id=?1", params![c, id])?; }
            }
            for c in &b.add_collections { db.execute("INSERT OR IGNORE INTO collection_items SELECT id, ?2 FROM collections WHERE id=?1", params![c, id])?; }
            for c in &b.remove_collections { db.execute("DELETE FROM collection_items WHERE item_id=?1 AND collection_id=?2", params![id, c])?; }
            if let Some(bk) = b.book { db.execute("UPDATE items SET book=?1 WHERE id=?2", params![bk as i64, id])?; }
        }
        Ok(())
    })();
    match r { Ok(()) => db.execute_batch("COMMIT")?, Err(e) => { let _ = db.execute_batch("ROLLBACK"); return Err(e); } }
    Ok(Json(json!({"ok": true, "count": targets.len()})))
}

#[derive(Deserialize)]
pub struct ItemQ { root: String, path: String }
pub async fn item_get(State(s): State<S>, Query(q): Query<ItemQ>) -> Res<Json<Value>> {
    let rel = norm(&q.path)?;
    let db = s.db();
    let m = load_meta(&db, &q.root);
    Ok(Json(match m.get(&rel) { Some(m) => json!({"id": m.id, "tags": m.tags, "cols": m.cols, "book": m.book}), None => json!({"tags": [], "cols": [], "book": false}) }))
}

#[derive(Deserialize)]
pub struct ItemsQ { #[serde(default)] tag: Option<i64>, #[serde(default)] collection: Option<i64>, #[serde(default)] scope: String }
/// 按标签 / 分类(含子分类)列出文件(跨根目录)。
pub async fn items_list(State(s): State<S>, Query(q): Query<ItemsQ>) -> Res<Json<Value>> {
    let rows: Vec<(i64, String, String)> = {
        let db = s.db();
        let mut sql = format!("SELECT DISTINCT i.id,i.root,i.path FROM items i WHERE {}", scope_sql(&q.scope));
        let mut args: Vec<i64> = vec![];
        if let Some(t) = q.tag { sql += " AND i.id IN (SELECT item_id FROM item_tags WHERE tag_id=?)"; args.push(t); }
        if let Some(c) = q.collection {
            sql += " AND i.id IN (WITH RECURSIVE d(id) AS (SELECT ? UNION SELECT c.id FROM collections c JOIN d ON c.parent_id=d.id) SELECT item_id FROM collection_items WHERE collection_id IN d)";
            args.push(c);
        }
        sql += " LIMIT 3000";
        let mut st = db.prepare(&sql)?;
        let v = st.query_map(rusqlite::params_from_iter(args.iter()), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.flatten().collect();
        v
    };
    let mut metas = std::collections::HashMap::new();
    { let db = s.db(); for r in s.roots.iter() { metas.insert(r.name.clone(), load_meta(&db, &r.name)); } }
    let mut out = vec![];
    for (_id, root, path) in rows {
        let Ok(r) = s.root(&root) else { continue };
        let Ok(full) = resolve(r, &path, true) else { continue };
        let Ok(md) = std::fs::metadata(&full) else { continue };
        out.push(entry_json(&root, &path, &md, metas.get(&root).and_then(|m| m.get(&path))));
    }
    Ok(Json(json!({"entries": out})))
}
