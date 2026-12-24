//! 笔记 API:Markdown 明文存放在 data/notes,这里只提供列表与全文搜索(读写走 files::text_get/text_put)。
use crate::error::Res;
use crate::files::{load_meta, entry_json};
use crate::fsutil::*;
use crate::state::S;
use axum::extract::{Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

fn is_note(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".md") || n.ends_with(".markdown") || n.ends_with(".txt")
}

pub async fn list(State(s): State<S>) -> Res<Json<Value>> {
    let root = s.root("notes")?.clone();
    let metas = { let db = s.db(); load_meta(&db, "notes") };
    let v = tokio::task::spawn_blocking(move || {
        let (mut notes, mut dirs) = (vec![], vec![]);
        let mut stack = vec![(root.path.clone(), String::new())];
        while let Some((dir, rel)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with('.') { continue; }
                let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
                if md.file_type().is_symlink() { continue; }
                let r = join_rel(&rel, &name);
                if md.is_dir() {
                    if name == "_assets" { continue; }
                    dirs.push(r.clone()); stack.push((e.path(), r));
                } else if md.is_file() && is_note(&name) && notes.len() < 20000 {
                    notes.push(entry_json("notes", &r, &md, metas.get(&r)));
                }
            }
        }
        json!({"notes": notes, "dirs": dirs})
    }).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct SearchQ { q: String }
pub async fn search(State(s): State<S>, Query(q): Query<SearchQ>) -> Res<Json<Value>> {
    let root = s.root("notes")?.clone();
    let needle = q.q.to_lowercase();
    if needle.trim().is_empty() { return Ok(Json(json!({"results": []}))); }
    let v = tokio::task::spawn_blocking(move || {
        let mut out = vec![];
        let mut stack = vec![(root.path.clone(), String::new())];
        'outer: while let Some((dir, rel)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with('.') { continue; }
                let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
                if md.file_type().is_symlink() { continue; }
                let r = join_rel(&rel, &name);
                if md.is_dir() { stack.push((e.path(), r)); continue; }
                if !md.is_file() || !is_note(&name) || md.len() > 2 * 1024 * 1024 { continue; }
                let name_hit = name.to_lowercase().contains(&needle);
                let content = std::fs::read_to_string(e.path()).unwrap_or_default();
                let mut snippet = String::new();
                for line in content.lines() {
                    if line.to_lowercase().contains(&needle) { snippet = line.trim().chars().take(160).collect(); break; }
                }
                if name_hit || !snippet.is_empty() {
                    out.push(json!({"path": r, "name": name, "snippet": snippet, "mtime": mtime_of(&md)}));
                    if out.len() >= 100 { break 'outer; }
                }
            }
        }
        out
    }).await?;
    Ok(Json(json!({"results": v})))
}
