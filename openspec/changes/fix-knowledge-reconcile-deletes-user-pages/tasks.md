# Tasks

## 1. 对账判据改来源

- [ ] 1.1 `fd-knowledge` 的 `reconcileSourceProjections`：删除条件改为「来源是文档摄入投影」——`frontmatter.generated.by === "process:document-ingest"` 或 `frontmatter.sources[0].resource === "doc:<id>"` 且该 doc id 已不存在；不再仅凭 id 前缀。验证：人工 `sources/foo` 页重启后保留；doc 投影页随 doc 删除而删。
- [ ] 1.2 或/并：`sources/` 设为保留空间，`POST /api/knowledge/pages` 与 `write_page` 拒绝写 `sources/*`（返回结构化错误）。验证：写 sources/* 被拒。
- [ ] 1.3 修 fd-knowledge 并发版，paas 依赖 bump 到新版本。

## 2. 验收

- [ ] 2.1 红绿对照：建 `sources/manual` 页 + 重启 → 修前被删、修后保留；doc 投影仍随 doc 删。
- [ ] 2.2 真机/沙箱：确认线上是否已有人在 sources 建页（若有，先备份/迁移再上线修复）。附证据。
