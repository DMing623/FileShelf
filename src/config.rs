//! 环境变量配置(唯一来源;`.env.example` / docker-compose.yml / README 需与此保持一致)。
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct MountSpec { pub name: String, pub path: PathBuf, pub writable: bool }

#[derive(Clone, Debug)]
pub struct Config {
    pub data_dir: PathBuf,
    pub bind: String,
    pub port: u16,
    pub password: Option<String>,
    pub mounts: Vec<MountSpec>,
    pub trust_proxy: bool,
    pub cookie_secure: bool,
    pub max_upload: u64,
    pub chunk_mb: u64,
    pub session_days: i64,
}

fn env(k: &str) -> Option<String> { std::env::var(k).ok().filter(|v| !v.trim().is_empty()) }
fn flag(k: &str) -> bool { matches!(env(k).as_deref(), Some("1" | "true" | "yes" | "on")) }

impl Config {
    pub fn from_env() -> Config {
        let mut mounts = vec![];
        if let Some(s) = env("FILESHELF_MOUNTS") {
            for part in s.split(|c| c == ';' || c == '\n') {
                let part = part.trim();
                if part.is_empty() { continue; }
                match parse_mount(part) {
                    Some(m) => mounts.push(m),
                    None => eprintln!("[config] 忽略无效挂载配置: {part} (格式 名称=/路径[:ro|:rw])"),
                }
            }
        }
        Config {
            data_dir: PathBuf::from(env("FILESHELF_DATA").unwrap_or_else(|| "/data".into())),
            bind: env("FILESHELF_BIND").unwrap_or_else(|| "0.0.0.0".into()),
            port: env("FILESHELF_PORT").and_then(|v| v.parse().ok()).unwrap_or(8080),
            password: env("FILESHELF_PASSWORD"),
            mounts,
            trust_proxy: flag("FILESHELF_TRUST_PROXY"),
            cookie_secure: flag("FILESHELF_COOKIE_SECURE"),
            max_upload: env("FILESHELF_MAX_UPLOAD_MB").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) * 1024 * 1024,
            chunk_mb: env("FILESHELF_CHUNK_MB").and_then(|v| v.parse().ok()).filter(|v| *v >= 1 && *v <= 64).unwrap_or(8),
            session_days: env("FILESHELF_SESSION_DAYS").and_then(|v| v.parse().ok()).unwrap_or(30),
        }
    }
}

pub fn parse_mount(s: &str) -> Option<MountSpec> {
    let (name, rest) = s.split_once('=')?;
    let name = name.trim();
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') { return None; }
    if ["files", "notes", "books"].contains(&name) { return None; }
    let rest = rest.trim();
    let (path, writable) = if let Some(p) = rest.strip_suffix(":rw") { (p, true) }
        else if let Some(p) = rest.strip_suffix(":ro") { (p, false) } else { (rest, false) };
    if !path.starts_with('/') { return None; }
    Some(MountSpec { name: name.into(), path: PathBuf::from(path), writable })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mount_parse() {
        let m = parse_mount("photos=/mnt/p:rw").unwrap();
        assert_eq!(m.name, "photos"); assert!(m.writable);
        assert!(!parse_mount("docs=/srv/d").unwrap().writable);
        assert!(parse_mount("files=/x").is_none());
        assert!(parse_mount("a/b=/x").is_none());
        assert!(parse_mount("a=relative").is_none());
    }
}
