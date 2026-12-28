# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/org-channels.js`（纯函数内核：`city-caliber/v1` 统一口径与口径 id、平台薪资文本/承诺补偿归一、同城同岗同口径比较 `compareOccupation`、按岗位性质分配通道 `recommendChannel` / `composeOrgPlan`、组织供给立契校验与登记 `validateSupplyContractInput` / `registerSupplyContract`、履约登记 `recordSupplyFulfillment`、读面 `readSupplyHistory`）
- [x] 1.2 新增 `scripts/org-channels.mjs`（CLI：`plan` / `contract` / `fulfill` / `history`，原子写默认账本 `~/.career/commitment-ledger.json` 与 `~/.career/org-supply-history.json`，幂等不重写）
- [x] 1.3 新增 `lib/org-channels.test.mjs`（14 条单测 + CLI 端到端）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-h-org-choose-channels.acc-h-org-1` / `acc-h-org-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户账本）
- [x] 1.5 新增 `openspec/changes/career-org-choose-channels-evidence/acceptance.yaml` 与 `specs/career-org-choose-channels-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-h-org-1` / `acc-h-org-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-h-org-choose-channels` 登记 `links.changes: [career-org-choose-channels-evidence]`，蓝图 version 16→17、updated 2026-12-29 并追加 history v17（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-h-org-choose-channels --scenario acc-h-org-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-org-choose-channels --scenario acc-h-org-2` → pass（exit 0）
- [x] 2.3 `node --test lib/org-channels.test.mjs` → tests 14 / pass 14 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-org-choose-channels-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 17
- [x] 2.6 `/opt/homebrew/bin/openspec validate career-org-choose-channels-evidence --strict` → valid
- [x] 2.7 `biome check`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景写「全市统一口径」：本实现把口径定义为 `city-caliber/v1`（城市 + 岗位 + CNY/month/gross + city-wide scope，口径 id 内容寻址），只对同城同岗同币种同周期同基期的观察做比较；不接外部薪酬数据库/联网抓取，观察数据由本地导出 JSON 提供（缺失=空，不造数）；异币种/异基期/异周期记录排除并标原因，不硬比（边界登记已核对：`lib/org-channels.js` 口径校验与 `excluded` 原因；单测与 `acc-h-org-1` 探针覆盖）
- [x] 3.2 蓝图场景写「按岗位性质分配」：本实现用确定性规则（可验证交付/专家/有交付物或判据 → 承诺；通用/批量/常规 → 平台；未声明默认平台；`preferredChannel` 显式覆盖），不调用模型做主观判断，输出逐条理由供人复核（边界登记已核对：`recommendChannel` / `composeOrgPlan` 与单测）
- [x] 3.3 蓝图场景写「走承诺市场立契流程」：本实现复用仓内 `lib/commitment-ledger.js` 的承诺登记（`cm-*` 内容寻址、判据版本化、幂等），并在组织层额外强制每条判据带 `counterCase`（与 us-h-recruiter-write-commitment 口径一致）；不接远端 `fd-commitment-registry` 服务（边界登记已核对：`validateSupplyContractInput` / `registerSupplyContract`；单测与 `acc-h-org-2` 探针覆盖）
- [x] 3.4 蓝图场景写「履约记录计入组织供给履历」：本实现以本地文件 `org-supply-history/v1` 承载履历（supplies + fulfillments），并复用 `registerVerdict` 把裁决写进 `commitment-ledger/v1`；读面按 ledger 的 stale 状态标 standing；不做外部发布、不联网（边界登记已核对：`recordSupplyFulfillment` / `readSupplyHistory`；单测与探针覆盖）
- [x] 3.5 薪资文本解析覆盖常见 BOSS 形状（K/千/万/元 + 区间 + `N薪`）；解析不了的标 `salary_missing`/`salary_unparsed` 并从薪资统计中剔除（仍计入 count 并报 salaryMissing），不估算（边界登记已核对：`parseSalaryText` 与单测）
- [x] 3.6 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门（已核对 `product-blueprints/career.yaml` 的 `us-h-org-choose-channels.status: ready`，本包未改故事状态）

## Workflow follow-up

- 归档 `career-org-choose-channels-evidence` 时按流程把 `specs/career-org-choose-channels-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-h-org-choose-channels` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。