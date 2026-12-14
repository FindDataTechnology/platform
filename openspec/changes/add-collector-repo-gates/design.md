# Design: add-collector-repo-gates

## Context

- collector 提交路径：`scripts/tide-run-backlog.mjs:546` `commitDelivery({cwd,taskId,changeId,whitelist,baseline,gate})`。
  流程：`planDeliveryCommit`（`:504`，白名单过滤）→ `git add -A -- <pathspec>`（`:575`）→
  `git commit -q --no-verify`（`:594`）。`--no-verify` 是故意的（hook 会改文件），但代价是
  **仓库门对它完全不可见**。
- 事故：memo §B5（`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:45-49`）
  记录 collector 保住 586 行产物但漏跑门，`49b52e785` 快照被两处 FIXABLE lint 红。
- 现成门：
  - `scripts/lint-changed.mjs`：`--files a b c` 判显式文件（`:17`、`:104`）；判码口径
    `CODE_PATH`/`CODE_EXT`（`:31-32`）+ `test/`、`scripts/`、`e2e/` 前缀（`:137-142`）；
    biome 二进制 `node_modules/.bin/biome`（`:165`），缺失即 exit 1（`:166-175`）。
  - `scripts/check-locales.js`：判两棵 locale 树（`:25-47`：`web/src/locales` 与
    `app/src/i18n`），`package.json:27` 已有 `check:locales` 脚本。
- 先例形状：`add-ci-flake-rerun` 把决策抽到 `scripts/lib/ci-rerun.mjs` 纯函数
  （`openspec/changes/add-ci-flake-rerun/design.md` D1）——本 change 采用同一形状，
  理由是 `tide-run-backlog.mjs` 体量 ~200KB 且底部有进程级入口，纯逻辑不抽出不可测。

## Goals / Non-Goals

**Goals**

- collector 的 `git commit` 之前显式跑仓库门：改动里的代码文件过 `lint-changed.mjs --files`；
  改动触及 locale 树时过 `check-locales.js`。任一红 → 不提交，worktree 保留。
- 门决策纯函数化（`scripts/lib/collector-gates.mjs`），可 `node --test` 零副作用覆盖。
- 无改动为文档/空集时零额外开销、零行为变化。

**Non-Goals**

- 不改卡 gate 判定（`server/tide-gate.js`）与白名单派生（`planDeliveryCommit`）。
- 不恢复 `--no-verify` 为 hook：门是 collector 显式执行的步骤，不是 git hook。
- 不做 lint 自动修复（`biome check --write`）——memo 的「仅改自己 stash 的文件」听起来
  安全，但写回会改变 worker 已判产物；首版只判不写，红则留 worktree 给人/下一轮。
- 不为其他提交路径（steward/merge）接门——它们走 PR/快照流水线，已有 CI 兜底。

## Decisions

**D1：纯函数 `collectorGatePlan({ files, hasBiome })` → `{ biomeFiles, locales }`。**
`biomeFiles`：按 `lint-changed.mjs` 同款口径（CODE_EXT 且 CODE_PATH/`scripts|test|e2e/` 前缀）
过滤后的文件列表；`locales`：`files` 任一命中 `web/src/locales/` 或 `app/src/i18n/` 为 true。
`hasBiome=false` 时 biomeFiles 非空仍返回——由调用方把「缺 biome」判为门失败并点名，
与 `lint-changed.mjs:166-175` 的响亮失败一致。理由：口径不在两处各写一份；`isCode` 的
正则从 `lint-changed.mjs` 无法 import（脚本顶层有副作用），所以在新模块里复制并注释
「与 scripts/lint-changed.mjs:31-32,137-142 同步」。

**D2：`commitDelivery` 在 `git add` 之前跑门。**
顺序：`planDeliveryCommit` → **repo gates** → `git add` → `git commit`。失败返回
`{ committed:false, reason:"repo_gate_failed", gateOutput }`；不 `git add`（worktree 脏
但未暂存，人可直接 `biome check --write` 后重跑）。exec 注入沿用 `commitDelivery` 现有
`exec` 参数，测试可注入假 exec。

**D3：门的执行命令与 cwd。**
`exec("node", [path.join(REPO,"scripts","lint-changed.mjs"), "--files", ...biomeFiles], { cwd: worktree })`；
locales 同形。`lint-changed.mjs` 内部以 `path.resolve("node_modules/.bin/biome")` 找 biome
（`:165`），所以 cwd 必须是 worktree（worktree 有自己的 node_modules 符号链或共享安装）。
超时 120s，与其它 gate 调用一致。

**D4：失败语义 = 不提交，但大声。**
返回 `repo_gate_failed` 是新的 `reason`；调用点 `:3199` 已有 `git_failed`/`status_failed`/
`detached_head` 三个大声分支（`:3210-3219`），新增一条同形分支打印 lint 输出尾 5 行。
卡状态不回退（gate 已 pass），下一轮 rework/dispatch 会重跑。

## Risks

| Risk | Mitigation |
|------|------------|
| collector 变慢 | 只判本卡白名单内文件；biome 单文件毫秒级 |
| worktree 无 node_modules → 门恒红 | `lint-changed.mjs` 已明确定义该情形 exit 1 并给人两条修法；collector 如实报，不静默放行。worktree 由 dispatch 建时可共享主仓 node_modules（实测 `paas-tide-b3-*` worktree 均有 node_modules 符号存在） |
| 口径漂移：新模块复制 isCode 正则 | 模块头注释点名同步源（`scripts/lint-changed.mjs:31-32,137-142`）；测试固定三例（代码/文档/locales）防呆 |
| 既有测试以源码锚点断言 commitDelivery | 保持 `: commitDelivery({` 调用点文本在 settle 分支之上不变（`scripts/test-auto-regate.mjs:234-237`、`scripts/test-tide-regate.mjs:120` 均按该字面量定位）；门代码插在 `commitDelivery` 函数体内部，不动调用点 |

## Migration

无迁移：无违规时输出不变；首个触发的卡会停在 `repo_gate_failed` 并点名违规文件，人/下一轮
修掉后照常提交。无 schema/状态字段变更。
