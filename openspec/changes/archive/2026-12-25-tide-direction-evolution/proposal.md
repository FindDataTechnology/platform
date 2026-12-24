---
stories: [us-tide-direction-evolution, us-tide-flow-templates]
lane: deep
---

# Proposal: tide-direction-evolution — BDD 方向演进：story 生命周期 × change disposition × 批量对齐

## Stories

- `us-tide-direction-evolution` — BDD 方向演进：蓝图 story 生命周期、change 处置与批量对齐
- `us-tide-flow-templates` — 流程模板与岗位解耦：任务状态 × 流程节点 × 角色执行模式可配置

## Why

BDD 模式下产品方向与蓝图变化很常见，但此前：

1. **蓝图 story 只有验收状态（draft/ready/verified/blocked），没有方向生命周期**：story 被替代或退役后，旧 change 仍然留在 `planned` / `openspec/changes` 里继续排队，派发面无法区分「承诺还有效」和「承诺已经失效」。
2. **change 没有处置状态（disposition）**：方向变化后只能逐条问人或静默搁置；没有确定性裁决，旧 change 可能在之后被误恢复或继续消耗槽位。
3. **没有契约指纹**：story 的验收标准变化后，change 原有证据仍看似有效，审核/验证无法判断是否对拍的是旧承诺。
4. **缺少批量处置入口与观测面**：存量 47 条 planned / 57 个活跃 change 目录没有一张可审阅的处置表，runtime / 看板也看不到方向漂移。

## What

- **P0 — 方向内核 + 派发闸门**
  - `lib/blueprint-rules.js`：story 新增 `lifecycle`（`active|superseded|retired`，缺省 active）与 `superseded_by`，跨 story 校验后继存在且不能指向 retired；新增 `storyContractHash(story)`（只覆盖 id/as_a/i_want/so_that + acceptance，忽略 links/lifecycle/status/空白格式）。
  - `lib/direction-evolution.js`（纯内核）：change disposition 常量、proposal frontmatter `stories:` 解析、`storyIdsOfChange`、`storyMapOfBlueprints`、`contractHashForStories`、`evaluateChangeAlignment`、`directionStoryGate`、`buildAlignReport`（`tide-align/v1`）、`planDirection`（`tide-direction-plan/v1`，含仅目录无 PG 行检测）。
  - `lib/tide-change-store.js` + `scripts/tide-pg-migrate.sql`：`changes` 增加 `disposition`、`disposition_reason`、`superseded_by`、`target_story_hash`、`disposition_at`；新增 `setChangeDirection()`（keep 需 pin、quarantine 保留 phase、cancelled/superseded 终态且禁止操作 landed/archived）。
  - `scripts/lib/pull-plan.mjs` + `scripts/tide-drive.mjs` + `scripts/tide-run-backlog.mjs`：pull-plan 与 claim/merge preflight 统一按 disposition + `directionStoryGate` 拦截；被拦截不占槽、不开 LLM 会话、不执行 merge。
  - CLI：`tide align [--strict] [--json]` 与 `tide direction status|plan|apply`（`plan --out` 产出可审阅计划；`apply --from` 支持 `--dry-run`，批量落库并把 cancelled/superseded 活跃目录移入 `openspec/changes/archive/`，不删除文件）。
- **P1 — 治理流程模板**
  - `lib/tide-flow-templates.js`：注册 `tide-direction`（`kind: governance`，显式选择、不自动匹配；`direction-plan`（确定性）→ `direction-apply`（主理人审阅执行）→ `direction-verify`（对齐校验）），新增对应 gates/docs contract；`tide flow list/show` 可见；`docs/development-flows.md` 同步。
- **P2 — runtime / 看板方向观测**
  - `facet/tide-runtime.js`：新增 `direction` section（PG 活跃 change alignment + disposition 计数 + staleRows）与 `summary.direction`；stale>0 时 `summary.issues` 带 `direction_stale:<n>`；worker 线程内读取 `product-blueprints/*.yaml`（支持 `TIDE_REPO_ROOT`）。
- **存量处置**
  - 先用 `tide direction plan --out` 生成 47 planned / 57 目录的处置清单交用户拍板；默认「先隔离、不删除；能替代就 supersede、不能替代才 cancel」，不在本 change 自动批量改写。

## Out of scope

- 不自动把存量 47 条 planned / 57 个目录直接取消或归档；待清单审阅后由 `tide direction apply --from` 显式落库。
- 不改 dispatcher 并发/槽位策略（保持 18 槽位；当前无 LLM 额度不启动泵）。
- 不改生产集群发布通道。

## 验证

- `node --test lib/blueprint-rules.test.js lib/direction-evolution.test.mjs`
- `node --test scripts/test-tide-change-db-first.mjs scripts/lib/pull-plan.test.mjs scripts/test-tide-flow-templates.mjs`
- `node --test facet/tide-runtime.test.mjs`
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/tide.yaml`
- `node scripts/check-product-blueprint.mjs changes --strict --self paas-tide`
- `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_DATABASE=tide TIDE_PG_USER=chengsishi node scripts/tide-align.mjs --json`
- `tide direction plan --out <tmp>` + `tide direction apply --from <tmp> --dry-run`