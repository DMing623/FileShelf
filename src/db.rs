//! SQLite 元数据:条目(items)、标签、分类、分享、阅读进度、上传会话、设置、会话。
//! 文件本体永远只有一份在磁盘上;标签/分类只是指向它的元数据。
use crate::error::Res;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open(path)?;
    c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS items(
            id INTEGER PRIMARY KEY, root TEXT NOT NULL, path TEXT NOT NULL, book INTEGER NOT NULL DEFAULT 0,
            UNIQUE(root, path));
        CREATE TABLE IF NOT EXISTS tags(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS item_tags(
            item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY(item_id, tag_id));
        CREATE TABLE IF NOT EXISTS collections(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL,
            parent_id INTEGER REFERENCES collections(id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS collection_items(
            collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
            PRIMARY KEY(collection_id, item_id));
        CREATE TABLE IF NOT EXISTS shares(
            token TEXT PRIMARY KEY, root TEXT NOT NULL, path TEXT NOT NULL, is_dir INTEGER NOT NULL,
            key_hash TEXT, key_salt TEXT, created INTEGER NOT NULL, expires INTEGER,
            max_downloads INTEGER, downloads INTEGER NOT NULL DEFAULT 0, speed_kbps INTEGER, note TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS progress(
            item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
            chapter INTEGER NOT NULL DEFAULT 0, pos REAL NOT NULL DEFAULT 0, percent REAL NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS uploads(
            id TEXT PRIMARY KEY, root TEXT NOT NULL, dir TEXT NOT NULL, name TEXT NOT NULL,
            size INTEGER NOT NULL, chunk INTEGER NOT NULL, total INTEGER NOT NULL, created INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS upload_chunks(
            upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
            PRIMARY KEY(upload_id, idx));
        CREATE INDEX IF NOT EXISTS idx_items_root ON items(root, path);",
    )?;
    Ok(c)
}

pub fn get_setting(c: &Connection, k: &str) -> Option<String> {
    c.query_row("SELECT value FROM settings WHERE key=?1", [k], |r| r.get(0)).optional().ok().flatten()
}
pub fn set_setting(c: &Connection, k: &str, v: &str) -> rusqlite::Result<()> {
    c.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![k, v])?;
    Ok(())
}

pub fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

pub fn find_item(c: &Connection, root: &str, path: &str) -> Option<i64> {
    c.query_row("SELECT id FROM items WHERE root=?1 AND path=?2", params![root, path], |r| r.get(0)).optional().ok().flatten()
}
pub fn ensure_item(c: &Connection, root: &str, path: &str) -> Res<i64> {
    c.execute("INSERT OR IGNORE INTO items(root,path) VALUES(?1,?2)", params![root, path])?;
    Ok(find_item(c, root, path).unwrap_or(0))
}

/// 路径被移动/重命名后同步 items 与 shares(含子路径)。
pub fn path_moved(c: &Connection, root: &str, old: &str, new_root: &str, new: &str) -> Res<()> {
    path_removed_inner(c, new_root, new, false)?; // 清掉目标位置的陈旧记录
    let like = format!("{}/%", like_escape(old));
    let start = old.chars().count() as i64 + 1;
    for t in ["items", "shares"] {
        c.execute(
            &format!("UPDATE {t} SET root=?1, path=?2 || substr(path, ?3) WHERE root=?4 AND (path=?5 OR path LIKE ?6 ESCAPE '\\')"),
            params![new_root, new, start, root, old, like],
        )?;
    }
    Ok(())
}
pub fn path_removed(c: &Connection, root: &str, path: &str) -> Res<()> { path_removed_inner(c, root, path, true) }
fn path_removed_inner(c: &Connection, root: &str, path: &str, shares: bool) -> Res<()> {
    let like = format!("{}/%", like_escape(path));
    c.execute("DELETE FROM items WHERE root=?1 AND (path=?2 OR path LIKE ?3 ESCAPE '\\')", params![root, path, like])?;
    if shares {
        c.execute("DELETE FROM shares WHERE root=?1 AND (path=?2 OR path LIKE ?3 ESCAPE '\\')", params![root, path, like])?;
    }
    Ok(())
}
