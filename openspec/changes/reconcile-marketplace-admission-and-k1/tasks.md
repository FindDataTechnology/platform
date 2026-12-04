# Tasks

## 1. 对齐收录口径（择一，记录裁定）

- [ ] 1.1 选 (a) 恢复策展准入：`marketplace-json.js` 改回 `!unlisted && visibility==="public" && (category || featured)`，与浏览面对齐；验证：未策展公开包不再进 marketplace.json。
- [ ] 1.2 选 (b) 改文档：`facet-wanxing-roadmap.md` 5.2 前置与 K1 改写为「可见性准入」，删「收敛到已策展」旧判据；统一 `marketplace-json.js` 注释（:4/:28-29 与 :33 一致）。
- [ ] 1.3 无论哪条，roadmap/代码/真机三方口径一致。

## 2. 验收

- [ ] 2.1 真机：`/api/marketplace/marketplace.json` 条数与「可见性」或「策展」口径一致（当前 155 含 30 未策展）。
- [ ] 2.2 文档内不再出现「已收敛到策展」与实现矛盾的表述。
