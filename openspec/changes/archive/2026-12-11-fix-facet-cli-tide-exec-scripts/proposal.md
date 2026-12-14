# Proposal

## Why

全局安装的 `@finddatatechnology/facet` CLI 的三个 exec 型 tide 子命令**从安装起就是坏的**（实测 0.5.4）：

- `tide dispatch` → `Error: Cannot find module '<pkg>/facet/cli/scripts/tide-run-backlog.mjs'`
- 同形：`tide pair-repair`、`tide env-round`

**根因链**（全部核实）：
1. bundle 内三处 exec 路径 `path.join(HOME_DIR, "scripts", …)`（`dist/facet.js` :26181 / :26231 / :26243）；`HOME_DIR = dist 的上一级 = facet/cli/`。
2. `facet/cli/scripts/` 在 git 树里**不存在**；`scripts/build-facet-cli.mjs` 的打包步骤只拷贝 dist assets / schema / guides / dsh-profile，**从不拷 `scripts/`**。
3. bundle 内实现型子命令（status/list/show/events/ask/budget）不受影响——它们直接 import 台账模块、不碰文件。

**关键发现（决定修法）**：三个 exec 目标的打捆状态不一致——
- `tide-env-round.mjs` **已内联**进 bundle（`async "scripts/tide-env-round.mjs"()`，:25643），却仍走 exec 文件路径（有内联偏不用）；
- `tide-run-backlog.mjs` / `tide-pair-repair.mjs` **未内联**，必须靠文件；且它们有自己的 import 依赖（`../lib/wave-ledger.js` 等），拷文件会把依赖闭包一起拖下水。

结论：真正的解是**让全局包自足**（调内联模块而非 exec 文件），而不是拷文件。但过渡期需要一个一行级 fallback 让从源码树跑全局 CLI 的开发者不被卡住。

## What Changes

- **C（过渡，一行级）**：exec 前解析脚本路径的 fallback 链——`HOME_DIR/scripts/<name>` → `path.resolve(REPO, "scripts", name)`（REPO=process.cwd()，覆盖「在 paas-tide 检出目录里跑全局 CLI」）→ `process.env.TIDE_SCRIPTS_DIR`（显式覆盖）→ 报错时打印**查找过的全部路径**（不是裸 Cannot find module）。
- **A（正式，全局包自足）**：
  - 三个脚本各抽 `export function main(argv)`（现在它们直接读 `process.argv`），CLI 入口薄壳保留；
  - `facet.js` 加静态 import 图让 esbuild 把三脚本**打进 bundle**（或 `scripts/tide.mjs` 侧改为 `await import("../../scripts/<name>.mjs")` 由 esbuild 内联）；
  - bundle 内 tide 子命令改为调内联 `main(argv)`，不再 exec 文件；
  - `build-facet-cli.mjs` 构建后冒烟：三子命令在**打包产物**上各跑一次 `--help`/dry 路径（与 facet 构建冒烟「bundle 必须能跑 facet tide status」同款纪律）。
- **回归闸**：新增测试钉住「全局包三子命令不依赖包外文件」——用 esbuild 产物目录为 cwd/import 根跑一次路径解析断言。

## Capabilities

### New Capabilities

- `facet-cli-tide-script-selfsufficiency`: 全局 facet CLI 的 tide exec 型子命令自足契约——打包进 bundle、不依赖包外脚本文件、fallback 链在源码树场景可用、构建后冒烟覆盖三子命令。

### Modified Capabilities

（无——`facet-tide-distribution` / `tide-cli-surface` 的既有契约不动；本变更是把「全局安装即用」这条隐含承诺兑现。）

## Impact

- 代码：`scripts/tide.mjs`（exec 路径解析 + 三子命令改调 main）、`scripts/tide-run-backlog.mjs` / `tide-pair-repair.mjs` / `tide-env-round.mjs`（各抽 `main(argv)`）、`scripts/build-facet-cli.mjs`（构建后冒烟）、`facet/cli/facet.js` 或等效入口的 import 接线。
- 测试：三子命令在 bundle 产物的路径解析断言（不 exec 包外文件）；fallback 链单测（四态：HOME 命中 / REPO 命中 / env 覆盖 / 全失报全路径）。
- 发布：`@finddatatechnology/facet` 版本 bump；发版后全局安装实测 `tide dispatch --dry-run` 含量级验证。
- 与并行工作无冲突（finddata-c1 已确认：其 `tide-task-plan-and-role-stages` 只碰 wave-ledger/tide-dispatch/tide-run-backlog 的**内容**面；本 change 碰 `scripts/tide.mjs` 的路径解析与 build 脚本——两者在 tide-run-backlog 上有交集点，需协调：c1 改其内部逻辑，本 change 只加 `main(argv)` 导出薄壳，互不改对方段落）。
- **Non-goals**：不重写三个脚本的 CLI 解析（保持 process.argv 语义，抽出的 main 接收 argv 数组）；不改 `tide-run-backlog` 的调度逻辑；不做 npm 包拆分。
