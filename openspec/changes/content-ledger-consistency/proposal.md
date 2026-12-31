---
stories: [S-cp-single-ledger]
---

# content-ledger-consistency — 发布台账一致性检查：同一作品两处登记点名，状态对不上判红并附最后回执原文

## Stories

- `S-cp-single-ledger` — 平台状态只有一份真源，每次回执只写一处；同一作品被登记两次要点名作品与两处取值并退出码非零；台账记为已发布而后台回执仍审核中时判红并给出最后一条回执的时间与原文（`product-blueprints/content-production.yaml`）

## 为什么

真实分发里，同一作品的平台状态被同时写在 `publish-manifest.json`（`domainPublications`）与 `output/content-wave-*/wave-*-status.json`（`published[]`）两处：wave-c 小红书 3 篇图文在清单里仍是 `submitted_pending_review`（「发布成功页已确认；笔记管理显示审核中」），在波次状态里却是 `published` + 「已过审（发布后复核浏览 1/8/12）」。人工对账对不出来，也说不清哪一份是当前真值。

## 做什么

1. **抽取**：`collectManifestRecords` 读发布清单的 `domainPublications[]` / `additionalPublications[]`；`collectStatusRecords` 读波次状态文件的 `published[]`；状态字归一为 `published` / `reviewing` / `submitted` / `rejected` / `unknown`。
2. **作品归并**：`workKey` = `platform|format|domain`（无领域时 `platform|title`）。
3. **判定**：`checkLedgerConsistency` ——
   - 同一作品出现多次 → `duplicate_across_ledgers` / `duplicate_within_ledger`，`places[]` 逐处给出 ledger、status、review_status、at、原文；
   - 一处 `published`、另一处 `reviewing`/`submitted` → `status_conflict`，附 `last_receipt`（时间最新一条；同刻并列取审核中/已提交的那条）的时间与原文。
4. **CLI**：`scripts/check-content-ledger.mjs --manifest <publish-manifest.json> --status <wave-*-status.json>`，打印人类可读报告，发现即退出码 1，一致退出码 0，用法/读盘错退出码 2。
5. **真实跑**：对 `tide-video-preproduction` 真台账运行 exit 1，点名 3 条 `小红书|图文|{ERP,客服,交易}` 跨台账重复 + 3 条状态冲突，并给出清单侧「审核中」回执的 at 与原文。
