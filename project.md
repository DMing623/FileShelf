# FileShelf — 工程说明(面向维护者)

> 读完本文件应当能**不遍历代码**就定位到要改的文件、知道有哪些接口。
> **版本号**:唯一来源是根目录 `VERSION`(单行 `x.y.z`)。`build.rs` 把它注入 `FILESHELF_VERSION`;前端、`sw.js`、`manifest` 用 `__VERSION__` 占位符,由 `src/web.rs` 在响应时替换;`Cargo.toml` 的 `version` 固定为占位 `0.0.0`。文档不写死版本号。
> 配套:`README.md`(使用与部署)、`scripts/TESTING.md`(测试脚本)。

## 0. 文档维护约定

| 代码变更 | 必须同步 |
|---|---|
| 新增/删除文件或脚本 | §2 文件树 |
| 新增/改动路由 | §3 接口表、`scripts/test-api.mjs` |
| 新增/改动环境变量 | `src/config.rs`、`.env.example`、`docker-compose.yml`、README「配置」 |
| 改表结构 | §4(`src/db.rs` 里的 `CREATE TABLE IF NOT EXISTS`,新增列需写迁移) |
| 发布 | 只改 `VERSION`,推送 main,GitHub Actions 自动构建镜像 |

提交前运行:`node scripts/check-docs.mjs && cargo test && node scripts/test-api.mjs`。发现文档与代码不符时**以代码为准**并回改文档。

## 1. 架构概览

- **后端**:Rust + axum 0.7 + tokio;元数据用 SQLite(rusqlite bundled);密码 Argon2;前端静态资源用 `rust-embed` 编进二进制(`web/`)。单文件二进制 + distroless 镜像。
- **前端**:无构建步骤的原生 ES Module SPA(哈希路由),第三方库放在 `web/vendor/`(marked、DOMPurify、KaTeX、pdf.js,见 `THIRD_PARTY.md`),Markdown/PDF 相关库按需懒加载。
- **存储模型**:磁盘上每个文件只有一份。标签/分类只是 SQLite 里指向 `(root, path)` 的元数据:一个文件可有多个标签、可属于多个分类(虚拟文件夹)。重命名/移动/删除时 `db::path_moved / path_removed` 同步元数据与分享。
- **根目录(root)**:`files`(上传)、`notes`(笔记,`.md` 明文)、`books`(书架)均在 `FILESHELF_DATA` 下;另可用 `FILESHELF_MOUNTS` 挂载任意目录(默认只读)。系统文件在 `DATA/.system`(数据库、分片临时文件、回收站),**不在任何 root 内,API 无法访问**。
- **安全**:所有磁盘访问必经 `fsutil::resolve`(拒绝 `..`、规范化后必须在 root 内,符号链接指向外部一律拒绝);会话 Cookie 为 HttpOnly+SameSite=Strict;写请求校验 Origin;登录/分享密钥错误限速;危险类型(html/js/xml)按纯文本返回且带 `CSP: sandbox`;EPUB 内容在沙箱 CSP 下提供并由 iframe 展示;Markdown 预览经 DOMPurify 过滤。

## 2. 文件树(改 X 去哪个文件)

```
VERSION                 版本号唯一来源
Cargo.toml / Cargo.lock Rust 依赖(version 占位 0.0.0)
build.rs                读取 VERSION 注入 FILESHELF_VERSION
Dockerfile              两阶段构建 → distroless nonroot,内置 healthcheck
docker-compose.yml      部署示例(只读根文件系统、cap_drop ALL、no-new-privileges)
.env.example            环境变量模板
LICENSE / THIRD_PARTY.md 许可证 / 第三方库许可证
README.md               使用与部署
src/
  main.rs               入口:目录/数据库初始化、路由表、优雅退出、`healthcheck` 子命令
  config.rs             环境变量解析(FILESHELF_*)、挂载配置解析
  state.rs              AppState(根目录、数据库连接、限速表、下载额度表、TXT 缓存)
  error.rs              AppError → JSON {"error": "..."}
  db.rs                 建表、设置读写、items 辅助、path_moved/path_removed
  fsutil.rs             Root、resolve(路径越狱防护)、MIME、唯一文件名、跨设备移动/复制
  auth.rs               登录/退出/会话/改密码、全局中间件 guard(鉴权+Origin+安全头)
  files.rs              文件 API:列表、新建、重命名、移动/复制、删除(回收站)、raw、文本读写、搜索、统计
  serve.rs              文件流输出:Range、限速、Content-Disposition、沙箱 CSP、发送字节回调
  upload.rs             分片上传(init/chunk/finish/续传)、直传、过期清理
  meta.rs               标签、分类(树)、批量打标签、按标签/分类列出文件
  notes.rs              笔记列表与全文搜索(读写复用 files.rs 的 text 接口)
  books.rs              书架、TXT 解码与分章、EPUB 解析(目录/封面/资源)、阅读进度
  share.rs              分享链接:创建/列表/撤销、公开信息/目录列表、直链下载(密钥/过期/次数/限速)
  web.rs                内嵌前端:ETag、CSP、版本占位符替换、SPA 回退
web/
  index.html            主应用壳
  share.html            公开分享页壳
  sw.js                 Service Worker(应用外壳缓存,不缓存 API)
  manifest.webmanifest  PWA 清单
  css/app.css           全部样式(CSS 变量实现白天/黑夜主题)
  js/theme-init.js      同步设置主题,避免闪烁
  js/app.js             启动、登录页、外壳布局、哈希路由、主题切换
  js/util.js            h() DOM 助手、fill()、api()、弹窗/菜单/Toast、格式化、图标
  js/store.js           会话与标签/分类缓存
  js/tagdlg.js          标签与分类对话框
  js/upload.js          上传管理器(分片、并发、重试、断点续传、文件夹)
  js/files.js           文件页(浏览/搜索/预览/移动/分享/标签)
  js/notes.js           笔记页(编辑器、Markdown+KaTeX、双链、自动保存、粘贴图片)
  js/reader.js          阅读页(书架、TXT/EPUB/PDF 阅读器、目录、设置、进度)
  js/settings.js        设置页(主题、存储概览、分享管理、标签分类管理、密码)
  js/share.js           公开分享页逻辑
  vendor/               第三方库(不要手改)
  icons/                PWA 图标(由 scripts/gen-icons.mjs 生成)
scripts/
  TESTING.md            测试脚本说明
  check-docs.mjs        文档一致性检查
  test-api.mjs          API 全链路测试
  test-ui.mjs           WebUI 端到端测试(Playwright)
  test-docker.sh        用镜像容器跑 API 测试
  instabox-test.sh      在 InstaBox 机器上拉镜像并测试
  diagnose.mjs          运行实例诊断
  gen-icons.mjs         生成 PWA 图标
  lib/harness.mjs       测试框架
.github/workflows/
  docker-publish.yml    VERSION 变化 → 构建 amd64+arm64 并推送 ghcr.io 镜像
  test.yml              单元 + API 测试 + 文档检查
```

## 3. REST 接口(除标注外均需登录;错误统一 `{"error": "..."}`)

### 认证 — `src/auth.rs`
| 路由 | 说明 |
|---|---|
| `POST /api/login` | `{password}`,设置会话 Cookie;同 IP 连续失败 5 次后限速 |
| `POST /api/logout` | 退出 |
| `GET /api/session` | 公开;返回是否已登录、版本,登录后附带 roots、分片大小 |
| `POST /api/password` | `{old,new}`;密码由环境变量管理时拒绝 |

### 文件 — `src/files.rs`
| 路由 | 说明 |
|---|---|
| `GET /api/stats` | 各根目录文件数/大小、分享/标签/分类数量 |
| `GET /api/fs/list?root&path` | 列目录(含标签/分类 id) |
| `POST /api/fs/mkdir` | `{root,path}` |
| `POST /api/fs/rename` | `{root,path,new_name}` |
| `POST /api/fs/move` | `{root,paths,dest_root,dest_dir,copy}`;只读源只能复制 |
| `POST /api/fs/delete` | `{root,paths,permanent?}`;数据目录进回收站,挂载目录永久删除 |
| `GET /api/fs/raw?root&path&dl` | 原文件,支持 Range |
| `GET /api/fs/text` / `PUT /api/fs/text` | 读写 UTF-8 文本(≤8MB),PUT 支持 `mtime` 冲突检测与 `create_only`,自动建父目录 |
| `GET /api/fs/search?root&path&q` | 文件名搜索 |

### 上传 — `src/upload.rs`
| 路由 | 说明 |
|---|---|
| `POST /api/upload/init` | `{root,dir,name,size}` → `{id,chunk_size,total,received}`;同名同大小未完成会话自动续传 |
| `PUT /api/upload/:id/:idx` | 上传第 idx 片(原始字节,大小必须精确匹配) |
| `GET /api/upload/:id` | 已收到的分片;`DELETE` 取消 |
| `POST /api/upload/:id/finish` | 合并落盘(同名自动加 ` (1)`) |
| `PUT /api/upload/direct?root&dir&name` | 单请求直传(curl -T) |

### 标签与分类 — `src/meta.rs`
| 路由 | 说明 |
|---|---|
| `GET/POST /api/tags`、`PATCH/DELETE /api/tags/:id` | 标签管理;`scope=notes|books|files` 影响计数 |
| `GET/POST /api/collections`、`PATCH/DELETE /api/collections/:id` | 分类树(禁止成环) |
| `POST /api/items/bulk` | 批量 `add_tags/remove_tags/set_tags/add_collections/…`,校验文件真实存在 |
| `GET /api/item?root&path` | 单个文件的标签/分类 |
| `GET /api/items?tag&collection` | 按标签/分类(含子分类)列出文件 |

### 笔记 — `src/notes.rs`
`GET /api/notes/list`(笔记与文件夹)、`GET /api/notes/search?q`(全文)。创建/保存/重命名走 `/api/fs/*`。

### 阅读 — `src/books.rs`
| 路由 | 说明 |
|---|---|
| `GET /api/books` | 书架(自动收录 `books/` 目录,含进度) |
| `POST /api/books/add` | 把任意 root 中的 txt/epub/pdf 加入书架 |
| `POST /api/books/:id/remove` | 从书架移除(非 books 目录) |
| `GET /api/books/:id/toc` | 目录;EPUB 额外返回 spine |
| `GET /api/books/:id/chapter/:n` | TXT 章节文本(自动识别 UTF-8/UTF-16/GBK) |
| `GET /api/books/:id/cover` | EPUB 封面,没有则 204 |
| `GET /api/books/:id/epub/*path` | EPUB 内资源(沙箱 CSP) |
| `GET/PUT /api/books/:id/progress` | 阅读进度 `{chapter,pos,percent}` |

### 分享 — `src/share.rs`
| 路由 | 说明 |
|---|---|
| `GET/POST /api/shares`、`DELETE /api/shares/:token` | 管理(需登录);创建参数 `expires_in,max_downloads,speed_kbps,key,note` |
| `GET /api/s/:token/info` | **公开**;状态(需要密钥/过期/次数用完)与元数据 |
| `GET /api/s/:token/list?path` | **公开**;目录分享的子目录列表 |
| `GET /d/:token/*rest` | **公开**直链下载,`?key=` 或 `X-Share-Key`;`/d/:token` 用于单文件。从头开始的请求计 1 次;带上限的分享按字节发放续传额度,防 Range 绕过 |
| `/s/:token` | 公开分享页(`share.html`) |

## 4. 数据库(`src/db.rs`,SQLite,位于 `DATA/.system/fileshelf.db`)
`settings`(密码哈希)、`sessions`(会话 token 的 SHA-256)、`items`(root+path 唯一,`book` 标记书架)、`tags`/`item_tags`、`collections`(自引用树)/`collection_items`、`shares`、`progress`、`uploads`/`upload_chunks`。

## 5. 常见改动速查
- 改上传分片大小 → `FILESHELF_CHUNK_MB`(`src/config.rs`),前端自动读取。
- 改 TXT 分章规则 → `src/books.rs::chapter_re / split_chapters`(有单测)。
- 改阅读器外观/翻页 → `web/js/reader.js`(`THEMES`、`tapZone`、`page`)。
- 改 Markdown 渲染(公式/双链)→ `web/js/notes.js::libs / renderMarkdown`。
- 新增 API → 在对应模块写 handler,`src/main.rs` 注册路由,更新 §3 与 `scripts/test-api.mjs`。
- 安全相关(路径、CSP、限速)→ `src/fsutil.rs`、`src/auth.rs`、`src/serve.rs`、`src/web.rs`。
