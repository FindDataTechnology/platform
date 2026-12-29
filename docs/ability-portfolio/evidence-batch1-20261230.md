# Ability Portfolio Batch 1 证据（2026-12-30）

## 审计快照

命令：`node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud`

- 17 个领域：10 live / 7 capability-only / 0 blank
- abilities declared 37 / online 37
- 剩余待构造 solution capabilities：30（25 declared / 5 planned）
- 批前记录：7 live / 10 capability-only，33/33 abilities，待构造 47（39 declared / 8 planned）

## 线上发布与解析验收

| 领域 | ability | pack | digest | apply | resolve |
| --- | --- | --- | --- | --- | --- |
| law-workbench | `matter-workspace@1.0.0` | 识律 · 法律工作台 `G9yCxgu9RYC1MeR-Ci500g` | `5f13698b4b590601db3ace63e7e5a3ce7818f8a6b9ea533082b13cfbf057c3a5` | 201 | 200 |
| commitment-market | `commitment-contract@1.0.0` | 承诺市场工作台 `lQMUm4COSGNONDeAnOZ3ig` | `53875cd2f3d4a5880aeb76eb628f0d7f85998b786593a43d2af3f269a311d8a2` | 201 | 200 |
| commitment-market | `independent-verdict@1.0.0` | 承诺市场工作台 `lQMUm4COSGNONDeAnOZ3ig` | `39d78a378b52c2ce9368d6909a0b7be7e4f25d3ba43985816a828ddca3e63e43` | 201 | 200 |
| facet | `market-supply@1.0.0` | 谦面工作台 `0RdQE184anPUaMhIvFwndA` | `ce7bd0260eabc4a9999ac80fc717c4d258e4c86053891cebb143c74076b3ae13` | 201 | 200 |

- 线上 `GET https://facet.finddatatech.cloud/api/abilities?limit=200` 总数 37；新增四条均在列表中。
- resolve 使用 RBAC `viewer + teamId=finddata` agent bearer（POST `/api/abilities/resolve`，body `{"bindings":[{"id":"<id>","range":"1.0.0"}]}`），四条均 HTTP 200 且 `ok:true`。
- `POST /api/packs` 新建公开 pack `承诺市场工作台`（v1，id `lQMUm4COSGNONDeAnOZ3ig`），`POST /api/packs/validate` 返回 `{valid:true,errors:[],caller:{publishEligible:true}}`。
- 本地 `node scripts/check-domain-abilities.mjs` 通过；本地 dry-run 报告分别见 `/tmp/law-workbench-import-slice.json`、`/tmp/commitment-market-import.json`、`/tmp/facet-market-import.json`，均为 `status:ready, missingSkills:[]`。
- 说明：`/api/solutions/:id/abilities` 与线上 `/domains.json` 读取部署后的领域目录；本次 push/deploy 前线上仍是旧 domains.json（law-workbench 0 条）。`/api/abilities` 与 `resolve` 已是线上实证，部署后需复核领域目录读面。

## 前端看板验收

- 改动：`web/src/components/domain/AbilityPortfolioBoard.tsx`、`web/src/pages/AbilityPortfolioBoardPage.tsx`、`web/src/App.tsx`、`facet/web/src/App.tsx`、`web/src/components/domain/AbilityCatalogView.tsx`（去掉公共页 ops summary，增加看板入口）、`web/public/ability-portfolio.json`、`facet/web/public/ability-portfolio.json`。
- 命令：`npm --prefix web run typecheck`（通过）、`npm --prefix web run build`（通过，Vite 7.66s）。
- 独立预览（Playwright，1440×1200）：`ability-portfolio-board` 存在，17 张 `portfolio-domain-card-*`，0 pageerror/console error；页面文案显示「领域覆盖 10 / 17」「已上线 ability 37 / 37」「待构造方案能力 30 · 已声明 25 · 规划 5」；截图 `/tmp/ability-portfolio-board.png`。
