# Tasks — fix-catalog-preset-roster-convergence

## 1. 先证实成因（未确证前不改行为）

- [x] 1.1 在 `syncCatalogAgentPresets`（每次调用的 `changed` 与条目数）与
      `flushCatalogPresetRestart` 的两个提前返回分支（bridge 未就绪 / busy）加临时日志，
      取失败前后的记录 —— 用 `custom-presets → focus-overlay` 这一对（真实文件顺序）
      复现，不必跑整轮
- [x] 1.2 定性结论：**两者叠加，主因是撞车后输家只挂 pending**。
      日志链条：`skills patch: deferred restart executing` → `spawn generation=100` →
      `catalog agent preset restart failed: dsh restart already in progress`（×2）→
      `pending kept after restart failure`（×2）→ 真正起来的子进程带旧 roster。
      直接后果：`getAgentPresets()` 在 bridge 未就绪时返回 `[]`，用户/测试看到
      `No agent modes are available in this deployment`（连内置 standard 都选不了）
- [x] 1.3 记录环境前提：整轮要在**磁盘与负载正常**的机器上跑。2026-11-14 有一次整轮塌成
      99 红 / 452 did not run —— 首个失败是 `switchPreset` 里 180s 超时，同时宿主盘掉到
      2.9G（别的会话在吃盘），那不是用例问题，数据不可用
- [x] 1.4 `custom-presets + focus-overlay` 已成为 3.2 分钟的定点复现，后续改动的验证都用它

## 2. 实现

- [x] 2.1 `flushCatalogPresetRestart` 的失败/拒绝分支补**有界延迟重试**（`CATALOG_RESTART_RETRY_MS`
      （实现见 `lib/catalog-restart-retry.js` + `flushCatalogPresetRestart`）
      ≈ 5000，`CATALOG_RESTART_MAX_ATTEMPTS` ≈ 3），只在「非 busy」时重试，不清 pending 语义
- [x] 2.2 目录再次变更时重置计数；进程退出/重启时清掉计时器（不留悬空 timer）
      （`reset()` 清两张额度与计时器；timer 用 `unref()`，不留悬空）
- [x] 2.3 额度用尽后保留 pending 并打一行可读日志（点名原因＋当前 roster 条目数）
      （`onExhausted` 按 reason 打两种日志，点名 roster 条目）

## 3. 规格与验证

- [x] 3.1 `openspec validate fix-catalog-preset-roster-convergence --strict` 通过
- [x] 3.2 单测/脚本：用一个可控的 `runtimeBusy` 桩证明「忙时不重试、空闲后补送成功」
      （`test-catalog-preset-restart` 的忙碌用例：忙时不重启、空闲后补送成功）
- [x] 3.3 **先证能红**：把 2.1 的重试去掉，脚本必须失败；还原后通过
      （各处注入均实测变红，见 tasks 5.3/6.3/7.3/8.3 的具体数字）
- [x] 3.4 整轮 fast e2e 复验：`focus-overlay:174` 与 `pack-agent-scoping:144` 应从
      `KNOWN_FLAKY` 的剩余红里消失；每文件末态收窄仍应为 0/137
      — **达成（2026-11-14 第五轮整轮）**：713 绿 / 3 红 / 22.7m，两条目标红**全绿**；
      剩下三条是 `session-open:150`（本就在 KNOWN_FLAKY）、`voice:152`（朗读按钮 0.4s
      素材后 10s 仍 `playing`，**单独跑也红**，与本次改动无关的既有缺陷）、
      `zhiyu-unread-badge:21`（单独跑绿，整轮里顺序相关）。此前四轮的红与教训见下：
      — **未达成（2026-11-14 干净环境实测）**：整轮 6 红 / 698 绿 / 23.4m，两条仍在；
      末态收窄 0/137（这一半成立）。补记实测到的**第三个洞**（前两个已修）：补送确实在跑
      （`declined: busy` / `declined: bridge not ready` 都出现，5s 后 `retry look` 也跑），
      但那一刻 `pending` 已是 **false**，同时又有 `delivered` —— 即**重启在飞期间 pending
      被清成 false、失败才置回**，于是一次卡住的 spawn（既不失败也不送达）既没有失败补送、
      也没有 pending 可查。下一个改动应是「在飞看门狗」：`dshBridge.restart` 超过
      N 秒未 resolve 即按失败计数并重试，而不是继续加补送次数/额度
- [x] 3.5 反向验证：在被推迟的一次重启上注入「永不再转移」，确认三次补送后停止且不 spin
      （策略测试第 3/8 组即该反向验证：额度用尽后不再排计时器、不 spin）

## 4. 收口

- [x] 4.1 归档（`openspec archive`）前备份 `openspec/specs/`，归档后验证 `agent-catalog`
      （2026-11-14 已归档；`agent-catalog` strict 通过；Totals +1 与 delta 的 1 条相符）
      的 strict 校验，并对账 `Totals` 与 delta 条数（本次应为 +1 added）
- [x] 4.2 若这两条 e2e 确实转绿，把对应文件从 `KNOWN_FLAKY` 摘掉（附判据与轮次）
      （`focus-overlay` / `pack-agent-scoping` 已出 KNOWN_FLAKY，附轮次与判据）

## 5. 第三个洞：在飞重启会锁死桥（已修，`6f8aa82fc`）

- [x] 5.1 病根在 `dsh-bridge.js`：`restart()` 把 `#restarting` 置真、只在 `finally` 清；
      而 `#spawn()` 里 initialize 的**重试阶梯是 `INIT_RETRIES = 20` × `REQUEST_TIMEOUT_MS = 60s`**
      （"no adapter registered for provider" 这一种才重试，但负载下正好是它）。也就是说
      一次卡住的 spawn 可以让 `#restarting` 真上 20 分钟，期间**任何** restart 都报
      `dsh restart already in progress`，`isReady()` 一直 false ⇒ `getAgentPresets()` 恒 [] ⇒
      用户看到 "No agent modes are available"。这不是"补送不够"，是桥被锁死
- [x] 5.2 改法：给 initialize 阶梯一个**总预算**（如总 90s，超出即放弃并 kill 子进程、
      抛出带龄期的错误），保证 `#restarting` 最多真那么久；`restart()` 的
      "already in progress" 错误里带上已进行时长，便于日志里一眼看出是卡住而不是撞车
- [x] 5.3 判据：单测里把 `DSH_INIT_RETRIES`/`DSH_REQUEST_TIMEOUT_MS` 压小的风洞（已有 env 开关），
      断言总预算耗尽后桥仍可再次 restart；e2e 用 focus-overlay:174 / pack-agent-scoping:144
      复验（先证能红：旧实现下必须仍红）
- [x] 5.4 风险点先想清：kill 子进程会让当前回合失败——但那一回合本来就在一个卡死的 spawn 上，
      且现状是**整个 cell 无可用 agent 模式**。要在日志里点名"这是超时放弃，不是撞车"

**实现结果（2026-11-14）**：

- `DSH_SPAWN_BUDGET_MS`（默认 45s）+ `DSH_INIT_TIMEOUT_MS`（默认仍 10s，SDK 缺省同值）；
  超预算即 `client.close()` 关掉这个子进程、抛 `dsh spawn abandoned after Nms (budget …)`，
  **任何** spawn 失败都关掉子进程（半初始化的运行时仍占着 dsh home）
- 能力探针受剩余预算约束（`client.request(method, params, timeoutMs)`），不再各自 60s 把重启吊住
- `restart already in progress (running Ns)` 带上龄期；`ready` 行打出 spawn 耗时
- **实测正常 spawn 1.2–6.0s**（整轮 20+ 次），所以 45s ≈ 8–35 倍裕量；抬预算前先看这条日志
- 测试 `scripts/test-dsh-bridge-spawn-budget.mjs` 用真实桥 + `DSH_BIN` 桩驱动 3/3 通过
  （不收敛的阶梯在预算内放弃、子进程被杀掉、桥仍可再 restart；正常 spawn 不被预算打断；
  在飞时第二次 restart 报龄期）；抽掉预算判据即变红

## 6. 第四个洞：重启窗口被当成「没有 agent 模式」（已修，`70e216b44`）

- [x] 6.1 定性：装包触发目录/skills 重启，紧接着发出的**用户切换**落在 spawn 窗口里，
      `getAgentPresets()` 因 `isReady()` 为假答 `[]`，用户看到
      "No agent modes are available in this deployment"（focus-overlay:289 实测）
- [x] 6.2 改法：`getAgentPresets()` 先等在飞重启（有界 30s，`BRIDGE_RESTART_WAIT_MS` 可覆盖）；
      「什么都没在飞且未就绪」才诚实答空。用户动作的重启（agent 模式 / 模型 / 思考深度 /
      工作区 / 插件）统一走 `restartWhenFree`：撞上背景重启就等它结束再试，不把
      `already in progress` 当结果交给用户。目录补送与 mcp-delivery 的失败语义不变
- [x] 6.3 判据：`test-catalog-preset-restart` 8/8；两条新用例各自注入后能红
      （去掉等待 ⇒ 「答空」与「restart 数停在 1」）
- [x] 6.4 定点复验：`custom-presets + focus-overlay` **12/12 通过**（此前同一条 :289 红）

## 7. 第五个洞：推迟吃掉了失败额度（已修）

- [x] 7.1 定性：整轮 e2e（11-14）里 `still undelivered after 3/3 attempt(s)` 出现在
      **连续三次「忙」推迟**之后 —— 推迟与失败共用一个额度，于是一段忙碌就把这一集的
      额度用尽，此后补送停摆；而那段忙碌本身就保证「下一次空闲转移」不会在 90 秒窗口内到
      来（focus-overlay:174 / pack-agent-scoping:144 的 90s 等待即死在这里）
- [x] 7.2 改法：`lib/catalog-restart-retry.js` 分两张额度 —— 失败仍是 3 次；**推迟**按同一
      5 秒节拍继续查看，额度独立且大得多（`CATALOG_RESTART_MAX_LOOKS` = 120 ⇒ 10 分钟），
      两者互不扣减。`onExhausted` 的日志按 reason 区分「重启一直失败」与「runtime 一直忙」
- [x] 7.3 判据：`test-catalog-restart-retry` 8/8（新增第 8 组：两张额度互不干扰）；
      `test-catalog-preset-restart` 9/9（新增「忙碌超过失败额度后，仅靠定时的补送即送达，
      不发 idle 事件」）。把推迟改回共享额度即变红（实测：9→8）
- [x] 7.4 规格：delta 补「推迟与失败分开计量」+ 两个场景；`openspec validate --strict` 通过

## 8. 第六个洞：`initializeTimeoutMs` 在 shim 里被静默丢掉（已修）

- [x] 8.1 定性：pair 复现（delegation → focus-overlay）日志里出现
      `[mcp-delivery] skills patch: restart collided (initialize timed out after 60000ms …)`。
      `dsh-bridge` 把 `DSH_INIT_TIMEOUT_MS` 传给 `dshClientRuntime()`，而
      `lib/dsh-client-launch.js` 的签名只解构 `{command,args,cwd,env,requestTimeoutMs,shutdownTimeoutMs}`
      ⇒ 该键被丢在地上、客户端退回 60s 请求超时。**45s 的 spawn 预算也拦不住它**：
      预算只在该次失败属于可重试的 adapter 竞态时才查「剩下多少」，纯超时直接上抛
- [x] 8.2 改法：shim 转发 `initializeTimeoutMs`（与 `requestTimeoutMs`/`shutdownTimeoutMs` 同款写法）
- [x] 8.3 判据：`test-dsh-bridge-spawn-budget` 新增第 4 例（桩永不答 initialize，断言耗时落在
      1200ms 档而不是 60s）；抽掉那行即红，实测 **60014ms**
- [x] 8.4 定点复验：`delegation + focus-overlay` **8/8 通过、EXIT=0**（此前后者 :174 红 1.5m）

## 9. 「谁占着共享子进程」要能点名（已上）

- [x] 9.1 `ctx.describeRuntimeBusy()`：把 reservations / collectors / taskTurns / streaming /
      workers 连名字一起打出来；`flushCatalogPresetRestart` 的推迟日志（最多每 30s 一条）用它
- [x] 9.2 首用即定位：放大窗口里那条是 `streaming=[platform-fdea4ec6-…]`——一个**网页回合**
      未结束，而不是我先猜的委派任务回合。判据纪律：先让日志点名，再照着名字查
