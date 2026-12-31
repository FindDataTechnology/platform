---
stories: [S-cp-publish-receipts]
---

# content-publish-receipts — 发布回执六项必填 + 「已发布」必须有平台侧可见证据

## Stories

- `S-cp-publish-receipts` — 每次发布都留下可复核回执（平台、账号、标题、提交时间、封面、作品标识），缺任一项即为不完整回执；回执记为已发布必须给出平台侧可见证据，只见到发布成功页的记为待复核（`product-blueprints/content-production.yaml`）

## 为什么

真实 `publish-manifest.json` 的 11 条发布结果（8 个 `tasks[].publishResult` + 3 个 `domainPublications`）没有一条六项齐全：10 条缺「作品标识」（未捕获 URL / BV / 作品号），2 条 B 站缺「账号」；同时 `domainPublications` 自己写着「发布成功页已确认；笔记管理显示审核中」——成功页不等于审核通过（`resolution` 里已写明「发布成功页≠审核通过」）。没有回执结构，复盘时数字与发布动作对不上。

## 做什么

1. **六项必填**：`RECEIPT_REQUIRED_FIELDS` = platform / account / title / submitted_at / cover / work_id；`validateReceipt` 返回 `{complete, missing, missing_labels}`；`createPublishReceipt` 缺任一项抛 `RECEIPT_INCOMPLETE`（点名缺的字段），齐备才生成 `publish-receipt/1`（`status=submitted`）。
2. **已发布声明要证据**：`claimPublished(receipt,{evidence})` —— `platform_visible` 且带 `url` 或 `detail` 才置 `status=published`；`success_page_only` 或无证据一律置 `status=pending_verification`，`verification.reason` 写明「只见到发布成功页，未见平台侧可见证据：记为待复核」。
3. **清单抽取**：`collectManifestReceipts(manifest)` 把 `tasks[].publishResult` 与 `domainPublications[]` 映射成回执候选，`classifyEvidence` 区分 URL / 平台侧列表·已过审 → `platform_visible`，只有「发布成功页」 → `success_page_only`。
4. **审计与 CLI**：`auditReceipts(receipts)` 汇总 `incomplete[]`（缺项）与 `unverified[]`（声称已发布但待复核）；`scripts/check-publish-receipts.mjs --manifest <publish-manifest.json> | <receipts.json> [--json]`，干净 exit 0、有发现 exit 1、用法/读盘错 exit 2。
5. **真实跑**：对 `tide-video-preproduction/output/promo-materials/publish-manifest.json` 审计 exit 1 —— `total=11 published=2 pending=0 incomplete=11 unverified=0`，逐条点名缺「作品标识」（10 条）或「账号」（B 站 2 条）。
