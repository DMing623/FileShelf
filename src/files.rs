//! 文件浏览 API:列目录、新建、重命名、移动/复制、删除(回收站)、原文件、文本读写、搜索。
use crate::db;
use crate::error::{AppError, Res};
use crate::fsutil::*;
use crate::serve::{serve_file, Opts};
use crate::state::S;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::Json;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Default, Clone)]
pub struct Meta { pub id: i64, pub book: bool, pub tags: Vec<i64>, pub cols: Vec<i64> }

/// 载入某个根目录下所有已有元数据的条目(path → Meta)。
pub fn load_meta(c: &Connection, root: &str) -> HashMap<String, Meta> {
    let mut m: HashMap<String, Meta> = HashMap::new();
    let mut by_id: HashMap<i64, String> = HashMap::new();
    if let Ok(mut st) = c.prepare("SELECT id, path, book FROM items WHERE root=?1") {
        if let Ok(rows) = st.query_map([root], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))) {
            for (id, p, b) in rows.flatten() { by_id.insert(id, p.clone()); m.insert(p, Meta { id, book: b != 0, ..Default::default() }); }
        }
    }
    if let Ok(mut st) = c.prepare("SELECT it.item_id, it.tag_id FROM item_tags it JOIN items i ON i.id=it.item_id WHERE i.root=?1") {
        if let Ok(rows) = st.query_map([root], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))) {
            for (iid, tid) in rows.flatten() { if let Some(p) = by_id.get(&iid) { if let Some(e) = m.get_mut(p) { e.tags.push(tid); } } }
        }
    }
    if let Ok(mut st) = c.prepare("SELECT ci.item_id, ci.collection_id FROM collection_items ci JOIN items i ON i.id=ci.item_id WHERE i.root=?1") {
        if let Ok(rows) = st.query_map([root], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))) {
            for (iid, cid) in rows.flatten() { if let Some(p) = by_id.get(&iid) { if let Some(e) = m.get_mut(p) { e.cols.push(cid); } } }
        }
    }
    m
}

pub fn entry_json(root: &str, rel: &str, md: &std::fs::Metadata, meta: Option<&Meta>) -> Value {
    let name = base_name(rel);
    let mut v = json!({
        "name": name, "root": root, "path": rel, "is_dir": md.is_dir(),
        "size": if md.is_dir() { 0 } else { md.len() }, "mtime": mtime_of(md),
        "mime": if md.is_dir() { String::new() } else { mime_of(name) },
    });
    if let Some(m) = meta { v["id"] = json!(m.id); v["tags"] = json!(m.tags); v["cols"] = json!(m.cols); v["book"] = json!(m.book); }
    v
}

#[derive(Deserialize)]
pub struct PathQ { root: String, #[serde(default)] path: String, #[serde(default)] dl: Option<String>, #[serde(default)] q: Option<String> }

pub async fn list(State(s): State<S>, Query(q): Query<PathQ>) -> Res<Json<Value>> {
    let root = s.root(&q.root)?.clone();
    let rel = norm(&q.path)?;
    let dir = resolve(&root, &rel, true)?;
    if !tokio::fs::metadata(&dir).await?.is_dir() { return Err(AppError::bad("不是目录")); }
    let metas = { let db = s.db(); load_meta(&db, &root.name) };
    let mut out = vec![];
    let mut rd = tokio::fs::read_dir(&dir).await?;
    while let Some(e) = rd.next_entry().await? {
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(ft) = e.file_type().await else { continue };
        if ft.is_symlink() {
            match tokio::fs::canonicalize(e.path()).await { Ok(c) if c.starts_with(&root.path) => {}, _ => continue }
        }
        let Ok(md) = tokio::fs::metadata(e.path()).await else { continue };
        let r = join_rel(&rel, &name);
        out.push(entry_json(&root.name, &r, &md, metas.get(&r)));
    }
    Ok(Json(json!({"root": root.name, "path": rel, "writable": root.writable, "entries": out})))
}

#[derive(Deserialize)]
pub struct MkdirReq { root: String, path: String }
pub async fn mkdir(State(s): State<S>, Json(b): Json<MkdirReq>) -> Res<Json<Value>> {
    let root = s.writable_root(&b.root)?.clone();
    let rel = norm(&b.path)?;
    if rel.is_empty() { return Err(AppError::bad("目录名为空")); }
    validate_name(base_name(&rel))?;
    let p = resolve(&root, &rel, false)?;
    tokio::fs::create_dir(&p).await?;
    Ok(Json(json!({"ok": true, "path": rel})))
}

#[derive(Deserialize)]
pub struct RenameReq { root: String, path: String, new_name: String }
pub async fn rename(State(s): State<S>, Json(b): Json<RenameReq>) -> Res<Json<Value>> {
    let root = s.writable_root(&b.root)?.clone();
    let rel = norm(&b.path)?;
    if rel.is_empty() { return Err(AppError::forbidden("不能重命名根目录")); }
    validate_name(&b.new_name)?;
    let new_rel = join_rel(parent_rel(&rel), b.new_name.trim());
    let from = resolve(&root, &rel, false)?;
    let to = resolve(&root, &new_rel, false)?;
    if tokio::fs::symlink_metadata(&to).await.is_ok() { return Err(AppError::conflict("同名文件已存在")); }
    tokio::fs::rename(&from, &to).await?;
    { let db = s.db(); db::path_moved(&db, &root.name, &rel, &root.name, &new_rel)?; }
    Ok(Json(json!({"ok": true, "path": new_rel})))
}

#[derive(Deserialize)]
pub struct MoveReq { root: String, paths: Vec<String>, dest_root: String, #[serde(default)] dest_dir: String, #[serde(default)] copy: bool }
pub async fn move_items(State(s): State<S>, Json(b): Json<MoveReq>) -> Res<Json<Value>> {
    let src_root = s.root(&b.root)?.clone();
    if !b.copy && !src_root.writable { return Err(AppError::forbidden("源目录为只读,只能复制")); }
    let dst_root = s.writable_root(&b.dest_root)?.clone();
    let ddir = norm(&b.dest_dir)?;
    let dest = resolve(&dst_root, &ddir, true)?;
    if !tokio::fs::metadata(&dest).await?.is_dir() { return Err(AppError::bad("目标不是目录")); }
    let mut done = vec![];
    for p in &b.paths {
        let rel = norm(p)?;
        if rel.is_empty() { continue; }
        let from = resolve(&src_root, &rel, false)?;
        if src_root.name == dst_root.name && (ddir == rel || ddir.starts_with(&format!("{rel}/"))) {
            return Err(AppError::bad("不能把目录移动到它自己里面"));
        }
        let name = base_name(&rel).to_string();
        let final_name = unique_name(&dest, &name);
        let new_rel = join_rel(&ddir, &final_name);
        let to = dest.join(&final_name);
        if b.copy {
            let md = tokio::fs::symlink_metadata(&from).await?;
            if md.file_type().is_symlink() { return Err(AppError::bad("不复制符号链接")); }
            copy_recursive(&from, &to).await?;
        } else {
            move_path(&from, &to).await?;
            let db = s.db(); db::path_moved(&db, &src_root.name, &rel, &dst_root.name, &new_rel)?;
        }
        done.push(new_rel);
    }
    Ok(Json(json!({"ok": true, "paths": done})))
}

#[derive(Deserialize)]
pub struct DeleteReq { root: String, paths: Vec<String>, #[serde(default)] permanent: bool }
pub async fn delete(State(s): State<S>, Json(b): Json<DeleteReq>) -> Res<Json<Value>> {
    let root = s.writable_root(&b.root)?.clone();
    let mut trashed = 0; let mut removed = 0;
    for p in &b.paths {
        let rel = norm(p)?;
        if rel.is_empty() { return Err(AppError::forbidden("不能删除根目录")); }
        let full = resolve(&root, &rel, false)?;
        let md = tokio::fs::symlink_metadata(&full).await?;
        let mut done = false;
        if root.kind == "data" && !b.permanent {
            let tname = format!("{}-{}-{}", now(), rand_hex(3), base_name(&rel));
            if move_path(&full, &s.trash_dir.join(tname)).await.is_ok() { trashed += 1; done = true; }
        }
        if !done {
            if md.is_dir() { tokio::fs::remove_dir_all(&full).await?; } else { tokio::fs::remove_file(&full).await?; }
            removed += 1;
        }
        let db = s.db(); db::path_removed(&db, &root.name, &rel)?;
    }
    Ok(Json(json!({"ok": true, "trashed": trashed, "removed": removed})))
}

pub async fn raw(State(s): State<S>, headers: HeaderMap, Query(q): Query<PathQ>) -> Res<Response> {
    let root = s.root(&q.root)?.clone();
    let rel = norm(&q.path)?;
    let full = resolve(&root, &rel, true)?;
    let name = base_name(&rel).to_string();
    serve_file(&full, &headers, Opts { name: &name, attachment: q.dl.is_some(), speed_kbps: None, on_sent: None }, false).await
}

const MAX_TEXT: u64 = 8 * 1024 * 1024;
pub async fn text_get(State(s): State<S>, Query(q): Query<PathQ>) -> Res<Json<Value>> {
    let root = s.root(&q.root)?.clone();
    let full = resolve(&root, &norm(&q.path)?, true)?;
    let md = tokio::fs::metadata(&full).await?;
    if !md.is_file() { return Err(AppError::bad("不是文件")); }
    if md.len() > MAX_TEXT { return Err(AppError::bad("文件过大,无法在线编辑(>8MB)")); }
    let bytes = tokio::fs::read(&full).await?;
    let content = String::from_utf8(bytes).map_err(|_| AppError::bad("不是 UTF-8 文本文件"))?;
    Ok(Json(json!({"content": content, "mtime": mtime_of(&md), "size": md.len(), "writable": root.writable})))
}

#[derive(Deserialize)]
pub struct TextPut { root: String, path: String, content: String, #[serde(default)] mtime: Option<i64>, #[serde(default)] create_only: bool }
pub async fn ensure_dirs(root: &Root, dir_rel: &str) -> Res<()> {
    let comps = clean_rel(dir_rel)?;
    for i in 1..=comps.len() {
        let p = resolve(root, &comps[..i].join("/"), true)?;
        if tokio::fs::metadata(&p).await.is_err() { tokio::fs::create_dir(&p).await?; }
    }
    Ok(())
}
pub async fn text_put(State(s): State<S>, Json(b): Json<TextPut>) -> Res<Json<Value>> {
    let root = s.writable_root(&b.root)?.clone();
    let rel = norm(&b.path)?;
    if rel.is_empty() { return Err(AppError::bad("路径为空")); }
    validate_name(base_name(&rel))?;
    if b.content.len() as u64 > MAX_TEXT { return Err(AppError::bad("内容过大(>8MB)")); }
    ensure_dirs(&root, parent_rel(&rel)).await?;
    let full = resolve(&root, &rel, true)?;
    match tokio::fs::metadata(&full).await {
        Ok(md) => {
            if b.create_only { return Err(AppError::conflict("同名文件已存在")); }
            if !md.is_file() { return Err(AppError::bad("目标不是文件")); }
            if let Some(m) = b.mtime { if m != mtime_of(&md) { return Err(AppError::conflict("文件已在别处被修改,请刷新后再保存")); } }
        }
        Err(_) => {}
    }
    let tmp = full.with_file_name(format!(".{}.{}.tmp", base_name(&rel), rand_hex(3)));
    tokio::fs::write(&tmp, b.content.as_bytes()).await?;
    if let Err(e) = tokio::fs::rename(&tmp, &full).await { let _ = tokio::fs::remove_file(&tmp).await; return Err(e.into()); }
    let md = tokio::fs::metadata(&full).await?;
    Ok(Json(json!({"ok": true, "mtime": mtime_of(&md), "size": md.len(), "path": rel})))
}

pub async fn search(State(s): State<S>, Query(q): Query<PathQ>) -> Res<Json<Value>> {
    let root = s.root(&q.root)?.clone();
    let needle = q.q.clone().unwrap_or_default().to_lowercase();
    if needle.is_empty() { return Ok(Json(json!({"entries": []}))); }
    let rel = norm(&q.path)?;
    let start = resolve(&root, &rel, true)?;
    let metas = { let db = s.db(); load_meta(&db, &root.name) };
    let rname = root.name.clone();
    let out = tokio::task::spawn_blocking(move || {
        let mut out = vec![]; let mut stack = vec![(start, rel, 0u32)]; let mut visited = 0usize;
        while let Some((dir, drel, depth)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                visited += 1; if visited > 200_000 || out.len() >= 300 { return out; }
                let name = e.file_name().to_string_lossy().to_string();
                let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
                if md.file_type().is_symlink() { continue; }
                let r = join_rel(&drel, &name);
                if name.to_lowercase().contains(&needle) { out.push(entry_json(&rname, &r, &md, metas.get(&r))); }
                if md.is_dir() && depth < 24 { stack.push((e.path(), r, depth + 1)); }
            }
        }
        out
    }).await?;
    Ok(Json(json!({"entries": out})))
}

/// 磁盘空间与根目录概览(设置页)。
pub async fn stats(State(s): State<S>) -> Res<Json<Value>> {
    let roots: Vec<_> = s.roots.iter().map(|r| r.clone()).collect();
    let v = tokio::task::spawn_blocking(move || {
        roots.iter().map(|r| {
            let (mut files, mut bytes) = (0u64, 0u64);
            let mut stack = vec![r.path.clone()];
            let mut n = 0;
            while let Some(d) = stack.pop() {
                let Ok(rd) = std::fs::read_dir(&d) else { continue };
                for e in rd.flatten() {
                    n += 1; if n > 300_000 { break; }
                    let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
                    if md.is_dir() { stack.push(e.path()); } else if md.is_file() { files += 1; bytes += md.len(); }
                }
            }
            json!({"name": r.name, "label": r.label, "files": files, "bytes": bytes, "writable": r.writable, "kind": r.kind, "truncated": n > 300_000})
        }).collect::<Vec<_>>()
    }).await?;
    let (shares, tags, cols) = {
        let db = s.db();
        let q = |t: &str| db.query_row(&format!("SELECT COUNT(*) FROM {t}"), params![], |r| r.get::<_, i64>(0)).unwrap_or(0);
        (q("shares"), q("tags"), q("collections"))
    };
    Ok(Json(json!({"roots": v, "shares": shares, "tags": tags, "collections": cols, "version": env!("FILESHELF_VERSION")})))
}
