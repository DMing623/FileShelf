# FileShelf

[![构建](https://github.com/DMing623/FileShelf/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/DMing623/FileShelf/actions/workflows/docker-publish.yml)
[![测试](https://github.com/DMing623/FileShelf/actions/workflows/test.yml/badge.svg)](https://github.com/DMing623/FileShelf/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**自托管的个人文件柜 + Markdown 笔记 + 本地书架。** Rust 后端(单文件二进制,常驻内存约十几 MB)+ 丝滑的 WebUI,Docker 一键部署,可安装为 PWA。MIT 协议。

> English: FileShelf is a self-hosted personal file browser with chunked uploads, expiring/limited share links, an Obsidian-like Markdown notes page (KaTeX), and a Legado-like reader for TXT/EPUB/PDF. Rust + axum + SQLite, single user, Docker, PWA, light/dark/system themes.

## ✨ 功能

| 模块 | 说明 |
|---|---|
| **文件** | 像网盘一样浏览、搜索、预览(图片/视频/音频/文本)、重命名、移动/复制、删除(进回收站 30 天)。可挂载服务器上的其它目录(默认只读)。 |
| **上传** | 拖拽 / 手机本地文件浏览器 / 整个文件夹;**分片上传**(默认 8MB,适配 Cloudflare 免费版 100MB 限制)、并发、自动重试、**断点续传**;支持任何类型(视频、音频、文本、压缩包…)。命令行也可 `curl -T` 直传。 |
| **分享与直链** | 为文件或文件夹生成链接 `/s/<token>`(分享页)与 `/d/<token>/<name>`(直链,可给 curl / 下载器);可设**访问密钥、过期时间、最大下载次数、下载限速**,随时撤销。 |
| **笔记** | 类 Obsidian:文件夹树、`[[双链]]`、**Markdown + LaTeX(KaTeX)**、分屏实时预览、自动保存、粘贴/拖入图片、每日日记、全文搜索。笔记就是 `data/notes/` 下的**明文 `.md` 文件**,可用任何编辑器/同步工具处理。 |
| **阅读** | 类 Legado(无书源):阅读本地 **TXT(自动识别 UTF-8/GBK 并分章)/ EPUB / PDF**;点击左右翻页、中间呼出菜单、目录、字号/行距/字体/页宽、纸张/护眼/夜间主题、**阅读进度自动保存**。 |
| **标签与分类** | 文件、笔记、书籍共用:**一个文件可以有多个标签、出现在多个分类(虚拟文件夹)下,但磁盘上只有一份**。重命名/移动后标签自动跟随。 |
| **主题 / PWA** | 白天 / 跟随系统 / 黑夜;可安装到手机主屏幕,应用外壳离线可开。 |

## 🚀 部署(Docker Compose,推荐)

```bash
git clone https://github.com/DMing623/FileShelf.git && cd FileShelf
cp .env.example .env            # 修改 FILESHELF_PASSWORD
mkdir -p data && chown -R 1000:1000 data
docker compose pull && docker compose up -d
```

浏览器打开 `http://服务器IP:8080`(compose 默认只监听 `127.0.0.1`,由反向代理对外;直接暴露请把 `.env` 的 `FILESHELF_BIND_ADDR` 设为 `0.0.0.0`)。更新:`docker compose pull && docker compose up -d`。镜像 `ghcr.io/dming623/fileshelf`(标签 `latest` / `x.y.z` / `x.y`,amd64 + arm64)。

只想快速试用:

```bash
docker run -d --name fileshelf -p 8080:8080 -v $PWD/data:/data -e FILESHELF_PASSWORD=改成强密码 --user 1000:1000 ghcr.io/dming623/fileshelf:latest
```

### 数据目录

```
data/
├── files/    上传的文件(「文件」页的「我的文件」)
├── notes/    笔记(明文 .md,日记在 notes/日记/,图片在 notes/_assets/)
├── books/    书架(放进来的 txt/epub/pdf 自动上架)
└── .system/  数据库、分片临时文件、回收站(不对外暴露)
```

### 挂载其它目录来浏览和操作

```yaml
# docker-compose.yml
volumes:
  - /srv/photos:/mnt/photos:ro
  - /srv/docs:/mnt/docs
# .env
FILESHELF_MOUNTS=photos=/mnt/photos:ro;docs=/mnt/docs:rw
```

挂载目录默认只读(`:ro`);写入需同时在 `FILESHELF_MOUNTS` 中标 `:rw` 并让容器用户有权限。

### 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `FILESHELF_PASSWORD` | 随机 | 访问密码。未设置时随机生成并打印到日志一次(之后可在「设置」里改) |
| `FILESHELF_DATA` | `/data` | 数据目录 |
| `FILESHELF_PORT` / `FILESHELF_BIND` | `8080` / `0.0.0.0` | 监听端口与地址 |
| `FILESHELF_MOUNTS` | 空 | 额外挂载,`名称=/路径[:ro\|:rw]`,分号分隔 |
| `FILESHELF_TRUST_PROXY` | `0` | 放在反向代理后设为 `1`(读取 `X-Forwarded-*` 作为真实 IP / 协议) |
| `FILESHELF_COOKIE_SECURE` | `0` | HTTPS 访问时设为 `1` |
| `FILESHELF_MAX_UPLOAD_MB` | `0` | 单文件上限,0 不限 |
| `FILESHELF_CHUNK_MB` | `8` | 分片大小 1–64 |
| `FILESHELF_SESSION_DAYS` | `30` | 登录有效期 |

### 反向代理 / Cloudflare

- 设 `FILESHELF_TRUST_PROXY=1`、`FILESHELF_COOKIE_SECURE=1`。
- 上传走分片,每片 ≤ `FILESHELF_CHUNK_MB`,不会触发 Cloudflare 免费版的 100MB 请求限制。
- Nginx 示例:`proxy_pass http://127.0.0.1:8080; proxy_request_buffering off; client_max_body_size 64m;`(分片上限 64MB;下载不需要特别设置)。

## 🔒 安全设计(个人使用,单用户)

- 密码 Argon2 哈希;会话 Cookie `HttpOnly; SameSite=Strict`;写请求校验 `Origin`;登录与分享密钥错误会限速。
- **路径越狱防护**:所有路径规范化后必须落在所属根目录内;`..`、指向根目录外的符号链接一律拒绝(列表中也隐藏);系统目录 `.system` 不在任何根内;拒绝把包含/位于系统目录的路径挂载。
- 容器:非 root、只读根文件系统、`cap_drop: ALL`、`no-new-privileges`,distroless 镜像无 shell。
- 用户内容隔离:HTML/JS/XML 一律按纯文本返回并附 `CSP: sandbox`;EPUB 在沙箱 CSP 的 iframe 中显示(脚本不可执行);Markdown 预览经 DOMPurify;页面 CSP 禁止内联脚本与外部资源。
- 分享:随机 80 位 token;密钥加盐哈希;次数上限用服务端计数,并按字节限制续传额度,不能靠 Range 绕过。
- 已知边界:检查与使用之间存在极小的竞态窗口(TOCTOU),若挂载目录里有**不受信任的其他进程**同时在替换符号链接,请使用 `:ro` 挂载。

## 🛠 开发与测试

```bash
cargo run                              # FILESHELF_DATA=./data FILESHELF_PASSWORD=dev 即可本地运行
cargo test && node scripts/test-api.mjs && node scripts/check-docs.mjs
```

- 代码地图与接口清单见 [`project.md`](./project.md);测试与诊断脚本见 [`scripts/TESTING.md`](./scripts/TESTING.md)。
- 版本号只在根目录 `VERSION` 一个文件;推送到 `main` 且 `VERSION` 变化时 GitHub Actions 自动构建并发布多架构镜像。
- 也可用 [InstaBox](https://instabox.sh) 云机器编译与验证:`scripts/instabox-test.sh`。

## 📄 许可证

[MIT](./LICENSE)。第三方前端库见 [`THIRD_PARTY.md`](./THIRD_PARTY.md)。
