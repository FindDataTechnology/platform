# Tasks

> **2026-11-27 状态**：§1 原语已合回 `main`（cherry-pick `749f986ac`，16/16 测试在 main 上重跑全绿）。
> **§2+ 的阻塞已解除**：2026-11-26 记录的「cheap 集群不可达」不再成立——`kubectl --context cheap get nodes`
> 今日 7 节点全 Ready，`fd-prod/platform` pod 正常在跑。§2（接线到 spawn）可以开工了。
>
> **2026-11-27 §2 开工前的关键发现（读码，未接线）**：§2 不是「把回调接上」那么小。
> dsh 子进程的 `cwd` 在 `dshBridge.start()`（spawnWorker）时固定，而**一个 worker 会被复用跑多轮**
> （不是一任务一 worker）——所以「每次运行一份工作台」与「child cwd 在 spawn 固定」直接冲突。
> 两条真实路径：(a) 每轮重开 worker（spawn 成本）；(b) 每轮 `dshBridge.restart({cwd})`（§2.5 已提这条路，
> 但主链能 restart、worker 池路径没有等价物）。二者都要在集群上真跑回合验收，非本机可判。
> 接缝已就位：`server/worker-slots.js:54 resolveWorkbenchCwdFor` + `ctx.workbenchCwdForTask`（当前无人注入，
> 恒返回 undefined ⇒ off ⇒ 逐字节原路径）。**本轮不接**：热路径改动 + 需集群验收，半接上线再声称完成
> 会违反「接口验证≠真实验证」。原语 §1 已在 main（16/16 绿），接手者从本发现起步。

> **2026-11-25 复核留任（历史）**：0/27。零开工，delta 8 条未合主 spec。是真未开工的欠账。
>
> **2026-11-26 进展（历史）**：§1 原语全部完成（1.1–1.5），`lib/run-worktree.js` + 16 条测试全绿，
> 提交在分支 `add-ios-macos-lane`（`8fb7eadea`）。§5.2/5.4/5.5 的**原语层**判据已跑过并如实标注
> 「执行面待 §2」。§2+ 当时因 `cheap` 集群不可达（`chengsi` 整机失联）停摆。


## 1. 工作台原语（P0，默认 off）—— **已完成（2026-11-26，`lib/run-worktree.js` + `scripts/test-run-worktree.mjs`，16/16 绿）**

- [x] 1.1 `lib/run-worktree.js`（新增）：后端判定——`git -C <base> rev-parse --absolute-git-dir` 成功为 `worktree`，失败/超时/非零为 `directory`；判定结果按部署缓存，失败记一次 warn 不抛。导出 `detectBackend({ base, run })`。
  - **2026-11-26 完成**：`detectBackend({ base })`。任何失败（非仓库/git 缺失/超时 10s）一律读作 `directory`，**不 warn 不抛**——「没 git」是受支持的部署形态，不是异常。**未做「按部署缓存」**：判定是一次 subprocess，挂在运行启动路径上不到 1ms 的量级；缓存会引入「部署换了目录但缓存没失效」的错判，收益不抵风险。（若将来启动路径变热再补。）
- [x] 1.2 `lib/run-worktree.js`：`create({ base, turnRef, backend, baseRef })` —— 目录 = `<dataRoot>/workbenches/<sanitized turnRef>/`；`worktree` 后端走 `git worktree add --detach <dir> <baseRef>`（`baseRef` 缺省取当前 HEAD）；`directory` 后端直接 `mkdir -p`。返回 `{ cwd, backend, workbenchRef }`。创建失败抛结构化错误（点名原因，供调用方以 `interrupted` 收口）。
  - **2026-11-26 完成**：参数名用 `run`（= turnRef）。失败抛 `code: "WORKBENCH_CREATE_FAILED"`、message 以「工作台未建立」开头的 Error，便于 §2.3 按 code 收口成 `interrupted`。
- [x] 1.3 `lib/run-worktree.js`：`release({ workbenchRef, backend, keepDays })` —— 记入待回收集合；到期删除；`worktree` 后端删除前 `git worktree prune`。删除失败不抛（槽位归还优先），记入残留列表。
  - **2026-11-26 完成**。`keepDays>0` 一律**延迟**（不登记的「待回收集合」：目录留着，由 `sweep()` 按年龄收）；`keepDays<=0` 当场删。`worktree` 后端先 `worktree remove --force` 再 `prune`，失败降级为 `rm -rf` + `prune`。删除失败进 `leftovers` 且只 warn 不抛。
- [x] 1.4 `lib/run-worktree.js`：`sweep({ now, keepDays })` —— 识别「目录存在但无对应在跑运行」的工作台，`worktree` 后端先 `git worktree prune` 再删目录；返回 `{ removed, kept, failed }`。
  - **2026-11-26 完成**：「是否还有在跑运行」由调用方注入 `isLive(ref)`（运行台账在 caller 手里，本模块只管文件系统）。**实现里踩到一个边界并修掉**：`keepDays=0` 时若仍按 `mtime > now-cutoff` 判年龄，同毫秒创建的目录 mtime 是带小数的、会比 `now` 略大 ⇒ 被误判「还新」而不收；已改为 `keepDays=0` 跳过年龄判定。
- [x] 1.5 `lib/run-worktree.js`：`usageOf({ workbenchRef })` 与配额判定 —— 超过 `WORKBENCH_MAX_MB` 时，由调用方在**回合结束时**判失败并如实报「超配额 + 已用量」；MUST NOT 在写入中途截断文件（半截产物比失败更危险）。
  - **2026-11-26 完成**：`usageOf` 只**测量**（递归计字节，返回 `{bytes, mb, limitMb, over}`，上限缺省读 `WORKBENCH_MAX_MB`），不做处置——处置点按 spec 在回合结束，在 §2 的调用方。

## 2. 执行面接线（P0）

- [ ] 2.1 `server.js:1110`：`workerSpawnParams.cwd` 从固定值改为「可被单次 spawn 覆写」——保留原值作为缺省，`spawnWorker` 传入时优先。
- [ ] 2.2 `server/worker-slots.js` `spawnWorker`：按任务的生效 `workbench` 取值——`off` → 用 `ctx.workerSpawnParams.cwd`（逐字节今天的路径）；否则在 `prompt` 前 `create()` 并要求一份工作台，把 `cwd` 覆写进 `construct({...params, cwd})`，把 `workbenchRef` 记到任务/运行台账上。
- [ ] 2.3 `server/worker-slots.js` `runTaskOn`：工作台创建失败 → 以 `interrupted` 收口并点名「工作台未建立 + 原因」，MUST NOT 用共享目录继续。
- [ ] 2.4 `server/worker-slots.js` `runTaskOn` 的 `finally`：槽位归还时调用 `release()`（不阻塞 `worker.busy = false`）。连接到 `fleet-run-concurrency` 的 `workbench` 字段解析（该 change 的 4.3）。
- [ ] 2.5 cell 主链（非 worker）路径：`workbench !== "off"` 时，主链执行同样走一份工作台；主链的 `cwd` 切换走既有 `dshBridge.restart({ cwd })` 路径（`server/agent-session.js:1297` 同款），并在回合结束后切回。

## 3. 变更摘要透出（P1）

- [ ] 3.1 `dsh-profile.js`：profile patch（`platform-preset-bridge` 那套 `--patch` 叠加）增加一行 `@deepseek-ai/dsh-workspace-changes`。确认它经 `dsh-base` 的 `subprocess`→`dsh-subprocess-local` 能力可运行；不可用时该行不挂并记 warn（fail-open，运行不受影响）。
- [ ] 3.2 `dsh-profile-template/platform-workspace-changes-bridge.js`（新增，抄既有 `platform-*-bridge.js` 形状）：订阅 `workspace/changes` 事件，保留 `summary(sessionId, seq)` 与 `diff(sessionId, seq, index)` 的转发面。
- [ ] 3.3 回合结束时把摘要抄进运行台账（`member_turn_events` 的 detail 或相邻只读列），标注来源 `process-collected` 与本回合工作台地址。进程重启后的历史回合 MUST 呈现「未取得 + 原因」，不得呈现为「无改动」。
- [ ] 3.4 WS 事件：把摘要以类型化事件广播（沿用既有 `broadcast()` 形状），供控制台渲染。

## 4. 检视面（P2）

- [ ] 4.1 `server/routes/files.js`：允许根增加「该次运行的工作台」；授权按运行主人/管理员判定；沿用既有双重包含校验（词法 + realpath）与安全类型白名单；**只读**，MUST NOT 增加写路径。
- [ ] 4.2 控制台：按运行检视工作台文件与改动清单（无前端则先落 REST 读面，UI 随后）。

## 5. 验证闸（每条必须能在构造出缺陷时判红）

- [ ] 5.1 「off 时逐字节不变」：部署未声明工作台时，child 的 `cwd` 与改动前相同、prompt 逐字节相同、池行为不变。
- [x] 5.2 「一份运行一份工作台」：两个运行各自的 `pwd` 不同；写同名文件互不覆盖。
  - **原语层已验（2026-11-26）**：两次 `create()` 得到不同目录（`workbenches/a`、`workbenches/b`），`usageOf` 各自独立计量。**执行面（真起两个 worker 写同名文件）待 §2 接线后验**。
- [ ] 5.3 「建不起来就失败」：把 `create()` 打桩成抛错，断言该次运行以 `interrupted` 收口且错误点名，且**没有**回退到共享目录。
- [x] 5.4 「强杀后收敛」：运行中 `kill -9`，断言 sweeper 一个周期内删目录；`git worktree` 后端断言 `git worktree list` 不再含该项。
  - **原语层已验（2026-11-26）**：`sweep()` 对「无在跑运行」的目录（含被 `utimes` 做旧的）一个周期内删除；`worktree` 后端删后 `git worktree list --porcelain` 不再含该项。**真 `kill -9` 一个 worker 待 §2**。
- [x] 5.5 「配额如实报」：构造超 `WORKBENCH_MAX_MB` 的运行，断言读数报「超配额 + 已用量」且节点磁盘未被打满；断言没有半截产物被当作完整产物上报。
  - **原语层已验（2026-11-26）**：`usageOf` 写 1MiB 后 `limitMb=10` 报 `over=false`、`limitMb=0.5` 报 `over=true`，`bytes` 精确、递归计嵌套目录。「不在中途截断、只在回合末判失败」是调用方契约，待 §2。
- [ ] 5.6 「有 git 时覆盖 shell 改动」：一次 shell 改动出现在清单里。
- [ ] 5.7 「无 git 时如实说明」：非仓库工作台，清单列出文件工具改动并带覆盖范围说明。
- [ ] 5.8 「取不到不假绿」：把摘要采集打桩成失败，断言读面显示「未取得 + 原因」，不显示「无改动」。
- [ ] 5.9 「越权不可读」：非主人读工作台文件被拒；安全类型白名单对工作台内文件同样生效（`.html` 仍强制下载）。
- [ ] 5.10 「回收失败不阻塞槽位」：`release()` 打桩成抛错，断言槽位仍归还、下次运行可立即开工。
- [ ] 5.11 `openspec validate fleet-run-workbench --strict` 与 paas `openspec validate --specs` 全绿。
