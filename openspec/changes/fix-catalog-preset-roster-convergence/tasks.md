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

- [ ] 2.1 `flushCatalogPresetRestart` 的失败/拒绝分支补**有界延迟重试**（`CATALOG_RESTART_RETRY_MS`
      ≈ 5000，`CATALOG_RESTART_MAX_ATTEMPTS` ≈ 3），只在「非 busy」时重试，不清 pending 语义
- [ ] 2.2 目录再次变更时重置计数；进程退出/重启时清掉计时器（不留悬空 timer）
- [ ] 2.3 额度用尽后保留 pending 并打一行可读日志（点名原因＋当前 roster 条目数）

## 3. 规格与验证

- [ ] 3.1 `openspec validate fix-catalog-preset-roster-convergence --strict` 通过
- [ ] 3.2 单测/脚本：用一个可控的 `runtimeBusy` 桩证明「忙时不重试、空闲后补送成功」
- [ ] 3.3 **先证能红**：把 2.1 的重试去掉，脚本必须失败；还原后通过
- [ ] 3.4 整轮 fast e2e 复验：`focus-overlay:174` 与 `pack-agent-scoping:144` 应从
      `KNOWN_FLAKY` 的剩余红里消失；每文件末态收窄仍应为 0/137
      — **未达成（2026-11-14 干净环境实测）**：整轮 6 红 / 698 绿 / 23.4m，两条仍在；
      末态收窄 0/137（这一半成立）。补记实测到的**第三个洞**（前两个已修）：补送确实在跑
      （`declined: busy` / `declined: bridge not ready` 都出现，5s 后 `retry look` 也跑），
      但那一刻 `pending` 已是 **false**，同时又有 `delivered` —— 即**重启在飞期间 pending
      被清成 false、失败才置回**，于是一次卡住的 spawn（既不失败也不送达）既没有失败补送、
      也没有 pending 可查。下一个改动应是「在飞看门狗」：`dshBridge.restart` 超过
      N 秒未 resolve 即按失败计数并重试，而不是继续加补送次数/额度
- [ ] 3.5 反向验证：在被推迟的一次重启上注入「永不再转移」，确认三次补送后停止且不 spin

## 4. 收口

- [ ] 4.1 归档（`openspec archive`）前备份 `openspec/specs/`，归档后验证 `agent-catalog`
      的 strict 校验，并对账 `Totals` 与 delta 条数（本次应为 +1 added）
- [ ] 4.2 若这两条 e2e 确实转绿，把对应文件从 `KNOWN_FLAKY` 摘掉（附判据与轮次）

## 5. 第三个洞（已定位，未实现）：在飞重启会锁死桥

- [ ] 5.1 病根在 `dsh-bridge.js`：`restart()` 把 `#restarting` 置真、只在 `finally` 清；
      而 `#spawn()` 里 initialize 的**重试阶梯是 `INIT_RETRIES = 20` × `REQUEST_TIMEOUT_MS = 60s`**
      （"no adapter registered for provider" 这一种才重试，但负载下正好是它）。也就是说
      一次卡住的 spawn 可以让 `#restarting` 真上 20 分钟，期间**任何** restart 都报
      `dsh restart already in progress`，`isReady()` 一直 false ⇒ `getAgentPresets()` 恒 [] ⇒
      用户看到 "No agent modes are available"。这不是"补送不够"，是桥被锁死
- [ ] 5.2 改法（待做）：给 initialize 阶梯一个**总预算**（如总 90s，超出即放弃并 kill 子进程、
      抛出带龄期的错误），保证 `#restarting` 最多真那么久；`restart()` 的
      "already in progress" 错误里带上已进行时长，便于日志里一眼看出是卡住而不是撞车
- [ ] 5.3 判据：单测里把 `DSH_INIT_RETRIES`/`DSH_REQUEST_TIMEOUT_MS` 压小的风洞（已有 env 开关），
      断言总预算耗尽后桥仍可再次 restart；e2e 用 focus-overlay:174 / pack-agent-scoping:144
      复验（先证能红：旧实现下必须仍红）
- [ ] 5.4 风险点先想清：kill 子进程会让当前回合失败——但那一回合本来就在一个卡死的 spawn 上，
      且现状是**整个 cell 无可用 agent 模式**。要在日志里点名"这是超时放弃，不是撞车"
