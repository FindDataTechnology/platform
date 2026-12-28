# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `scripts/test-investment-research-stories.mjs` 新增 `us-inv-series-registry.acc-inv-reg-1` / `.acc-inv-reg-2` 两条场景判据：真实 `lib/investment-series-registry.js` + 真实 REST 路由经真实 loopback HTTP（`http.createServer` + `fetch`）登记 5 个系列后浏览，断言名称/口径说明/更新频率/来源齐全与关键词/来源/频率过滤；断言显式停更与超期未更新系列标「来源停更」与最后更新时间且不出现在 `status=active` 结果里；每条判据带负例自证
- [x] 1.2 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-inv-series-registry.acc-inv-reg-1` / `.acc-inv-reg-2`，expect `pass`）
- [x] 1.3 新增 `specs/investment-research-series-registry-evidence/spec.md`（3 条 Requirement + 场景，含实质 `## Purpose`）
- [x] 1.4 在 `product-blueprints/investment-research.yaml` 为 `us-inv-series-registry` 登记 `links.changes: [investment-research-series-registry-evidence]`（version 11→12，history v12），故事正文/验收/`status: draft` 保持不变
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`

## 2. 验证

- [x] 2.1 `node scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-1` → `pass us-inv-series-registry.acc-inv-reg-1`（exit 0）
- [x] 2.2 `node scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-2` → `pass us-inv-series-registry.acc-inv-reg-2`（exit 0）
- [x] 2.3 `node --test lib/investment-series-registry.test.mjs server/routes/investment-series-registry.test.js` → tests 7 / pass 7 / fail 0（exit 0）
- [x] 2.4 `node scripts/test-investment-research-stories.mjs --all` → investment-research 全部 18 条场景 pass（exit 0）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs investment-research-series-registry-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → OK（exit 0）
- [x] 2.7 `openspec validate investment-research-series-registry-evidence --strict` → valid（exit 0）
- [x] 2.8 `git diff --check` → exit 0

## 3. 诚实边界

- [x] 3.1 既有实现（`lib/investment-series-registry.js`、`server/routes/investment-series-registry.js`、`server.js` 注册）未改动，本包只补场景探针与 story-evidence 载体
- [x] 3.2 不改 `product-blueprints/investment-research.yaml` 的 `us-inv-series-registry` 正文/acceptance/`status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定），不伪造未运行的回执