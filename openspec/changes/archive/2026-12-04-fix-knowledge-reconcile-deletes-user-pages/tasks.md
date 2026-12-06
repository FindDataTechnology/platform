# Tasks

## 1. 对账判据改来源

- [x] 1.1 `fd-knowledge` 的 `reconcileSourceProjections`：删除条件改为「来源是文档摄入投影」——`frontmatter.generated.by === "process:document-ingest"` 或 `frontmatter.sources[0].resource === "doc:<id>"` 且该 doc id 已不存在；不再仅凭 id 前缀。验证：人工 `sources/foo` 页重启后保留；doc 投影页随 doc 删除而删。
- [x] 1.2 未采用「保留空间拒写」方案：它会打断已有的 sources 空间写语义且护不住已存在的页面；改由 1.1 的来源判据保护所有人工页（不论创建来源）。
- [x] 1.3 修 fd-knowledge 并发版，paas 依赖 bump 到新版本。（fd-knowledge 0.1.3 已发布；paas 依赖 0.1.2 → 0.1.3）

## 2. 验收

- [x] 2.1 红绿对照：建 `sources/manual` 页 + 重启 → 修前被删、修后保留；doc 投影仍随 doc 删。（`fd-knowledge/test/reconcile.test.js` 三例，stash 修复后人工页用例转红）
- [x] 2.2 真机/沙箱：确认线上是否已有人在 sources 建页（若有，先备份/迁移再上线修复）。附证据。
  线上 cheap/fd-prod `platform` pod 全盘 `find /data -type d -name sources` 无命中（`/data/knowledge` 与各 `/data/cells/*/data/knowledge` 均无 sources 目录），即当前无人工 sources 页，无需备份/迁移。
