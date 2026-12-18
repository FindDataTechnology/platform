# steward merge — BLOCKED(no-admit)

- 卡：`bl-platform-idp-degraded-boot--merge`（role=tide-steward）
- 波次：`backlog-1797525331735-w4v8tp`
- 时间：2026-12-18（第 2、3 轮复跑门，结果一致：exit 1，missing 三段不变）
- worktree：`/Users/chengsishi/finddata/paas-tide-drive-platform-idp-degraded-boot-wt`
- HEAD：`9acf32d41ae1dcea5354ad9d980967b949b3c812`（未变）
- 分支：`drive/platform-idp-degraded-boot`

## 门：admit 读面拒绝

复跑命令：

```sh
node scripts/tide.mjs admit --change platform-idp-degraded-boot --json --db /Users/chengsishi/.facet/tide.db
```

结果：exit 1，`ok: false`。missing 三段（原文）：

```
"missing": [
  "bl-platform-idp-degraded-boot--1.1:gate",
  "bl-platform-idp-degraded-boot--review-verify:review",
  "verify"
]
```

证据原文要点：

- implement[0]：`bl-platform-idp-degraded-boot--1.1`，status=`ready`，gate=`unknown`，ciOnlyUnknown=`true`（CI-only unknown，未升 pass）。
- review[0]：`bl-platform-idp-degraded-boot--review-verify`，verdict=`block`。reasons 原文：「更正上一行 r4：server.js:384 的 /api/health 在 auth 关闭拓扑(AUTH_MODE!=logto 时 ctx.logtoAuth=null、register 不调用)是唯一活路由，属有意兜底、非死代码，撤回该条；r1 硬约束② 交付不在任何提交 — HEAD=9acf32d41=ori…」——前一句撤回一条误报，后一句「交付不在任何提交」仍未消。
- verify[] 为空，`verifySource: "missing"`；`envGatedPending: []`，`nextActions: []`。

own-row 例外不适用：例外仅当唯一缺口是本卡 `--merge:review` 行；本轮该行根本不在 missing，另有两个真实缺口。

## 本回合动作

无合并 commit、无 openspec validate/archive、无 push。

第 3 轮发现并记录：本 worktree 处于**他方未完成的合并**中（`MERGE_HEAD=4a0e39c1d…`，`Merge remote-tracking branch 'origin/main' into drive/platform-idp-degraded-boot`），索引 938 个已暂存文件、3 个未解冲突：

```
openspec/changes/knowledge-standalone-deploy/tasks.yaml
openspec/changes/tide-session-budget-reap/tasks.md
openspec/changes/tide-session-budget-reap/tasks.yaml
```

因此 `git commit -- <path>` 被 git 以 `fatal: cannot do a partial commit during a merge` 拒绝；本文件已在磁盘并以 `A` 状态入索引（blob `b773fcc8`），但无法单独提交。按纪律不 abort 他方合并、不替他方解冲突、不整树提交 938 个外来文件。合并脚本第 2/8 步 clean guard 同样会在此状态 STOP。

## 解除条件（任一负责岗补齐后重开 merge）

1. `review-verify` 的 block 消掉并转 pass（尤其「交付不在任何提交」要变成真交付在分支提交上）。
2. `1.1` 的 gate 从 ciOnlyUnknown 转真 CI 绿 → pass。
3. `verify` 段补上真证据（CI 结论/真端点），`verifySource` 不再 missing。
4. **树必须先退出他方未完成的 origin/main 合并**（解掉上面 3 个冲突并完成该合并，或由该合并的发起方处置；steward 不替他方 abort/解冲突），否则 clean guard 与任何提交都会被挡。

重跑同一 admit 命令 exit 0 后，再跑 merge 回合脚本。

---

# 追加：波次 `backlog-1797531351719-2qeirv` 第 2 轮复跑（2026-12-18）

复跑命令与结果（rc=1，与上文一致）：

```sh
node /Users/chengsishi/finddata/paas-tide/scripts/tide.mjs admit --change platform-idp-degraded-boot --db /Users/chengsishi/.facet/tide.db --json
# RC=1；missing 仍为三段：
#   bl-platform-idp-degraded-boot--1.1:gate   (gate=unknown, ciOnlyUnknown=true)
#   bl-platform-idp-degraded-boot--review-verify:review  (verdict=block, id=2264 更正版判词=判据空心)
#   verify                                    (verifySource=missing)
```

own-row 例外仍不适用（缺的不是本卡 `--merge:review` 行）。

树状态复核实测：`MERGE_HEAD=4a0e39c1d1e7891a3265440be828bf0bba6f0b0d` 仍在；`git diff --cached --name-only | wc -l` = 939；未解冲突 3 个：

```
openspec/changes/knowledge-standalone-deploy/tasks.yaml
openspec/changes/tide-session-budget-reap/tasks.md
openspec/changes/tide-session-budget-reap/tasks.yaml
```

因此本轮仍无法单文件提交（partial commit during merge 被 git 拒绝）；按纪律不 abort 他方合并、不替解冲突、不整树提交。本 notes 文件为白名单内落盘交付，随该合并的发起方处置后自然进入分支历史。

解除条件：同上文四条（review-verify 转 pass、1.1 gate 转 pass、verify 补真证据、树先退出他方 origin/main 合并）。

---

# 追加：第 3 轮复跑（2026-12-18，续跑 r3）

复跑命令与真实输出（rc=1，与前两轮一致，三段 missing 不变）：

```sh
node /Users/chengsishi/finddata/paas-tide/scripts/tide.mjs admit --change platform-idp-degraded-boot --db /Users/chengsishi/.facet/tide.db --json
# ADMIT_RC=1
# missing: ["bl-platform-idp-degraded-boot--1.1:gate",
#           "bl-platform-idp-degraded-boot--review-verify:review",
#           "verify"]
# implement[0]: status=ready, gate=unknown, ciOnlyUnknown=true
# review[0]:    verdict=block（id=2264 更正判词：判据空心，tasks.yaml:22 负向对照复现）
# verify[]:     空，verifySource=missing
```

树状态实测（与 r2 相同，未被处置）：

```
HEAD=9acf32d41ae1dcea5354ad9d980967b949b3c812（未变）
MERGE_HEAD=4a0e39c1d1e7891a3265440be828bf0bba6f0b0d（他方 origin/main 合并仍在进行）
staged files: 939
unmerged: 3（均为白名单外）
  openspec/changes/knowledge-standalone-deploy/tasks.yaml
  openspec/changes/tide-session-budget-reap/tasks.md
  openspec/changes/tide-session-budget-reap/tasks.yaml
```

结论：`git commit` 仍会以 `fatal: cannot do a partial commit during a merge` 拒绝；合并脚本第 2/8 步 clean guard 同样会 STOP。本回合无 merge、无 strict、无 archive、无 push。own-row 例外仍不适用（缺的非本卡行）。

解除条件（不变，按序）：

1. 树先退出他方 origin/main 合并（3 个冲突解掉并完成，或由发起方处置；steward 不 abort/不替解）。
2. review-verify 的 block 转 pass（判据空心整改 + 交付真在分支提交上）。
3. 1.1 gate 从 ciOnlyUnknown 转真 CI 绿 → pass。
4. verify 段补真证据，verifySource 不再 missing。
