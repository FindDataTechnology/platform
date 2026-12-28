# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `scripts/test-investment-research-stories.mjs` 新增 `us-inv-caliber-diff.acc-inv-cd-1` / `.acc-inv-cd-2` 两条场景判据：真实 `lib/investment-caliber-diff.js` + 真实 REST 路由经真实 loopback HTTP（`http.createServer` + `fetch`）登记对账/快报读数并排对比，断言两口径数值、差值（对账 − 快报）与各自出处/时点；缺口径时断言明示「该口径缺报」、`comparable=false`、`delta=null` 且不以零值参与对比（真实 0 读数仍可比）；每条判据带负例自证
- [x] 1.2 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-inv-caliber-diff.acc-inv-cd-1` / `.acc-inv-cd-2`，expect `pass`）
- [x] 1.3 新增 `specs/investment-research-caliber-diff-evidence/spec.md`（3 条 Requirement + 场景，含实质 `## Purpose`）
- [x] 1.4 在 `product-blueprints/investment-research.yaml` 为 `us-inv-caliber-diff` 登记 `links.changes: [investment-research-caliber-diff-evidence]`（version 13→14，history v14），故事正文/验收/`status: draft` 保持不变
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`

## 2. 验证

- [x] 2.1 `node scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-1` → `pass us-inv-caliber-diff.acc-inv-cd-1`（exit 0）
- [x] 2.2 `node scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-2` → `pass us-inv-caliber-diff.acc-inv-cd-2`（exit 0）
- [x] 2.3 `node --test lib/investment-caliber-diff.test.mjs server/routes/investment-caliber-diff.test.js` → tests 9 / pass 9 / fail 0（exit 0）
- [x] 2.4 `node scripts/test-investment-research-stories.mjs --all` → investment-research 全部 20 条场景 pass（exit 0）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs investment-research-caliber-diff-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → OK（version 14，exit 0）
- [x] 2.7 `openspec validate investment-research-caliber-diff-evidence --strict` → valid（exit 0）
- [x] 2.8 `git diff --check` → exit 0

## 3. 诚实边界

- [x] 3.1 既有实现（`lib/investment-caliber-diff.js`、`server/routes/investment-caliber-diff.js`、`server.js` 注册）未改动，本包只补场景探针与 story-evidence 载体
- [x] 3.2 不改 `product-blueprints/investment-research.yaml` 的 `us-inv-caliber-diff` 正文/acceptance/`status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定），不伪造未运行的回执