# Tasks: yizuo-runs-and-usage-visible-evidence

## 1. 运行记录读面与双侧登记

- [x] 1.1 新增 `lib/fleet-run-records.js`（纯投影 `buildFleetRunRecords`）：按 `startedAt`（并列按行 id / turnId）排序 turns；从 turn claim 的 `cell:<hex>` 地址识别执行 cell（未认领回合保持 `cell:null` 并计入 `unattributedTurns`，不猜归属）；cells 按首回合时间升序并汇总每 cell 用量/成本；usage 给出 `totals`、时间序 `timeline` 与按角色可结算 `byRole`；缺报 usage 与未计价成本保持 null 并带样本量，`settlement.complete` 仅在全部回合都有 usage 且已计价时为 true；空回合返回 `empty:true`、`reason:"no_turns"`、`usage:null`
- [x] 1.2 `server/routes/fleets-db.js`：新增并导出 `listFleetTurnsChronological(fleetId, { limit })`（`ORDER BY started_at ASC, id ASC`）
- [x] 1.3 `server/routes/fleets.js`：新增只读路由 `GET /api/fleets/:id/run-records`（`requireWorkspaceReader` 门禁；limit 默认 1000、上限 2000 并标 `truncated`；逐 run 取 `ctx.turnClaims.listByRun` claim，claim 存储不可用或读取失败时 `cellsSource:"unavailable"` 且不猜；附 `archivedNoticeFields`）
- [x] 1.4 前端可见面接入：`web/src/api/fleets-api.ts` 新增 `getRunRecords` 与 `RunRecords` 等类型；`web/src/components/fleet/RunTimeline.tsx` 在执行时间线顶部展示运行记录摘要（空态文案 / cells 列表 / 按角色用量，未计价与结算未完整显式标记）；`web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 各补 7 个 `fleets.runs.records*` 键
- [x] 1.5 新增 `test/fleet-run-records.test.mjs`（真实 express 路由 + 真实 fleet sqlite + 真实 turn_claim store）：A1 乱序写入 4 回合证明时间序、cells 归属、按角色结算与 null-不伪造；A2 空 workspace 显式空态且无伪造数字；另含 builder 纯函数守卫
- [x] 1.6 扩展 `scripts/test-yizuo-stories.mjs`：新增 `runFleetRunRecordsScenario` 与 `us-yz-runs-and-usage-visible.A1` / `.A2` 两条 CHECKS 判据
- [x] 1.7 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-runs-and-usage-visible-evidence/spec.md` 规格增量
- [x] 1.8 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.9 在 `product-blueprints/yizuo.yaml` 为 `us-yz-runs-and-usage-visible` 登记 `links.changes: [yizuo-runs-and-usage-visible-evidence]`，version 10→11、updated 置 2026-12-29 并追加 history v11（故事正文、acceptance 与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node --test test/fleet-run-records.test.mjs`，3/3 通过
- [x] 2.2 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-runs-and-usage-visible --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-runs-and-usage-visible-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-runs-and-usage-visible-evidence --strict`、`node scripts/check-locales.js`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-runs-and-usage-visible-evidence/spec.md` 合并到
  `openspec/specs/yizuo-runs-and-usage-visible-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。