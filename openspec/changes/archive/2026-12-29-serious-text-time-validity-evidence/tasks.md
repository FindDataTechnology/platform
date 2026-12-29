# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-time-validity` 登记 `links.changes: [serious-text-time-validity-evidence]`，蓝图 version 16→17 并追加 history v17（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-1|2`，声明覆盖 `us-st-time-validity.acc-st-validity-1` / `us-st-time-validity.acc-st-validity-2`
- [x] 1.3 新增 `specs/serious-text-time-validity-evidence/spec.md` 规格增量，锁住多历史版本仅现行有效筛选、显式效力状态字段、`include_historical` 取回与生效区间标注、「效力未知」不默认现行有效，以及探针证据与双侧登记约束
- [x] 1.4 核验既有实现与探针：`lib/legal-text-caliber.js` 的 `validateCorpus` / `searchLegalText` 直接支撑两条场景判据；`server/routes/legal-text.js` 的 `GET/POST /api/legal-text/search` 透传 `validity` / `preset` / `include_historical`；`scripts/test-serious-text-stories.mjs` 的 `us-st-time-validity.acc-st-validity-1|2` 直接调用真实实现并逐条断言

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-1` → `pass us-st-time-validity.acc-st-validity-1: 多版本语料仅现行有效检索只回现行版本 statute:demo:1:v2021（带 validity_status=effective）；include_historical 取回 2 个版本并标注历史版本生效区间 1999-10-01 至 2021-01-01`
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-time-validity --scenario acc-st-validity-2` → `pass us-st-time-validity.acc-st-validity-2: 未标注效力的条目标为「效力未知」（validity=unknown, is_current=false），不被仅现行有效检索混入`
- [x] 2.3 `node --test lib/legal-text-caliber.test.js server/routes/legal-text.test.js` → `tests 59 / pass 59 / fail 0`（含 us-st-time-validity 多版本/未知效力/真实 loopback HTTP 用例）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-time-validity-evidence` → `serious-text-time-validity-evidence: 2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 17` / `✔ strict 通过`；`openspec validate serious-text-time-validity-evidence --strict` → `Change 'serious-text-time-validity-evidence' is valid`
- [x] 2.6 `git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-time-validity-evidence/spec.md` 合并进 `openspec/specs/serious-text-time-validity-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。