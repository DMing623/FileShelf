//! 上传:分片(可断点续传,适配 Cloudflare 免费版 100MB 请求限制)与单请求直传。
use crate::error::{AppError, Res};
use crate::fsutil::*;
use crate::state::S;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::Json;
use futures_util::StreamExt;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

#[derive(Deserialize)]
pub struct InitReq { root: String, #[serde(default)] dir: String, name: String, size: u64 }

pub async fn init(State(s): State<S>, Json(b): Json<InitReq>) -> Res<Json<Value>> {
    let root = s.writable_root(&b.root)?.clone();
    validate_name(&b.name)?;
    if s.cfg.max_upload > 0 && b.size > s.cfg.max_upload { return Err(AppError::bad(format!("文件超过上限 {} MB", s.cfg.max_upload / 1048576))); }
    let dir = norm(&b.dir)?;
    let dpath = resolve(&root, &dir, true)?;
    if !tokio::fs::metadata(&dpath).await?.is_dir() { return Err(AppError::bad("目标不是目录")); }
    let chunk = s.cfg.chunk_mb * 1024 * 1024;
    let total = if b.size == 0 { 0 } else { (b.size + chunk - 1) / chunk };
    // 断点续传:同目录同名同大小的未完成上传直接复用
    let existing: Option<(String, i64)> = {
        let db = s.db();
        db.query_row("SELECT id, chunk FROM uploads WHERE root=?1 AND dir=?2 AND name=?3 AND size=?4", params![root.name, dir, b.name, b.size as i64], |r| Ok((r.get(0)?, r.get(1)?))).optional()?
    };
    if let Some((id, c)) = existing {
        if c as u64 == chunk && s.tmp_dir.join(format!("{id}.part")).exists() {
            let rec = received(&s, &id);
            return Ok(Json(json!({"id": id, "chunk_size": chunk, "total": total, "received": rec, "resumed": true})));
        }
        let db = s.db(); db.execute("DELETE FROM uploads WHERE id=?1", [&id])?;
    }
    let id = rand_hex(12);
    let part = s.tmp_dir.join(format!("{id}.part"));
    let f = tokio::fs::File::create(&part).await?;
    f.set_len(b.size).await?;
    s.db().execute("INSERT INTO uploads(id,root,dir,name,size,chunk,total,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![id, root.name, dir, b.name, b.size as i64, chunk as i64, total as i64, now()])?;
    Ok(Json(json!({"id": id, "chunk_size": chunk, "total": total, "received": [], "resumed": false})))
}

fn received(s: &S, id: &str) -> Vec<i64> {
    let db = s.db();
    let mut st = db.prepare("SELECT idx FROM upload_chunks WHERE upload_id=?1 ORDER BY idx").unwrap();
    st.query_map([id], |r| r.get(0)).unwrap().flatten().collect()
}

struct Up { root: String, dir: String, name: String, size: u64, chunk: u64, total: u64 }
fn get_up(s: &S, id: &str) -> Res<Up> {
    if !id.chars().all(|c| c.is_ascii_hexdigit()) { return Err(AppError::bad("非法上传 ID")); }
    let db = s.db();
    db.query_row("SELECT root,dir,name,size,chunk,total FROM uploads WHERE id=?1", [id], |r| Ok(Up {
        root: r.get(0)?, dir: r.get(1)?, name: r.get(2)?, size: r.get::<_, i64>(3)? as u64, chunk: r.get::<_, i64>(4)? as u64, total: r.get::<_, i64>(5)? as u64,
    })).optional()?.ok_or_else(|| AppError::not_found("上传会话不存在或已过期"))
}

pub async fn status(State(s): State<S>, Path(id): Path<String>) -> Res<Json<Value>> {
    let u = get_up(&s, &id)?;
    Ok(Json(json!({"id": id, "total": u.total, "received": received(&s, &id), "size": u.size})))
}

pub async fn put_chunk(State(s): State<S>, Path((id, idx)): Path<(String, u64)>, body: Body) -> Res<Json<Value>> {
    let u = get_up(&s, &id)?;
    if idx >= u.total { return Err(AppError::bad("分片序号越界")); }
    let expected = if idx + 1 == u.total { u.size - idx * u.chunk } else { u.chunk };
    let mut f = tokio::fs::OpenOptions::new().write(true).open(s.tmp_dir.join(format!("{id}.part"))).await?;
    f.seek(std::io::SeekFrom::Start(idx * u.chunk)).await?;
    let mut stream = body.into_data_stream();
    let mut written = 0u64;
    while let Some(c) = stream.next().await {
        let c = c.map_err(|e| AppError::bad(format!("读取请求体失败: {e}")))?;
        written += c.len() as u64;
        if written > expected { return Err(AppError::bad("分片大小超出预期")); }
        f.write_all(&c).await?;
    }
    if written != expected { return Err(AppError::bad(format!("分片大小不符: 期望 {expected} 实际 {written}"))); }
    f.flush().await?;
    s.db().execute("INSERT OR IGNORE INTO upload_chunks(upload_id,idx) VALUES(?1,?2)", params![id, idx as i64])?;
    Ok(Json(json!({"ok": true, "received": received(&s, &id).len()})))
}

pub async fn finish(State(s): State<S>, Path(id): Path<String>) -> Res<Json<Value>> {
    let u = get_up(&s, &id)?;
    let have = received(&s, &id).len() as u64;
    if have != u.total { return Err(AppError::conflict(format!("分片未传完: {have}/{}", u.total))); }
    let root = s.writable_root(&u.root)?.clone();
    let dpath = resolve(&root, &u.dir, true)?;
    let final_name = unique_name(&dpath, &u.name);
    move_path(&s.tmp_dir.join(format!("{id}.part")), &dpath.join(&final_name)).await?;
    s.db().execute("DELETE FROM uploads WHERE id=?1", [&id])?;
    Ok(Json(json!({"ok": true, "root": u.root, "path": join_rel(&u.dir, &final_name), "name": final_name})))
}

pub async fn cancel(State(s): State<S>, Path(id): Path<String>) -> Res<Json<Value>> {
    let _ = get_up(&s, &id)?;
    let _ = tokio::fs::remove_file(s.tmp_dir.join(format!("{id}.part"))).await;
    s.db().execute("DELETE FROM uploads WHERE id=?1", [&id])?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct DirectQ { root: String, #[serde(default)] dir: String, name: String, #[serde(default)] overwrite: Option<String> }

/// 单请求直传:`curl -T file -b cookie "…/api/upload/direct?root=files&dir=x&name=a.bin"`
pub async fn direct(State(s): State<S>, Query(q): Query<DirectQ>, body: Body) -> Res<Json<Value>> {
    let root = s.writable_root(&q.root)?.clone();
    validate_name(&q.name)?;
    let dir = norm(&q.dir)?;
    super::files::ensure_dirs(&root, &dir).await?;
    let dpath = resolve(&root, &dir, true)?;
    let part = s.tmp_dir.join(format!("{}.part", rand_hex(12)));
    let mut f = tokio::fs::File::create(&part).await?;
    let mut stream = body.into_data_stream();
    let mut written = 0u64;
    while let Some(c) = stream.next().await {
        let c = match c { Ok(c) => c, Err(e) => { let _ = tokio::fs::remove_file(&part).await; return Err(AppError::bad(format!("读取请求体失败: {e}"))); } };
        written += c.len() as u64;
        if s.cfg.max_upload > 0 && written > s.cfg.max_upload { let _ = tokio::fs::remove_file(&part).await; return Err(AppError::bad("文件超过上限")); }
        if let Err(e) = f.write_all(&c).await { let _ = tokio::fs::remove_file(&part).await; return Err(e.into()); }
    }
    f.flush().await?;
    drop(f);
    let final_name = if q.overwrite.is_some() { q.name.clone() } else { unique_name(&dpath, &q.name) };
    if let Err(e) = move_path(&part, &dpath.join(&final_name)).await { let _ = tokio::fs::remove_file(&part).await; return Err(e.into()); }
    Ok(Json(json!({"ok": true, "root": q.root, "path": join_rel(&dir, &final_name), "name": final_name, "size": written})))
}

/// 清理 24 小时前未完成的分片上传,以及 30 天前的回收站内容。
pub fn cleanup(s: &S) {
    let old: Vec<String> = {
        let db = s.db();
        let mut st = db.prepare("SELECT id FROM uploads WHERE created<?1").unwrap();
        st.query_map([now() - 86400], |r| r.get(0)).unwrap().flatten().collect()
    };
    for id in old {
        let _ = std::fs::remove_file(s.tmp_dir.join(format!("{id}.part")));
        let _ = s.db().execute("DELETE FROM uploads WHERE id=?1", [&id]);
    }
    if let Ok(rd) = std::fs::read_dir(&s.trash_dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let ts: i64 = name.split('-').next().and_then(|v| v.parse().ok()).unwrap_or(i64::MAX);
            if ts < now() - 30 * 86400 {
                let p = e.path();
                if p.is_dir() { let _ = std::fs::remove_dir_all(p); } else { let _ = std::fs::remove_file(p); }
            }
        }
    }
    let _ = s.db().execute("DELETE FROM sessions WHERE expires<?1", [now()]);
}
