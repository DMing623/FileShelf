//! 分享链接:密钥、过期时间、下载次数、限速;支持单文件与整个目录。
use crate::auth::{client_ip, sha256_hex};
use crate::error::{AppError, Res};
use crate::fsutil::*;
use crate::serve::{serve_file, starts_at_zero, Opts};
use crate::state::S;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::Json;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
pub struct CreateReq {
    root: String, path: String,
    #[serde(default)] expires_in: Option<i64>, #[serde(default)] max_downloads: Option<i64>,
    #[serde(default)] speed_kbps: Option<i64>, #[serde(default)] key: Option<String>, #[serde(default)] note: Option<String>,
}

pub async fn create(State(s): State<S>, Json(b): Json<CreateReq>) -> Res<Json<Value>> {
    let root = s.root(&b.root)?.clone();
    let rel = norm(&b.path)?;
    if rel.is_empty() { return Err(AppError::bad("不能分享整个根目录,请选择其中的文件或文件夹")); }
    let full = resolve(&root, &rel, true)?;
    let md = tokio::fs::metadata(&full).await?;
    let token = rand_hex(10);
    let (kh, ks) = match b.key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) => { let salt = rand_hex(8); (Some(sha256_hex(&format!("{salt}:{k}"))), Some(salt)) }
        None => (None, None),
    };
    let expires = b.expires_in.filter(|v| *v > 0).map(|v| now() + v);
    let maxd = b.max_downloads.filter(|v| *v > 0);
    let speed = b.speed_kbps.filter(|v| *v > 0);
    s.db().execute(
        "INSERT INTO shares(token,root,path,is_dir,key_hash,key_salt,created,expires,max_downloads,speed_kbps,note) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![token, root.name, rel, md.is_dir() as i64, kh, ks, now(), expires, maxd, speed, b.note.unwrap_or_default().chars().take(200).collect::<String>()])?;
    let name = base_name(&rel).to_string();
    Ok(Json(json!({"token": token, "url": format!("/s/{token}"), "direct": if md.is_dir() { format!("/d/{token}/") } else { format!("/d/{token}/{}", utf8_pct(&name)) }})))
}

fn utf8_pct(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

pub async fn list(State(s): State<S>) -> Res<Json<Value>> {
    let db = s.db();
    let mut st = db.prepare("SELECT token,root,path,is_dir,key_hash IS NOT NULL,created,expires,max_downloads,downloads,speed_kbps,note FROM shares ORDER BY created DESC")?;
    let v: Vec<Value> = st.query_map([], |r| {
        let path: String = r.get(2)?;
        Ok(json!({"token": r.get::<_,String>(0)?, "root": r.get::<_,String>(1)?, "path": path, "name": base_name(&path),
            "is_dir": r.get::<_,i64>(3)? != 0, "has_key": r.get::<_,i64>(4)? != 0, "created": r.get::<_,i64>(5)?,
            "expires": r.get::<_,Option<i64>>(6)?, "max_downloads": r.get::<_,Option<i64>>(7)?, "downloads": r.get::<_,i64>(8)?,
            "speed_kbps": r.get::<_,Option<i64>>(9)?, "note": r.get::<_,String>(10)?}))
    })?.flatten().collect();
    Ok(Json(json!({"shares": v, "now": now()})))
}

pub async fn delete(State(s): State<S>, Path(token): Path<String>) -> Res<Json<Value>> {
    s.db().execute("DELETE FROM shares WHERE token=?1", [&token])?;
    Ok(Json(json!({"ok": true})))
}

struct Share { root: String, path: String, is_dir: bool, key_hash: Option<String>, key_salt: Option<String>, expires: Option<i64>, max: Option<i64>, downloads: i64, speed: Option<i64> }

fn load(s: &S, token: &str) -> Res<Share> {
    if !token.chars().all(|c| c.is_ascii_alphanumeric()) || token.len() > 64 { return Err(AppError::not_found("分享不存在")); }
    let db = s.db();
    db.query_row("SELECT root,path,is_dir,key_hash,key_salt,expires,max_downloads,downloads,speed_kbps FROM shares WHERE token=?1", [token], |r| Ok(Share {
        root: r.get(0)?, path: r.get(1)?, is_dir: r.get::<_, i64>(2)? != 0, key_hash: r.get(3)?, key_salt: r.get(4)?, expires: r.get(5)?, max: r.get(6)?, downloads: r.get(7)?, speed: r.get(8)?,
    })).optional()?.ok_or_else(|| AppError::not_found("分享不存在或已被撤销"))
}

fn check_key(s: &S, sh: &Share, key: &str, ip: &str) -> Res<()> {
    let Some(h) = &sh.key_hash else { return Ok(()) };
    let lk = format!("sharekey:{ip}");
    {
        let m = s.login_fail.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((n, t)) = m.get(&lk) {
            if *n >= 10 && t.elapsed() < Duration::from_secs(60 * (*n as u64 / 5).min(15)) { return Err(AppError(StatusCode::TOO_MANY_REQUESTS, "密钥尝试次数过多,请稍后再试".into())); }
        }
    }
    if sha256_hex(&format!("{}:{key}", sh.key_salt.clone().unwrap_or_default())) == *h {
        s.login_fail.lock().unwrap_or_else(|e| e.into_inner()).remove(&lk);
        Ok(())
    } else {
        let mut m = s.login_fail.lock().unwrap_or_else(|e| e.into_inner());
        let e = m.entry(lk).or_insert((0, Instant::now())); e.0 += 1; e.1 = Instant::now();
        Err(AppError::forbidden(if key.is_empty() { "需要访问密钥" } else { "密钥不正确" }))
    }
}

fn key_of(h: &HeaderMap, q: &Option<String>) -> String {
    q.clone().or_else(|| h.get("x-share-key").and_then(|v| v.to_str().ok()).map(String::from)).unwrap_or_default()
}

#[derive(Deserialize)]
pub struct KeyQ { #[serde(default)] key: Option<String>, #[serde(default)] path: Option<String>, #[serde(default)] inline: Option<String> }

pub async fn info(State(s): State<S>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, Path(token): Path<String>, Query(q): Query<KeyQ>) -> Res<Json<Value>> {
    let sh = load(&s, &token)?;
    let t = now();
    let expired = sh.expires.map(|e| e <= t).unwrap_or(false);
    let exhausted = sh.max.map(|m| sh.downloads >= m).unwrap_or(false);
    let needs_key = sh.key_hash.is_some();
    let key_ok = if needs_key { check_key(&s, &sh, &key_of(&headers, &q.key), &client_ip(&s, &headers, &peer)).is_ok() } else { true };
    let mut v = json!({"requires_key": needs_key, "key_ok": key_ok, "expired": expired, "exhausted": exhausted});
    if key_ok {
        let root = s.root(&sh.root)?.clone();
        let full = resolve(&root, &sh.path, true).map_err(|_| AppError::not_found("源文件已不存在"))?;
        let md = tokio::fs::metadata(&full).await.map_err(|_| AppError::not_found("源文件已不存在"))?;
        v["name"] = json!(base_name(&sh.path)); v["is_dir"] = json!(sh.is_dir); v["size"] = json!(md.len());
        v["mtime"] = json!(mtime_of(&md)); v["expires"] = json!(sh.expires); v["max_downloads"] = json!(sh.max);
        v["downloads"] = json!(sh.downloads); v["speed_kbps"] = json!(sh.speed);
    }
    Ok(Json(v))
}

fn base_dir(s: &S, sh: &Share) -> Res<(Root, std::path::PathBuf)> {
    let root = s.root(&sh.root)?.clone();
    let base = resolve(&root, &sh.path, true)?;
    Ok((root, base))
}

pub async fn list_dir(State(s): State<S>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, Path(token): Path<String>, Query(q): Query<KeyQ>) -> Res<Json<Value>> {
    let sh = load(&s, &token)?;
    if !sh.is_dir { return Err(AppError::bad("不是目录分享")); }
    if sh.expires.map(|e| e <= now()).unwrap_or(false) { return Err(AppError(StatusCode::GONE, "分享已过期".into())); }
    check_key(&s, &sh, &key_of(&headers, &q.key), &client_ip(&s, &headers, &peer))?;
    let (_root, base) = base_dir(&s, &sh)?;
    let rel = norm(q.path.as_deref().unwrap_or(""))?;
    let dir = resolve(&Root { name: sh.root.clone(), label: String::new(), path: base.clone(), writable: false, kind: "data" }, &rel, true)?;
    let mut out = vec![];
    let mut rd = tokio::fs::read_dir(&dir).await?;
    while let Some(e) = rd.next_entry().await? {
        let Ok(c) = tokio::fs::canonicalize(e.path()).await else { continue };
        if !c.starts_with(&base) { continue; }
        let Ok(md) = tokio::fs::metadata(&c).await else { continue };
        let name = e.file_name().to_string_lossy().to_string();
        out.push(json!({"name": name, "path": join_rel(&rel, &name), "is_dir": md.is_dir(), "size": md.len(), "mtime": mtime_of(&md)}));
    }
    Ok(Json(json!({"path": rel, "entries": out})))
}

pub async fn download(State(s): State<S>, ConnectInfo(peer): ConnectInfo<SocketAddr>, method: Method, headers: HeaderMap, Path((token, rest)): Path<(String, String)>, Query(q): Query<KeyQ>) -> Res<Response> {
    download_inner(s, peer, method, headers, token, rest, q).await
}
pub async fn download_root(State(s): State<S>, ConnectInfo(peer): ConnectInfo<SocketAddr>, method: Method, headers: HeaderMap, Path(token): Path<String>, Query(q): Query<KeyQ>) -> Res<Response> {
    download_inner(s, peer, method, headers, token, String::new(), q).await
}

async fn download_inner(s: S, peer: SocketAddr, method: Method, headers: HeaderMap, token: String, rest: String, q: KeyQ) -> Res<Response> {
    let sh = load(&s, &token)?;
    let ip = client_ip(&s, &headers, &peer);
    if sh.expires.map(|e| e <= now()).unwrap_or(false) { return Err(AppError(StatusCode::GONE, "分享已过期".into())); }
    check_key(&s, &sh, &key_of(&headers, &q.key), &ip)?;
    let (root, base) = base_dir(&s, &sh)?;
    let (full, name) = if sh.is_dir {
        let rel = norm(&rest)?;
        if rel.is_empty() { return Err(AppError::bad("请指定目录内的文件")); }
        let virt = Root { name: sh.root.clone(), label: String::new(), path: base.clone(), writable: false, kind: "data" };
        (resolve(&virt, &rel, true)?, base_name(&rel).to_string())
    } else { (base.clone(), base_name(&sh.path).to_string()) };
    let _ = root;
    let md = tokio::fs::metadata(&full).await?;
    if !md.is_file() { return Err(AppError::bad("不是文件")); }

    let head = method == Method::HEAD;
    let mut on_sent: Option<crate::serve::OnSent> = None;
    if !head && sh.max.is_some() {
        // 带次数上限的分享:每次「从头开始」的请求计 1 次并获得等同文件大小的续传额度;
        // 非从头的 Range 请求必须有剩余额度,且按实际发送字节扣减,防止用 Range 绕过次数限制。
        let gk = format!("{token}:{ip}");
        if starts_at_zero(&headers) {
            let changed = s.db().execute("UPDATE shares SET downloads=downloads+1 WHERE token=?1 AND (max_downloads IS NULL OR downloads<max_downloads)", [&token])?;
            if changed == 0 { return Err(AppError(StatusCode::GONE, "下载次数已用完".into())); }
            let mut g = s.grants.lock().unwrap_or_else(|e| e.into_inner());
            g.retain(|_, (_, t)| t.elapsed() < Duration::from_secs(3600));
            let e = g.entry(gk.clone()).or_insert((0, Instant::now()));
            e.0 += md.len() as i64; e.1 = Instant::now();
        } else {
            let want = crate::serve::parse_range(&headers, md.len()).ok().flatten().map(|(a, b)| b - a + 1).unwrap_or(md.len()) as i64;
            let ok = s.grants.lock().unwrap_or_else(|e| e.into_inner()).get(&gk).map(|(r, t)| *r >= want && t.elapsed() < Duration::from_secs(3600)).unwrap_or(false);
            if !ok { return Err(AppError(StatusCode::FORBIDDEN, "下载次数限制:请从头开始下载".into())); }
        }
        let s2 = s.clone();
        on_sent = Some(std::sync::Arc::new(move |n: u64| { if let Some(e) = s2.grants.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&gk) { e.0 -= n as i64; } }));
    } else if !head && starts_at_zero(&headers) {
        s.db().execute("UPDATE shares SET downloads=downloads+1 WHERE token=?1", [&token])?;
    }
    serve_file(&full, &headers, Opts { name: &name, attachment: q.inline.is_none(), speed_kbps: sh.speed.map(|v| v as u64), on_sent }, head).await
}
