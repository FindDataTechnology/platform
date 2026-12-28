# Tasks: marketing-inquiry-handoff-evidence

## 1. 故事证据载体

- [x] 1.1 核验既有实现与测试（上一批 pkt-026 已落地）：`lib/marketing-inquiry-handoff.js`（`MarketingInquiryStore`：`submitInquiry` / `queue` / `updateStatus` / `inquiryStatus` / `inquiryHistory`，受理编号 `INQ-YYYYMMDD-XXXXXXXX`，状态闭集 `new/contacted/converted_to_lead`）、`server/routes/marketing-inquiries.js`（公开面 `/api/marketing/public/inquiries*` + 运营面 `/api/marketing/inquiries/*`）、`db.js` v162 迁移、`test/marketing-inquiry-handoff.test.mjs`（6 条，真实迁移 + loopback HTTP）与 `scripts/test-marketing-stories.mjs` 的 `us-mkt-inquiry-handoff.acc-mkt-inq-1/2` 两条场景探针
- [x] 1.2 新增 `acceptance.yaml`（2 条 `command-succeeds` 声明：`us-mkt-inquiry-handoff.acc-mkt-inq-1` / `acc-mkt-inq-2`，分别指向既有场景探针）与 `specs/marketing-inquiry-handoff-evidence/spec.md`，并同步 `openspec/specs/marketing-inquiry-handoff-evidence/spec.md`
- [x] 1.3 在 `product-blueprints/marketing.yaml` 为 `us-mkt-inquiry-handoff` 登记 `links.changes: [marketing-inquiry-handoff-evidence]`，接续当前 version 6 升 version 7、updated 置 2026-12-29 并追加 history v7（故事正文、acceptance 与 status 保持 draft，不手改 verified）
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-079-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-1` 与 `--scenario acc-mkt-inq-2`，两条 `pass`
- [x] 2.2 运行 `node --test test/marketing-inquiry-handoff.test.mjs`，6/6 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs marketing-inquiry-handoff-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`、`openspec validate marketing-inquiry-handoff-evidence --type change --strict` 与 `--type spec --strict`

## Workflow follow-up

- 归档时把 `specs/marketing-inquiry-handoff-evidence/spec.md` 合并到 `openspec/specs/marketing-inquiry-handoff-evidence/spec.md`（已同步落盘）；故事 status 保持 draft，由 Tide gate/证据链判定 verified。