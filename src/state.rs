//! 全局共享状态。
use crate::config::Config;
use crate::error::{AppError, Res};
use crate::fsutil::Root;
use rusqlite::Connection;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

pub struct AppState {
    pub cfg: Config,
    pub roots: Vec<Root>,
    pub db: Mutex<Connection>,
    /// 带下载次数上限的分享:key="token:ip" → (剩余可断点续传字节数, 记录时间)
    pub grants: Mutex<HashMap<String, (i64, Instant)>>,
    pub login_fail: Mutex<HashMap<String, (u32, Instant)>>,
    pub txt_cache: Mutex<Vec<(i64, i64, Arc<crate::books::TxtBook>)>>,
    pub tmp_dir: std::path::PathBuf,
    pub trash_dir: std::path::PathBuf,
}

impl AppState {
    pub fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn root(&self, name: &str) -> Res<&Root> {
        self.roots.iter().find(|r| r.name == name).ok_or_else(|| AppError::not_found("未知的根目录"))
    }
    pub fn writable_root(&self, name: &str) -> Res<&Root> {
        let r = self.root(name)?;
        if !r.writable { return Err(AppError::forbidden("该目录为只读挂载")); }
        Ok(r)
    }
}
pub type S = Arc<AppState>;
