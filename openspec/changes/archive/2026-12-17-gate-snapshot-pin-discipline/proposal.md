# 提案：gate-snapshot-pin-discipline

## Why

CI 判据可以被钉在任意一张「绿过」的快照上，而「这张快照包含被判的那一笔」从未被证明——三个
入口都只问「有没有 run」，不问「run 的是哪棵树」。

远端 main 上的字节（`gitee/main = 39434bb52`，`git ls-remote gitee refs/heads/main` 当日实测；
下文行号均取自 `git show gitee/main:<path>`，不是本地树）：

- `scripts/tide-regate.mjs:243-247` 的注释断言：`--ci-snapshot pins the judge to ONE public
  snapshot sha … "its CI is green" covers every collection sha below it`；`:248-267` 的实现只
  解析 slug、把短 sha 补成 40 位，然后 `buildGithubCiProbe({ slug, sha: snapFull })`——
  **没有一行证明 mergedSha 与快照基线的祖先关系**。
- `scripts/settle-collected.mjs:95` 把每一条 ready 卡都钉到同一张快照
  （`--ci-snapshot <snapshotFull>`），而被判提交是 `git log -1 HEAD -- openspec/changes/<change>/`
  （`:78-82`）。批量结算发生在合并之后、快照发生在合并之前，是常态顺序。
- `server/tide-gate-probes.js:415-425`（dispatch 回退）：被判 baseSha 无 CI 运行时回退到
  `gitee/main`，只要拿到 run 就采用；`server/tide-dispatch.js:333-340` 传入 `fallbackSha` 时
  同样不做关系判断。

负向对照（真实数据，本仓对象库，2026-12-12）：

```
$ gh api repos/FindDataTechnology/platform/commits?per_page=3 \
    --jq '.[] | "\(.sha[:9])\t\(.commit.message|split("\n")[0])"'
e294591eb	snapshot: paas gitee/main 2440f93fa
91acfac85	snapshot: paas gitee/main 4bdf6d295
893add895	snapshot: paas gitee/main bbfe21c43

$ git cat-file -t 2440f93fa
commit
$ git merge-base --is-ancestor d764789bf2c5a49e80551b548ece85b3c5f90981 2440f93fa; echo rc=$?
rc=1
$ git merge-base --is-ancestor 2440f93fa d764789bf2c5a49e80551b548ece85b3c5f90981; echo rc=$?
rc=0
```

最新一张公开快照（基线 `2440f93fa`）是今天的收集提交（HEAD `d764789bf`）的**祖先**：绿的是
更旧的那棵树，`base_of` 关系，证明不了今天收集的任何一笔（`4bdf6d295`/`bbfe21c43` 同判：
对 HEAD 反向 rc=0、正向 rc=1）。今天按 `settle-collected --snapshot <最新>` 结算一批 ready
卡，每张卡都会拿到一个属于**别的树**的绿，而 `--ci-snapshot` 会照单全收。

**判据红在哪（三臂都要在真实对象上可跑）**：

- `(judged=d764789bf, base=2440f93fa)` → `base_of`，不得 pass（今天的真实组合）
- `(judged=2440f93fa, base=2440f93fa)` → `equal`，可 pass
- `(judged=b40ebe6ff, base=2440f93fa)` → `covers`，可 pass（`is-ancestor` rc=0 实测）

## What Changes

- 新增纯判据 `server/tide-snapshot-pin.js`：`snapshotRelation({judgedSha, snapshotBaseSha,
  isAncestor})` → `equal | covers | base_of | unrelated | unproven`；
  `parseSnapshotBaseFromMessage(message)` 从 `snapshot: paas <ref> <sha>` 取基线 sha（ref 槽
  不参与判定）；`ciVerdictForRelation(relation, run)` 决定该关系下一条 CI 运行能否成为 verdict。
- `scripts/tide-regate.mjs`：`--ci-snapshot` 解析快照基线（`gh api …/commits/<sha> --jq
  .commit.message`，或显式 `--ci-snapshot-base <sha>`），要求 `equal|covers`；不成立/不可读
  → 退出码 2，点名两 sha，不写 `task.gate`、不结算。`scripts/settle-collected.mjs` 增加同名
  透传参数，批量结算可显式给出基线。
- `server/tide-gate-probes.js` + `server/tide-dispatch.js`：回退判据先证明 `base ≤ judged`，
  并把它标成 `relation:"branch_point"` 写进 ci evidence；关系不成立 → `unknown`（点名两 sha）。
- 快照钉子四元组 `{snapshotSha, snapshotBaseSha, judgedSha, relation}` 进 `task.gate` 事件的
  ci evidence。

## Capabilities

新增 capability `tide-gate-snapshot-pin`（ADDED 三条 Requirement）。不改
`tide-gate-electrification` 的 CI 桥接三条路径；只在其上追加「关系必须被证明」的一层。gate 的
四检、verdict 词表、`env_gated_pending` 语义一律不变。

## Impact

代码与测试（下列路径同时是白名单推导来源）：

```
server/tide-snapshot-pin.js
server/tide-snapshot-pin.test.js
scripts/tide-regate.mjs
scripts/settle-collected.mjs
scripts/test-tide-regate-snapshot-pin.mjs
server/tide-gate-probes.js
server/tide-gate-probes.test.js
server/tide-dispatch.js
```

规格与任务：
- openspec/changes/gate-snapshot-pin-discipline/specs/tide-gate-snapshot-pin/spec.md
- openspec/changes/gate-snapshot-pin-discipline/tasks.yaml
- openspec/changes/gate-snapshot-pin-discipline/tasks.md

不做（明确出界）：
- 不改快照生产端（`make-public-snapshot.mjs` / `publish-ci-mirror.mjs` 的提交消息形状已由
  `scripts/test-snapshot-message-map.mjs` 钉住）
- 不回溯重判已结算卡，不改 gate 四检与 verdict 词表
- 不在 gate 的常规路径新增 GitHub 调用（关系证明用本地 git 对象；只有读快照基线需要一次
  `gh api commits/<sha>`）

## Risks

- **把本来能绿的批判成 unknown**：关系证明要求 `J ≤ B`。若操作者先切快照后合并，整批 unknown。
  缓解：reason 点名「快照不覆盖收集提交——先合并再切快照，或显式 `--ci-snapshot-base`」；这是
  诚实的 unknown，不是回退到假绿。
- **读不到快照基线**（gh 未登录 / 快照首行不是 `snapshot: paas`）：按 `unproven` 处理（exit 2），
  reason 给两种补救。
- **branch_point 判据把并行改写暴露成 unknown**：这是想要的——那一笔本来就没有「被绿过的祖先」。
