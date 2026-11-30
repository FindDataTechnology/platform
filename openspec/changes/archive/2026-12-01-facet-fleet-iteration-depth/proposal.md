# Proposal

## Why

谦面的「造 → 管 → 改 → 再落地」闭环在 `facet-fleet-source-tracking` 后已经能走通，但**迭代本身会销毁工作**，且**闭环只通了半程**：

- **重建是硬替换、丢主人的改**：`facet-fleet-source-tracking` 的「按新版重建」走 `replaceStructure`——`DELETE` 该舰队全部 `fleet_members`/`fleet_edges` 再插新版。主人在谦面把乙岗的 cadence/指标改过，一次「按新版重建」就被新版值整组覆盖，且无提示。一个叫「优化迭代」的能力，却让迭代杀死主人的编辑，是根本矛盾。
- **闭环只有舰→文档单向下行**：舰队详情有「在创作台打开」回到源文档，但**源文档不知道它部署到了哪几支队**——同一份文档频繁重铸、落过多次队时，主人无法从文档看到「我有哪些运行中的队、它们各在哪个版本」。

这两件事合起来是「迭代质量」：改版不丢工作，且两端可互相找到。

## What Changes

- **重建从硬替换改为按岗位对齐的合并**：重建时以岗位 `ref` 为键对齐新旧编制——
  - 新版有、旧版也有的岗位：**保留主人在舰队行的改动**（cadence/kpiSlots/harness/title），只补新版带来的结构性变化（如目标、排序）；
  - 新版新增的岗位：追加；
  - 新版删掉的岗位：**标为「已从源移除」而非静默删除**（保留其行与主人的改动，显式可见）；
  - 编排边按 (kind, from-ref, to-ref) 对齐：保留两端仍存在的边、补新增、过时边标废弃。
- **重建前给差异预览（dry-run）**：合并前先算出 `{added, updated(kept-edits), removed}` 差异，owner 确认后才写；确认文案写明「你在此处对 X 岗的改动将保留 / Y 岗已从源移除」。
- **文档 → 舰队的反向导航**：创作台文档面显示「已部署到 N 支舰队」并提供跳转（按该文档 pack 落过的所有舰队）；缺失时如实说「尚未部署」。
- **不搬运行态**：决策项、回合、汇报仍属壹座运行域——本变更**不**做跨域决策同步（见非目标）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `facet-fleet-plane`: 「重建结构是主人显式的破坏性选择」升级为「重建 SHALL 按岗位对齐合并、保留主人改动、删除标废弃而非静默删，并在写前给出差异预览」；「造完之后在同一个域里管」补「源文档 SHALL 显示其已部署的舰队并提供跳转」（闭环双向可导航）。

## Impact

- **代码**：`facet/fleets-db.js`（`replaceStructure` → 新增 `mergeStructure`（按 ref 对齐）或在其上重构；member 行加「removed-from-source」标记列或复用现有列表达）、`facet/fleets-routes.js`（`from-pack rebuild` 分支改为「计算 diff → 无 dryRun 则写」；新增 dry-run 预览响应）、`facet/web/src/FleetsView.tsx`（重建确认显示 diff 摘要；「已从源移除」徽标）、`facet/web/src/StudioView.tsx` 或 `web/src/pages/AgentStudioPage.tsx`（文档面「已部署到 N 支队」+ 跳转）。
- **复用**：`web/src/components/packs/version-diff.ts` 的结构化对比思路（按声明逐项比，不做文本 diff）；`server/fleet-template.js::exportFleetToTemplate`（换算新旧编制基线）。
- **数据**：`facet/fleets.db`（幂等加列，无迁移脚本；旧舰队首次合并时按「全部保留」处理）。
- **不做**（非目标）：不搬壹座 iteration/propose/decision→recast 引擎；不做跨域决策/回合/汇报同步（G2，需跨域通道 + 触碰「只管不跑」边界，另立 change）；不做结构化 cadence 编辑器。
- **验收（真数据，非接口 200）**：主人改过乙岗 cadence → 重铸 v2（加丙岗、删丁岗）→ 重建 → 乙岗 cadence 仍是主人改的值、丙岗新增、丁岗显示「已从源移除」而非消失；重建前 dry-run 如实报 `{added:丙, removed:丁, kept-edits:乙}`；文档面显示「已部署到 1 支队」且跳转到该队。
