# Ability Portfolio Batch 3 证据（2026-12-30）：未分配 skills 清零

## 目标与结果

- 目标：把 ability 目录里尚未被任何 Ability 覆盖的 **22 个 skills** 收进版本化 Ability，并把 law-workbench 的已声明 capability 拆成独立 Ability。
- 结果：新增 **8 条** versioned abilities（均 `@1.0.0`，复用既有公开 pack 与既有 skills，不新增占位 skill）；线上 abilities **49 → 57**。
- law-workbench：1 → **5** 条 Ability，5 条 declared solution capability 全部有独立 Ability，18 个 pack skills 全部有归属。
- facet：1 → **5** 条 Ability，谦面工作台 11 个 skills 全部有归属（4 条为本次新增：推荐/概念、铸造/改编、发布后验收、网关目录运维）。
- 线上复核（已部署）：`/api/ability-catalog` 的 `unassigned_skills` 已从 **22 → 0**；`abilities=57`、`skills=188`（按 ability-skill 归属计数）、`unassigned_toolkits=1`（既有遗留，不在本轮 scope）。

## 新增 ability 对照

| 领域 | pack（公开） | packId | ability | skills | digest | apply | resolve |
| --- | --- | --- | --- | --- | --- | --- | --- |
| law-workbench | 识律 · 法律工作台 | `G9yCxgu9RYC1MeR-Ci500g` | `review-table-provenance@1.0.0` | contract-review-cn, statute-validity-check, case-retrieval-report, legal-concept-map, legal-corpus-explorer, statute-lifecycle-tracker | `283a83007534d4c4030408cf75dcb6451732090bae3399eefeccbcae87127c97` | 201 | 200 |
| law-workbench | 识律 · 法律工作台 | `G9yCxgu9RYC1MeR-Ci500g` | `deliverable-export@1.0.0` | litigation-drafting, format-conversion-elementized | `58eb3874183fe0e4d3dd6e6c930ac2a01bb71ec529909ba8cc85fcdae95714f3` | 201 | 200 |
| law-workbench | 识律 · 法律工作台 | `G9yCxgu9RYC1MeR-Ci500g` | `batch-review@1.0.0` | contract-review-cn, statute-validity-check | `3635d9eb699874cf5cba9287b2f5910721445bdfa8cf110084ed9ffaad517bcc` | 201 | 200 |
| law-workbench | 识律 · 法律工作台 | `G9yCxgu9RYC1MeR-Ci500g` | `vertical-packs@1.0.0` | criminal-defense-workflow, criminal-plea-and-nonprosecution, criminal-trial-examination-outline, labor-arbitration-workflow, labor-compensation-calculator, personal-injury-calculator, policy-impact-read, political-entity-trail | `b29ce54b409752d9e4ee329b0da40af5d10fd896adcc7f415388310a50582ce5` | 201 | 200 |
| facet | 谦面工作台 | `0RdQE184anPUaMhIvFwndA` | `facet-pack-recommend@1.0.0` | facet-recommend, facet-concepts, facet-permissions | `3655d39ab5fc142ce0fcbfeb7a2a029c8d7aef6eebd43a08b0d2f423a6b6e786` | 201 | 200 |
| facet | 谦面工作台 | `0RdQE184anPUaMhIvFwndA` | `facet-pack-forge@1.0.0` | facet-validate-guidance, facet-forge-assembly, facet-forge-adaptation | `35d91108a0079c4a882ca26e476048cdd1db2e10936d4d920b8321839915fb8f` | 201 | 200 |
| facet | 谦面工作台 | `0RdQE184anPUaMhIvFwndA` | `facet-pack-acceptance@1.0.0` | facet-forge-acceptance | `0dc11a0231761cc6daf738889f9e19e4b2ed5ed1475ef05e8e221d10e723184c` | 201 | 200 |
| facet | 谦面工作台 | `0RdQE184anPUaMhIvFwndA` | `facet-gateway-operations@1.0.0` | facet-gateway-ops | `5ad20b5f8721cef32f753a529673cffcccb1f440afc2c857b1ca41e063d47ffd` | 201 | 200 |

## 发布链路

- Skill 解析：从线上 pack detail 的 `manifest.skills` 提取完整 `SKILL.md` 到 /tmp 临时目录（不新造技能），importer dry-run `declared 8 / ready 8 / blocked 0 / missingSkills 0`。
- Ability 发布：`node scripts/ability-domain-import.mjs --base-url https://facet.finddatatech.cloud --apply`，8 条全部 HTTP 201。
- 解析验收：RBAC viewer agent bearer `POST /api/abilities/resolve` 8 条全部 HTTP 200 `ok:true`。
- 边界：本次是「把已经存在于公开 pack 的 skills 编排成更细粒度 Ability」；不新增工具实现，不代表 57 条全部做过端到端真实工具调用回执。law-workbench 的 review-table/export/batch/vertical 以及 facet 的 pack 治理能力仍以 pack 技能为准，缺工具/凭据时按 skill 的 blocked/unverified 语义返回。

## 生产实证（2026-12-30）

- 生产镜像：`facet-ff2b2d3`（公开快照 `ff2b2d3`，对应 `gitee/main 95fb86d0ef`），已滚动成功。
- `/api/health` → `ok:true`、`webAsset=assets/index-CcjtfZBk.js`。
- `/api/ability-catalog` summary → `domains=17, packs=23, packs_ready=23, abilities=57, skills=188, toolkits=23, unassigned_skills=0, unassigned_toolkits=1, issues=0`。
- `/api/abilities?limit=300` → `count=57`。
- `/domains.json` → 17 个领域合计 57 条 abilities；`law-workbench` 5 条（`matter-workspace` + 本次 4 条）、`facet` 5 条（`market-supply` + 本次 4 条）。
- `/api/solutions/law-workbench/abilities` → 5 条；`/api/solutions/facet/abilities` → 5 条。
- `ability-portfolio-audit.mjs --online` → `17 domains · 17 live · 0 capability-only · 0 blank`，`abilities declared=57 online=57`。
- 线上看板 `#/abilities/board`（1440px）→ `Domain coverage 17 / 17`、`Live abilities 57 / 57`、`Blueprint capabilities pending 0`、`Showing 17 of 17 domains`；console/page error 为 0；390px 移动端 `scrollWidth=390=clientWidth` 无横向溢出。
- 已知遗留（非本批引入）：`check-domain-abilities.mjs --live` 仍报 `video-creation` backing 展示名简繁差异（`万星` vs 线上公开 pack `萬星`），packId 一致，不影响 ability 解析。
