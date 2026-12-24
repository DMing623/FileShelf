//! 文件流式输出:Range、限速、下载文件名、危险类型沙箱。供文件页与分享直链共用。
use crate::error::{AppError, Res};
use crate::fsutil::{is_active_type, mime_of};
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use futures_util::stream;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use std::path::Path;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const FN_SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');

pub fn content_disposition(name: &str, attachment: bool) -> String {
    let ascii: String = name.chars().map(|c| if c.is_ascii() && !c.is_control() && c != '"' && c != '\\' { c } else { '_' }).collect();
    format!("{}; filename=\"{}\"; filename*=UTF-8''{}", if attachment { "attachment" } else { "inline" }, ascii, utf8_percent_encode(name, FN_SET))
}

/// 解析单段 Range;返回 (start, end_inclusive)。Err 表示不可满足。
pub fn parse_range(h: &HeaderMap, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(v) = h.get(header::RANGE).and_then(|v| v.to_str().ok()) else { return Ok(None) };
    let Some(spec) = v.strip_prefix("bytes=") else { return Ok(None) };
    let spec = spec.split(',').next().unwrap_or("").trim();
    let Some((a, b)) = spec.split_once('-') else { return Ok(None) };
    if len == 0 { return Err(()); }
    let (start, end) = if a.is_empty() {
        let n: u64 = b.parse().map_err(|_| ())?;
        if n == 0 { return Err(()); }
        (len.saturating_sub(n), len - 1)
    } else {
        let s: u64 = a.parse().map_err(|_| ())?;
        let e: u64 = if b.is_empty() { len - 1 } else { b.parse::<u64>().map_err(|_| ())?.min(len - 1) };
        (s, e)
    };
    if start > end || start >= len { return Err(()); }
    Ok(Some((start, end)))
}

/// 是否是从头开始的请求(无 Range 或 bytes=0-):分享下载次数只统计这类请求。
pub fn starts_at_zero(h: &HeaderMap) -> bool {
    match h.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        None => true,
        Some(v) => v.strip_prefix("bytes=").map(|s| s.trim().split('-').next() == Some("0")).unwrap_or(true),
    }
}

pub type OnSent = std::sync::Arc<dyn Fn(u64) + Send + Sync>;
pub struct Opts<'a> { pub name: &'a str, pub attachment: bool, pub speed_kbps: Option<u64>, pub on_sent: Option<OnSent> }

pub async fn serve_file(path: &Path, req_headers: &HeaderMap, o: Opts<'_>, head_only: bool) -> Res<Response> {
    let md = tokio::fs::metadata(path).await?;
    if !md.is_file() { return Err(AppError::bad("不是文件")); }
    let len = md.len();
    let range = parse_range(req_headers, len).map_err(|_| AppError(StatusCode::RANGE_NOT_SATISFIABLE, "Range 不可满足".into()))?;
    let (start, end, status) = match range { Some((s, e)) => (s, e, StatusCode::PARTIAL_CONTENT), None => (0, len.saturating_sub(1), StatusCode::OK) };
    let size = if len == 0 { 0 } else { end - start + 1 };

    let mut mime = mime_of(o.name);
    if is_active_type(o.name) && !o.attachment { mime = "text/plain; charset=utf-8".into(); }
    let mut b = Response::builder().status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, content_disposition(o.name, o.attachment))
        .header(header::CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'")
        .header(header::CACHE_CONTROL, "private, no-cache");
    if status == StatusCode::PARTIAL_CONTENT { b = b.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}")); }
    if let Ok(t) = md.modified() {
        if let Some(v) = httpdate_secs(t) { b = b.header(header::LAST_MODIFIED, v); }
    }
    if head_only || size == 0 { return b.body(Body::empty()).map_err(AppError::internal); }

    let mut f = tokio::fs::File::open(path).await?;
    if start > 0 { f.seek(std::io::SeekFrom::Start(start)).await?; }
    let rate = o.speed_kbps.filter(|v| *v > 0).map(|k| k * 1024);
    let chunk = match rate { Some(r) => (r / 10).clamp(2048, 65536) as usize, None => 65536 };
    struct St { f: tokio::fs::File, left: u64, chunk: usize, rate: Option<u64>, t0: Instant, sent: u64, cb: Option<OnSent> }
    let st = St { f, left: size, chunk, rate, t0: Instant::now(), sent: 0, cb: o.on_sent.clone() };
    let s = stream::unfold(st, |mut st| async move {
        if st.left == 0 { return None; }
        let n = (st.chunk as u64).min(st.left) as usize;
        let mut buf = vec![0u8; n];
        match st.f.read(&mut buf).await {
            Ok(0) => None,
            Ok(k) => {
                buf.truncate(k);
                st.left -= k as u64; st.sent += k as u64;
                if let Some(cb) = &st.cb { cb(k as u64); }
                if let Some(r) = st.rate {
                    let target = Duration::from_secs_f64(st.sent as f64 / r as f64);
                    let el = st.t0.elapsed();
                    if target > el { tokio::time::sleep(target - el).await; }
                }
                Some((Ok::<_, std::io::Error>(bytes::Bytes::from(buf)), st))
            }
            Err(e) => Some((Err(e), st)),
        }
    });
    b.body(Body::from_stream(s)).map_err(AppError::internal)
}

fn httpdate_secs(t: std::time::SystemTime) -> Option<HeaderValue> {
    let secs = t.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    let days = secs.div_euclid(86400); let rem = secs.rem_euclid(86400);
    let (h, m, s) = (rem / 3600, rem % 3600 / 60, rem % 60);
    let wd = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][(days.rem_euclid(7)) as usize];
    // civil from days
    let z = days + 719468; let era = z.div_euclid(146097); let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400; let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153; let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 }; let y = if mo <= 2 { y + 1 } else { y };
    let mn = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][(mo - 1) as usize];
    HeaderValue::from_str(&format!("{wd}, {d:02} {mn} {y} {h:02}:{m:02}:{s:02} GMT")).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn h(v: &str) -> HeaderMap { let mut m = HeaderMap::new(); m.insert(header::RANGE, v.parse().unwrap()); m }
    #[test]
    fn ranges() {
        assert_eq!(parse_range(&h("bytes=0-9"), 100), Ok(Some((0, 9))));
        assert_eq!(parse_range(&h("bytes=90-"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(&h("bytes=-10"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(&h("bytes=0-999"), 100), Ok(Some((0, 99))));
        assert!(parse_range(&h("bytes=100-"), 100).is_err());
        assert_eq!(parse_range(&HeaderMap::new(), 100), Ok(None));
    }
    #[test]
    fn zero_start() {
        assert!(starts_at_zero(&HeaderMap::new()));
        assert!(starts_at_zero(&h("bytes=0-")));
        assert!(starts_at_zero(&h("bytes=0-99")));
        assert!(!starts_at_zero(&h("bytes=100-")));
        assert!(!starts_at_zero(&h("bytes=-5")));
    }
    #[test]
    fn date() { assert_eq!(httpdate_secs(std::time::UNIX_EPOCH).unwrap(), "Thu, 01 Jan 1970 00:00:00 GMT"); }
}
