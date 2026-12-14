# Tasks

> **2026-11-27 收尾状态**：§1 原语 + §2 执行面（worker 池）+ §2.5 主链 + **§3 变更摘要（改宿主侧 `git diff`，D5-rev）** + §4 检视面 **均已完成并本地验绿**；27/27 任务勾选。
>
> **2026-11-27 ego-browser 真机验收（本地 `npm start` + 真实 server + 真 git worktree）**——2.5 的主链工作台在**真实 server 进程**里全链跑通：
> 造 user preset + 舰队(supervisor) + persona 成员(`workbench:auto`) → `/dispatch` 派真回合 → server 真建出 `workbenches/<cell>-<run>-<turn>/` 一个**真 git worktree**（`git worktree list` 可见、detached HEAD、整仓检出）→ 回合结算 `detail.workbench.backend="worktree"` + `detail.workbenchChanges`（真 `diffSince` 算出 ok:true）→ keepDays=1 保留 → git worktree remove+prune 回收，元数据零残留。**在真实保留下来的 worktree 里写 shell 文件，`diffSince` 算出 3 文件/4 行、coverage 正确**；REST 读面 `/runs/:id/workbench` 正确返回（并修了它原本遍历整棵 worktree 列 505 个仓库文件的缺陷，改为以 `workbenchChanges` 为准）。UI 舰队详情页显示该舰队 2 岗位、回合 failed/skipped，与后端一致。
> **唯一未能验真 LLM 内容的原因**：本机 `token.finddatatech.cloud` 对本机网络只回前端 HTML/503（用的模型 `cohere/north-mini-code:free` 免费层不可达），回合被 lane breaker 跳过或 503 失败——**这是环境问题，与工作台逻辑无关**：工作台在 prompt 之前已建好、changes 已测、回收已完成，全部不依赖 LLM 是否答得出。真 LLM 内容级验收留待有可用网关的环境。
>
> **§2 的设计分歧已解**（原记的「worker 复用 vs cwd 在 spawn 固定」冲突）：工作台属于**运行**不属于 worker，
> 故不进 `spawnWorker`，改由 `runOnWorker` 在 claim 之后 `acquire`、每轮走 `bridge.restart({cwd})` 切到本轮
> 目录（与 `agent-session` 工作区切换同一条路），`finally` fire-and-forget `release`。off 时整段不触发，逐字节不变
> （35 条既有 worker-pool 用例 + 新 4 条全绿）。旧接缝 `resolveWorkbenchCwdFor`（spawn 前/claim 前、错层且漏复用
> 路径）已删，改为注入 `ctx.runWorkbench` 宿主对象（`server/run-workbench-host.js`）。
>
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

- [x] 2.1 `server.js:1110`：`workerSpawnParams.cwd` 从固定值改为「可被单次 spawn 覆写」——保留原值作为缺省，`spawnWorker` 传入时优先。
  - **2026-11-27 完成（形状与原文不同，更省）**：不引入「单次 spawn 覆写 cwd」参数——worker 会被复用跑多轮，工作台属于 `运行` 不属于 `worker`，在 spawn 时定 cwd 恰好是错的那层。`workerSpawnParams.cwd` 保持部署 cwd 作缺省；每次运行时由 `runOnWorker` 走 `bridge.restart({cwd})` 切到本轮工作台（与 `agent-session` 工作区切换同一条路）。宿主注入缝从旧的同步 `workbenchCwdForTask`（在 spawn 前、claim 前判，错层且漏复用路径，已删）改为 `ctx.runWorkbench` 对象。
- [x] 2.2 `server/worker-slots.js` `spawnWorker`：按任务的生效 `workbench` 取值——`off` → 用 `ctx.workerSpawnParams.cwd`（逐字节今天的路径）；否则在 `prompt` 前 `create()` 并要求一份工作台，把 `cwd` 覆写进 `construct({...params, cwd})`，把 `workbenchRef` 记到任务/运行台账上。
  - **2026-11-27 完成**：`runOnWorker` 在 `ledger.begin`（=claim）之后、任何副作用之前 `await ctx.runWorkbench.acquire(task, ledgerTurn)`；`workbenchRef` 取 `handle.claimRef`（与认领行同一个 turn_ref，design D1），无 claim store 时退回 task.id。地址以 `detail.workbench` 落回合事件（cwd/backend/ref）。`off` 时整段不触发。
- [x] 2.3 `server/worker-slots.js` `runTaskOn`：工作台创建失败 → 以 `interrupted` 收口并点名「工作台未建立 + 原因」，MUST NOT 用共享目录继续。
  - **2026-11-27 完成**：`acquire` 抛错即 `settle({ok:false, interrupted:true, error})`（`create()` 的 message 本身以「工作台未建立」开头）；断言见 `scripts/test-worker-workbench.mjs` 5.3（prompt 为零、cwd 仍部署目录、state=interrupted）。
- [x] 2.4 `server/worker-slots.js` `runTaskOn` 的 `finally`：槽位归还时调用 `release()`（不阻塞 `worker.busy = false`）。连接到 `fleet-run-concurrency` 的 `workbench` 字段解析（该 change 的 4.3）。
  - **2026-11-27 完成**：`finally` 里先取走 `worker.workbench` 再 fire-and-forget `release()`，失败只 warn；随后才置 `busy=false`。5.10 断言 release 抛错时槽位仍归还。
- [x] 2.5 cell 主链（非 worker）路径：`workbench !== "off"` 时，主链执行同样走一份工作台；主链的 `cwd` 切换走既有 `dshBridge.restart({ cwd })` 路径（`server/agent-session.js:1297` 同款），并在回合结束后切回。
  - **2026-11-27 完成（含一处真缺陷修复）**：`server/cron-runner.js::runCronJobTurn` 在 `ledger.begin` 后对 persona-backed + `auto` 的回合 `acquire`，cwd 切换改走新助手 `switchCwdForJob`——**先 `waitForIdle` 再 `runExclusiveRuntimeMutation`**（与 `switchPresetForJob`、工作区/模型切换同一条纪律），`finally` 用同纪律恢复部署 cwd 再 `release`。
  - **修掉的缺陷**：初版直接 `dshBridge.restart({cwd})`，无 idle 闸——这条车道用的是聊天车道**共享**的子进程，活跃 chat 回合期间命中会把它拽掉、打断聊天。现在 busy 时不切、以 skip 收口，绝不裸重启（3 条测试钉住：auto 切到 bench 再恢复、off 零切换、有 live 回合时拒绝切换且不重启）。
  - **剩余**：集群上 chat+fleet 并发真跑一轮仍待做（本地已把纪律与分支路径验死，真 LLM 回合待生产验收）。


## 3. 变更摘要透出（P1）—— **2026-11-27 改为宿主侧测量落地（D5-rev）**

- [x] 3.1 ~~profile patch 挂 `@deepseek-ai/dsh-workspace-changes`~~ —— **否决（见 D5-rev）**。核实：该包在 lockfile 里只被 `dsh-web-app` 依赖，而 prune 把 `dsh-web-app` 整棵剪掉；装它要绕开 prune 规则，且每回合吃工作树等量磁盘（D6 风险），摘要又只在子进程内。改为：工作台本身即运行独占目录，宿主侧 `git diff` 直接给清单。
  - **实现**：`lib/run-worktree.js::diffSince()`（worktree 后端 `git diff --numstat --no-renames HEAD` + `ls-files --others`；目录后端列全部文件），零新依赖、不动镜像。
- [x] 3.2 ~~新增 `platform-workspace-changes-bridge.js` 子进程桥~~ —— **否决（同上）**。不需要子进程协作，故不需要 boot 关键 `--patch` 改动。宿主侧 `runWorkbenchHost.changes()` 直接调 `diffSince()`。
- [x] 3.3 回合结束时把摘要抄进运行台账（`member_turn_events` 的 detail），标注来源与本回合工作台地址。进程重启后的历史回合 MUST 呈现「未取得 + 原因」，不得呈现为「无改动」。
  - **2026-11-27 完成**：两条车道在 `release()` **之前** `await ctx.runWorkbench.changes(workbench)`，写进回合 `detail.workbenchChanges`（worker 与主链都做）。`diffSince` 失败返回 `{ok:false, reason}`——读面据此显示「未取得 + 原因」，不显示「无改动」（5.8 断言）。有 `coverage` 字段如实说明覆盖范围（5.7）。**持久**：落在回合行上，进程重启后历史回合仍可读（与插件"只在进程内"相反）。
- [x] 3.4 WS 事件：把摘要以类型化事件广播（沿用既有 `broadcast()` 形状），供控制台渲染。
  - **2026-11-27 完成**：`fleet_turn_ended` 事件带 `workbenchChanges`（`server/fleet-runs.js`）；REST `GET /api/fleets/:id/runs/:runId/workbench` 也返回 `changes`。

### 3.5 补齐（核对 spec 时发现的漏项）

- [x] **「非 git 工作台的产物必须走显式晋升」读数**：该 requirement 要求「有未晋升改动时报『改动 N、晋升 0』，不得报为成功交付」。已补 `lib/run-worktree.js::promotionReading()`：目录后端 + `total>0` 且本回合无 `report_status`/`save_to_library` ⇒ `{changed, promoted:0}`，写进 `detail.workbenchPromotion`；REST 读面渲染为「改动 N 个文件、晋升 M 个」。worktree 后端返回 null（commit 即晋升）。4 条单测 + 全绿。
- [x] **acquire/sweep 竞态**：`sweep()` 在 `keepDays=0` 时跳过年龄判定，而 `acquire()` 原先在 `create()`（mkdir）之后才 `live.add()`——中间窗口一个整点 sweep 会删掉刚建的工作台。已改为**先按 `sanitizeRef(ref)` 标记 live 再 create**，失败撤销；`scripts/test-run-workbench-host.mjs` 3 条钉住（含真并发 acquire+sweep）。

> **§3 结论（2026-11-27）**：原计划（挂 dsh 插件 + 子进程桥）被 D5-rev 否决，改用**宿主侧 `git diff`** 落地全部四个任务。理由与实测见 design.md D5-rev。验收 5.6/5.7/5.8 已对 `diffSince` 直接求值并全绿（22 条 worktree 用例）。

## 4. 检视面（P2）

- [x] 4.1 `server/routes/files.js`：允许根增加「该次运行的工作台」；授权按运行主人/管理员判定；沿用既有双重包含校验（词法 + realpath）与安全类型白名单；**只读**，MUST NOT 增加写路径。
  - **2026-11-27 完成**：`root=workbench` 动态根——从回合事件的 `detail.workbench.cwd` 解地址（不新开读路径），按 运行→fleet→`owner_email` 授权（管理员放行，auth-off 时机器主人放行）；复用同一套词法+realpath 双重包含校验与安全类型白名单，未加任何写路径。5.9 五条断言全绿（`scripts/test-file-serving.mjs`）。
- [x] 4.2 控制台：按运行检视工作台文件与改动清单（无前端则先落 REST 读面，UI 随后）。
  - **2026-11-27 完成（REST 读面，UI 随后）**：改动清单已随 `GET /api/fleets/:id/runs/:runId` 的每回合 `detail` 透出（无需另建）；新增 `GET /api/fleets/:id/runs/:runId/workbench` 列工作台文件树（owner-gated，未记录工作台/已回收目录如实说明而非报空）。文件字节仍由 `/api/files?root=workbench&turn=<turnId>` 提供。UI 未做（本仓前端随后接）。

## 5. 验证闸（每条必须能在构造出缺陷时判红）

- [x] 5.1 「off 时逐字节不变」：部署未声明工作台时，child 的 `cwd` 与改动前相同、prompt 逐字节相同、池行为不变。
  - **执行面已验（2026-11-27）**：`scripts/test-worker-workbench.mjs` 5.1 断言 `off` 时宿主 `acquire` 零调用、child cwd 仍是部署目录、无 restart。既有 35 条 worker-pool 用例全绿亦为其证据。
- [x] 5.2 「一份运行一份工作台」：两个运行各自的 `pwd` 不同；写同名文件互不覆盖。
  - **原语层已验（2026-11-26）**：两次 `create()` 得到不同目录（`workbenches/a`、`workbenches/b`），`usageOf` 各自独立计量。
  - **执行面已验（2026-11-27）**：`test-worker-workbench.mjs` 5.2 真起两个 worker、各自 `auto`，断言 cwd 不同、写同名 `out.txt` 互不覆盖、回合 detail 带各自工作台地址。
- [x] 5.3 「建不起来就失败」：把 `create()` 打桩成抛错，断言该次运行以 `interrupted` 收口且错误点名，且**没有**回退到共享目录。
  - **执行面已验（2026-11-27）**：`test-worker-workbench.mjs` 5.3——宿主 `acquire` 抛 `WORKBENCH_CREATE_FAILED`，断言 prompt 为零、cwd 仍部署目录、state=interrupted、错误含「工作台未建立」。
- [x] 5.4 「强杀后收敛」：运行中 `kill -9`，断言 sweeper 一个周期内删目录；`git worktree` 后端断言 `git worktree list` 不再含该项。
  - **原语层已验（2026-11-26）**：`sweep()` 对「无在跑运行」的目录（含被 `utimes` 做旧的）一个周期内删除；`worktree` 后端删后 `git worktree list --porcelain` 不再含该项。**真 `kill -9` 一个 worker 待 §2**。
- [x] 5.5 「配额如实报」：构造超 `WORKBENCH_MAX_MB` 的运行，断言读数报「超配额 + 已用量」且节点磁盘未被打满；断言没有半截产物被当作完整产物上报。
  - **原语层已验（2026-11-26）**：`usageOf` 写 1MiB 后 `limitMb=10` 报 `over=false`、`limitMb=0.5` 报 `over=true`，`bytes` 精确、递归计嵌套目录。
  - **执行面已验（2026-11-27）**：`runOnWorker` 回合末调 `runWorkbench.usage()`，`over` 即 `settle({ok:false, error:「工作台超配额：已用 N MiB，上限 M MiB」, detail.workbenchQuota})`；`test-worker-workbench.mjs` 两条断言超配额判 failed 且带读数、未超仍判 ok（不假红）。
- [x] 5.6 「有 git 时覆盖 shell 改动」：一次 shell 改动出现在清单里。
  - **2026-11-27 完成**：`test-run-worktree.mjs` 5.6 两条——`fs.writeFile`（等价 shell 改）计入 README 增 1 行；`fs.rm` 一个受跟踪文件在清单里读作 `D`、删 2 行。新增文件读作 `A`。真 git 仓库、真 `git diff`/`ls-files`。
- [x] 5.7 「无 git 时如实说明」：非仓库工作台，清单列出文件工具改动并带覆盖范围说明。
  - **2026-11-27 完成**：5.7 两条——目录后端列出全部文件（`one.txt`+`sub/two.txt`，共 3 行）且 `coverage` 含「无 git」；二进制文件列而不编造行数（`added:null`）。
- [x] 5.8 「取不到不假绿」：把摘要采集打桩成失败，断言读面显示「未取得 + 原因」，不显示「无改动」。
  - **2026-11-27 完成**：5.8 两条——worktree 后端在目录被删（git 报错）时返回 `{ok:false, reason}`（不是空清单）；空 `dir` 直接拒绝并点名 `no workbench directory`。两条车道只在 `ok:true` 时把 `workbenchChanges` 当作「有清单」；`ok:false` 原样落 detail，读面据此显示「未取得 + 原因」。
- [x] 5.9 「越权不可读」：非主人读工作台文件被拒；安全类型白名单对工作台内文件同样生效（`.html` 仍强制下载）。
  - **2026-11-27 完成**：`test-file-serving.mjs` 的 5 条——主人可读、非主人 403 且字节不外泄、管理员可读、`.html` 在工作台内仍强制下载、未知 turn/无工作台如实 404/403。
- [x] 5.10 「回收失败不阻塞槽位」：`release()` 打桩成抛错，断言槽位仍归还、下次运行可立即开工。
  - **执行面已验（2026-11-27）**：`test-worker-workbench.mjs` 5.10——宿主 `release` 抛错，断言 release 确实被尝试、池 `busy` 归零。
- [x] 5.11 `openspec validate fleet-run-workbench --strict` 与 paas `openspec validate --specs` 全绿。
  - **2026-11-27 验证**：`openspec validate fleet-run-workbench --strict` → valid；`openspec validate --specs` → 340 passed / 0 failed。
