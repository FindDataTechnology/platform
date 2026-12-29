---
stories:
  - us-a-verdict-evaluate
---

# career 故事证据：按冻结判据求值裁决（非执行者视角）

## Stories

- us-a-verdict-evaluate

## Why

career 蓝图的 `us-a-verdict-evaluate` 已是 ready，但没有载体 change 与场景声明覆盖它；`lib/commitment-ledger.js`
只提供承诺/判据/裁决的登记与陈旧扫描（裁决状态由调用方给定），缺少「按承诺冻结判据逐条求值、产出三态裁决、
执行者自评不计入、所需数据读不到就 undecidable 并点名缺什么」的求值入口。本 change 以纯函数内核 + CLI +
真跑场景探针补齐两条验收场景的证据，并保持蓝图 `status: ready` 不由本包改写。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-verdict-evaluate.acc-a-verdict-1` / `acc-a-verdict-2`），
   target 指向 `node scripts/test-career-stories.mjs --story us-a-verdict-evaluate --scenario <id>`。
2. `specs/career-verdict-evaluate-evidence/spec.md`：两条场景可判 + 声明与蓝图双侧登记。
3. `lib/verdict-evaluate.js`、`scripts/verdict-evaluate.mjs`、`lib/verdict-evaluate.test.mjs`：
   - 冻结判据：优先用承诺登记时冻结的 `commitment.criteria` / `commitment.criteriaVersion`，
     账本里后来升版的判据（v2）不改写老承诺的求值口径。
   - 触发：`trigger=deadline`（`now >= deadline`）或 `trigger=declared-done` + `declaredBy`（候选方声明完成）；
     都未满足 → `EVALUATE_NOT_TRIGGERED` 拒绝求值。
   - 非执行者视角：`executor` 与 `verdictBy` 必填且不得相同（`EVALUATOR_IS_EXECUTOR`）。
   - 逐条三态：每条冻结判据产出 `state: pass|fail|undecidable` + 证据引用 `evidence[]`；整体
     全部 pass → pass；任一 fail → fail；否则 undecidable。
   - 执行者自评不计入：证据 `by === executor` / `source=self-assessment` / `kind=self-report` /
     `selfAssessment=true` 一律剔除到 `excludedEvidence`；剔除后无独立可复跑证据 → 该判据 undecidable，
     `missing` 点名 `criterion:<名>:independent-evidence`。
   - 证据引用：`ref`（或 `command`/`path`/`verdictId` 归一为 ref）必须非空；无引用不算有效证据。
   - 所需数据读不到：CLI 读取 observation 的 `dataFile` 失败（ENOENT / JSON 解析失败）→ 标
     `dataUnreadable`，该项一律 undecidable（不是 fail 不是 pass），`missing` 点名
     `criterion:<名>:data-unreadable(<路径>): <错误>`；即使自述 outcome=met 也不采信。
   - 缺失清单：observation 缺失 → `criterion:<名>:observation-missing`；observation 自带 missing →
     逐项带 `criterion:<名>:` 前缀点名。
   - 入账：`--register` 复用 `commitment-ledger` 的 `registerVerdict`，登记内容寻址 `v-*` 裁决
     （state / 冻结 criterionVersions / evidence / missing / verdictBy / expiresAt / decidedAt），同内容幂等。
4. `scripts/test-career-stories.mjs`：新增 `us-a-verdict-evaluate.acc-a-verdict-1` / `acc-a-verdict-2`
   两条真跑 CLI 的场景判据（临时目录、不联网、不写用户账本）。
5. `product-blueprints/career.yaml`：为 `us-a-verdict-evaluate` 登记 `links.changes: [career-verdict-evaluate-evidence]`，
   蓝图 version 20→21、追加 history v21；故事正文、两条验收场景与 `status: ready` 不变。

## 判据口径

- `acc-a-verdict-1`：真跑 `commitment-ledger register-commitment` 登记含 4 条冻结判据的承诺（deadline
  `2027-01-15T00:00:00Z`）→ 真跑 `verdict-evaluate evaluate --now 2027-01-16...`（到期触发）：一条 pass
  + `evidence[0].ref=path:deliverables/weekly.md`；一条 fail + `evidence[0].ref=command:node scripts/verify.mjs`；
  一条只带 `by=candidate-li`（=executor）自评证据且 outcome=met → `state=undecidable`、采纳证据为空、
  `excludedEvidence` 含 `reason=executor-self-assessment`、`missing` 含 `criterion:self-reported:independent-evidence`；
  一条无 observation → undecidable + `criterion:reference-checked:observation-missing`；整体 `state=fail`；
  整体 evidence 不含自评条目。另一份单判据承诺在 `now < deadline` 且 `trigger=declared-done` +
  `declaredBy=candidate-li` 时求值整体 `pass`。`trigger=deadline` 但未到期 → exit 1 `EVALUATE_NOT_TRIGGERED`；
  `verdictBy=executor` → exit 1 `EVALUATOR_IS_EXECUTOR`。`--register` → `v-<12hex>` added=true，
  `commitment-ledger read` 显示 state=fail、verdictBy、证据引用、缺失清单与冻结判据版本快照
  `{deliverable-landed:1, reference-checked:1, rerun-passed:1, self-reported:1}`。
- `acc-a-verdict-2`：真跑 `verdict-evaluate evaluate --register`：承诺两条判据，一条 `dataFile` 指向存在的
  数据文件（outcome=met + 独立证据 → pass），另一条 `dataFile` 指向不存在的文件（并同时自述 outcome=met）
  → 该项 `state=undecidable`（不是 fail 不是 pass）、采纳证据为空、`missing` 含
  `criterion:deliverable-landed:data-unreadable(<路径>)` 且点名路径与 `ENOENT`；整体 `state=undecidable`；
  入账裁决 `v-*` 的 state=undecidable 且 missing 点名读不到的数据。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「承诺到期或候选方声明完成」：本实现以显式 `trigger`（`deadline` / `declared-done`）或自动判定
  （`now >= deadline` 优先；否则有 `declaredBy` 视作候选方声明完成）承载；`deadline` 触发要求 `now >= deadline`，
  `declared-done` 要求 `declaredBy` 非空。不接远端承诺登记服务、不联网、不写用户默认账本。
- 蓝图场景写「按冻结判据逐条求值」：本实现取承诺登记时的 `commitment.criteria` / `commitment.criteriaVersion`
  作为冻结清单，不从账本取后来升版的判据；不实现判据 kind 的语义自动判定——观测数据由输入
  `observations[].outcome`（或 `dataFile` 指向的 JSON）提供，内核负责过滤自评证据、核对证据引用、
  聚合三态与缺失清单。
- 蓝图场景写「执行者自评不计入」：本实现按证据来源判定（`by === executor`、`source=self-assessment`、
  `kind=self-report`、`selfAssessment=true`）剔除自评并记 `excludedEvidence`；不判断证据内容的语义真伪，
  也不阻止独立证据本身造假（只要求可复跑引用 ref/command/path/verdictId 非空）。
- 蓝图场景写「所需数据读不到」：本实现覆盖 `observations[].dataFile` 不存在/不可读/非合法 JSON 对象
  （CLI 标 `dataUnreadable` + `dataPath` + `error`）与 observation 缺失/local missing 清单；
  数据读不到一律 undecidable，绝不当 pass 或 fail。
- 裁决有效期 `expiresAt` 默认求值时刻 + 30 天（可由输入 `expiresAt` 覆盖），不是承诺 deadline 本身——
  承诺到期后才求值时，裁决不会因沿用旧 deadline 立刻被陈旧扫描判过期；裁决入账后判据升版/到期仍由
  `commitment-ledger stale-scan` 标 stale。
- 不修改 `lib/commitment-ledger.js` 的账本 schema（`commitment-ledger/v1`）；不改 `server.js` /
  `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等宿主路由文件；故事 `status` 保持 `ready`，
  不手改 verified（由 Tide gate/verdict 结算）。

## 非目标

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不实现判据的自动数据抓取（网络/数据库读取）、不做异议/二次裁决或三人合议（属 commitment-market 蓝图）。
- 不改 `commitment-ledger/v1` schema、不改既有判据升版/陈旧扫描/登记幂等能力。