# Tasks — facet-capset-resolve-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/facet-capability-assembly.yaml` 的 `us-capset-resolve.links.changes` 登记 `facet-capset-resolve-evidence`，version 11→12 / `updated: 2026-12-29`，并追加 history v12；不改故事正文，`status` 保持 `ready`。
- [x] 1.2 新增 `openspec/changes/facet-capset-resolve-evidence/acceptance.yaml`，为 4 条场景（`ac-capset-resolve-mixed`、`ac-capset-resolve-digest`、`ac-capset-resolve-permission`、`ac-capset-resolve-budget`）各绑定一条可复跑探针命令。
- [x] 1.3 新增 `scripts/test-facet-capset-resolve.mjs`（`--story us-capset-resolve --scenario <id>` / `--all`），4 条场景均走真实 `facet capability resolve --json` CLI 子进程而不 mock：
  - `ac-capset-resolve-mixed`：当前检出默认路径 resolve（不传 `--packs-dir`）得 `selected` 按序 `tide-explore(role,0)` / `tide-goal(role,0)` / `tide-flow(match,3)`，成本与 `estimateSkillCostTokens` 独立重算一致，`budget.maxTokens=8000`、`usedTokens=selected 之和`、`remainingTokens=maxTokens-usedTokens`、`usedTokens≤8000`，`deferred` 全 `no_match`，`excluded` 含 `tide-guide:rbac-onboarding(reason=permission,missing=["rbac.onboarding"])`，三桶恰好划分目录 60 原子且 `registry.atomCount=60`，快照校验通过；另从 v0 基线 `4b0da68060`（`tide-guide` v1.14.0）解出 packs 快照，锁定故事原文数字 `1926/1588/3611`、`usedTokens=7125`、`deferred=31`、`maxTokens=8000`、`remainingTokens=875` 并账平 35 原子。
  - `ac-capset-resolve-digest`：同参真实 CLI 重复 resolve 两次，快照逐字节一致、`digest` 匹配 `^sha256:[0-9a-f]{64}$`；对 `selected[0]` 的 `id/pack/kind/ref/summary/cost/why/score` 与 `selected[2].cost` 共 9 种克隆篡改，每次 `verifyCapabilitySetSnapshot` 返回 `ok=false` 且错误含 `digest does not match` / `digest mismatch`。
  - `ac-capset-resolve-permission`：读真实 `packs/tide-guide/manifest.json` 断言 `rbac-onboarding.permissions=["rbac.onboarding"]`；未授权 resolve 该原子在 `excluded(reason=permission,missing=["rbac.onboarding"])`；加 `--allow-permission rbac.onboarding` 后离开 `excluded`/`deferred`，以 `why="match"` 进入 `selected`，快照校验通过。
  - `ac-capset-resolve-budget`：`--require` 三个 tide-guide 原子 + `--max-tokens 1000`，真实进程退出码 1、stdout 为空（无截断快照）、stderr 结构化 JSON `CAPABILITY_BUDGET_EXCEEDED` 且 `details.usedTokens` 等于三原子 `SKILL.md` 估算成本之和、`details.maxTokens=1000`、`details.required` 为排序后的三个必选 id，载荷不含 `capabilitySet`。
- [x] 1.4 新增 `openspec/changes/facet-capset-resolve-evidence/specs/capability-assembly/spec.md`（4 条 ADDED Requirements，对应 4 条场景）、`proposal.md`、`.openspec.yaml`。

## 2. 验证

- [x] 2.1 `node scripts/test-facet-capset-resolve.mjs --all` → 4/4 `pass`，exit 0；逐场景 `--story us-capset-resolve --scenario <id>` 4 次也分别 `pass`（exit 0）。
- [x] 2.2 `node --test packages/facet-kernel/src/capability-assembly.test.js facet/cli/capability-commands.test.mjs` → `tests 34 / pass 34 / fail 0 / skipped 0`（含既有 us-capset-resolve 用例回归）。
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs facet-capset-resolve-evidence` → `4 scenario declaration(s) valid`，exit 0。
- [x] 2.4 `openspec validate facet-capset-resolve-evidence --strict` → `Change 'facet-capset-resolve-evidence' is valid`，exit 0。
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-capability-assembly.yaml` → `OK — 8 story(ies), version 12` / `strict 通过`，exit 0。
- [x] 2.6 `node scripts/check-product-blueprint.mjs changes --strict --self paas-tide`：全仓输出中本 change / `us-capset-resolve` 零报错零告警；全仓 exit 1 是其他无关 change/story 的既有违反（12 处，`us-bench-obs-*`、`erp-industry-templates-evidence`、`zhiyantai-internal` 跨仓等），不属本包改动。
- [x] 2.7 缺口扫描（`lib/goal-loop-scanner.js`，`blueprint=facet-capability-assembly`）：改前 `storyGaps=1`（`story:facet-capability-assembly:us-capset-resolve`）；改后 `storyGaps=0`、`candidates=[]`。
- [x] 2.8 验证环境说明：工作树初始无 `node_modules`，运行 CLI / CLI 单测 / 校验脚本时临时符号链接到同基线运行时依赖 `/Users/chengsishi/.facet/runtime/releases/a20f6dae2d25d18970d70ee4f6ce25aa88d4e2ca/node_modules`，验证结束即移除，工作树不残留该链接。 // absolute-ok: records the local runtime version used for the 2.8 verification, not a shipped path

## Workflow follow-up

- 故事 `status` 保持 `ready`，由 Tide 集成/验证链按 `acceptance.yaml` 复跑 4 条场景并结算 `verified`；本包不修改 `product-blueprints/*.yaml` 的 status，不伪造归档。