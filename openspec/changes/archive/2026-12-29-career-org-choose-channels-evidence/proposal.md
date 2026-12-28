---
stories:
  - us-h-org-choose-channels
---

# career 故事证据：组织内部为一次招聘选择通道组合

## Stories

- us-h-org-choose-channels

## Why

career 蓝图里 `us-h-org-choose-channels` 已是 ready，检查器口径下它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓此前只有传统平台/承诺通道各自的单点能力（看板、试作交付、登记账、雇主核验），没有「组织内部作为招聘需求方兼能力供给方」的组合入口。本 change 把「内部岗位选通道组合」与「内部能力对外挂承诺 + 履约计入供给履历」落成可跑内核 + CLI + 场景探针。

本包基于当前基线重新落盘，不依赖上一次未落地 main 的集成产物，也不改动 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等易冲突的宿主路由文件。

- `lib/org-channels.js`：
  - 全市统一口径 `normalizeCityCaliber`（city-caliber/v1：city + CNY/month/gross + occupations p50/p75；仅支持同币种同周期同基期，异口径 fail-closed）与岗位口径 id `caliberForOccupation`（cc-<sha12>，内容寻址）。
  - 两通道观察归一：平台薪资文本 `parseSalaryText`（"20-30K" / "20-30K·14薪" / "2-3万/月" → 月薪 CNY gross；14薪按 月数/12 折月；面议/未标不估算），承诺补偿 `normalizeCompensation`（同币种/基期，年度 /12 折月）；`compareOccupation` 同城同岗过滤（跨城/缺城记 excluded，不混算），两通道同口径 id 下输出 count/salary（min/max/mid/median）/对全市 p50 偏差/两通道差值；一方无数据时 `comparable=false`、不造数。
  - 通道组合建议 `recommendChannel` / `composeOrgPlan`：按岗位性质分配（可验证交付/专家/有 deliverables 或 criteria → 承诺通道；通用/规模化 → 传统平台通道；可 preferredChannel 显式覆盖），输出逐岗位建议理由 + `combinations` + 逐岗位同口径比较。
  - 组织供给立契 `validateSupplyContractInput`（deliver/refuse 正反面、每条判据必须带 counterCase、期限与在险额必填）+ `registerSupplyContract`（复用 commitment-ledger 登记承诺；sourceId=`org-supply:<orgId>:<capability>`；供给挂进组织供给履历，内容寻址幂等）；履约 `recordSupplyFulfillment`（复用 commitment-ledger 裁决登记 v-*，pass/fail 不得空证；追加履约记录 sf-*，含 orgId/capability/commitmentId/判据版本快照/证据/日期，内容寻址幂等）；读面 `readSupplyHistory`（按组织/能力过滤，按 ledger 裁决陈旧标 standing，汇总计数）。
- `scripts/org-channels.mjs`：CLI `plan` / `contract` / `fulfill` / `history`；默认账本 `~/.career/commitment-ledger.json` 与 `~/.career/org-supply-history.json`（可环境变量/标志覆写，原子写；幂等不重写）。
- `lib/org-channels.test.mjs`：14 条单测（含 CLI 端到端）。
- `scripts/test-career-stories.mjs`：新增 `us-h-org-choose-channels.acc-h-org-1` / `acc-h-org-2` 两条真跑 CLI 的场景判据。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-h-org-choose-channels.acc-h-org-1` / `acc-h-org-2`），target 指向 `node scripts/test-career-stories.mjs --story us-h-org-choose-channels --scenario <id>`。
2. `specs/career-org-choose-channels-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/org-channels.js`、`scripts/org-channels.mjs`、`lib/org-channels.test.mjs`：组合通道建议 + 同口径比较 + 组织供给立契/履约履历内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录、不联网、不写用户账本）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-h-org-choose-channels` 双侧登记（`links.changes` 挂本 change，版本 16→17；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-h-org-1`：临时目录写入全市统一口径（深圳，CNY/month/gross，后端工程师 p50=26000、交付架构师 p50=35000）、平台观察（含 2 条深圳后端 + 1 条上海后端 + 1 条深圳架构师）、承诺观察（后端/架构师深圳各 1 条 + 1 条上海架构师）与招聘方案（2 个岗位：后端工程师 standard / 交付架构师 verifiable-delivery）→ 真跑 `org-channels plan --json --out`：`combinations={platform:["pos-backend"], commitment:["pos-architect"]}`；逐岗位比较 `comparable=true`、两通道 `caliberId` 相同且为 `cc-*`、口径字段同城同岗同 CNY/month/gross；跨城记录记 `excluded:city_mismatch` 不混算（后端平台 2 条非 3 条；架构师承诺 1 条非 2 条）；薪资归一 mid（后端 26000/26000；架构师平台 35000/承诺 36000）；差值 `{salaryMid:1000, salaryMidPct:2.86}`；对全市 p50 偏差（架构师平台 0 / 承诺 2.86）；`--out` 与 `--json` 一致。
- `acc-h-org-2`：真跑 `org-channels contract --json`：组织团队能力（commitment-market-audit）走承诺市场立契——deliver/refuse 齐备、每条判据带 counterCase、deadline、atRisk=200 → 承诺登记进 commitment-ledger（`cm-*`，sourceId=`org-supply:org-xunshu:commitment-market-audit`），供给挂进组织供给履历；同内容重复立契返回原 id 且不重写文件；判据缺 counterCase → exit 1 / `COUNTERCASE_REQUIRED` 且不写账本/履历；真跑 `org-channels fulfill --json`（state=pass + 证据 + verdictBy + decidedAt）→ 裁决入承诺登记账（`v-*`），组织供给履历新增履约记录 `sf-*`（orgId=org-xunshu、capability=commitment-market-audit、commitmentId、criterionVersions 快照 {audit-report-landed:1, rerun-passed:1}、evidence、verdictBy=judge-li、date=2026-12-28）；重复履约幂等不新增；`history --org org-xunshu --json` 计数 supplies=1 / fulfillments=1 / pass=1 / current=1，standing=current。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「全市统一口径」：本实现把口径定义为 `city-caliber/v1`（城市 + 岗位 + CNY/month/gross + city-wide scope，口径 id 内容寻址），只对同城同岗同币种同周期同基期的观察做比较；不接外部薪酬数据库/联网抓取，观察数据由本地导出 JSON 提供（缺失=空，不造数）。异币种/异基期/异周期记录排除并标原因，不硬比。
- 蓝图场景写「按岗位性质分配」：本实现用确定性规则（可验证交付/专家/有交付物或判据 → 承诺；通用/批量/常规 → 平台；未声明默认平台；`preferredChannel` 显式覆盖），不调用模型做主观判断；输出逐条理由供人复核。
- 蓝图场景写「走承诺市场立契流程」：本实现复用仓内 `lib/commitment-ledger.js` 的承诺登记（`cm-*` 内容寻址、判据版本化、幂等），并在组织层额外强制每条判据带 `counterCase`（与蓝图 us-h-recruiter-write-commitment 口径一致）；不接远端 `fd-commitment-registry` 服务。
- 蓝图场景写「履约记录计入组织供给履历」：本实现以本地文件 `org-supply-history/v1` 承载履历（supplies + fulfillments），并复用 `registerVerdict` 把裁决写进 `commitment-ledger/v1`；读面按 ledger 的 stale 状态标 standing；不做外部发布、不联网。
- 薪资文本解析覆盖常见 BOSS 形状（K/千/万/元 + 区间 + `N薪`）；解析不了的标 `salary_missing`/`salary_unparsed` 并从薪资统计中剔除（仍计入 count 并报 salaryMissing），不估算。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不实现招聘流程管理/ATS（发 JD 筛简历约面等）或平台自动抓取。
- 不修改 `lib/commitment-ledger.js` 的登记账格式；组织供给履历是独立本地文件（schema `org-supply-history/v1`）。
- 不实现人侧拍板交互或模型推荐；通道组合是确定性可复跑规则。