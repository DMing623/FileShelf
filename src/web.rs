//! 内嵌前端静态资源(web/ 目录编译进二进制),带 ETag、CSP 与版本号占位符替换。
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "web/"]
struct Assets;

const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

pub async fn handler(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") { return crate::error::AppError::not_found("接口不存在").into_response(); }
    let mut name = if path.is_empty() { "index.html".to_string() } else { path.to_string() };
    if name == "s" || name.starts_with("s/") { name = "share.html".into(); }
    let file = match Assets::get(&name) {
        Some(f) => f,
        None => {
            if name.contains('.') { return StatusCode::NOT_FOUND.into_response(); }
            match Assets::get("index.html") { Some(f) => { name = "index.html".into(); f }, None => return StatusCode::NOT_FOUND.into_response() }
        }
    };
    let version = env!("FILESHELF_VERSION");
    let ext = name.rsplit_once('.').map(|x| x.1).unwrap_or("");
    let templated = matches!(ext, "html" | "webmanifest") || name == "sw.js";
    let etag_base: String = file.metadata.sha256_hash().iter().map(|b| format!("{b:02x}")).collect();
    let etag = format!("\"{}-{}\"", &etag_base[..16], version);
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return Response::builder().status(304).header(header::ETAG, etag).body(axum::body::Body::empty()).unwrap();
    }
    let body: Vec<u8> = if templated { String::from_utf8_lossy(&file.data).replace("__VERSION__", version).into_bytes() } else { file.data.to_vec() };
    let mime = match ext {
        "webmanifest" => "application/manifest+json".to_string(),
        "js" | "mjs" => "text/javascript; charset=utf-8".to_string(),
        _ => crate::fsutil::mime_of(&name),
    };
    let cache = if name.starts_with("vendor/") { "public, max-age=604800" } else { "no-cache" };
    let mut b = Response::builder().header(header::CONTENT_TYPE, mime).header(header::ETAG, etag).header(header::CACHE_CONTROL, cache);
    if ext == "html" { b = b.header(header::CONTENT_SECURITY_POLICY, CSP); }
    if name == "sw.js" { b = b.header("service-worker-allowed", "/"); }
    b.body(axum::body::Body::from(body)).unwrap()
}
