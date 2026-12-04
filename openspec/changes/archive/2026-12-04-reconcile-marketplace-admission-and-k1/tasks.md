# Tasks

## 1. 对齐收录口径（择一，记录裁定）

- [ ] 1.1 ~~选 (a) 恢复策展准入~~ — **未采纳**：2026-11-20 已证伪（丢 16 个公开可装包，13 facade），恢复即重犯。
- [x] 1.2 选 (b) 改文档：`facet-wanxing-roadmap.md` 5.2 前置/闸与 K1 改写为「可见性准入」，删「收敛到已策展」旧判据；统一 `marketplace-json.js` 注释（文件头/规则注释与函数体一致）。
- [x] 1.3 三者（代码行为/注释/roadmap）口径一致；并就地纠正主 spec `pack-marketplace` 的 Claude marketplace 需求与 scenario。

## 2. 验收

- [x] 2.1 真机口径：`/api/marketplace/marketplace.json` 155 条含 30 条未策展——正是可见性准入的形态（旧策展判据会漏这 30 条）；行为测试以未策展公开包必须入列为锚。
- [x] 2.2 文档内不再出现「已收敛到策展」与实现矛盾的表述；新增「口径防漂移」测试锁死代码注释/roadmap/spec 三处文本与实现一致。
