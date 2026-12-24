// 读取根目录 VERSION 文件并注入 FILESHELF_VERSION(版本号唯一来源)。
fn main() {
    let v = std::fs::read_to_string("VERSION").unwrap_or_else(|_| "0.0.0".into());
    println!("cargo:rustc-env=FILESHELF_VERSION={}", v.trim());
    println!("cargo:rerun-if-changed=VERSION");
}
