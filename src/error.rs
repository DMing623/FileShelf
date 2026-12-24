//! 统一错误类型:所有 handler 返回 `Result<_, AppError>`,自动转成 `{"error": "..."}` JSON。
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

#[derive(Debug)]
pub struct AppError(pub StatusCode, pub String);
pub type Res<T> = Result<T, AppError>;

impl AppError {
    pub fn bad(m: impl Into<String>) -> Self { AppError(StatusCode::BAD_REQUEST, m.into()) }
    pub fn forbidden(m: impl Into<String>) -> Self { AppError(StatusCode::FORBIDDEN, m.into()) }
    pub fn not_found(m: impl Into<String>) -> Self { AppError(StatusCode::NOT_FOUND, m.into()) }
    pub fn conflict(m: impl Into<String>) -> Self { AppError(StatusCode::CONFLICT, m.into()) }
    pub fn unauthorized() -> Self { AppError(StatusCode::UNAUTHORIZED, "未登录或会话已过期".into()) }
    pub fn internal(m: impl std::fmt::Display) -> Self {
        eprintln!("[error] {m}");
        AppError(StatusCode::INTERNAL_SERVER_ERROR, "服务器内部错误".into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let body = serde_json::json!({ "error": self.1 }).to_string();
        let mut r = Response::new(axum::body::Body::from(body));
        *r.status_mut() = self.0;
        r.headers_mut().insert("content-type", "application/json".parse().unwrap());
        r
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        use std::io::ErrorKind::*;
        match e.kind() {
            NotFound => AppError::not_found("文件或目录不存在"),
            PermissionDenied => AppError::forbidden("没有权限(只读挂载或系统权限不足)"),
            AlreadyExists => AppError::conflict("同名文件或目录已存在"),
            _ => AppError::internal(e),
        }
    }
}
impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self { AppError::internal(e) }
}
impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self { AppError::bad(e.to_string()) }
}
impl From<tokio::task::JoinError> for AppError {
    fn from(e: tokio::task::JoinError) -> Self { AppError::internal(e) }
}
