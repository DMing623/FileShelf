//! 单用户认证:Argon2 密码 + HttpOnly/SameSite=Strict 会话 Cookie、登录限速、Origin 校验、安全响应头。
use crate::db;
use crate::error::{AppError, Res};
use crate::fsutil::{now, rand_hex};
use crate::state::S;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use std::time::{Duration, Instant};

pub const COOKIE: &str = "fs_session";

pub fn hash_password(p: &str) -> String {
    let salt = SaltString::generate(&mut argon2::password_hash::rand_core::OsRng);
    Argon2::default().hash_password(p.as_bytes(), &salt).map(|h| h.to_string()).unwrap_or_default()
}
pub fn verify_password(p: &str, hash: &str) -> bool {
    PasswordHash::new(hash).map(|h| Argon2::default().verify_password(p.as_bytes(), &h).is_ok()).unwrap_or(false)
}
pub fn sha256_hex(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// 启动时确定密码:环境变量优先;否则沿用数据库里的;都没有则随机生成并打印一次。
pub fn init_password(s: &S) {
    let db = s.db();
    let stored = db::get_setting(&db, "pw_hash");
    match (&s.cfg.password, stored) {
        (Some(p), Some(h)) if verify_password(p, &h) => {}
        (Some(p), _) => { let _ = db::set_setting(&db, "pw_hash", &hash_password(p)); }
        (None, Some(_)) => {}
        (None, None) => {
            let p = rand_hex(8);
            let _ = db::set_setting(&db, "pw_hash", &hash_password(&p));
            println!("==================================================");
            println!(" 未设置 FILESHELF_PASSWORD,已生成初始密码: {p}");
            println!(" 登录后可在 设置 里修改(只显示这一次)");
            println!("==================================================");
        }
    }
}

fn cookie_value(h: &HeaderMap, name: &str) -> Option<String> {
    let raw = h.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';').filter_map(|p| p.trim().split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
}

pub fn client_ip(s: &S, h: &HeaderMap, peer: &SocketAddr) -> String {
    if s.cfg.trust_proxy {
        if let Some(x) = h.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = x.split(',').next() { return first.trim().to_string(); }
        }
        if let Some(x) = h.get("x-real-ip").and_then(|v| v.to_str().ok()) { return x.trim().to_string(); }
    }
    peer.ip().to_string()
}

pub fn is_authed(s: &S, h: &HeaderMap) -> bool {
    let Some(tok) = cookie_value(h, COOKIE) else { return false };
    let hash = sha256_hex(&tok);
    let db = s.db();
    db.query_row("SELECT 1 FROM sessions WHERE hash=?1 AND expires>?2", params![hash, now()], |_| Ok(())).is_ok()
}

fn host_of(h: &HeaderMap, trust: bool) -> Option<String> {
    if trust {
        if let Some(x) = h.get("x-forwarded-host").and_then(|v| v.to_str().ok()) { return Some(x.split(',').next()?.trim().to_string()); }
    }
    h.get(header::HOST).and_then(|v| v.to_str().ok()).map(|s| s.to_string())
}

/// 全局中间件:Origin 校验(防 CSRF)、鉴权、安全头。
pub async fn guard(State(s): State<S>, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let headers = req.headers().clone();

    if method != Method::GET && method != Method::HEAD && method != Method::OPTIONS {
        if let Some(o) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let oh = o.split("://").nth(1).unwrap_or("");
            let ok = host_of(&headers, s.cfg.trust_proxy).map(|h| h == oh).unwrap_or(false);
            if !ok {
                return AppError::forbidden("跨站请求被拒绝").into_response();
            }
        }
    }
    let public = !path.starts_with("/api/")
        || path == "/api/login" || path == "/api/session"
        || path.starts_with("/api/s/");
    if !public && !is_authed(&s, &headers) {
        return AppError::unauthorized().into_response();
    }
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.entry("x-content-type-options").or_insert(HeaderValue::from_static("nosniff"));
    h.entry("referrer-policy").or_insert(HeaderValue::from_static("same-origin"));
    h.entry("x-frame-options").or_insert(HeaderValue::from_static("SAMEORIGIN"));
    if path.starts_with("/api/") && !h.contains_key(header::CACHE_CONTROL) {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    resp
}

#[derive(Deserialize)]
pub struct LoginReq { password: String }

pub async fn login(State(s): State<S>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(b): Json<LoginReq>) -> Res<Response> {
    let ip = client_ip(&s, &headers, &peer);
    {
        let mut m = s.login_fail.lock().unwrap_or_else(|e| e.into_inner());
        m.retain(|_, (_, t)| t.elapsed() < Duration::from_secs(900));
        if let Some((n, t)) = m.get(&ip) {
            if *n >= 5 && t.elapsed() < Duration::from_secs(60 * (*n as u64).min(15)) {
                return Err(AppError(axum::http::StatusCode::TOO_MANY_REQUESTS, "尝试次数过多,请稍后再试".into()));
            }
        }
    }
    let hash = { let db = s.db(); db::get_setting(&db, "pw_hash").unwrap_or_default() };
    let pw = b.password.clone();
    let ok = tokio::task::spawn_blocking(move || verify_password(&pw, &hash)).await?;
    if !ok {
        let mut m = s.login_fail.lock().unwrap_or_else(|e| e.into_inner());
        let e = m.entry(ip).or_insert((0, Instant::now()));
        e.0 += 1; e.1 = Instant::now();
        return Err(AppError(axum::http::StatusCode::UNAUTHORIZED, "密码错误".into()));
    }
    s.login_fail.lock().unwrap_or_else(|e| e.into_inner()).remove(&ip);
    let token = rand_hex(32);
    let expires = now() + s.cfg.session_days * 86400;
    {
        let db = s.db();
        db.execute("DELETE FROM sessions WHERE expires<?1", [now()])?;
        db.execute("INSERT INTO sessions(hash,expires) VALUES(?1,?2)", params![sha256_hex(&token), expires])?;
    }
    let secure = s.cfg.cookie_secure || (s.cfg.trust_proxy && headers.get("x-forwarded-proto").and_then(|v| v.to_str().ok()) == Some("https"));
    let cookie = format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}", s.cfg.session_days * 86400, if secure { "; Secure" } else { "" });
    let mut r = Json(json!({"ok": true})).into_response();
    r.headers_mut().insert(header::SET_COOKIE, cookie.parse().unwrap());
    Ok(r)
}

pub async fn logout(State(s): State<S>, headers: HeaderMap) -> Res<Response> {
    if let Some(tok) = cookie_value(&headers, COOKIE) {
        s.db().execute("DELETE FROM sessions WHERE hash=?1", [sha256_hex(&tok)])?;
    }
    let mut r = Json(json!({"ok": true})).into_response();
    r.headers_mut().insert(header::SET_COOKIE, format!("{COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0").parse().unwrap());
    Ok(r)
}

pub async fn session(State(s): State<S>, headers: HeaderMap) -> Json<serde_json::Value> {
    let authed = is_authed(&s, &headers);
    let mut v = json!({"authenticated": authed, "version": env!("FILESHELF_VERSION")});
    if authed {
        v["roots"] = json!(s.roots.iter().map(|r| json!({"name": r.name, "label": r.label, "writable": r.writable, "kind": r.kind})).collect::<Vec<_>>());
        v["chunk_mb"] = json!(s.cfg.chunk_mb);
        v["max_upload"] = json!(s.cfg.max_upload);
        v["password_from_env"] = json!(s.cfg.password.is_some());
    }
    Json(v)
}

#[derive(Deserialize)]
pub struct PwReq { old: String, new: String }
pub async fn change_password(State(s): State<S>, Json(b): Json<PwReq>) -> Res<Response> {
    if s.cfg.password.is_some() { return Err(AppError::bad("密码由环境变量 FILESHELF_PASSWORD 管理,请修改环境变量")); }
    if b.new.chars().count() < 8 { return Err(AppError::bad("新密码至少 8 位")); }
    let hash = { let db = s.db(); db::get_setting(&db, "pw_hash").unwrap_or_default() };
    let old = b.old.clone();
    if !tokio::task::spawn_blocking(move || verify_password(&old, &hash)).await? { return Err(AppError::forbidden("原密码错误")); }
    let newp = b.new.clone();
    let nh = tokio::task::spawn_blocking(move || hash_password(&newp)).await?;
    let db = s.db();
    db::set_setting(&db, "pw_hash", &nh)?;
    db.execute("DELETE FROM sessions", [])?; // 改密后所有会话失效
    let mut r = Json(json!({"ok": true})).into_response();
    r.headers_mut().insert(header::SET_COOKIE, format!("{COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0").parse().unwrap());
    Ok(r)
}
