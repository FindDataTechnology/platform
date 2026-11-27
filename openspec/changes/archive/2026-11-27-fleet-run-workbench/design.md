# Design

## Context

动机见 `proposal.md - Why`。塑造方案的现状事实（全部实读）：

| 事实 | 证据 |
|---|---|
| 每个 worker 是一个独立 child 进程，构造时可传 `cwd` | `server/worker-slots.js:106` → `construct({...})`；`dsh-bridge.js:199,213` |
| 该 cwd 经 initialize 成为 `session meta.cwd` | `dsh-sdk-jsonrpc-server/lib/index.js:221`；我方转交 `dsh-profile-template/platform-preset-bridge.js:290` |
| 所有 worker 今天共用一个 cwd | `server.js:1110` `workerSpawnParams = { cwd: bootWorkspace.path, ... }` |
| 单次运行已有稳定可寻址地址 | `lib/turn-claim.js:83` `turnRefFor({driver,source,runId,turnId})`；承载者标识 `cellSourceFor()` |
| dsh 已内置每回合变更摘要 | `@deepseek-ai/dsh-workspace-changes`：turn 首尾 git 快照 + 文件工具改动副本；无 git 时退化为仅文件工具改动；零 token 成本；需 `subprocess`，`dsh-base:220` 已挂 `dsh-subprocess-local` |
| 该插件由 dsh 的 web-app bundle 挂载，我方 profile 不装 web-app | `dsh-web-app/cordis.patch.yml:339`；`dsh-matrix/prune.json` 只删 `dsh-web-app` 与 `dsh-client-ui-*`，`dsh-workspace-changes` 包本身留下 |
| 镜像已装 git | `Dockerfile:42` |
| `/api/files` 已有双重包含校验（词法 + realpath）与安全类型白名单 | `server/routes/files.js` |
| 生产已有磁盘驱逐实祸两次 | CONTEXT/CLAUDE：「pod /tmp 大备份会触发驱逐」「cheap-7 单盘剩 4-5G」 |

## Goals / Non-Goals

**Goals**

- 每次运行一份独占工作目录，且「同一份工作台不被两个运行使用」是可验证的事实而非约定。
- 有 git 时零额外代码获得「产物 = 分支/commit」与「每回合逐文件改动」。
- 无 git 时契约相同，产物走既有晋升出口。
- 磁盘是可控的：单份配额 + 孤儿回收与创建同批上线。
- 未声明工作台时部署形态与今天逐字节相同。

**Non-Goals**

- 不实现「并行份数」的配置面与解析（那是同工作区根的 `fleet-run-concurrency`）。
- 不做 worktree 的合并/冲突解决——那是 git 的事，平台只呈现分支与变更。
- 不做代码评审、不做 PR 集成。
- 不改变聊天车道与用户工作区偏好。
- 不引入第三方 git 库；只用系统 git（`subprocess` 能力）。

## Decisions

### D1 · 工作台地址复用已有的 turn_ref，不新造地址

**选择**：工作台目录 = `<PLATFORM_DATA_DIR>/workbenches/<sanitized turn_ref>/`，与认领行共用 `turn_ref`。

**为什么**：`lib/turn-claim.js` 的 `turnRefFor` 已经是「跨承载者无歧义」的地址（`driver|source|run_id|turn_id`），且 `cellSourceFor` 已解决「两个 cell 上同名舰队」这一层。新造一个地址就制造第二份需要同步的真源——而 `agent-turn-claim` 的主规格要求「认领行、结果行与事件证据三者同一个键」。工作台作为第四格挂同一个键，是最省的。

**替代否决**：按 task id 命名（`cron-<taskId>` 是**每岗位**稳定、不按运行区分的，两个并行运行会撞）、按时间戳命名（不可寻址、无法反查是哪次运行）。

### D2 · 后端由「目标目录是否在 git 仓库内」自动判定

**选择**：
```
git -C <base> rev-parse --absolute-git-dir 成功 → worktree 后端
否则                                          → directory 后端
```
判定一次，缓存在部署配置里（工作区在运行期间不换）；判定失败按 directory 处理并记录一次 warn。

**为什么**：用户不该被问「这是代码还是日常事务」——这个判断平台能做且做得更准。且 dsh 的 `workspace-changes` 用的是完全同一套判定（`rev-parse --absolute-git-dir`，README 明确 git 2.13+ 且 macOS 的 developer-tools 桩不算），两边判定一致才不会出现「平台说是 worktree、变更摘要说没仓库」。

**替代否决**：让用户选后端（配置负担 + 选错就静默不隔离）；一律用目录（放弃 git 的合并与 diff 能力，而那正是「行业成熟方案」的全部价值）。

### D3 · 工作台创建在认领之后、第一个副作用之前

**选择**：`claim` 落库 → 创建/检出工作台 → `bridge.prompt()`。创建失败即 `interrupted` 收口，并点名「工作台未建立」。

**为什么**：与 `agent-turn-claim` 的 claim-first 同一条纪律。反过来（先建工作台再 claim）会在 claim 失败时留下一个没人认领的目录，正是孤儿回收要处理的垃圾；而先 claim 后建，失败时留下的是一个**有主的**失败运行，可被正常结算。

### D4 · worktree 生命周期由平台管，分支归属由使用者管

**选择**：平台负责 `git worktree add/remove/prune` 与目录回收；**分支本身不自动删除、不自动合并**。默认在 `detached HEAD` 上跑，除非运行声明了分支意图。

**为什么**：自动合并是产品判断（谁的改动覆盖谁），本变更不做；但「产物丢失」是硬伤。取法：在 detached HEAD 上运行、结束时不删分支——即每次运行把改动落成一个可由 `worktree` 目录内的 commit 指认的对象；平台负责把 commit 摘要放进运行台账，让使用者按引用取回。清理工作台目录前先 `git worktree prune`，使 `git worktree list` 不无限增长。

**替代否决**：每次运行一个命名分支（分支爆炸，且分支名要解决冲突）；跑完自动 commit + merge（把产品判断藏进基础设施）。

### D5 · 变更摘要用 dsh 内置插件，只补一层透出

**选择**：profile patch 增加一行挂 `@deepseek-ai/dsh-workspace-changes`；新增 `platform-workspace-changes-bridge.js` 把 `workspace/changes` 事件、`summary()` 与 `diff()` 透出到平台的 WS 事件与运行台账。

**为什么**：这是本变更里最该「不自己处理」的部分。该插件已经处理了：git 快照、无 git 降级、文件工具改动的全量副本、超过阈值不比较、二进制/NUL 字节、`/tmp` 排除、子模块 gitlink、性能上限（`diffTimeoutMs` 降级为整文件替换）。自己写一遍只会引入它已经踩过的坑。

**代价**：它的摘要只活在 Host 进程内、随 Session 释放而消失（README 明确）。所以**必须**在回合结束时把摘要抄进运行台账（持久），否则进程重启后历史回合的变更就成了「未取得」。这是本设计里唯一一处必须自己写的持久化，且必须诚实标注来源是进程内采集。

> **D5-rev（2026-11-27，实现期否决了原选择）**：**不挂该插件，改为宿主侧测量**。
> 读码核实后原选择的三个前提塌了：
> ① `@deepseek-ai/dsh-workspace-changes` 在 lockfile 里**只被 `dsh-web-app` 依赖**，而 `dsh-matrix/prune.json` 把 `dsh-web-app` 整棵剪掉——装它等于自己在 profile 里钉一个"只被已删包传递依赖"的孤儿版本，绕开 prune 的安全规则。
> ② 它每回合对工作树做 git 快照（无 `.gitignore` 时首快照≈工作树大小），正是 D6 的磁盘风险来源；而 §1 的工作台本身已是 `--detach` worktree，**工作树大小这层开销已经付过**。
> ③ 摘要只在子进程内，`workspace/changes` 事件只带一个 turn 号，要拿逐文件清单还得新增子进程桥（改最脆的 boot 关键 `--patch` 链）。
>
> 关键事实：**工作台就是这次运行的独占目录**——worktree 后端的 HEAD 就是运行起点，普通目录后端从空目录起步（`create()` 只 `mkdir -p`）。于是"这个运行改了什么"是**宿主侧本地可答**的问题：worktree 后端 `git diff --numstat --no-renames HEAD` + `ls-files --others`（含 shell 改动、增删、改名拆成一删一增）；目录后端列出全部文件（本运行产出）。已实测（`/tmp` 真仓库）覆盖 shell `rm`/`sed -i`、新增文件、删除。比插件还强：**有前后内容对比**（`diffSince` 可取任意文件两侧），且可对历史回合事后重算。
>
> 落点：`lib/run-worktree.js::diffSince()`（~120 行，零新依赖）+ `runWorkbenchHost.changes()` + 两条车道在 `release()` **之前**测量、写进回合 `detail.workbenchChanges`（`ok:false` = 未取得+原因，不显示为无改动）+ `fleet_turn_ended` WS 事件带该字段 + `GET /api/fleets/:id/runs/:runId/workbench` 返回。§3.1/3.2（挂插件 + 子进程桥）因此**取消**，§3.3/3.4 以宿主侧形态落地；§5.6/5.7/5.8 对 `diffSince` 直接求值。

### D6 · 配额与孤儿回收与创建同批上线

**选择**：`WORKBENCH_MAX_MB`（单份上限）与 sweep 周期进 P0，不进后续阶段。超限处置 = 使该次运行失败并如实报（不强杀截断，避免产出半截文件被当成完整产物）。

**为什么**：生产已两次因单盘余量被吃光触发驱逐（`pod /tmp 大备份会触发驱逐`、cheap-7 单盘 4–5G）。worktree 在**首次快照时会写入工作树大小的数据到会话临时目录**（README 明确：无 `.gitignore` 的仓库会吃掉与工作树等量的临时空间），这是比"我们自己的产出"更大的风险面。配额与回收必须在有人在生产上把 `workbench` 打开之前就位。

### D7 · 非 git 工作台的晋升走既有出口，不新造协议

**选择**：`artifact`（角色产物目录）、`report_status`（报数）、`save_to_library`（资源入库）三条既有车道即晋升出口。运行结束时若有未晋升改动，读数报「改动 N、晋升 0」。

**为什么**：晋升的本质是「什么值得留下」，那是业务判断；三条既有车道已经编码了这三类判断（产出物、结论、资料）。新造一个「晋升协议」只会多一份没人用的抽象。取「改动 N、晋升 0」这个读数，是因为不报会让"跑完了但什么都没留下"看起来像成功。

### D8 · `/api/files` 的检视按运行授权，不按目录开放

**选择**：工作台目录只对运行的主人/管理员可读；路径校验沿用既有的双重包含检查（词法 + realpath），把允许根从「workspace + uploads」扩为「+ 该次运行的工作台」，且**只读**。

**为什么**：工作台里可能有不该给同 cell 其他人的内容，而 `/api/files` 是唯一会把任意字节送回浏览器的路由。扩展它意味着沿用它的全部安全属性（安全类型白名单、`attachment` 强制下载、沙箱 iframe），MUST NOT 另开一条读取路径。

## Risks / Trade-offs

- **worktree 首次快照的空间开销** → D6：配额与回收与创建同批上线；`.gitignore` 缺失时首快照可能等于工作树大小，这必须计入配额，不能靠"我们的产出很小"来假设。
- **摘要只活在进程内** → D5：回合结束时抄进台账；进程重启后的历史回合显示「未取得」而不是「无改动」。
- **git 版本/degraded 环境**（macOS developer-tools 桩） → D2：判定失败按 directory 处理并 warn；不因「git 看起来在但没有真仓库」而让运行失败。
- **`/api/files` 扩大允许根是新攻击面** → D8：只读、双重包含校验、安全类型白名单不动、沙箱 iframe 不动；新根按运行授权。
- **槽位归还与工作台回收耦合** → 规格明确：回收失败 MUST NOT 阻塞槽位归还（槽位可用性优先，残留由 sweeper 收敛）。反过来会让一次删除失败冻结整个池。
- **与 `fleet-run-concurrency` 的验收耦合** → 两个 change 都要 P0 落地后，「K=2 各占一桌」才可验；单跑本 change 只验「一份运行一份工作台」与「off 时逐字节不变」。

## Migration Plan

```
P0  工作台原语 + 配额 + 回收（默认 off）
    - lib/run-worktree.js：判定后端、创建、回收、sweep、配额
    - worker-slots 接 cwd（workbench=off 走原路径）
    - WORKBENCH_MAX_MB / WORKBENCH_KEEP_DAYS / sweep 周期
    验收：off 时逐字节不变；开启后一份运行一份目录；kill -9 后一个周期内收敛；
          超配额如实报且不顶爆节点

P1  变更摘要透出
    - profile patch 挂 dsh-workspace-changes
    - platform-workspace-changes-bridge：WS 事件 + 回合结束时抄进运行台账
    验收：shell 改动进清单；无 git 时列出文件工具改动并说明覆盖范围；
          取不到时显示「未取得 + 原因」

P2  检视面
    - /api/files 允许根扩展（只读、按运行授权）
    - 控制台按运行检视工作台文件与改动
    验收：越权读被拒；安全类型白名单对工作台内文件同样生效

回滚：
  - 配置面：把 workbench 改回 off（分钟级）
  - 代码：P0/P1/P2 都在 off 时走原路径；回滚 = 默认值改回 off
  - 磁盘：误开后立即 `rm -rf <dataRoot>/workbenches/*` + `git worktree prune`
```

## Open Questions

- **worktree 的基分支**：默认在 `detached HEAD` 上跑，但「从哪个 commit 起」需要一个策略（当前 HEAD / 部署锁定 ref / 每次从远端拉新）。三种都可行，选哪种取决于使用者的工作流，可先取「部署锁定 ref，缺省则当前 HEAD」并留配置位。
- **`WORKBENCH_MAX_MB` 的默认值**：需要一个基于生产实测的默认（单 worker 137–200MB 是内存不是磁盘；磁盘侧要看单次运行典型产出）。可先用保守值上线再按读数调。