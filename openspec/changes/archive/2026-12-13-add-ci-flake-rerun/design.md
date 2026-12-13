# Design: add-ci-flake-rerun

## Context

- `scripts/tide-ci-reader.mjs:10-11`：launchd 每 ~20min 读一次公开快照的最新提交，全体 check-runs 判定红/绿；`scripts/tide-ci-reader.mjs:32` 状态文件 `~/.facet/ci-reader-state.json`（`processed` 集有界最后 100 条）。
- `scripts/tide-ci-reader.mjs:62-73` checkRunsOf 只读 name/status/conclusion，cancelled 被当 routine lifecycle 排除在红判定之外；红路径（`:120-140` 即 `!checks.green` 分支）立即对每张 ready 卡写 `task.ci_red` 并 exit 1——全文件无任何 rerun 步骤。
- 实测 2026-12-13 `gh run list`（`--limit 40 --json name,conclusion,createdAt,attempt`）：最近 12 刀 `CI` run 9 刀 conclusion=failure，且全部 run 的 attempt 为 1——GitHub 侧从不自动 rerun，红一落就是终判。
- 缺席证明：在 origin/main（444987dd503bd3bfa945b7b2234c8c3397cca550）上 `git grep -n "gh run rerun"` / `"rerun --failed"` / `"rerun-failed"` 命中仅存在于文档与 memo 散文（`docs/registry-maintenance.md` 等），没有任何 workflow、脚本或读面逻辑引用该命令——不存在任何自动 rerun 机制。
- GitHub Actions 没有「失败自动 rerun failed jobs」的 workflow 级触发键（不存在 `on-failure` rerun 键），因此唯一诚实路径是读面守卫：读面已经独占红判定。
- 语义来源（memo §B2，`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:30-34`）：本 change 采纳其「make-public-snapshot 后接守卫：run 红时先自动 `gh run rerun --failed`，仍红才判真红」分支。

## Goals / Non-Goals

**Goals:**

- 首试即红且尚未 rerun 过的 run，红判定前自动 rerun 一次；rerun 后仍红才产出 `task.ci_red`。
- flake 类红不再产生「真红」判词，真红判定语义不变。
- 决策逻辑纯函数化，可被 `node --test` 直接覆盖；失败红与成功/取消/跳过/中性严格区分。

**Non-Goals:**

- 不改任何 GitHub Actions workflow YAML（GitHub 无对应原生触发键）。
- 不引入新状态文件/新数据库表（复用既有 state 的 seen 集加 `rerun:` 标记）。
- 不做 rerun 次数超过一次的策略、也不做按 workflow/按 job 的细化选择——memo 明确 1 次。
- 不为 rerun 通过的快照做额外收口动作（rerun 通过即绿，走既有 green 路径）。

## Decisions

**D1：纯决策函数 `decideRerun({ runs, seen })` 放新文件 `scripts/lib/ci-rerun.mjs`。**
输入 `runs: [{name, status, conclusion, runId}]`、状态文件的 `seen` 集（已含 `rerun:<runId>` 标记者），输出 `{ rerun: [runId...], reason }`。触发条件：`status === "completed" && conclusion` 不属于 success/skipped/neutral/cancelled，且 `runId` 不在 `seen` 的 `rerun:` 集内——每个 run id 至多一次。空集返回 `{ rerun: [], reason: "no-first-attempt-failures" }`。

- 理由（不可协商的架构约束）：`scripts/tide-ci-reader.mjs` 底部 `process.exitCode = main();` 在 import 时即执行——纯逻辑若留在 reader 内，`node --test` 一 import 就起进程、写库、跑 gh。把 decision 放新文件，测试即可只 import 该函数而零副作用。
- 备选（否）：把 runner 逻辑塞进 `checkRunsOf` 再测其副作用——否决理由：副作用不可测，且决策与执行混在一个函数里。

**D2：reader 红路径在写 `task.ci_red` 之前接守卫。**
`scripts/tide-ci-reader.mjs:120-140` 的红分支：调用 `decideRerun`（runId 从 `checkRunsOf` 取），若返回非空 runIds，逐个执行 `gh run rerun <runId> --failed`，把 `rerun:<runId>` 写进 state（走既有 `writeState`），打印 rerun 了什么，本轮 `return 0`——快照在等 rerun，不判红、不写 `task.ci_red`、不写 `red:<sha>`。下一轮 20min 轮询重新读同一 sha：rerun 后仍失败，`seen` 里已有标记，决策返回空，红分支按现状执行（`recordCiRed` + exit 1）——真红判定一字未动。

**D3：`checkRunsOf` 增取 workflow run id。**
`scripts/tide-ci-reader.mjs:62-73` 现只取 name/status/conclusion；check-run 的 `details_url` 形如 `https://github.com/<owner>/<repo>/actions/runs/<id>/...`，从该字段抽出 `<id>`（已有 `--jq` 输出可直接加 `_details_url` 一列，解析在客户端做）。cancelled 判定不动——cancelled 永远不得进 rerun 目标（它是被取代的快照，rerun 它无意义）。

**D4：`--dry-run` 纯决策零副作用。**
`gh run rerun` 一条不执行、`writeState` 一个字节不写；只打印「would rerun <runId>」。与 reader 既有 dry-run 语义对齐（`:35` `dryRun` 变量已对红分支做同样门禁）。

## Risks

- **真红被 rerun 一次烧掉一轮 CI**：rerun 给真正坏的东西多跑一轮（memo 限额：1 次，仅失败 job）。缓解：decision 天然封顶一次，attempt≥2 的真红按原样进红分支。
- **rerun 可能把确定性失败暂时扮成绿**：rerun 通过的结果就是快照的真实状态（树就是那棵树），最终判词仍按 red/green 原义执行；原始失败留在 `gh run view` history 里可追。缓解不是过滤掉判词，而是原判词记录在 git/gh 历史，rerun 只是快照的再读。
- **首个上线环境没有 gh auth**：`gh run rerun` 失败时该 run 走原红路径（decision 返回空），reader 保持现状——迁移不依赖任何新环境。

## Migration

无现有行为迁移：真红判定、state 去重、cancelled 排除全都不动；唯一的顺序变化是「红判定」从「check-runs 一读即判」变为「首读→decideRerun→（可能）rerun→下一轮再判」。部署即新增文件 + reader 接线；旧 state 的 `processed` 集对新 runId 天然不含 `rerun:` 标记，全部当作首试——首次运行时最多一次性对存量红 run 补 rerun，无破坏。