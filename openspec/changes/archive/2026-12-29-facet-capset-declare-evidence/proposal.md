---
lane: fix
stories:
  - us-capset-declare
---

# Change: facet-capset-declare-evidence

## Stories

- `us-capset-declare` — 能力清单化声明与自动派生。

## Why

`us-capset-declare`（能力清单化声明与自动派生）的 v0 实现已随 fix 车道落地（`4b0da68060`：内核 `validateCapabilityDeclarations` / `capabilityAtomsFromManifest`、宿主 `lib/capability-catalog.js`、`lib/pack-manifest.js` 发布/安装共用门、CLI `facet capability catalog`、`packs/tide-guide` 12 条声明）。但蓝图故事 `links.changes` 为空，没有活跃/归档 carrier change，goal-loop 的实时缺口扫描仍把它列为 `storyGap`。

本 change 只补「故事证据载体」，不改实现、不手改故事 `status`（保持 `ready`，`verified` 由 Tide 证据链判定）：

- 新增 `scripts/test-facet-capset-declare.mjs`：按 `--story us-capset-declare --scenario <id>` 参数化执行 3 条验收场景，走真实 `validatePackManifest`、真实 `lib/capability-catalog.js` 与真实 `facet capability catalog --json`，不 mock。
- 新增 `acceptance.yaml`，为 `ac-capset-declare-valid`、`ac-capset-declare-derived`、`ac-capset-declare-tide-guide` 各绑定一条可复跑命令。
- 在 `specs/capability-assembly/spec.md` 锁定声明校验、存量派生与目录对账的长期规格。
- 在 `product-blueprints/facet-capability-assembly.yaml` 为 `us-capset-declare` 登记 `links.changes: [facet-capset-declare-evidence]` 并追加 history v11。

## 仓库演进与计数对账

故事写作时（v0 基线 `4b0da68060`）`packs/` 有 16 个 pack（`tide-guide` v1.14.0 共 12 条声明），`facet capability catalog --json` 返回 `packs=16 / atoms=35 / declared=12 / derived=23 / skipped=0`。验收场景 `ac-capset-declare-tide-guide` 的 Given 描述的是这一历史快照；当前基线 `5c215bb` 已演进为 23 个 pack（`tide-guide` v1.46.0 14 条声明 + `architecture-artifacts` 3 条声明），实际为 `packs=23 / atoms=60 / declared=17 / derived=43 / skipped=0`。

探针如实分别验证，不用旧数字冒充当前状态：

1. 当前检出的 `packs/`：默认执行 `facet capability catalog --json`，断言 `packs` 等于含 `manifest.json` 的 pack 目录数、`declared`/`derived` 等于逐 manifest 独立重算值、`atoms=declared+derived`、`skipped=0`，且每条 `origin=declared` 原子的 `ref` 都能在其 manifest 的 `skills[]` / `mcpServers[]` / `capabilities[]` 找到（`tide-guide` 的声明原子数与 manifest 相等且不少于原有 12 条）。
2. v0 基线快照（`git archive 4b0da68060 packs`）：对同一 CLI 传入该快照目录，锁定故事原文数字 `packs=16 / atoms=35 / declared=12 / derived=23 / skipped=0`，并断言 `tide-guide` 为 `v1.14.0` 且恰好 12 条声明。

## 证据

- 探针：`scripts/test-facet-capset-declare.mjs`（`--all` 或逐场景 `--story us-capset-declare --scenario <id>`）
- 声明：`openspec/changes/facet-capset-declare-evidence/acceptance.yaml`
- 规格：`openspec/changes/facet-capset-declare-evidence/specs/capability-assembly/spec.md`
- 蓝图登记：`product-blueprints/facet-capability-assembly.yaml`（`us-capset-declare.links.changes` + history v11）