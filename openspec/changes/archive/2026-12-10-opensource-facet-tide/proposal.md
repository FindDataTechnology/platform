# Proposal

## Why

**tide 要像 openspec 一样独立开源**——它有对等的地位：openspec 管"spec-driven"（变更即规格），tide 管"spec-driven coding 的编排"（把 change 变成被 gate 判定的、由 AI agent 真跑的波次）。今天 tide 寄生在主仓的 `scripts/tide.mjs`，靠一个硬编码 `~/finddata/paas-tide/scripts/tide.mjs` 的 wrapper 才能跑，外部人**拿不到、装不了、也不知道它是什么**。这跟它的定位（一个独立的编码方案）不符。

命名歧义也是真的：`fd-craw-private` / `platform` / 本地目录 `paas` / worktree `paas-tide` 四个名字指一个东西，AI 和人都会绕。开源后外部只该看到一个清晰的名字：**`facet-tide`**（包/仓），用户敲的命令是 **`tide`**。

## What Changes

- **tide 独立为可开源单元 `facet-tide`**：
  - **仓**：`github.com/FindDataTechnology/facet-tide`（MIT，与 openspec 同级形态：`bin/` + `README` + `LICENSE` + `package.json`）。
  - **npm 包**：`@finddatatechnology/facet-tide`（scoped，避 npm 裸名；2026-12-10 核实裸 `facet-tide` 与 scoped 均未被占）。
  - **bin**：`tide`（用户敲 `tide` 不变；`facet tide` 作为"随 facet 装"的等价入口保留）。
- **依赖关系显式化为 peer**：`facet` 是 **peerDependency**——tide 建在 facet 之上（用 `facet chat` 跑回合、`facet harness` 选 harness、同一 `~/.facet/tide.db`）。这与 openspec 立在 git + spec 之上是同一形态。
- **代码拆分**：把 tide 专属模块从主仓抽出为独立仓的 `bin/` + `lib/`：
  - `bin/tide.mjs`（今天的 `scripts/tide.mjs`）
  - `lib/wave-ledger.mjs`、`lib/turn-claim.mjs`（wave-ledger 依赖）、`lib/tide-dispatch.mjs`、`lib/tide-convergence.mjs`、`lib/tide-task-card.mjs`、`lib/tide-run-backlog.mjs`
  - 抽 `server/acp-local-harnesses` / `agent-runner/harness/acp` 的最小面（或经 facet 的公开面调用，不直接 import 主仓内部模块）。
- **README 写清定位**（英文主 + 中文副，照 openspec 的 README 规格）：一句话定位、与 facet/openspec 的关系、quickstart、命令面、gate 语义（pass/fail/unknown、unknown 不算过）、License。

## Capabilities

### New Capabilities
- `facet-tide-distribution`: tide 作为独立开源包/仓的形态——包名、bin、peer 依赖 facet、仓结构、README/License、发布与拆仓步骤。

### Modified Capabilities
（无。本 change 只抽出与打包 tide；不改其行为语义。）

## Impact

- 新增：独立仓 `facet-tide`（本 change 先出方案 + README 草稿，真拆仓是后续 tasks）。
- 修改：主仓里 tide 模块的归属（拆仓后从 `scripts/`/`server/` 移出或被 re-export 兼容）；`facet tide` 入口改为调 `facet-tide` 包或保留内置（二选一，见 design）。
- 兼容：`tide …` / `facet tide …` 两个入口保持可用；`~/.facet/tide.db` 台账路径不变。
- 开闭源边界：facet-tide 只含 tide 编排逻辑，不含平台/私有能力（与 CONTEXT.md 开闭源边界一致）。
