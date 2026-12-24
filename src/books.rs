//! 阅读器后端:书架、TXT 自动分章(UTF-8/GBK)、EPUB 解析(目录/封面/资源)、阅读进度。PDF 由前端 pdf.js 直接读取原文件。
use crate::db;
use crate::error::{AppError, Res};
use crate::files::{entry_json, load_meta};
use crate::fsutil::*;
use crate::state::S;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::Json;
use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::sync::{Arc, OnceLock};

pub struct TxtBook { pub text: String, pub chapters: Vec<(String, usize, usize)> }

const BOOK_EXTS: [&str; 3] = ["txt", "epub", "pdf"];
fn ext_of(name: &str) -> String { name.rsplit_once('.').map(|x| x.1.to_ascii_lowercase()).unwrap_or_default() }
fn is_book(name: &str) -> bool { BOOK_EXTS.contains(&ext_of(name).as_str()) }

fn scan_books(s: &S) {
    let Some(root) = s.roots.iter().find(|r| r.name == "books") else { return };
    let mut stack = vec![(root.path.clone(), String::new())];
    let db = s.db();
    let _ = db.execute_batch("BEGIN");
    while let Some((dir, rel)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
            if md.file_type().is_symlink() { continue; }
            let r = join_rel(&rel, &name);
            if md.is_dir() { stack.push((e.path(), r)); }
            else if is_book(&name) {
                if let Ok(id) = db::ensure_item(&db, "books", &r) { let _ = db.execute("UPDATE items SET book=1 WHERE id=?1 AND book=0", [id]); }
            }
        }
    }
    let _ = db.execute_batch("COMMIT");
}

pub async fn list(State(s): State<S>) -> Res<Json<Value>> {
    let s2 = s.clone();
    tokio::task::spawn_blocking(move || scan_books(&s2)).await?;
    let rows: Vec<(String, String, Option<i64>, Option<f64>, Option<f64>, Option<i64>)> = {
        let db = s.db();
        let mut st = db.prepare("SELECT i.root,i.path,p.chapter,p.pos,p.percent,p.updated FROM items i LEFT JOIN progress p ON p.item_id=i.id WHERE i.book=1")?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?.flatten().collect();
        v
    };
    let mut metas: HashMap<String, HashMap<String, crate::files::Meta>> = HashMap::new();
    { let db = s.db(); for r in s.roots.iter() { metas.insert(r.name.clone(), load_meta(&db, &r.name)); } }
    let mut out = vec![];
    for (root, path, ch, pos, pct, upd) in rows {
        let Ok(r) = s.root(&root) else { continue };
        let Ok(full) = resolve(r, &path, true) else { continue };
        let Ok(md) = std::fs::metadata(&full) else { continue };
        if !md.is_file() { continue; }
        let mut v = entry_json(&root, &path, &md, metas.get(&root).and_then(|m| m.get(&path)));
        v["format"] = json!(ext_of(&path));
        v["progress"] = match upd { Some(u) => json!({"chapter": ch, "pos": pos, "percent": pct, "updated": u}), None => Value::Null };
        out.push(v);
    }
    Ok(Json(json!({"books": out})))
}

#[derive(Deserialize)]
pub struct AddReq { root: String, path: String }
pub async fn add(State(s): State<S>, Json(b): Json<AddReq>) -> Res<Json<Value>> {
    let root = s.root(&b.root)?.clone();
    let rel = norm(&b.path)?;
    if !is_book(&rel) { return Err(AppError::bad("仅支持 txt / epub / pdf")); }
    let full = resolve(&root, &rel, true)?;
    if !std::fs::metadata(&full)?.is_file() { return Err(AppError::bad("不是文件")); }
    let db = s.db();
    let id = db::ensure_item(&db, &root.name, &rel)?;
    db.execute("UPDATE items SET book=1 WHERE id=?1", [id])?;
    Ok(Json(json!({"ok": true, "id": id})))
}

pub async fn remove(State(s): State<S>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let (root, _p, _full, _f) = book_item(&s, id)?;
    if root.name == "books" { return Err(AppError::bad("books 目录里的书会自动上架;如需移除请在“文件”页删除该文件")); }
    s.db().execute("UPDATE items SET book=0 WHERE id=?1", [id])?;
    Ok(Json(json!({"ok": true})))
}

fn book_item(s: &S, id: i64) -> Res<(Root, String, std::path::PathBuf, String)> {
    let (root, path): (String, String) = {
        let db = s.db();
        db.query_row("SELECT root,path FROM items WHERE id=?1 AND book=1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?
            .ok_or_else(|| AppError::not_found("书籍不存在"))?
    };
    let r = s.root(&root)?.clone();
    let full = resolve(&r, &path, true)?;
    let f = ext_of(&path);
    Ok((r, path, full, f))
}

// ---------- TXT ----------
fn decode_text(bytes: &[u8]) -> String {
    let t = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) { String::from_utf8_lossy(&bytes[3..]).to_string() }
    else if bytes.starts_with(&[0xFF, 0xFE]) { encoding_rs::UTF_16LE.decode(&bytes[2..]).0.to_string() }
    else if bytes.starts_with(&[0xFE, 0xFF]) { encoding_rs::UTF_16BE.decode(&bytes[2..]).0.to_string() }
    else {
        match std::str::from_utf8(bytes) { Ok(s) => s.to_string(), Err(_) => encoding_rs::GB18030.decode(bytes).0.to_string() }
    };
    t.replace("\r\n", "\n").replace('\r', "\n")
}

fn chapter_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"(?m)^[ \t\x{3000}]*((?:第[0-9零〇一二三四五六七八九十百千万两]{1,9}[章节回卷集部篇][^\n]{0,40})|(?i:chapter)[ \t]+[0-9IVXLC]+[^\n]{0,40}|(?:序章|楔子|引子|前言|后记|尾声|终章|番外[^\n]{0,30}))[ \t\x{3000}]*$").unwrap())
}

pub fn split_chapters(text: &str) -> Vec<(String, usize, usize)> {
    let mut starts: Vec<(String, usize, usize)> = vec![]; // title, match_start, content_start
    for m in chapter_re().captures_iter(text) {
        let whole = m.get(0).unwrap();
        let title = m.get(1).unwrap().as_str().trim().to_string();
        let cs = (whole.end() + 1).min(text.len());
        starts.push((title, whole.start(), cs));
    }
    let mut out = vec![];
    if starts.len() >= 2 {
        if starts[0].1 > 0 && text[..starts[0].1].trim().chars().count() > 100 { out.push(("前言".to_string(), 0, starts[0].1)); }
        for i in 0..starts.len() {
            let end = if i + 1 < starts.len() { starts[i + 1].1 } else { text.len() };
            out.push((starts[i].0.clone(), starts[i].2.min(end), end));
        }
        return out;
    }
    // 无章节标记:按约 6000 字切段
    let mut start = 0usize; let mut n = 1;
    while start < text.len() {
        let mut end = (start + 18000).min(text.len());
        while end < text.len() && !text.is_char_boundary(end) { end += 1; }
        if end < text.len() { if let Some(p) = text[end..].find('\n') { end = (end + p + 1).min(text.len()); } else { end = text.len(); } }
        out.push((format!("第 {n} 段"), start, end));
        start = end; n += 1;
    }
    if out.is_empty() { out.push(("正文".into(), 0, 0)); }
    out
}

async fn load_txt(s: &S, id: i64, full: &std::path::Path) -> Res<Arc<TxtBook>> {
    let md = tokio::fs::metadata(full).await?;
    let mt = mtime_of(&md);
    if let Some(b) = s.txt_cache.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(i, m, _)| *i == id && *m == mt) { return Ok(b.2.clone()); }
    if md.len() > 80 * 1024 * 1024 { return Err(AppError::bad("TXT 文件过大(>80MB)")); }
    let bytes = tokio::fs::read(full).await?;
    let book = tokio::task::spawn_blocking(move || { let text = decode_text(&bytes); let chapters = split_chapters(&text); Arc::new(TxtBook { text, chapters }) }).await?;
    let mut c = s.txt_cache.lock().unwrap_or_else(|e| e.into_inner());
    c.retain(|(i, _, _)| *i != id);
    c.push((id, mt, book.clone()));
    if c.len() > 3 { c.remove(0); }
    Ok(book)
}

// ---------- EPUB ----------
pub struct Epub { pub title: String, pub spine: Vec<String>, pub toc: Vec<(String, usize)>, pub cover: Option<String> }

fn attrs(tag: &str) -> HashMap<String, String> {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| Regex::new(r#"([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
    r.captures_iter(tag).map(|c| (c[1].to_ascii_lowercase(), c.get(2).or(c.get(3)).map(|m| m.as_str().to_string()).unwrap_or_default())).collect()
}
fn strip_tags(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| Regex::new(r"<[^>]*>").unwrap());
    let t = r.replace_all(s, "");
    t.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&nbsp;", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}
fn pdecode(s: &str) -> String { percent_encoding::percent_decode_str(s).decode_utf8_lossy().to_string() }
fn join_zip(base_dir: &str, href: &str) -> String {
    let href = pdecode(href.split('#').next().unwrap_or(""));
    let mut parts: Vec<&str> = if href.starts_with('/') { vec![] } else { base_dir.split('/').filter(|x| !x.is_empty()).collect() };
    for c in href.split('/') { match c { "" | "." => {}, ".." => { parts.pop(); }, x => parts.push(x) } }
    parts.join("/")
}
fn zip_dir(p: &str) -> &str { p.rsplit_once('/').map(|x| x.0).unwrap_or("") }

fn read_entry(z: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<Vec<u8>> {
    let mut f = z.by_name(name).ok()?;
    if f.size() > 60 * 1024 * 1024 { return None; }
    let mut v = Vec::with_capacity(f.size() as usize);
    f.read_to_end(&mut v).ok()?;
    Some(v)
}

pub fn parse_epub(path: &std::path::Path) -> Res<Epub> {
    let file = std::fs::File::open(path)?;
    let mut z = zip::ZipArchive::new(file).map_err(|_| AppError::bad("不是有效的 EPUB 文件"))?;
    let container = String::from_utf8_lossy(&read_entry(&mut z, "META-INF/container.xml").ok_or_else(|| AppError::bad("EPUB 缺少 container.xml"))?).to_string();
    let opf_path = Regex::new(r#"full-path\s*=\s*["']([^"']+)["']"#).unwrap().captures(&container).map(|c| c[1].to_string()).ok_or_else(|| AppError::bad("EPUB 缺少 OPF"))?;
    let opf = String::from_utf8_lossy(&read_entry(&mut z, &opf_path).ok_or_else(|| AppError::bad("EPUB 缺少 OPF 文件"))?).to_string();
    let odir = zip_dir(&opf_path).to_string();

    struct Item { href: String, mt: String, props: String }
    let mut manifest: HashMap<String, Item> = HashMap::new();
    for m in Regex::new(r"(?s)<item\b[^>]*>").unwrap().find_iter(&opf) {
        let a = attrs(m.as_str());
        if let (Some(id), Some(href)) = (a.get("id"), a.get("href")) {
            manifest.insert(id.clone(), Item { href: join_zip(&odir, href), mt: a.get("media-type").cloned().unwrap_or_default(), props: a.get("properties").cloned().unwrap_or_default() });
        }
    }
    let mut spine = vec![];
    for m in Regex::new(r"<itemref\b[^>]*>").unwrap().find_iter(&opf) {
        if let Some(it) = attrs(m.as_str()).get("idref").and_then(|id| manifest.get(id)) { spine.push(it.href.clone()); }
    }
    if spine.is_empty() { return Err(AppError::bad("EPUB 没有可阅读内容")); }
    let title = Regex::new(r"(?s)<dc:title[^>]*>(.*?)</dc:title>").unwrap().captures(&opf).map(|c| strip_tags(&c[1])).unwrap_or_default();

    let mut cover = None;
    for m in Regex::new(r"<meta\b[^>]*>").unwrap().find_iter(&opf) {
        let a = attrs(m.as_str());
        if a.get("name").map(|n| n == "cover").unwrap_or(false) { if let Some(it) = a.get("content").and_then(|c| manifest.get(c)) { cover = Some(it.href.clone()); } }
    }
    if cover.is_none() { cover = manifest.values().find(|i| i.props.split_whitespace().any(|p| p == "cover-image")).map(|i| i.href.clone()); }
    if cover.is_none() { cover = manifest.iter().find(|(id, i)| i.mt.starts_with("image/") && (id.to_lowercase().contains("cover") || i.href.to_lowercase().contains("cover"))).map(|(_, i)| i.href.clone()); }

    let spine_idx = |href: &str| spine.iter().position(|s| s == href);
    let mut toc: Vec<(String, usize)> = vec![];
    // EPUB3 nav
    if let Some(nav) = manifest.values().find(|i| i.props.split_whitespace().any(|p| p == "nav")) {
        if let Some(bytes) = read_entry(&mut z, &nav.href) {
            let html = String::from_utf8_lossy(&bytes).to_string();
            let ndir = zip_dir(&nav.href).to_string();
            let body = Regex::new(r#"(?s)<nav\b[^>]*epub:type\s*=\s*["'][^"']*toc[^"']*["'][^>]*>(.*?)</nav>"#).unwrap().captures(&html).map(|c| c[1].to_string()).unwrap_or_default();
            for c in Regex::new(r#"(?s)<a\b[^>]*href\s*=\s*["']([^"']*)["'][^>]*>(.*?)</a>"#).unwrap().captures_iter(&body) {
                if let Some(i) = spine_idx(&join_zip(&ndir, &c[1])) { let t = strip_tags(&c[2]); if !t.is_empty() { toc.push((t, i)); } }
            }
        }
    }
    // NCX
    if toc.is_empty() {
        if let Some(ncx) = manifest.values().find(|i| i.mt == "application/x-dtbncx+xml") {
            if let Some(bytes) = read_entry(&mut z, &ncx.href) {
                let xml = String::from_utf8_lossy(&bytes).to_string();
                let ndir = zip_dir(&ncx.href).to_string();
                let re = Regex::new(r#"(?s)<navPoint\b.*?<navLabel>.*?<text>(.*?)</text>.*?</navLabel>\s*<content[^>]*src\s*=\s*["']([^"']*)["']"#).unwrap();
                for c in re.captures_iter(&xml) {
                    if let Some(i) = spine_idx(&join_zip(&ndir, &c[2])) { let t = strip_tags(&c[1]); if !t.is_empty() { toc.push((t, i)); } }
                }
            }
        }
    }
    toc.dedup_by(|b, a| a.1 == b.1);
    if toc.is_empty() { toc = (0..spine.len()).map(|i| (format!("第 {} 节", i + 1), i)).collect(); }
    Ok(Epub { title, spine, toc, cover })
}

pub async fn toc(State(s): State<S>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let (_r, path, full, fmt) = book_item(&s, id)?;
    let stem = base_name(&path).rsplit_once('.').map(|x| x.0).unwrap_or(base_name(&path)).to_string();
    match fmt.as_str() {
        "txt" => {
            let b = load_txt(&s, id, &full).await?;
            Ok(Json(json!({"format": "txt", "title": stem, "chapters": b.chapters.iter().enumerate().map(|(i, c)| json!({"title": c.0, "index": i})).collect::<Vec<_>>()})))
        }
        "epub" => {
            let e = tokio::task::spawn_blocking(move || parse_epub(&full)).await??;
            Ok(Json(json!({"format": "epub", "title": if e.title.is_empty() { stem } else { e.title }, "spine": e.spine, "has_cover": e.cover.is_some(),
                "chapters": e.toc.iter().map(|(t, i)| json!({"title": t, "index": i})).collect::<Vec<_>>()})))
        }
        "pdf" => Ok(Json(json!({"format": "pdf", "title": stem, "chapters": []}))),
        _ => Err(AppError::bad("不支持的格式")),
    }
}

pub async fn chapter(State(s): State<S>, Path((id, n)): Path<(i64, usize)>) -> Res<Json<Value>> {
    let (_r, _p, full, fmt) = book_item(&s, id)?;
    if fmt != "txt" { return Err(AppError::bad("仅 TXT 支持分章读取")); }
    let b = load_txt(&s, id, &full).await?;
    let c = b.chapters.get(n).ok_or_else(|| AppError::not_found("章节不存在"))?;
    Ok(Json(json!({"index": n, "title": c.0, "text": b.text[c.1..c.2].trim_matches('\n'), "total": b.chapters.len()})))
}

fn epub_response(bytes: Vec<u8>, name: &str, csp: bool) -> Res<Response> {
    let ext = ext_of(name);
    let mime = if ["xhtml", "html", "htm", "xml"].contains(&ext.as_str()) { "text/html; charset=utf-8".to_string() } else { mime_of(name) };
    let mut b = Response::builder().status(StatusCode::OK).header(header::CONTENT_TYPE, mime).header(header::CACHE_CONTROL, "private, max-age=3600");
    if csp {
        b = b.header(header::CONTENT_SECURITY_POLICY, "sandbox allow-same-origin; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self'");
    }
    b.body(Body::from(bytes)).map_err(AppError::internal)
}

pub async fn epub_res(State(s): State<S>, Path((id, path)): Path<(i64, String)>) -> Res<Response> {
    let (_r, _p, full, fmt) = book_item(&s, id)?;
    if fmt != "epub" { return Err(AppError::bad("不是 EPUB")); }
    let p2 = path.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Res<Vec<u8>> {
        let mut z = zip::ZipArchive::new(std::fs::File::open(&full)?).map_err(|_| AppError::bad("不是有效的 EPUB"))?;
        read_entry(&mut z, &p2).ok_or_else(|| AppError::not_found("资源不存在"))
    }).await??;
    epub_response(bytes, &path, true)
}

pub async fn cover(State(s): State<S>, Path(id): Path<i64>) -> Res<Response> {
    let (_r, _p, full, fmt) = book_item(&s, id)?;
    let none = || Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap();
    if fmt != "epub" { return Ok(none()); }
    // 没有封面返回 204(而不是 404),避免浏览器控制台出现错误噪音
    let found = tokio::task::spawn_blocking(move || -> Res<Option<(String, Vec<u8>)>> {
        let e = parse_epub(&full)?;
        let Some(c) = e.cover else { return Ok(None) };
        let mut z = zip::ZipArchive::new(std::fs::File::open(&full)?).map_err(|_| AppError::bad("不是有效的 EPUB"))?;
        Ok(read_entry(&mut z, &c).map(|b| (c, b)))
    }).await??;
    match found { Some((name, bytes)) => epub_response(bytes, &name, true), None => Ok(none()) }
}

pub async fn progress_get(State(s): State<S>, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = s.db();
    let v = db.query_row("SELECT chapter,pos,percent,updated FROM progress WHERE item_id=?1", [id], |r| Ok(json!({"chapter": r.get::<_, i64>(0)?, "pos": r.get::<_, f64>(1)?, "percent": r.get::<_, f64>(2)?, "updated": r.get::<_, i64>(3)?}))).optional()?;
    Ok(Json(v.unwrap_or(Value::Null)))
}
#[derive(Deserialize)]
pub struct ProgReq { chapter: i64, pos: f64, percent: f64 }
pub async fn progress_put(State(s): State<S>, Path(id): Path<i64>, Json(b): Json<ProgReq>) -> Res<Json<Value>> {
    let _ = book_item(&s, id)?;
    s.db().execute("INSERT INTO progress(item_id,chapter,pos,percent,updated) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(item_id) DO UPDATE SET chapter=excluded.chapter,pos=excluded.pos,percent=excluded.percent,updated=excluded.updated",
        params![id, b.chapter.max(0), b.pos.clamp(0.0, 1.0), b.percent.clamp(0.0, 1.0), now()])?;
    Ok(Json(json!({"ok": true})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn splits_cn() {
        let mut t = String::from("前言一段很短\n");
        for i in 1..=3 { t += &format!("第{}章 开始\n{}\n", ["一", "二", "三"][i - 1], "正文".repeat(10)); }
        let ch = split_chapters(&t);
        assert_eq!(ch.len(), 3, "{ch:?}");
        assert_eq!(ch[0].0, "第一章 开始");
    }
    #[test]
    fn splits_fallback() {
        let t = "段落\n".repeat(20000);
        let ch = split_chapters(&t);
        assert!(ch.len() >= 2);
        assert_eq!(ch.last().unwrap().2, t.len());
    }
    #[test]
    fn gbk() {
        let (b, _, _) = encoding_rs::GB18030.encode("第一章 你好\r\n内容");
        assert!(decode_text(&b).starts_with("第一章 你好\n"));
    }
    #[test]
    fn zip_join() {
        assert_eq!(join_zip("OEBPS", "text/a.xhtml#x"), "OEBPS/text/a.xhtml");
        assert_eq!(join_zip("OEBPS/text", "../img/c.jpg"), "OEBPS/img/c.jpg");
        assert_eq!(join_zip("", "a%20b.html"), "a b.html");
    }
}
