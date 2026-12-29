# Tasks — facet-capset-declare-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/facet-capability-assembly.yaml` 的 `us-capset-declare.links.changes` 登记 `facet-capset-declare-evidence`，并追加 blueprint history v11 / `updated: 2026-12-29`；不改故事正文，`status` 保持 `ready`。
- [x] 1.2 新增 `openspec/changes/facet-capset-declare-evidence/acceptance.yaml`，为 3 条场景（`ac-capset-declare-valid`、`ac-capset-declare-derived`、`ac-capset-declare-tide-guide`）各绑定一条可复跑探针命令。
- [x] 1.3 新增 `scripts/test-facet-capset-declare.mjs`（`--story us-capset-declare --scenario <id>` / `--all`），3 条场景均走真实生产路径而不 mock：
  - `ac-capset-declare-valid`：真实 `validatePackManifest` 校验合法 `capabilities[]` 通过；真实 `lib/capability-catalog.js` 产出 `origin=declared` 原子（`requires` 归一化 `<pack>:<localId>`、声明成本优先、未声明 skill 派生 `origin=derived`）；未知键 `capabilities[0].oops`、不存在 requires `'ghost'`、未声明 skill ref `'ghost-skill'` 与 mcp ref `'ghost-mcp'` 均被校验器按 `{error, entry, code}` 点名拒绝。
  - `ac-capset-declare-derived`：无 `capabilities[]` 的存量 manifest 全部派生为 `origin=derived` 且 `skipped=[]`；SKILL.md 30B→120、90000B→20000、900B→300（`costSource: estimated-bytes`），缺 SKILL.md 与 MCP 的 cost 为 null。
  - `ac-capset-declare-tide-guide`：真实执行 `facet capability catalog --json`（默认读取检出 `packs/`）并按 manifest 独立重算对账：当前基线 `5c215bb` 得 `packs=23 / atoms=60 / declared=17 / derived=43 / skipped=0`，`tide-guide` 声明原子数与 manifest 相等（≥12），每条 declared 原子 ref 可在 manifest 找到；另从 v0 基线提交 `4b0da68060` 解出快照（`tide-guide` v1.14.0 12 条声明）锁定故事原文数字 `packs=16 / atoms=35 / declared=12 / derived=23 / skipped=0`，并逐条核对 declared ref。
- [x] 1.4 新增 `openspec/changes/facet-capset-declare-evidence/specs/capability-assembly/spec.md`（3 条 ADDED Requirements，对应 3 条场景）。

## 2. 验证

- [x] 2.1 `node scripts/test-facet-capset-declare.mjs --all` → 3/3 `pass`，exit 0；逐场景 `--story us-capset-declare --scenario <id>` 3 次也分别 `pass`。
- [x] 2.2 `node --test lib/pack-manifest-capabilities.test.js packages/facet-kernel/src/capability-assembly.test.js facet/cli/capability-commands.test.mjs` → `tests 40 / pass 40 / fail 0`（含既有声明校验、派生、CLI catalog 回归）。
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs facet-capset-declare-evidence` → `3 scenario declaration(s) valid`，exit 0。
- [x] 2.4 `openspec validate facet-capset-declare-evidence --strict` → `Change 'facet-capset-declare-evidence' is valid`，exit 0。
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-capability-assembly.yaml` → `OK — 8 story(ies), version 11` / `strict 通过`，exit 0。
- [x] 2.6 `node scripts/check-product-blueprint.mjs changes --strict --self paas-tide`：全仓输出中本 change / `us-capset-declare` 零报错零告警（`own_matches=0`）；全仓仍 exit 1 是其他无关 change/story 的既有违反（11 处，`us-bench-obs-*`、`us-mcd-agent-device-layer` 等），不属本包改动。
- [x] 2.7 缺口扫描（`lib/goal-loop-scanner.js`，`blueprint=facet-capability-assembly`）改前 `storyGaps=2`（`us-capset-declare`、`us-capset-resolve`），改后 `storyGaps=1`，仅余 `us-capset-resolve`（另一并行工作包范围）。
- [x] 2.8 验证环境说明：工作树初始无 `node_modules`，运行 CLI / CLI 单测 / `check-product-blueprint` 时临时符号链接到本机同基线运行时依赖 `/Users/chengsishi/.facet/runtime/releases/5c215bb79e676ae5a1330b573419894b5713ce76/node_modules`，验证结束即移除，工作树不残留该链接。 // absolute-ok: records the local runtime version used for the 2.8 verification, not a shipped path