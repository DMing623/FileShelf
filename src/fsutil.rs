//! 根目录与路径安全:所有对磁盘的访问都必须经过 `resolve`,防止 `..` 与符号链接越狱。
use crate::error::{AppError, Res};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Root {
    pub name: String,
    pub label: String,
    pub path: PathBuf, // 已 canonicalize
    pub writable: bool,
    pub kind: &'static str, // data | mount
}

/// 清洗相对路径:拒绝 `..`、空字节;忽略空段与 `.`。
pub fn clean_rel(rel: &str) -> Res<Vec<String>> {
    let mut out = vec![];
    for c in rel.split('/') {
        if c.is_empty() || c == "." { continue; }
        if c == ".." || c.contains('\0') { return Err(AppError::forbidden("非法路径")); }
        if c.len() > 255 { return Err(AppError::bad("文件名过长")); }
        out.push(c.to_string());
    }
    Ok(out)
}

/// 规范化为不含首尾 `/` 的相对路径字符串(用于数据库键)。
pub fn norm(rel: &str) -> Res<String> { Ok(clean_rel(rel)?.join("/")) }

pub fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") }
}
pub fn parent_rel(p: &str) -> &str { p.rsplit_once('/').map(|x| x.0).unwrap_or("") }
pub fn base_name(p: &str) -> &str { p.rsplit_once('/').map(|x| x.1).unwrap_or(p) }

pub fn validate_name(name: &str) -> Res<()> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains('/') || n.contains('\0') || name.len() > 255 {
        return Err(AppError::bad("文件名不合法"));
    }
    Ok(())
}

/// 解析并校验路径必须位于根目录内。
/// follow=true:跟随最终符号链接(读取内容用),目标必须仍在根内;
/// follow=false:不跟随最终组件(重命名/删除链接本身用),仅校验父目录。
pub fn resolve(root: &Root, rel: &str, follow: bool) -> Res<PathBuf> {
    let comps = clean_rel(rel)?;
    let mut full = root.path.clone();
    for c in &comps { full.push(c); }
    if comps.is_empty() { return Ok(full); }
    let inside = |p: &Path| p.starts_with(&root.path);
    if follow {
        match full.canonicalize() {
            Ok(c) => if inside(&c) { Ok(c) } else { Err(AppError::forbidden("路径越界(符号链接指向根目录之外)")) },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let parent = full.parent().ok_or_else(|| AppError::bad("非法路径"))?;
                let cp = parent.canonicalize().map_err(AppError::from)?;
                if inside(&cp) { Ok(cp.join(comps.last().unwrap())) } else { Err(AppError::forbidden("路径越界")) }
            }
            Err(e) => Err(e.into()),
        }
    } else {
        let parent = full.parent().ok_or_else(|| AppError::bad("非法路径"))?;
        let cp = parent.canonicalize().map_err(AppError::from)?;
        if inside(&cp) { Ok(cp.join(comps.last().unwrap())) } else { Err(AppError::forbidden("路径越界")) }
    }
}

/// MIME 类型;文本类补 charset。
pub fn mime_of(name: &str) -> String {
    let m = mime_guess::from_path(name).first_or_octet_stream();
    let s = m.essence_str().to_string();
    if s.starts_with("text/") || s == "application/json" || s == "application/javascript" { format!("{s}; charset=utf-8") } else { s }
}

/// 可能执行脚本的类型:按纯文本返回(源码预览),避免同源 XSS。
pub fn is_active_type(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    [".html", ".htm", ".xhtml", ".xml", ".js", ".mjs", ".svgz"].iter().any(|e| n.ends_with(e))
}

pub fn unique_name(dir: &Path, name: &str) -> String {
    if !dir.join(name).exists() && std::fs::symlink_metadata(dir.join(name)).is_err() { return name.to_string(); }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    for i in 1..10000 {
        let cand = format!("{stem} ({i}){ext}");
        if std::fs::symlink_metadata(dir.join(&cand)).is_err() { return cand; }
    }
    format!("{stem}-{}{ext}", rand_hex(4))
}

pub fn rand_hex(n: usize) -> String {
    use rand::RngCore;
    let mut b = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn mtime_of(md: &std::fs::Metadata) -> i64 {
    md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 跨设备安全的移动:先 rename,失败(EXDEV 等)则复制后删除。
pub async fn move_path(from: &Path, to: &Path) -> std::io::Result<()> {
    match tokio::fs::rename(from, to).await {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_recursive(from, to).await?;
            let md = tokio::fs::symlink_metadata(from).await?;
            if md.is_dir() { tokio::fs::remove_dir_all(from).await } else { tokio::fs::remove_file(from).await }
        }
    }
}

pub fn copy_recursive<'a>(from: &'a Path, to: &'a Path) -> std::pin::Pin<Box<dyn std::future::Future<Output = std::io::Result<()>> + Send + 'a>> {
    Box::pin(async move {
        let md = tokio::fs::symlink_metadata(from).await?;
        if md.file_type().is_symlink() { return Ok(()); } // 不复制符号链接(避免越狱)
        if md.is_dir() {
            tokio::fs::create_dir(to).await?;
            let mut rd = tokio::fs::read_dir(from).await?;
            while let Some(e) = rd.next_entry().await? {
                copy_recursive(&e.path(), &to.join(e.file_name())).await?;
            }
        } else {
            tokio::fs::copy(from, to).await?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn mk() -> (Root, PathBuf) {
        let d = std::env::temp_dir().join(format!("fs-test-{}", rand_hex(6)));
        std::fs::create_dir_all(d.join("root/sub")).unwrap();
        std::fs::create_dir_all(d.join("outside")).unwrap();
        std::fs::write(d.join("outside/secret.txt"), "x").unwrap();
        std::fs::write(d.join("root/sub/a.txt"), "a").unwrap();
        std::os::unix::fs::symlink(d.join("outside"), d.join("root/evil")).unwrap();
        std::os::unix::fs::symlink(d.join("root/sub"), d.join("root/good")).unwrap();
        let root = Root { name: "t".into(), label: "t".into(), path: d.join("root").canonicalize().unwrap(), writable: true, kind: "data" };
        (root, d)
    }
    #[test]
    fn blocks_dotdot() {
        let (r, _) = mk();
        assert!(resolve(&r, "../outside/secret.txt", true).is_err());
        assert!(resolve(&r, "sub/../../outside", true).is_err());
        assert!(resolve(&r, "sub/a.txt", true).is_ok());
    }
    #[test]
    fn blocks_symlink_escape() {
        let (r, _) = mk();
        assert!(resolve(&r, "evil", true).is_err());
        assert!(resolve(&r, "evil/secret.txt", true).is_err());
        assert!(resolve(&r, "evil/new.txt", true).is_err());
        assert!(resolve(&r, "evil/new.txt", false).is_err());
        assert!(resolve(&r, "good/a.txt", true).is_ok());
        // 不跟随:允许删除/重命名链接本身
        assert!(resolve(&r, "evil", false).is_ok());
    }
    #[test]
    fn names() {
        assert!(validate_name("a.txt").is_ok());
        assert!(validate_name("../a").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("..").is_err());
    }
}
