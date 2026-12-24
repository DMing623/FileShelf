//! FileShelf 入口:初始化目录/数据库、组装路由、启动 HTTP 服务。
mod auth; mod books; mod config; mod db; mod error; mod files; mod fsutil; mod meta; mod notes; mod serve; mod share; mod state; mod upload; mod web;

use axum::extract::DefaultBodyLimit;
use axum::middleware;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use fsutil::Root;
use state::{AppState, S};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn build_roots(cfg: &config::Config) -> Vec<Root> {
    let sys = cfg.data_dir.join(".system").canonicalize().unwrap_or_else(|_| cfg.data_dir.join(".system"));
    let mut roots = vec![];
    for (name, label) in [("files", "我的文件"), ("notes", "笔记"), ("books", "书架")] {
        let p = cfg.data_dir.join(name);
        std::fs::create_dir_all(&p).expect("无法创建数据目录");
        roots.push(Root { name: name.into(), label: label.into(), path: p.canonicalize().expect("canonicalize"), writable: true, kind: "data" });
    }
    for m in &cfg.mounts {
        match m.path.canonicalize() {
            Ok(p) if p.is_dir() => {
                if sys.starts_with(&p) || p.starts_with(&sys) { eprintln!("[config] 拒绝挂载 {}:它包含或位于 FileShelf 系统目录 {}", p.display(), sys.display()); continue; }
                roots.push(Root { name: m.name.clone(), label: m.name.clone(), path: p, writable: m.writable, kind: "mount" });
            }
            _ => eprintln!("[config] 挂载目录不存在,已忽略: {}", m.path.display()),
        }
    }
    roots
}

fn healthcheck(port: u16) -> ! {
    use std::io::{Read, Write};
    let ok = (|| -> Option<bool> {
        let mut s = std::net::TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().ok()?, Duration::from_secs(3)).ok()?;
        s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        s.write_all(b"GET /api/session HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").ok()?;
        let mut buf = String::new(); s.read_to_string(&mut buf).ok()?;
        Some(buf.starts_with("HTTP/1.1 200"))
    })().unwrap_or(false);
    std::process::exit(if ok { 0 } else { 1 });
}

#[tokio::main]
async fn main() {
    let cfg = config::Config::from_env();
    let arg = std::env::args().nth(1).unwrap_or_default();
    if arg == "healthcheck" { healthcheck(cfg.port); }
    if arg == "version" || arg == "--version" { println!("fileshelf {}", env!("FILESHELF_VERSION")); return; }

    let sys = cfg.data_dir.join(".system");
    let (tmp_dir, trash_dir) = (sys.join("tmp"), sys.join("trash"));
    for d in [&tmp_dir, &trash_dir] { std::fs::create_dir_all(d).expect("无法创建系统目录(检查 /data 的写权限)"); }
    let roots = build_roots(&cfg);
    let conn = db::open(&sys.join("fileshelf.db")).expect("打开数据库失败");
    let state: S = Arc::new(AppState { cfg: cfg.clone(), roots, db: Mutex::new(conn), login_fail: Mutex::new(HashMap::new()), grants: Mutex::new(HashMap::new()), txt_cache: Mutex::new(vec![]), tmp_dir, trash_dir });
    auth::init_password(&state);
    upload::cleanup(&state);
    {
        let s = state.clone();
        tokio::spawn(async move { loop { tokio::time::sleep(Duration::from_secs(3600)).await; let s2 = s.clone(); let _ = tokio::task::spawn_blocking(move || upload::cleanup(&s2)).await; } });
    }

    let api = Router::new()
        .route("/login", post(auth::login)).route("/logout", post(auth::logout)).route("/session", get(auth::session)).route("/password", post(auth::change_password))
        .route("/stats", get(files::stats))
        .route("/fs/list", get(files::list)).route("/fs/mkdir", post(files::mkdir)).route("/fs/rename", post(files::rename))
        .route("/fs/move", post(files::move_items)).route("/fs/delete", post(files::delete)).route("/fs/raw", get(files::raw))
        .route("/fs/text", get(files::text_get).put(files::text_put)).route("/fs/search", get(files::search))
        .route("/upload/init", post(upload::init)).route("/upload/direct", put(upload::direct))
        .route("/upload/:id", get(upload::status).delete(upload::cancel))
        .route("/upload/:id/:idx", put(upload::put_chunk)).route("/upload/:id/finish", post(upload::finish))
        .route("/tags", get(meta::tags_list).post(meta::tag_create)).route("/tags/:id", patch(meta::tag_update).delete(meta::tag_delete))
        .route("/collections", get(meta::cols_list).post(meta::col_create)).route("/collections/:id", patch(meta::col_update).delete(meta::col_delete))
        .route("/items/bulk", post(meta::bulk)).route("/item", get(meta::item_get)).route("/items", get(meta::items_list))
        .route("/notes/list", get(notes::list)).route("/notes/search", get(notes::search))
        .route("/books", get(books::list)).route("/books/add", post(books::add)).route("/books/:id/remove", post(books::remove))
        .route("/books/:id/toc", get(books::toc)).route("/books/:id/chapter/:n", get(books::chapter)).route("/books/:id/cover", get(books::cover))
        .route("/books/:id/epub/*path", get(books::epub_res)).route("/books/:id/progress", get(books::progress_get).put(books::progress_put))
        .route("/shares", get(share::list).post(share::create)).route("/shares/:token", delete(share::delete))
        .route("/s/:token/info", get(share::info)).route("/s/:token/list", get(share::list_dir));

    let app = Router::new()
        .nest("/api", api)
        .route("/d/:token", get(share::download_root)).route("/d/:token/", get(share::download_root)).route("/d/:token/*rest", get(share::download))
        .fallback(web::handler)
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(state.clone(), auth::guard))
        .with_state(state.clone());

    let addr: SocketAddr = format!("{}:{}", cfg.bind, cfg.port).parse().expect("FILESHELF_BIND/PORT 无效");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("端口绑定失败");
    println!("FileShelf {} 已启动: http://{} (数据目录 {})", env!("FILESHELF_VERSION"), addr, cfg.data_dir.display());
    for r in &state.roots { println!("  根目录 {:<8} {} [{}]", r.name, r.path.display(), if r.writable { "rw" } else { "ro" }); }
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal");
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
        })
        .await.expect("服务异常退出");
}
