# 第三方组件

前端库随仓库放在 `web/vendor/`(便于离线/内网部署),均保留其原始版权头:

| 组件 | 版本 | 许可证 |
|---|---|---|
| marked | 12.x | MIT |
| DOMPurify | 3.x | MPL-2.0 OR Apache-2.0 |
| KaTeX(含 woff2 字体) | 0.16.x | MIT |
| pdf.js (pdfjs-dist) | 3.11.x | Apache-2.0 |

Rust 依赖见 `Cargo.lock`(axum、tokio、rusqlite、argon2、zip、regex、encoding_rs、rust-embed 等,均为 MIT/Apache-2.0 兼容许可证)。
