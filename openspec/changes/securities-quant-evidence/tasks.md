# Tasks

## 1. 故事证据载体（收口，不重复实现）

- [x] 1.1 核验既有实现与两条验收场景：`lib/securities-quant-evidence.js`（`computeSma` / `EvidenceBuilder` / `listQuantTools` / `callQuantTool` / `resolveCaller` / `CATALOG_READINGS`）与 `server/routes/securities-quant.js`（`GET /api/securities-trading/quant/tools`、`POST /api/securities-trading/quant/tools/:toolName`）已提供 `value/params/warmup` 与六字段 `evidence`
- [x] 1.2 新增 `openspec/changes/securities-quant-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-quant-evidence` 的 `acc-sec-5` / `acc-sec-6` 绑定到 `scripts/test-securities-trading-stories.mjs` 的可复跑命令
- [x] 1.3 新增 `specs/securities-quant-evidence/spec.md` 规格增量：锁住 evidence 六字段与参数回带、注入身份不被 `body.caller` 覆盖、确定性、越界 `FUTURE_DATA` 点名拒绝、工具计数两读并存 `adjudicated=false` 不裁决，以及「仓内口径器不构成 fd-quant 线上带日期真实回执、故事保持 draft」的证据边界
- [x] 1.4 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.5 以当前蓝图为底，在 `us-sec-quant-evidence` 故事上登记 `links.changes: [securities-quant-evidence]`，`version` 8→9 并追加 `history` v9（不改故事正文、acceptance 文本与 `status: draft`）
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-032154/pkt-091-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node --test lib/securities-quant-evidence.test.mjs` → 6/6 pass
- [x] 2.2 `node --test server/routes/securities-quant.test.js` → 4/4 pass（含真实 loopback HTTP）
- [x] 2.3 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5` 与 `--scenario acc-sec-6` → 两条均 `pass`
- [x] 2.4 `node scripts/test-securities-trading-stories.mjs --all` → 13/13 条 securities-trading 场景判据全部 `pass`（既有场景无回归）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs securities-quant-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-quant-evidence --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-quant-evidence` 与 `git diff --check` 通过
- [x] 2.7 Goal Loop 缺口扫描确认 `us-sec-quant-evidence` 不再以 `no-carrier` 故事缺口出现（storyHits=0）

## Workflow follow-up

- 归档时把 `specs/securities-quant-evidence/spec.md` 合并进 `openspec/specs/securities-quant-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-sec-quant-evidence` 故事缺口。
- 后续若取得 `fd-quant` 线上单工具带日期的真实调用回执（`compute_sma` 真实返回），再评估是否由 Tide 结算把 `us-sec-quant-evidence` 升为 `verified`；当前不手改。
