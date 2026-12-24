# 测试与诊断脚本

所有脚本零依赖(Node ≥ 18),UI 测试额外需要 `playwright-core` 与系统 Chromium。**新增/删除脚本后请同步 `project.md`,并运行 `node scripts/check-docs.mjs`。**

| 脚本 | 作用 | 用法 |
|---|---|---|
| `check-docs.mjs` | 检查 `project.md` 覆盖了所有源文件与路由、环境变量与 `.env.example` 一致、版本号没被写死 | `node scripts/check-docs.mjs` |
| `test-api.mjs` | 后端 API 全链路:登录/限速、CSRF、路径穿越、符号链接越狱、分片/断点上传、Range、标签分类、笔记、TXT(GBK)/EPUB、分享(密钥/次数/过期/限速/Range 绕过)、只读挂载 | `node scripts/test-api.mjs`(自动起临时实例);或 `BASE_URL=… FILESHELF_PASSWORD=… node scripts/test-api.mjs` 测已运行实例(跳过需磁盘访问的用例) |
| `test-ui.mjs` | 浏览器端到端:登录、文件操作、上传、标签分类、分享页、笔记(KaTeX/XSS)、阅读器(TXT/EPUB)、主题、PWA、手机视口,并检查控制台错误;截图保存到 `$SHOTS` | `npm i playwright-core` 后 `NODE_PATH=…/node_modules node scripts/test-ui.mjs` |
| `test-docker.sh` | 用已构建/已发布的镜像起容器(只读根文件系统、非 root、cap_drop)并跑 `test-api.mjs` | `scripts/test-docker.sh [镜像]` |
| `instabox-test.sh` | 在 InstaBox 机器上拉取镜像并跑 `test-docker.sh`,可选更新运行中的容器 | 见脚本头注释 |
| `diagnose.mjs` | 诊断运行中的实例:版本、根目录、权限、数据库、磁盘空间、分享概况 | `BASE_URL=… FILESHELF_PASSWORD=… node scripts/diagnose.mjs` |
| `gen-icons.mjs` | 重新生成 PWA 图标 | `node scripts/gen-icons.mjs` |
| `lib/harness.mjs` | 测试框架与 HTTP 客户端 | 被上述脚本引用 |

排错顺序建议:`diagnose.mjs` 看环境 → `test-api.mjs` 定位后端接口 → `test-ui.mjs` 看前端交互 → 对照 `project.md` 找到对应源文件。
