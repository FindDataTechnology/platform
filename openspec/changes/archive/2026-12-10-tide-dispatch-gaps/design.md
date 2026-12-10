# Design

## Context

See proposal.md — Why. 一手事实(2026-12-10 实测 `openspec/changes/` 27 条在途):

- tide 派发粒度 = **整 change 一张卡**(`tide-run-backlog --changes a,b` → 每 change 一 worker,见 `scripts/tide-run-backlog.mjs` 的 `promptFor`/`buildTideTaskCard`)。没有逐 task 派发。
- 真实 backlog 的 open task 大半是 env-gated:`runtime-profile 3/3 tail`、`add-self-hosted-ota 2/2`、`facet-mobile-dispatch 1/1` 等约 15 条 change 只剩纯真机/CI 尾巴;`add-payment` 8.x 要独立仓+真 usage 事件。
- 跨仓:`build-tide-pack-from-topology` 主体在 `~/finddata/fleet-packs`(独立 git 仓),change 自己要求"两仓成对、不单边落"。
- 在途冲突真撞过:`agent-session-supervisor` 的 `packages/facet-kernel/src/session-supervise.js` 已被另一会话在写(未提交)。
- gate 现有三态 `pass/fail/unknown`,`unknown` 永不记 pass(`server/tide-gate.js`)。**但没有"本轮不适用(真机尾巴)"这一态**——它现在被混进 unknown。

## Goals / Non-Goals

**Goals**
- 派发前**分类** change 的 open task 为 codeable vs env-gated,只把 codeable 编成 worker 判据。
- gate 对"真机尾巴未验"给 `env_gated_pending`(≠ pass,≠ fail,≠ unknown):不因尾巴判整卡失败,但绝不把尾巴算 pass。
- 跨仓 change 能派(逐仓子卡或强制成对),单边落 → blocked。
- 派发前探测在途冲突(脏/最近提交/外来分支),命中拒派点名。

**Non-Goals**
- 不改 tide 现有单仓 `--changes` 派发语义(增量,不破坏)。
- 不自动跨仓 merge;只确保成对或 blocked。
- 不改 gate 对 codeable 判据的 pass/fail/unknown 语义(它已正确)。

## D1. task 分类器(纯函数)

`classifyOpenTasks(tasksMd) → { codeable: [...], envGated: [...], unclassified: [...] }`

- 读 change 的 `tasks.md`,逐条 open task(`- [ ] x.y …`),按一组**可判定的关键词**标 env-gated:真机/模拟器/GitHub 公开仓 CI/CI 结论/nightly/真 runner/Maestro/集群/待真实 tag/独立仓/独立部署/生产存储/真 usage 事件/断言…真数。
- 其余归 codeable;命中但模糊(如"待环境")归 unclassified(默认按 codeable 派,但 prompt 里**明确点名**这条需环境自证,让 worker 如实标 BLOCKED 而非假勾)。
- **判据(必须会在真实数据上触发,负例自证)**:对当前 27 条 change 跑分类器,env-gated 应 ≈15 条只剩尾巴的 change 全进 envGated;agent-session-supervisor 的 29 条纯编码 task 全进 codeable(除 1 条 tail)。这是分类器"有区分度"的证据(见 tasks 6.1)。

## D2. gate 的 env_gated_pending

- 一个 change 卡携带 `codeableTaskIds` / `envGatedTaskIds`(D1 产出)。
- gate 的 acceptance 只验 codeable 那部分;env-gated 不在本轮验。
- 结果:若 codeable 全 pass 且**只剩 env-gated 未验**,gate verdict = `env_gated_pending`(新第四态,满足"三态 + 本轮不适用")。合并准入:conductor 可据此**逐步推进**(codeable 已验可合;env-gated 列成后续真机清单),而不是被尾巴卡死或假 pass。
- **诚实铁律**:env_gated_pending **不记 pass**;env-gated 的 task 在 tasks.md 里**保持未勾**,由真机轮去勾。gate 只是不再因它判整卡 fail。

## D3. 跨仓派发

- change 卡可声明 `repos: [{ id, path, fileWhitelist, branch }]`(或从 tasks.md 的 `fleet-packs/…` 路径前缀推断)。
- 派发两种合法形态:
  - **(a) 逐仓子卡**:`tide dispatch --changes X --repo <r1>` 再 `--repo <r2>`,两子卡共享一个 `pairId`。
  - **(b) 成对门**:一张父卡,子卡全 `pass` 才父卡 `pass`;**单边 commit 推了、另一边没推** → 父卡 `blocked`(reason `unpaired_cross_repo`)。照 change 自己的"不单边落"要求。
- 单 repo change 不受影响(无 `repos` 声明 = 单仓)。

## D4. 在途冲突探测

`checkRepoInFlight(repoPath) → { dirtyFiles, recentCommitMins, branch, foreign }`

- 派发前跑;**命中即拒派并点名**(不静默撞车):
  - `dirtyFiles > THRESHOLD`(默认 10) 或
  - `recentCommitMins < RECENT`(默认 120min) 或
  - `branch` 不像调用方起的(`--expect-branch` 给了且不匹配)
- 命中 → 抛结构化错误 `REPO_IN_FLIGHT: <repo> 有 N 脏文件/最近 X 分钟有提交/分支 Y 非本调用`;调用方须显式 `--allow-in-flight` 才继续(像 AGENTS.md 的多会话裁决)。
- 这是**拒派**,不是回滚;已派出去的落在这条约束外(那是 dispatch 的并发上限问题,非本 change)。

## Risks / Trade-offs

- **分类器是启发式**(关键词):漏判/误判。缓解:unclassified 默认 codeable + prompt 点名;真实 backlog 上跑一遍把误判记进 notes(负例自证)。
- **env_gated_pending 第四态会改 gate 消费者**(conductor 的 merge 准入要认它)。缓解:默认仍要求"codeable 全 pass";第四态只是让尾巴不毒化整卡。
- **跨仓成对门复杂**:v1 先支持"逐仓子卡 + pairId 标记",自动成对门留后续;不引跨仓 merge 自动化。

## Migration

增量:`--changes` 单仓单卡照旧(无 `repos` 声明、分类器把纯编码 change 全归 codeable = 现行行为)。env_gated_pending 只在 change 真有 env-gated task 时出现。冲突探测默认开、`--allow-in-flight` 可绕。回滚 = 不传新标志 / 分类器关掉即回现状。
