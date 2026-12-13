# 审核记录 · facet-plugin-host

- 审核岗：tide-reviewer（只出结论，不改代码）
- 树：`drive/facet-plugin-h` @ `506e06a7fb3f3fc993295d5c6a817c02e553c4ed`（= 卡片基线；特性实现已在 `origin/main` 祖先链 `2e44ee74c`）
- 时间：2026-12-12T09:01Z

verdict: block

打回理由不是「还需要补文档」：delta 里有 2 条 Scenario 在最终树里没有实现，另有 2 个可复现的 must-fix 缺陷，且本次新增的 1 条判据没有进 CI。

## 一、逐条对拍（spec delta 是唯一契约）

| # | Requirement / Scenario | 判据（真实命令/文件） | 结论 |
|---|---|---|---|
| 1 | R1-1 合法插件声明 → 校验通过、装载后 `/audit/*` 可达 | `node --test test/facet-plugin-host.test.mjs` 1.1/2.1 组；install → `GET /audit/ping` 200 | 通过 |
| 2 | R1-2 `routes:["/api/tide"]` → 非零退出并指名冲突 | `facet plugin add <坏包>` → **rc=1**，输出 `facetPlugin.provides.routes[0]: route '/api/tide' is outside this plugin's namespace '/tide/' and it falls inside a core route namespace` | 通过 |
| 3 | R1-3 `contributes:["tool"]` → 沿用既有理由拒绝 | 测试 1.1 负例二断言 `contribution class 'tool' is not allowed` + `no MCP server key` | 通过 |
| 4 | R2-1 装载即生效（无重启） | 测试 2.1；3.1 真进程装 `packs/audit-ledger` 后 `/audit/events` 立刻 200 | 通过 |
| 5 | R2-2 禁用即摘面（404，不下沉 SPA），enable 恢复 | 测试 2.1/3.1；body 含 `is disabled`，`next` 未被调用 | 通过 |
| 6 | R2-3 半装回滚（落盘失败 → 注册表不动、无事件） | 测试 2.1：`plugins` 被占成普通文件 → ENOTDIR，list 空、`.staging/` 空、events 空 | 通过（该失败点在注册表提交之前） |
| 7 | R3-1 插件注册核心路由 `/api/packs` → 拒绝并指名 | 测试 2.2；`RESERVED_PLUGIN_IDS` + `CORE_ROUTE_PREFIXES` | 通过 |
| 8 | R3-2 卸载后核心健康（核心路由行为不变） | 判据在 `test/facet-plugin-host.test.mjs:798-811`，**但它是未提交改动**（`git diff` 15 行）；CI 跑的 blob `bc8cee63d` 不含这 15 行 | 部分：本地绿，无 CI 链 |
| 9 | R4-1 两宿主同核心；执行适配器各自是插件挂在 kernel harness | 单宿主；`pluginHarness` 无消费者（见 M3）；`session-routes.js` 仍只认 dsh | **未实现** |
| 10 | R5-1 一次 add + 一次 disable → 两条事件、字段齐 | 测试 2.3；事件序列 `add,disable,enable,disable,remove`，四字段齐全 | 通过（失败路径见 M2） |
| 11 | R6-1 tide-dashboard 首个插件；装 fleet pack 后 list 含之；三通道一致 | `grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → **0**；`grep -rn tide-dashboard packs/` → 空；`tasks.md:126` 5.1 仍 `[ ]` | **未实现** |

## 二、must-fix（每条带复现）

### M1 插件激活挂起会把整个 facet 卡在 listen 之前

- 位置：`facet/plugin-host.js:445-544`（`importer()` / `await impl.activate(...)` 无超时）；`facet/index.js:744-748`（`await pluginHost.open()` 在 `app.listen` 之前，try/catch 只能接住 throw，接不住永不 resolve）；`facet/plugin-host.js:600-604,773-775`（dispatch 每次请求 await 同一条 sync 队列）。
- 复现：插件入口导出 `activate: () => new Promise(() => {})`，装进空仓后跑 `host.open()`。
- 实测输出：

```
open(): STILL HANGING after 1501 ms
list: [ [ 'hang', 'enabled' ] ]
```

- 后果：进程永不 `listen`，核心面（含 `/api/tide/*`）全部不可达；已起进程里同类挂起会让该中间件之后的所有非核心请求永久排队。`facet/index.js:740-743` 的注释声称「measured … hung on it until timeout」已处理——代码里没有超时，注释与实现不符。

### M2 装载在审计写失败时会留下「已装但零事件」的半装插件

- 位置：`facet/plugin-host.js:671-691`（先提交注册表，再 `audit("add", ...)`）；`:390-397` `record()` 抛错不回滚；`:231-254` 写盘。
- 复现：`mkdir <root>/events.json`（让审计台账写不成文件）后 `install()`。
- 实测输出：

```
install THREW: EISDIR | EISDIR: illegal operation on a directory, rename '.../events.json.tmp-...'
list after failed install: [ [ 'audit', 'enabled' ] ]
events after failed install: 0
```

- 后果：直接违反 R2「失败 SHALL 回滚到装载前状态（不留下半装插件）」与 R5「MUST NOT 存在无事件记录的装载路径」——插件确实装上了、list 看得见，但没有任何 add 事件。

## 三、should-fix

1. **`remove --force` 跳过 disable**：`facet/plugin-host.js:735` `if (existing.state === "enabled" && !force) disable(id)`。实测 `remove(id,{force:true})` 后事件是 `add,remove`（无 `disable`），与 R2「remove SHALL 先 disable 再删资产」不一致。默认路径合规，force 是操作者显式越权，故列 should。
2. **surface-only 插件永远 `active:false`**：`facet/plugin-host.js:188` 用 `routes/adapters` 长度判 active。实测把 spec 里 tide-dashboard 的声明装上：`{"state":"enabled","active":false,"error":null}`——读面会把「正常」报成「没起来」。R6 的参考实现恰好是这种形状，先修语义再验收。
3. **审计「全量事件史」被 5000 条截断**：`facet/plugin-host.js:83,394`（`MAX_EVENTS=5000` 后 `slice`）。第 5001 条起静默丢最旧事件，无墓碑标记；R5 写的是「可列全量插件事件史」。
4. **`.lock` 无 owner/过期**：`facet/plugin-host.js:261-280`。写者被 kill -9 后 `.lock` 常驻，之后每次 `plugin add/disable` 等 5s 抛 `plugin store is locked by another writer`，只能人工 rmdir。
5. **`/api/plugins` 暴露绝对路径且不鉴权**：`facet/index.js:733-738` 返回 `root`（绝对插件仓路径）与 operator。`/api/mcp-catalog-sources` 也是公开面（既有模式），但那条面刻意不报路径；这里报路径是把部署目录布局给了未登录调用方。
6. **tasks.md 的 4.2 残留声明与树不符**：`tasks.md:119-122` 说 `packs/exec-k8s/exec-k8s-plugin.test.mjs` 没有 CI 车道；实际 `scripts/unit-shard.mjs:116-119` 已接，CI `unit (shard 6/8)` 日志有 `▶ packs/exec-k8s/exec-k8s-plugin.test.mjs` 并全绿。证据基被低估，需要更正（不影响代码结论，但影响 admit 读者对「有没有 CI」的判断）。

## 四、R4 为什么判「未实现」而不是「环境门」

- 核心里确实建了一个 harness registry：`facet/index.js:727` `const pluginHarness = createHarnessRegistry({})`，只传给 `createPluginHost`（`:730`）；`grep -rn pluginHarness facet/` 只有这两行，**没有任何路由/会话路径消费它**。
- 真正跑 hosted 会话的 `facet/session-routes.js` 自己建 registry（`:266`，只含 `dsh`），并在 `:234-235` 对 `harness !== "dsh"` 直接抛 `-32005`。
- 于是：装 `packs/proxy-local`（`manifest.json` 声明 `provides.exec:["local"]`）后，`host.harnessNames()` 有 `local`，但 `POST /api/session {harness:"local"}` 仍在 `session-routes.js:234` 被拒。tasks.md:94 的 verify「本地装该插件后执行链路可用」在最终树里不成立；delta R4「核心 MUST NOT 内置任一执行形态」也不成立（dsh 是硬编码的）。
- 这处接线在 `facet/session-routes.js`（本波次白名单外）——但白名单是施工约束，不是 spec 的豁免；要么补接线，要么把 delta 的 R4 收缩为「机制骨架、未接生产车道」。

## 五、R6 为什么判「未实现」

- 兄弟仓 pack 真身存在（`../fleet-packs/tide/tide-coding-fleet/manifest.json`，26KB），`grep -c facetPlugin` → **0**；本仓 `packs/` 里 `grep -rn tide-dashboard` → **空**。
- `tasks.md:126` 5.1 至今 `[ ]`，notes 里写明缺的是「另一个仓加段 + 三通道真部署」。
- 测试 5.1 用的是临时目录里伪造的同形状声明——它证的是「校验与装载机制接受这个形状」，不是 Scenario 要的「装 tide-coding-fleet pack 后 list 含 tide-dashboard；三通道各打开一次功能一致」。delta 若按现状 archive，会把一条未落地的能力写进正式规格。

## 六、四约束复核

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | `git status`：`openspec/changes/.../{acceptance.yaml,tasks.md,notes/*}`、`test/facet-plugin-host.test.mjs`；另 `.facet-acp-sessions.json`（框架会话文件）。无白名单外代码改动 | 合规（建议 `.facet-acp-sessions.json` 不入提交） |
| 未跑全量测试 | 本机只跑单文件；但当前 HEAD `506e06a` **没有任何 CI run**（`gh run list` 按 headSha 过滤为空）。「交 CI」的现有证据只覆盖 main 的 `484c1848c` | 需在推送后补 CI，不能以「祖先链里有绿」代替 |
| 未合并 main | `git log --merges origin/main..HEAD` → 空；HEAD 领先 origin/main 2 个 docs 提交 | 合规 |
| 未 commit | 工作树有未提交改动（卡片要求 tide settles the turn） | 合规 |

工作区四条（persona）：

- **判据在真实数据上触发、有负向对照**：测试内负例齐全（包外 symlink、未声明面、ENOTDIR、覆盖核心路由）。但 tasks 自报的两处红控（注释中间件、墓碑投影）是自报，只读面无法复跑，未计入通过证据。
- **验证链到判定环**：3.1 到了 CI 日志（shard 6/8，30/30，含真进程）；exec-k8s 集群轮只有 notes 记录，本轮无 `cheap` 上下文未复核；R6 三通道无任何证据；本轮新增的 R3-2 判据不在 CI。
- **探针与定时读者**：只有 `/audit/ping` 探针（`packs/audit-ledger/facet-plugin/index.mjs:111`）；仓内对 `/audit/ping`、`/api/plugins` 的定时读取零命中（除测试与插件自身）——探针没有读者，闭环不成立。
- **抓数据走爬虫平台**：本 change 不涉及。

## 七、复跑命令与真实输出

```
$ node --test test/facet-plugin-host.test.mjs
ℹ tests 30   ℹ pass 30   ℹ fail 0   (1161ms)

$ node --test test/audit-ledger-plugin.test.mjs
ℹ tests 8    ℹ pass 8    ℹ fail 0

$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs
ℹ tests 16   ℹ pass 16   ℹ fail 0

$ openspec validate facet-plugin-host --strict
Change 'facet-plugin-host' is valid      rc=0

$ git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/plugin-host.js lib/plugin-contribution-spec.js
（零命中，rc=1）

# CI（main @ 484c1848c，run 48935049696，job "unit (shard 6/8)" = 150506242730）
[unit-shard] ▶ test/facet-plugin-host.test.mjs
✔ … 30 条全绿，含 ✔ 3.1 启动序列…
[unit-shard] ▶ packs/exec-k8s/exec-k8s-plugin.test.mjs
（同样全绿）

# CI 树里的文件与本树 HEAD 的 blob 相同（所以 CI 证的是「已提交的 30 条」，不含工作树新增 15 行）
gh api repos/…/contents/test/facet-plugin-host.test.mjs?ref=484c1848c → bc8cee63d2c48f12c6e90e68de92f65c497da0e2
git rev-parse HEAD:test/facet-plugin-host.test.mjs      → bc8cee63d2c48f12c6e90e68de92f65c497da0e2
```

补充：最新一次 main CI（`893add895`）红在 `unit (shard 4/8)` 的 `[acp] mapping: session/cancel`（60s 超时），与本 change 无关；不能拿它当本 change 的红。

## 八、审核结论

打回。最小放行条件（按优先级）：

1. 修 M1（激活/import 加超时与降级，或把 `open()` 移出启动阻塞路径）与 M2（审计失败回滚注册表与内容）；
2. R4 要么把 `session-routes` 接到宿主 registry，要么把 delta 收缩为「机制骨架」并删掉「两宿主同 core sha」的 Scenario；
3. R6 要么在 fleet-packs 加 `facetPlugin` 段并跑三通道，要么把 R6 从本 delta 移出另立 change；
4. R3-2 的新增判据提交并拿到 CI 绿；5.1/5.3 的勾选按实况再评。

---

# 第二轮审核（2026-12-12，波次 backlog-1797068298080-8o3hby）

- 树：`drive/facet-plugin-h` @ `506e06a7fb3f3fc993295d5c6a817c02e553c4ed`（=卡片基线；HEAD 是 origin/main 的祖先，插件实现 blob 与 origin/main 逐字节相同）
- 本轮独立复现，不沿用上一轮笔记的结论；上一轮两条 must-fix 仍然成立（下面给出本轮的真进程/真磁盘输出）。

verdict: block

## 逐条对拍（spec delta 唯一契约）

| # | Scenario | 判据 | 结论 |
|---|---|---|---|
| 1 | R1-1 合法声明 | `node --test test/facet-plugin-host.test.mjs` 1.1 组；CLI add 合法包 | 通过 |
| 2 | R1-2 无前缀/越界即红 | `facet plugin add` 坏包 → **rc=1**，`route '/api/tide' is outside this plugin's namespace '/tide/' and it falls inside a core route namespace` | 通过 |
| 3 | R1-3 tool 仍拒 | CLI → rc=1，`contribution class 'tool' is not allowed: plugin-native tools have no MCP server key…` | 通过 |
| 4 | R2-1 装载即生效 | 测试 2.1；3.1 真进程装入后 `/audit/events` 200 | 通过 |
| 5 | R2-2 禁用即摘面 | 测试 2.1/3.1（404 + `is disabled`，enable 恢复） | 通过 |
| 6 | R2-3 半装回滚 | 测试 2.1 只覆盖「落盘阶段失败」；**审计写失败时不留回滚** → M2，见下 | 不通过（R2 的「任一步失败」被 M2 打穿） |
| 7 | R3-1 覆盖核心路由被拒 | 测试 2.2 | 通过 |
| 8 | R3-2 卸载后核心健康 | 断言在 `test/facet-plugin-host.test.mjs:795-811`（工作树，15 行未提交）；CI 跑的 HEAD blob 不含 | 部分（本地绿，无 CI 链） |
| 9 | R4-1 两宿主同核心 / 核心只持适配器接口 | `grep -rn pluginHarness facet/` → 仅 `facet/index.js:727,730`（建了没人用）；`facet/session-routes.js:234-235` 硬拒非 dsh，`:266-268` 只注册 dsh | **不通过**（核心仍内置 dsh 执行形态） |
| 10 | R5-1 事件可查 | 测试 2.3 正常路径通过；M2 证明存在「已装但零事件」路径 | 不通过 |
| 11 | R6-1 tide-dashboard 首个插件 | `../fleet-packs/tide/tide-coding-fleet/manifest.json` `facetPlugin` 计数 **0**；`packs/` 内无 tide-dashboard 实现；测试 5.1 用临时目录伪造同形状声明 | **不通过** |

## Must fix（本轮实测）

### M1 插件 activate 挂起 → 真 facet 进程永不 listen（升级：不只 open()）

- 位置：`facet/plugin-host.js:526-541`（`await impl.activate(...)` 无超时）；`facet/plugin-host.js:599-604`、`:773-776`（dispatch 每次请求 await 同一条 sync 队列）；`facet/index.js:744-748`（`await pluginHost.open()` 在 `app.listen` 之前；try/catch 只接 throw）。
- 复现 A（真进程）：装一个 `activate: () => new Promise(() => {})` 的插件后启动 `node facet/index.js`，8s 后仍未输出 `listening on`，日志尾部：

```
Warning: Detected unsettled top-level await at file:///…/facet/index.js:745
  await pluginHost.open();
```

- 复现 B（已起进程）：先空仓 `open()`，另一写入者装入同款挂起插件，再 `dispatch({path:"/api/plugins"})`：

```
dispatch('/api/plugins') STILL HANGING after 2002 ms — core middleware never reaches next()
```

- 后果：核心全部 HTTP 面（含 `/api/tide/*`）不可达或永久排队。`facet/index.js:740-743` 的注释自述 2026-12-11 已「measured」这个挂起，但只加了 try/catch——接不住永不 resolve 的 Promise。注释与实现不符。
- 最小修：`open()` 不阻塞 listen（或 `Promise.race` 超时后降级并记 error）；`activate` 加超时。

### M2 审计写失败留下「已装但零事件」的半装插件（违反 R2 + R5）

- 位置：`facet/plugin-host.js:671-691`（先写注册表成功，再 `audit("add", …)`；audit 在锁外、失败不回滚）；`:390-397`（`record()` 抛错直接上抛）；`:712-729`（setState 先落 state 再 audit）；`:731-753`（remove 先删记录/资产再 audit）。
- 复现（`events.json` 被占成目录，等价磁盘满/EACCES）：`install()` 抛 EISDIR 后——

```
list after failed install: [ [ 'audit', 'enabled' ] ]
events after failed install: 0
```

- disable 同因抛 EISDIR 后 `stateOf()` 已是 `disabled`、事件 0；remove 抛 EISDIR 后资产与注册表记录已删、事件 0。R2 要求「失败回滚到装载前状态」，R5 要求「MUST NOT 存在无事件记录的装载路径」——两者都被打穿。
- 最小修：audit 与状态变更同锁、同一成功域；audit 失败回滚注册表与内容（或先写事件再提交指针，并把事件写失败当装载失败）。

## Should fix

1. **`remove --force` 跳过 disable**：`facet/plugin-host.js:735`。实测 `remove(id,{force:true})` 后事件 `[add, remove]`，与 R2「remove SHALL 先 disable 再删资产」字面不符。默认路径合规。
2. **surface-only 插件永远 `active:false`**：`facet/plugin-host.js:188` 只按 routes/adapters 判 active。实测按 spec 里 tide-dashboard 的形状安装 → `{"state":"enabled","active":false,"error":null}`；`facet/mcp-catalog-local.js:468-480` 会把「enabled 但 !active」判成 `failed`（reason「激活失败」）。R6 的参考实现恰好是这种形状，语义先改再验收。
3. **「全量事件史」被 5000 条静默截断**：`facet/plugin-host.js:83,394`（`MAX_EVENTS` 后 slice，无墓碑/计数）。R5 写的是「可列全量插件事件史」。
4. **`.lock` 无 owner/过期**：`facet/plugin-host.js:261-280`。预置一个 `.lock` 目录后 `facet plugin add` 等 5s 再失败，实测 rc=1：`plugin store is locked by another writer (/tmp/…/.lock)`；写者被 kill -9 后只能人工 rmdir。
5. **`/api/plugins` 暴露绝对路径且不鉴权**：`facet/index.js:733-738` 返回 `root`。同文件的 `/api/mcp-catalog-sources`（`:599`）刻意不报路径——这里把部署目录布局给了未登录调用方。
6. **tasks.md 的 4.2 残留声明与树不符**：`openspec/changes/facet-plugin-host/tasks.md:119-122` 说 `packs/exec-k8s/exec-k8s-plugin.test.mjs` 没有 CI 车道；实际 `scripts/unit-shard.mjs:116-119` 已声明该目录，CI run 48958330454 的 `unit (shard 6/8)` 日志有 `[unit-shard] ▶ packs/exec-k8s/exec-k8s-plugin.test.mjs` 并全绿。证据基被低估，需更正。

## 四约束复核

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | 工作树改动：`openspec/changes/facet-plugin-host/{tasks.md,acceptance.yaml}`、`test/facet-plugin-host.test.mjs`（白名单内）；另有 `.facet-acp-sessions.json`（框架会话文件，**不在白名单**，建议不随提交） | 代码合规；会话文件点名 |
| 未跑全量测试 | 本机只跑单文件（30/30）；新增 R3-2 断言未提交 → 不在 CI | 新判据无 CI（R3-2 只能算部分） |
| 未合并 main | `git log --merges origin/main..HEAD` 空；HEAD 是 origin/main 祖先（领先 0 / 落后 16） | 合规 |
| 未 commit | 工作树未提交 | 合规 |

工作区四条：判据有负例（CLI rc=1、ENOTDIR、包外 symlink、越界路由均实测）；验证链——committed 文件到了 CI（shard 7，30 绿），但 R3-2 新增判据与 R6 三通道、R4 生产会话道均无判定环证据；探针与定时读者——只有 `/audit/ping`，全仓定时读者零命中，闭环不成立；爬虫平台——本 change 不涉及。

## 复跑命令与真实输出

```
$ node --test test/facet-plugin-host.test.mjs
ℹ tests 30   ℹ pass 30   ℹ fail 0   (1135ms)

$ node --test test/audit-ledger-plugin.test.mjs      ℹ 8 pass / 0 fail
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs ℹ 16 pass / 0 fail
$ openspec validate facet-plugin-host --strict        Change 'facet-plugin-host' is valid (rc=0)

# CI（origin/main @ 91acfac85，run 48958330454）
unit (shard 7/8)  [unit-shard] ▶ test/facet-plugin-host.test.mjs → 30 pass / 0 fail
unit (shard 6/8)  ✖ 红在 scripts/test-tide-drive.mjs（与本 change 无关）
unit (shard 6/8)  [unit-shard] ▶ packs/exec-k8s/exec-k8s-plugin.test.mjs（全绿）
```

## 结论

BLOCK。最小放行条件：修 M1、M2；R4 要么接 `session-routes` 到宿主 registry 要么收缩 delta；R6 要么在 fleet-packs 落 `facetPlugin` 段并跑三通道，要么移出本 delta；R3-2 新判据提交并拿 CI；4.2 的 CI 车道声明改正。

---

# 第三轮审核（2026-12-12，波次 backlog-1797071338574-659v4y）

- 树：`drive/facet-plugin-h` @ `506e06a7fb3f3fc993295d5c6a817c02e553c4ed`（= 卡片基线；HEAD 是 `origin/main`（`5c325189f`）的祖先：领先 0 / 落后 16；实现文件 blob 与 main 相同——`facet/plugin-host.js`、`facet/index.js`、`lib/plugin-contribution-spec.js`、`facet/cli/facet.js` 均 SAME，`lib/pack-manifest.js` 仅差 main 上与本 change 无关的 `cliVerbs` 白名单）。
- 本轮工作树新增（未提交）：`test/facet-plugin-host.test.mjs:492-553`「同一核并存两个 exec 适配器」；`acceptance.yaml` ac-oct-2 `expect` 30→31；`tasks.md` 补记。上一轮新增的 R3-2 尾部断言（`:864-877`）**仍未提交**。

verdict: block

本轮独立复现（不沿用前两轮笔记结论）：M1、M2 仍在；R4 的「核心只持适配器接口」与 R6 仍未实现；新增判据只在本机绿，未进 CI。

## 逐条对拍（本轮）

| # | Scenario | 本轮判据 | 结论 |
|---|---|---|---|
| 1 | R1-1 合法声明 | `node /tmp/tide-review-3/probe-r1.mjs` 用 spec 逐字输入 → `[]`；测试 1.1/2.1 | 通过 |
| 2 | R1-2 无前缀/越界即红 | 同上 → `route '/api/tide' is outside this plugin's namespace '/tide/' and it falls inside a core route namespace` | 通过 |
| 3 | R1-3 tool 仍拒 | 同上 → `contribution class 'tool' is not allowed: … no MCP server key …` | 通过 |
| 4 | R2-1 装载即生效 | 测试 2.1；3.1 真进程 `/audit/events` 立刻 200 | 通过 |
| 5 | R2-2 禁用即摘面 | 测试 2.1/3.1（404 + `is disabled`；enable 恢复） | 通过 |
| 6 | R2-3 半装回滚 | 测试 2.1 只覆盖注册表提交前失败；M2 证明提交后（审计写失败）不回滚 | **不通过** |
| 7 | R3-1 覆盖核心路由被拒 | 测试 2.2 | 通过 |
| 8 | R3-2 卸载后核心健康 | 断言在 `test/facet-plugin-host.test.mjs:864-877`（工作树未提交）；CI 的 blob 不含 | 部分（本机绿，无 CI） |
| 9 | R4-1 两宿主同核心/核心只持接口 | `grep -rn pluginHarness facet/` → 仅 `facet/index.js:727,730`；`facet/session-routes.js:234-235` 硬拒非 dsh、`:266-268` 只注册 dsh；新用例 `:492` 只证 registry 内并存 | **不通过** |
| 10 | R5-1 事件可查/无无事件装载 | 正常路径测试 2.3；M2 证明「已装但零事件」路径存在 | **不通过** |
| 11 | R6-1 tide-dashboard 首个插件 | `grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → 0；`packs/` 无 tide-dashboard；`tasks.md` 5.1 `[ ]`；测试 `:598` 为临时伪造声明 | **不通过** |

## Must fix（本轮实测）

### M1 激活挂起 → 宿主/进程卡死

- 位置：`facet/plugin-host.js:529`（`await impl.activate(...)` 无超时）；`facet/plugin-host.js:600-604`（串行 sync 队列）、`:773-776`（每个请求 await 同一条队列）；`facet/index.js:745`（`await pluginHost.open()` 在 `app.listen` 之前；`:762` 才挂中间件）。
- 复现：`node /tmp/tide-review-3/probe-m1.mjs`（装 `activate: () => new Promise(() => {})` 的插件，再 open / dispatch）：

```
A open(): STILL HANGING after 1502ms
A list: [["hang","enabled"]]
B dispatch('/api/plugins'): STILL HANGING after 2002ms — core middleware never reaches next()
```

- 后果：启动时进程永不 listen（核心全部不可达）；已起进程里，任何走到插件中间件的请求永久排队。`facet/index.js:740-743` 的注释自述「measured … hung on it until timeout」，但 try/catch 接不住永不 resolve 的 Promise——注释与实现不符。

### M2 审计写失败留「已装但零事件」的半装插件

- 位置：`facet/plugin-host.js:671-691`（先提交注册表，再 `audit("add", …)`，audit 在锁外）；`:390-397`（`record()` 抛错直接上抛）；`:712-729`（setState 先落 state 再 audit）；`:731-753`（remove 先删记录/资产再 audit）。
- 复现：`node /tmp/tide-review-3/probe-m2.mjs`（`events.json` 被占成目录，等价磁盘满/EACCES）：

```
install THREW: EISDIR | EISDIR: illegal operation on a directory, rename '.../events.json.tmp-...' -> '.../events.json'
list after failed install: [["audit","enabled"]]
events after failed install: 0
disable THREW: EISDIR
stateOf after failed disable: disabled events: 0
```

- 后果：违反 R2「失败 SHALL 回滚到装载前状态（不留下半装插件）」与 R5「MUST NOT 存在无事件记录的装载路径」。

## 本轮新增判据的评价

- `test/facet-plugin-host.test.mjs:492-553`：同一个 `createPluginHost` + `createHarnessRegistry` 里装 `exec-local`（测试内参考插件，真 spawn）与树里的真包 `packs/exec-k8s`（假 kube 客户端），断言 `harnessNames()` = `["k8s","local"]`、各自真跑一轮、`disable("exec-k8s")` 只摘 k8s 且 local 工厂不动。这是一条有效的正向机制判据（本机真跑通过），但判的是「registry 内并存」，不是 spec R4「核心 MUST NOT 内置任一执行形态 / 生产会话道由插件适配器表达」——`session-routes.js` 的 dsh 硬编码仍在。
- 该用例与 R3-2 尾部断言均未提交：CI（run 48960575538，shard 7）跑的是已提交 blob `bc8cee63d` 的 30 条（30 pass / 0 fail）；工作树 31 条（blob `1ffcc482`）没有任何 CI 证据。按判读纪律，本机绿不算「做完」。

## Should fix（沿用前两轮，本轮复核代码仍在）

1. `remove --force` 跳过 disable：`facet/plugin-host.js:735`。本轮实测 `add + remove(force)` 事件序列 `["add","add","remove"]`（无 disable）。
2. surface-only 插件永远 `active:false`：`facet/plugin-host.js:188`。本轮实测按 spec 的 tide-dashboard 形状安装 → `{"state":"enabled","active":false,"error":null}`；`facet/mcp-catalog-local.js:470` 会把「enabled 且 !active 且无 error」判成 failed。
3. 「全量事件史」被 5000 条静默截断：`facet/plugin-host.js:83,394`。
4. `.lock` 无 owner/过期：`facet/plugin-host.js:261-280`（写者被 kill -9 后人工 rmdir）。
5. `/api/plugins` 暴露绝对 `root` 且无鉴权：`facet/index.js:733-735`。

## 四约束复核

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | 工作树：`openspec/changes/facet-plugin-host/{acceptance.yaml,tasks.md}`、`test/facet-plugin-host.test.mjs`（白名单内）；`.facet-acp-sessions.json`（**不在白名单**，框架会话文件） | 代码合规；越界文件点名 |
| 未跑全量测试 | 本机仅单文件；新增判据未提交 → 无 CI | 新判据无 CI |
| 未合并 main | `git log --merges origin/main..HEAD` 空；HEAD 落后 origin/main 16 / 领先 0 | 合规 |
| 未 commit | 工作树脏，HEAD = 卡片基线 | 合规 |

工作区四条：判据有负例（CLI rc=1、ENOTDIR、包外 symlink、越界路由）；验证链——committed 30 条到 CI 绿，但本轮新增 31 条与 R3-2 无 CI，R6 三通道、R4 生产会话道无判定环证据，exec-k8s 真集群轮只有 notes 记录（本轮无集群上下文，未复核）；探针与定时读者——`/audit/ping` 存在，全仓定时读者零命中，闭环不成立；爬虫平台——不涉及。

## 复跑命令与真实输出（本轮）

```
$ node --test test/facet-plugin-host.test.mjs
ℹ tests 31   ℹ pass 31   ℹ fail 0   (1411ms)

$ node --test test/audit-ledger-plugin.test.mjs        ℹ 8 pass / 0 fail
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs  ℹ 16 pass / 0 fail
$ openspec validate facet-plugin-host --strict          Change 'facet-plugin-host' is valid (rc=0)
$ node scripts/check-facet-image-modules.mjs            OK: all 34 facet modules reachable from index.js are shipped
$ node --test scripts/test-unit-shard-coverage.mjs      ℹ 8 pass / 0 fail
$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml  OK — 5 story(ies)

# 独立探针（本轮新增）
$ node /tmp/tide-review-3/probe-r1.mjs     # R1-1 [] / R1-2 指名冲突 / R1-3 tool 拒
$ node /tmp/tide-review-3/probe-m1.mjs     # A/B 均 STILL HANGING
$ node /tmp/tide-review-3/probe-m2.mjs     # install/disable 抛 EISDIR 后状态已变、events=0
$ node /tmp/tide-review-3/probe-should.mjs # surface-only active:false；remove(force) 无 disable

# CI（快照 @ e294591eb / gitee main 2440f93fa，run 48960575538，shard 7/8）
[unit-shard] ▶ test/facet-plugin-host.test.mjs → ℹ tests 30 / pass 30 / fail 0   ← 已提交 blob，不含工作树 31 条
# 同 run shard 3/8 红在 `401 from the paper-trading server flips stale…`（120s 超时），与本 change 无关
```

## 结论

BLOCK。最小放行条件（按优先级）：

1. 修 M1（activate/import 加超时并降级；`open()` 不阻塞 listen）与 M2（audit 与状态变更同一成功域，失败回滚注册表与内容）；
2. R4：要么把 `facet/session-routes.js` 接到宿主 registry（该文件已在白名单），要么把 delta 的 R4 收缩为「机制骨架、未接生产车道」并删掉「两宿主同 core sha」Scenario；
3. R6：要么在 `../fleet-packs/tide/tide-coding-fleet/manifest.json` 加 `facetPlugin` 段并跑三通道，要么把 R6 移出本 delta；
4. 把 31 条测试（含 R3-2 尾部断言与新 exec 并存用例）提交并拿 CI 绿——`acceptance.yaml` 的 `31 pass` 也要由 CI 真跑，工作树绿不算；
5. 越界文件 `.facet-acp-sessions.json` 不要随提交。

---

# 第三轮审核（2026-12-12，波次 backlog-1797072409130-wp1yb2，卡 bl-facet-plugin-host--review）

- 树：`drive/facet-plugin-h` @ HEAD `b26575df0`；基线（卡片给定）`506e06a7fb3f3fc993295d5c6a817c02e553c4ed`。
- 独立复现，不沿用前两轮结论：本轮两条 must-fix 用**新写的探针**在真磁盘上重新打出来，输出如下。
- 只出结论，不改代码、不勾 checkbox、不提交。

verdict: block

## 逐条对拍（spec delta 是唯一契约，`specs/facet-plugin-host/spec.md`）

实现文件相对基线 `506e06a` **零 diff**（`git diff --stat 506e06a..HEAD -- <本 change 文件>` 只剩 `lib/pack-manifest.js` 的 crowd 改为 6 行增量，属另一波），
所以 delta 里仍是上一轮那两条「未实现」+两条 must-fix。

| # | Requirement / Scenario | 判据（真实命令/文件） | 结论 |
|---|---|---|---|
| 1 | R1 合法声明、无前缀/越界即红、tool 仍拒 | 测试 1.1 组（31/31 内）；`validateFacetPlugin` 三负例各独立红 | 通过 |
| 2 | R2-1 装载即生效（无重启） | 测试 2.1；3.1 真进程装 audit 后 `/audit/events` 立刻 200 | 通过 |
| 3 | R2-2 禁用即摘面、enable 恢复 | 测试 2.1/3.1（404 + `is disabled`，enable 复 200） | 通过 |
| 4 | R2-3 半装回滚（**任一步失败**） | 测试 2.1 只覆盖落盘阶段 CNOTDIR；**审计写失败路径无回滚** → M2 | **不通过** |
| 5 | R3-1 覆盖核心路由 `/api/packs` 被拒 | 测试 2.2 + `RESERVED_PLUGIN_IDS`/`CORE_ROUTE_PREFIXES` | 通过 |
| 6 | R3-2 卸载后核心健康 | 新增判据 `test/facet-plugin-host.test.mjs:864-880` 只存在于**未提交工作树**（HEAD blob `bc8cee63d` 不含，`hashes` 已确认 `HEAD blob ≠ 工作树 blob`）；且无任何 CI run | 部分（本地绿，无 CI 链） |
| 7 | R4 执行适配器即插件 / 两宿主同核心 / 核心只持接口 | `grep -rn pluginHarness facet/` → 只有 `facet/index.js:727,730`（建了没人用）；`facet/session-routes.js:234` 仍硬拒 `harness !== "dsh"`；`harnessNames` 消费者仅宿主自身 | **不通过**（核心仍内置 dsh 执行形态） |
| 8 | R5 一次 add+disable → 两条事件、字段齐 / 无无事件装载路径 | 测试 2.3 正常路径 5 事件全字段；M2 证明存在「已装零事件」路径 | **不通过**（被打穿） |
| 9 | R6 tide-dashboard 首个插件；三通道 | `grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → **0**（rc=1）；`grep -rn tide-dashboard packs/ lib/ facet/` 无实现；测试 5.1 用临时目录伪造同形状 | **不通过** |

## Must fix（本轮独立复现，探针在 /tmp/tide-review-7/）

### M1 插件 activate 挂起 → `open()` / dispatch 永不 resolve

- 位置：`facet/plugin-host.js:526-537`（`await impl.activate(...)` 无超时）；`facet/index.js:745`（`await pluginHost.open()` 在 `:788 app.listen` 之前，try/catch 只接 throw）；`facet/plugin-host.js:773-776`（dispatch 每次请求 await 同一条 sync 队列）。
- 复现 A（启动阻塞）：`node /tmp/tide-review-7/probe-m1b.mjs` →
  `probe-m1b: open() HANGING after 1501ms`，rc=1。
- 复现 B（已起进程里请求永久排队）：`node /tmp/tide-review-7/probe-m1c.mjs` →
  `probe-m1c: dispatch('/api/plugins') HANGING after 2002ms`，rc=1。
- 后果：真进程永不出 `listening on`，核心全部 HTTP 面（含 `/api/tide/*`）不可达；已起进程里同类挂起让该中间件之后所有非核心请求永久排队。`facet/index.js:740-743` 注释自述「measured … hung until timeout」但代码只加了 try/catch，接不住永不 resolve 的 Promise——注释与实现不符。

### M2 审计写失败留下「已装但零事件」的半装插件（违反 R2 + R5）

- 位置：`facet/plugin-host.js:678-690`（先 `withStoreLock` 提交注册表，再 `:690 audit("add", …)`；audit 在锁外，失败不回滚）；`setState`（`~:704`）先写 state 再 audit；`remove`（`~:735`）先删记录/资产再 audit；`:390-397` `record()` 抛错直接上抛。
- 复现：`node /tmp/tide-review-7/probe-m2.mjs`（让 `events.json` 变成目录，等价磁盘满/EACCES）→
  `probe-m2: install THREW: EISDIR … events.json`
  `probe-m2: list after failed install = [["audit","enabled"]]`
  `probe-m2: events after failed install = 0`
  `probe-m2: HALF-INSTALLED (installed but zero events) = true`，rc=1。
- 后果：插件确实装上了、list 看得见、路由可挂，但没有任何 add 事件。此路径不在测试 2.1 的 ENOTDIR 夹里（那里失败在注册表提交之前），所以「31 pass」不覆盖它。

## Should fix（本轮实测）

1. **`remove --force` 跳过 disable**：`facet/plugin-host.js:735`。探针 `should#1: events after remove(force) = ["add","remove"]`（无 disable），与 R2「remove SHALL 先 disable 再删资产」字面不符。默认路径合规，force 是显式越权，故列 should。
2. **surface-only 插件永远 `active:false`**：`facet/plugin-host.js:188`（`Boolean(live?.routes?.length || live?.adapters?.length)`）。探针 `should#2`：按 spec 里 tide-dashboard 形状装 → `{"state":"enabled","active":false,"error":null}`。R6 的参考实现恰好是这种形状；`facet/mcp-catalog-local.js:468-480` 会把「enabled 但 !active」判成 failed。先修语义再验收。
3. **事件史被 5000 条静默截断**：`facet/plugin-host.js:83,394`（`MAX_EVENTS=5000` 后 `slice`，无墓碑/计数）。R5 写的是「可列全量插件事件史」。
4. **`.lock` 无 owner/过期**：`facet/plugin-host.js:261-280`。写者被 kill -9 后 `.lock` 常驻，之后每次写等 5s 抛 `plugin store is locked by another writer`，只能人工 rmdir。
5. **`/api/plugins` 暴露绝对路径且不鉴权**：`facet/index.js:733-735` 返回 `root`（绝对插件仓路径）。同文件 `/api/mcp-catalog-sources`（`:599`）刻意不报路径——这里把部署目录布局给了未登录调用方。

## 四约束复核（工作区四条）

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | `git status`：`openspec/changes/facet-plugin-host/{acceptance.yaml,tasks.md,notes/*}`、`test/facet-plugin-host.test.mjs`；另 `.facet-acp-sessions.json`（框架会话文件）。无白名单外代码改动 | 合规（建议 `.facet-acp-sessions.json` 不入提交） |
| 判据在真实数据触发 + 有负向对照 | 测试内负例齐（包外 symlink、未声明面、ENOTDIR、覆盖核心）；但 tasks 自报的两处红控（注掉中间件、墓碑投影）是自报，只读面复跑不来，不计入通过证据。M2 这条路径**没有任何负向对照**：测试 2.1 打不到它 | 部分 |
| 验证链到真正判定环（CI/集群 pod，不是「提交在祖先链」） | HEAD `b26575df0` **没有 CI run**（`gh run list --repo FindDataTechnology/platform --commit b26575df0…` → `[]`）；基线 `506e06a` 同样 `[]`；main 最新绿在 `99fd66df5`（run 48964263180），不是本 commit。R3-2 新增判据在工作树里，不在任何 CI | **不通过** |
| 闭环有探针与定时读者 | 探针 `/audit/ping` 存在（`packs/audit-ledger/manifest.json:5`），仓内对 `/api/plugins`、`/audit/ping` 的**定时读取零命中**（除测试与插件自身，`grep` 已确）——探针没有读者 | **不通过** |
| 抓数据走爬虫平台 | 本 change 不涉及 | n/a |

## 复跑命令与真实输出

```
$ node --test test/facet-plugin-host.test.mjs        → tests 31  pass 31  fail 0 (1170ms)
$ node --test test/audit-ledger-plugin.test.mjs      → tests 8   pass 8   fail 0
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs→ tests 16  pass 16  fail 0
$ openspec validate facet-plugin-host --strict       → Change 'facet-plugin-host' is valid  rc=0
$ node /tmp/tide-review-7/probe-m1b.mjs              → open() HANGING after 1501ms  rc=1
$ node /tmp/tide-review-7/probe-m1c.mjs              → dispatch('/api/plugins') HANGING after 2002ms  rc=1
$ node /tmp/tide-review-7/probe-m2.mjs               → list [["audit","enabled"]] events 0  HALF-INSTALLED=true  rc=1
$ node /tmp/tide-review-7/probe-should.mjs           → remove(force) ["add","remove"]; tide-dashboard active:false
$ gh run list --repo FindDataTechnology/platform --commit b26575df0… --limit 5  → []
$ gh run list --repo FindDataTechnology/platform --commit 506e06a… --limit 5  → []
```

## 结论

打回。放行条件（按优先级）：
1. 修 M1（`open()` 不阻塞 listen 或 `Promise.race` 超时降级；`activate` 加超时）与 M2（audit 与状态变更同锁同成功域；audit 失败回滚注册表与内容）；
2. R4 要么把 `session-routes.js` 的 harness 选择接到宿主 registry，要么把 delta 的 R4 收缩为「机制骨架、未接 hosted 车道」并删掉「两宿主同 core sha」Scenario；
3. R6 要么在 `fleet-packs` 加 `facetPlugin` 段并跑三通道，要么把 R6 从本 delta 移出另立 change；
4. R3-2 的新增判据提交并拿到 CI 绿（当前 HEAD 无 CI run）；探针要有定时读者。

---

# 第四个审核回合 · backlog-1797076220938-wsn9a5 · 基线 3f24850a3

- 树：`drive/facet-plugin-h` @ `3f24850a3d1c1e4c443326714de6efb19d60e9aa`（= 卡片基线，工作树相对 HEAD 只多 81 行测试与 openspec 文档）
- 时间：2026-12-12T12:40Z
- 相对上一轮（`b26575df0` 基线）HEAD 前进了 24 个提交，但**实现文件一个字节没变**：`facet/plugin-host.js`=`6c18ebfe`、`facet/index.js`=`c366fda4`、`lib/plugin-contribution-spec.js`=`95eda2f0`、`test/facet-plugin-host.test.mjs`（已提交版）=`bc8cee63`——与上一轮审的 `484c1848c`（main 快照）逐 blob 相同。本轮实施者新增的只有 2 条测试（工作树 81 行）与 tasks/acceptance 文档更正。

verdict: block

## 一、逐条对拍（本轮复核，结论与上轮一致处从简）

| # | Scenario | 本轮实测 | 结论 |
|---|---|---|---|
| R1-1/2/3 | 合法声明 / 无前缀或越界 / tool 拒 | `node --test test/facet-plugin-host.test.mjs` → 1.1 组全绿（含三负例） | 通过 |
| R2-1/2/3 | 装载即生效 / 禁用即摘面 / 半装回滚 | 2.1 组绿；但 **M2 未修**：审计写失败仍留「已装零事件」半装（复现见下） | **打回（M2）** |
| R3-1 | 覆盖核心路由被拒 | 2.2 组绿 | 通过 |
| R3-2 | 卸载后核心健康 | 判据在 `test/facet-plugin-host.test.mjs:864-877`（工作树新增行）；**提交版 `HEAD:test/...` 无此 15 行**（`git show HEAD:test/facet-plugin-host.test.mjs \| grep -c '装/卸一整圈跑完'` → 0），CI 跑的 blob `bc8cee63` 也不含 | 部分：本地绿，无 CI 链 |
| R4-1 | 两宿主同核心、执行适配器插件化 | `facet/index.js:727` 的 `pluginHarness` 无任何会话/路由消费者；`facet/session-routes.js:234` 对 `harness !== "dsh"` 直接抛 -32005，`:266` 自建 registry 只含 dsh | **未实现**（与上轮同） |
| R5-1 | 每次 add/remove/enable/disable 有事件；无无事件装载路径 | 2.3 组绿；M2 路径仍是无事件装载路径 | **打回（M2）** |
| R6-1 | tide-dashboard 首个插件、装 fleet pack 后 list 含之、三通道一致 | `grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → **0**；`grep -rn tide-dashboard packs/` → 空；`tasks.md:132` 5.1 仍 `[ ]` | **未实现**（与上轮同） |

## 二、Must fix（本轮独立复现，探针在 /tmp/fph-review-*.mjs）

### M1 插件 activate 挂起 → `host.open()` 阻塞 listen，且已起进程的所有后续请求排队

- 位置：`facet/plugin-host.js:445-544`（`activate()` 里 `await impl.activate(...)` 无超时）；`facet/index.js:745`（`await pluginHost.open()` 在 `:788` `app.listen` 之前）；`facet/plugin-host.js:773-774`（`dispatch()` 先 `await sync()`，sync 串在同一队列上）。
- 复现 A（启动被卡）：插件入口 `activate: () => new Promise(() => {})`（有真 handler，能过前面所有校验），`host.install()` 后 `host.open()`：

```
$ node /tmp/fph-review-m1b-hang.mjs
open(): STILL HANGING after 1502 ms
list: [ [ 'hang', 'enabled', false, null ] ]
```

- 复现 B（运行期核心面被连坐）：宿主先正常 `open()`，再装同一个挂起插件，然后 `dispatch({path:"/api/tide/status"})`：

```
$ node /tmp/fph-review-m1c.mjs
dispatch(/api/tide/status): HANGING after 2003 ms; nextCalled=false
```

  这条路径里 `/api/tide/status` 是核心自己的路由，插件宿主中间件只是先 `await sync()`——但 sync 永远不会完成（`activate()` 的 promise 不 resolve），于是 `next()` 永不调用。`facet/index.js:740-743` 的注释声称此情形已「measured and fixed」，代码里没有任何超时/竞速，注释与实现不符。
- 最小修法：`open()` 用 `Promise.race([activate, timeout])`，超时按激活失败处理（记 error、摘面、让核心继续 listen）；`dispatch` 同理不阻塞在 sync 上（或 sync 失败时放行 `next()`）。

### M2 审计落盘失败 → 插件已装上但零事件（半装 + 无事件装载路径，同时违反 R2 与 R5）

- 位置：`facet/plugin-host.js:671-681`（先提交注册表）→ `:689-690`（`gc` 与 `audit("add", ...)` 在注册表提交之后，且无 try/catch 回滚）；`record()`（`:390-397`）抛错不回滚。
- 复现（把 `<root>/events.json` 做成目录，让审计写入失败）：

```
$ node /tmp/fph-review-m2-audit.mjs
install THREW: EISDIR | EISDIR: illegal operation on a directory, rename '.../events.json.tmp-...' -> '.../events.json'
list after failed install: [ [ 'audit', 'enabled' ] ]
events after failed install: 0
```

- 后果：`plugin list` 看得见、运行时会挂面，但台账里没有任何 `add` 事件——spec R5「MUST NOT 存在无事件记录的装载路径」与 R2「失败 SHALL 回滚（不留半装插件）」同时被打破。测试 2.1 的「半装回滚」只覆盖落盘阶段失败（注册表提交之前），打不到这条。
- 最小修法：把注册表提交与 `audit("add")` 放进同一个 try/rollback（audit 失败 → 恢复旧注册表 + 删内容目录）；或 audit 先行、注册表后写。

## 三、Should fix（沿用前几轮，本轮复核代码仍在，行号按本轮 HEAD）

1. **`remove --force` 跳过 disable**：`facet/plugin-host.js:735`。默认路径合规，force 是操作者显式越权，故仍列 should。
2. **surface-only 插件永远 `active:false`**：`facet/plugin-host.js:188`。本轮探针 `/tmp/fph-review-surface.mjs`：按 spec 的 tide-dashboard 形状装 → `{"state":"enabled","active":false,"error":null}`。`facet/mcp-catalog-local.js:468-480` 会把「enabled 但 !active」判成 failed——R6 的参考实现恰好是这种形状，语义要先修。
3. **事件史被 5000 条静默截断**：`facet/plugin-host.js:83,394`。R5 写的是「可列全量插件事件史」。
4. **`.lock` 无 owner/过期**：`facet/plugin-host.js:261-280`。本轮探针 `/tmp/fph-review-lock.mjs`：预置一个残留 `.lock` → `install failed after 5018 ms: plugin store is locked by another writer`。写者被 kill -9 后只能人工 rmdir。
5. **`/api/plugins` 暴露绝对路径且不鉴权**：`facet/index.js:733-735` 返回 `root`（绝对插件仓路径）。

## 四、四约束复核（工作区四条）

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | `git status --porcelain`：`.facet-acp-sessions.json`（框架会话文件）、`openspec/changes/facet-plugin-host/{acceptance.yaml,tasks.md,notes/*}`、`test/facet-plugin-host.test.mjs`。无白名单外代码改动 | 合规（`.facet-acp-sessions.json` 建议不入提交） |
| 判据在真实数据触发 + 有负向对照 | M1/M2/should#2/should#4 本轮都跑出真实复现，探针保留在 `/tmp/fph-review-*.mjs` 可复跑；但 M2 这条路径测试里**没有负向对照**（2.1 半装回滚打不到它） | 部分 |
| 验证链到真正判定环 | 实现文件与 CI 绿快照 `99fd66df5`（run 48964263189，`unit (shard 7/8)` 有 `▶ test/facet-plugin-host.test.mjs` → `pass 30 / fail 0`）逐 blob 相同（`6c18ebfe`/`c366fda4`/`95eda2f0`/`bc8cee63`），所以**已提交的 30 条**在 CI 真跑过；但工作树新增的 2 条（第 31 条与 R3-2 断言）**不在任何 CI**。HEAD `3f24850a3` 本身 `gh run list --commit 3f24850a3…` → `[]` | **部分不通过**：R3-2 判据无 CI 链 |
| 闭环有探针与定时读者 | 探针 `/audit/ping`（`packs/audit-ledger/manifest.json:5`）存在；仓内对 `/audit/ping`、`/api/plugins` 的**定时读取零命中**（除测试与插件自身） | **不通过**（沿用） |
| 抓数据走爬虫平台 | 本 change 不涉及 | n/a |

**未合并 main**：`git rev-list --left-right --count origin/main...HEAD` → `0 24`（origin/main 是 HEAD 祖先，无反向合并缺失）；`git log --merges origin/main..HEAD` → 1 条 `853efe50e Merge branch 'drive/blueprint-chan' into integrate/tide`，是更新基线用的合并，不是把本 change 合进 main。合规。

## 五、复跑命令与真实输出（本轮）

```
$ node --test test/facet-plugin-host.test.mjs         → tests 31  pass 31  fail 0 (1064ms)
$ node --test test/audit-ledger-plugin.test.mjs       → tests 8   pass 8   fail 0
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs → tests 16  pass 16  fail 0
$ openspec validate facet-plugin-host --strict        → Change 'facet-plugin-host' is valid  rc=0
$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml → OK — 5 story(ies), version 12
$ node /tmp/fph-review-m1b-hang.mjs                   → open(): STILL HANGING after 1502 ms
$ node /tmp/fph-review-m1c.mjs                        → dispatch(/api/tide/status): HANGING after 2003 ms; nextCalled=false
$ node /tmp/fph-review-m2-audit.mjs                   → install THREW EISDIR; list [["audit","enabled"]]; events 0
$ node /tmp/fph-review-surface.mjs                    → tide-dashboard: state=enabled active=false error=null
$ node /tmp/fph-review-lock.mjs                       → install failed after 5018 ms: plugin store is locked by another writer
$ gh run list --commit 3f24850a3…                     → []
$ gh run view 48964263189 --log | grep facet-plugin-host → [unit-shard] ▶ test/facet-plugin-host.test.mjs … ℹ pass 30 ℹ fail 0
```

## 六、结论（本轮）

打回。放行条件：
1. M1、M2 必须修（最小修法见上；M2 的修法要能让「审计失败 → 插件不可见」这条负向对照进测试）；
2. R4 与 R6 的处理二选一（接线上生产车道并真跑，或把 delta 收缩到已实现范围）；
3. 工作树里新增的 R3-2/并存判据要提交并拿到属于该提交的 CI 绿，不能拿快照链代替；
4. 判据提交后复核本条表内「部分」两格。


---

# 第五个审核回合 · backlog-1797079448575-v9wg73 · 基线 cf8ea6a27

- 树：`drive/facet-plugin-h` @ `cf8ea6a2776353a9301952910128049212cb1cb8`（= 卡片基线，工作树相对 HEAD 只改 `facet/plugin-host.js` +19 行、`test/facet-plugin-host.test.mjs` +81 行、tasks/acceptance 文档）
- 时间：2026-12-12T13:40Z
- 独立复现：本轮用新写探针 `/tmp/tide-review-r5/*` 在真磁盘 / 真进程上重打，不沿用前几轮笔记结论。

verdict: block

本轮的实质变化只有一处：`facet/plugin-host.js` 新增 `withTimeout` 包住 `activate()`（工作树 19 行，未提交）。该补丁**在单测环境有效，在真实启动路径上把「挂起」恶化成「直接退出」**；M2 与 R4/R6 未动；工作树新增的 2 条测试与 M1 补丁均无 CI。

## 一、逐条对拍（spec delta 是唯一契约）

| # | Requirement / Scenario | 本轮判据 | 结论 |
|---|---|---|---|
| R1-1/2/3 | 合法声明 / 无前缀或越界 / tool 拒 | 测试 1.1 组 7 条全绿（本机 `node --test test/facet-plugin-host.test.mjs`） | 通过 |
| R2-1 | 装载即生效（无重启） | 测试 2.1「装载即生效」；3.1 真进程装 audit 后 `/audit/events` 200 | 通过 |
| R2-2 | 禁用即摘面、enable 恢复 | 测试 2.1/3.1（404 + `is disabled`） | 通过 |
| R2-3 | 半装回滚（任一步失败） | 测试 2.1 只覆盖注册表提交**之前**的落盘失败；提交之后的审计写失败仍不回滚 → M2 | **不通过** |
| R3-1 | 覆盖核心路由被拒 | 测试 2.2 | 通过 |
| R3-2 | 卸载后核心健康 | 断言现位于 `test/facet-plugin-host.test.mjs` 工作树尾部（`卸载后列表必须回到空`）；**HEAD 提交版 blob `bc8cee63` 不含**（`git show HEAD:test/facet-plugin-host.test.mjs \| grep -c '装/卸一整圈跑完'` → 0）；CI 跑的正是该 blob | 部分：本机绿，无 CI 链 |
| R4-1 | 执行适配器即插件 / 核心只持接口 | `grep -rn pluginHarness facet/` → 仅 `facet/index.js:727,730`（建了无人消费）；`facet/session-routes.js:234` 仍硬拒 `harness !== "dsh"`，`:266` 自建 registry 只注册 dsh；工作树新增的「同一核并存两个 exec 适配器」只证宿主 registry 内并存 | **不通过** |
| R5-1 | 每次 add/remove/enable/disable 有事件、无无事件装载路径 | 测试 2.3 正常路径通过；M2 证明「已装零事件」路径存在 | **不通过** |
| R6-1 | tide-dashboard 首个插件、三通道 | `grep -c facetPlugin ../fleet-packs/tide/tide-coding-fleet/manifest.json` → **0**（rc=1）；`tasks.md:132` 5.1 仍 `[ ]`；测试 5.1 用临时目录伪造同形状 | **不通过** |

## 二、Must fix

### M1（工作树补丁）真进程启动路径失效并恶化：exit=13，从不 listen

- 位置：`facet/plugin-host.js:291` 的 `timer.unref?.()`；被 `:601` 的 `withTimeout(...)` 调用；`facet/index.js:745` 的 `await pluginHost.open()` 在 `:788 app.listen` 之前。
- 根因：`unref()` 让超时定时器不保活事件循环。启动阶段（listen 之前）若没有其他活句柄，Node 判定事件循环已空 → unsettled top-level await → 进程直接退出。
- 复现（真进程，本机实测）：

```
$ facet plugin add /tmp/.../src          # facetPlugin.activate: () => new Promise(() => {})
✓ 装了插件 hang（enabled …）

$ PORT=0 HOST=127.0.0.1 FACET_DATA_ROOT=… FACET_PLUGIN_ROOT=… node facet/index.js
Warning: Detected unsettled top-level await at file:///…/facet/index.js:745
  await pluginHost.open();
exit=13
```

- 对照：同一插件、同一代码，只要进程里另有活句柄（`setInterval`），超时路径就正常：

```
[facet-plugins] 'hang' is enabled but did not activate: plugin 'hang' activation timed out after 1000 ms
[facet] listening on http://127.0.0.1:55300
```

- 后果：装一个 `activate` 挂起的插件后，真实 facet 进程**永不 listen 且直接退出**——比 HEAD 版（挂起）更糟，核心全部 HTTP 面不可达。HEAD 版缺陷仍在 CI 跑的代码里（blob `6c18ebfe`），工作树补丁既未修透也未提交。
- 最小修：去掉 `unref()`（一个 1s 的启动定时器不需要 unref）；或 `open()` 移出 `app.listen` 的阻塞路径。

### M1b 激活失败/超时后 exec 适配器泄漏：disable 摘不掉，插件已停仍能执行

- 位置：`facet/plugin-host.js:601-606`——`withTimeout` 超时进入 catch 后写入 `runtime.set(id, { routes: [], adapters: [] })`；但 `registerAdapter` 在 `activate()` **之前**执行（`activate()` 内 `:490-520` 段），`adapters` 数组在抛错/超时时已经指向空数组。`deactivate()`（`:566`）只按 `live?.adapters` 摘工厂 → 空数组 = 摘不掉。
- 复现（探针 `/tmp/tide-review-r5/probe-m1-leak3.mjs`，合法 adapter 形状）：

```
list: [{"id":"hang-exec","state":"enabled","active":false,"error":"…timed out after 1000 ms"}]
after TIMEOUT create('local').turn -> executed-by-leaked-adapter
after DISABLE create('local').turn -> executed-by-leaked-adapter
ADAPTER LEAKED PAST DISABLE = true     rc=1
```

- 同形状也在 HEAD 的「activate 抛错」路径上（`git show HEAD:facet/plugin-host.js` 第 588 行同样 `adapters: []`），非本轮新引入，但本轮补丁让它多了一条触发路径。
- 后果：违反 R2-2「disable 后 /<id>/* 及 surface 立即不可达」的适配器半边——被停用的插件仍能经 harness 起进程、跑 turn。
- 最小修：`activate()` 失败时把已注册的 `adapters` 一并回写（在 catch 里用 activate 过程中收集的数组，或在 `harness.register` 外层包一个记录已注册名的局部数组并让它对 catch 可见），或让 `deactivate` 对「enabled 但 error」的记录也按声明 `provides.exec` 摘名。

### M2 审计写失败仍留「已装但零事件」半装插件（违反 R2 + R5，未修）

- 位置：`facet/plugin-host.js:690-708`——`withStoreLock` 提交注册表成功后才 `audit("add", …)`（`:708`），audit 在锁外、无回滚；`gc()`（`:707`）也已在失败点之前跑完。`setState`（`:732-746`）与 `remove`（`:750-763`）同样先改状态再 audit。
- 复现（探针 `/tmp/tide-review-r5/probe-m2.mjs`，`events.json` 占成目录，等价磁盘满/EACCES）：

```
install THREW: EISDIR: illegal operation on a directory, rename '…/events.json.tmp-…'
list after failed install: [["audit","enabled"]]
events after failed install: 0
HALF-INSTALLED (installed but zero events) = true     rc=1
```

- 后果：`plugin list` 看得见、路由能挂，但台账零事件。R2「失败 SHALL 回滚到装载前状态」与 R5「MUST NOT 存在无事件记录的装载路径」同时被打破。测试 2.1 的「半装回滚」只覆盖注册表提交之前的失败，打不到这条，所以 31 条全绿不构成反证。
- 最小修：把注册表提交与 `audit("add")` 放进同一个 try/rollback（audit 失败 → 恢复旧注册表 + 删内容目录 + 回滚墓碑）；或 audit 先行、注册表后写。

## 三、Should fix（本轮复核代码仍在）

1. `remove --force` 跳过 disable：`facet/plugin-host.js:753`。实测 `remove(id,{force:true})` 事件 `["add","add","remove"]`（无 disable），与 R2「remove SHALL 先 disable 再删资产」字面不符。默认路径合规，force 是显式越权。
2. surface-only 插件永远 `active:false`：`facet/plugin-host.js:191`。实测按 spec 的 tide-dashboard 形状安装 → `{"state":"enabled","active":false,"error":null}`；`facet/mcp-catalog-local.js` 会把「enabled 但 !active」判成 failed。R6 的参考实现恰好是这种形状。
3. 「全量事件史」被 5000 条静默截断：`facet/plugin-host.js:83,410`。R5 写的是「可列全量插件事件史」。
4. `.lock` 无 owner/过期：`facet/plugin-host.js:264-274`（5s 后抛 `plugin store is locked by another writer`，写者被 kill -9 后只能人工 rmdir）。
5. `/api/plugins` 暴露绝对 `root` 且无鉴权：`facet/index.js:733-735`。

## 四、四约束复核（工作区四条）

| 约束 | 实测 | 结论 |
|---|---|---|
| 只改点名文件 | `git status --porcelain`：`facet/plugin-host.js`、`test/facet-plugin-host.test.mjs`、`openspec/changes/facet-plugin-host/{acceptance.yaml,tasks.md,notes/*}` 均在白名单；`.facet-acp-sessions.json` **不在白名单**（框架会话文件，建议不随提交） | 代码合规，越界文件点名 |
| 判据在真实数据上触发 + 有负向对照 | 测试内负例齐（无前缀、覆盖核心路由、ENOTDIR、包外 symlink）；M2 这条路径**无任何负向对照**；tasks 自报的两处红控只读面复跑不来，不计入通过证据 | 部分 |
| 验证链到真正判定环 | CI 有真跑：github 快照 `594e68942` 的 `unit (shard 7/8)` 日志 `[unit-shard] ▶ test/facet-plugin-host.test.mjs` → `ℹ tests 30 / pass 30 / fail 0`。但该快照的 test blob = `bc8cee63`、plugin-host blob = `6c18ebfe`，**等于本树 HEAD、不等于工作树**（工作树 `1ffcc482` / `35515972`）。工作树新增的 2 条测试与 M1 补丁没有任何 CI 证据 | **部分不通过** |
| 闭环有探针与定时读者 | 探针 `/audit/ping` 存在（`packs/audit-ledger/facet-plugin/index.mjs:111`）；仓内对 `/audit/ping`、`/api/plugins` 的定时读取**零命中**（除测试与插件自身） | **不通过** |
| 抓数据走爬虫平台 | 本 change 不涉及 | n/a |

**未合并 main**：`git rev-list --left-right --count origin/main...HEAD` → `0 27`（HEAD 落后 origin/main 27，无反向合并）；`git log --merges origin/main..HEAD` 只有一条更新基线用的 `853efe50e`。合规。

## 五、复跑命令与真实输出（本轮）

```
$ node --test test/facet-plugin-host.test.mjs         → tests 31  pass 31  fail 0 (1309ms)
$ node --test test/audit-ledger-plugin.test.mjs       → tests 8   pass 8   fail 0
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs → tests 16  pass 16  fail 0
$ openspec validate facet-plugin-host --strict        → Change 'facet-plugin-host' is valid  rc=0
$ node /tmp/tide-review-r5/probe-m1.mjs               → A open() 1006ms 返回（有活句柄时超时生效）；B dispatch 放行
$ node /tmp/tide-review-r5/probe-m1-leak3.mjs         → disable 后 create('local').turn = executed-by-leaked-adapter  rc=1
$ node /tmp/tide-review-r5/probe-m2.mjs               → list [["audit","enabled"]] events 0  HALF-INSTALLED=true  rc=1
$ node /tmp/tide-review-r5/probe-should.mjs           → surface-only active:false；remove(force) ["add","add","remove"]；disable EISDIR 后 state=disabled events 缺失
# 真进程（M1 工作树补丁在启动路径）
$ PORT=0 … node facet/index.js（装 activate 挂起插件）→ unsettled top-level await at facet/index.js:745 → exit=13
$ PORT=0 … node --input-type=module -e "setInterval(…); await import('facet/index.js')" → listening on …（超时生效）
# CI（github 快照 594e68942，job unit (shard 7/8)）
[unit-shard] ▶ test/facet-plugin-host.test.mjs → ℹ tests 30 / pass 30 / fail 0
# blob 对拍（证明 CI 证的是 HEAD 版，不是工作树）
github 594e68942:test/facet-plugin-host.test.mjs = bc8cee63 = HEAD；工作树 = 1ffcc482
github 594e68942:facet/plugin-host.js           = 6c18ebfe = HEAD；工作树 = 35515972
```

## 六、结论

打回。放行条件（按优先级）：

1. M1 补丁修透并提交：去掉 `timer.unref()`（或 open 不阻塞 listen），并加一条「真进程 + 挂起插件仍能 listen」的判据；
2. M1b：激活失败/超时后已注册的 harness 适配器要能被 disable 摘掉（负向对照：disable 后 `create` 必须拒答）；
3. M2：audit 与状态变更同一成功域，失败回滚注册表与内容；负向对照进测试（审计写失败 → 插件不可见）；
4. R4/R6 二选一：接上生产会话道并真跑，或把 delta 收缩到已实现范围（R4 的「两宿主同 core sha」、R6 的「三通道」Scenario 删掉另立 change）；
5. 工作树新增的 2 条测试提交并拿到属于该提交的 CI 绿；
6. 越界文件 `.facet-acp-sessions.json` 不随提交。

gate: 本卡判 **不通过**，因此本文件不写 `verdict: pass` 行。
