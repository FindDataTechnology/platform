## Context

`fix-turn-budget-soft-stop`（已上产，镜像 `sha-8897e9b` 在役）把舰队回合的超时从「撞墙空手失败」改成「80% 处软停、剩余预算交给收尾车道」。产线复核（2026-11-14）显示前半段完全兑现、后半段几乎没发生，本 change 只修后半段。

## Decisions

### D1. 断点在 worker 车道的 catch，不在判据

`collectTurn` 的软停以 `settle(reject, err)` 收口。调度侧有两个结算入口：

```
串行链 (cron-runner.js attempt):
  catch (e) → shouldSalvageReport(e.detail, {interrupted, isFleet}) → runWrapUpReport → detail.wrapUp
  if (out.error) → attributeFailureAndSalvage(...) → detail.wrapUp

worker 池 (worker-slots.js runOnWorker):
  catch (e) → settle({ok:false, ...e.detail})          ← 只转发，不问收尾
  if (result.error) → attributeFailureAndSalvage(...)  ← 早停走不到这里
```

早停（压力/软停）必然是 rejection，因此在 worker 车道永远落在第一行。线上形态与之一一对应：131 条软停轮、`wrapUp` 1 条、`salvageFacts` 1 条、且是同一行（串行链）。

**选择**：在 worker 的 catch 里接同一条判据，而不是把早停改成 `result.error` 形状。理由：早停是 `collectTurn` 的收口语义，改成返回值会波及 `settle` 幂等、槽释放与所有既有用例；补一条接线是加法。

### D2. 收尾预算 = 让出的剩余预算，不是固定 240 秒

`WRAPUP_TIMEOUT_MS = 240_000` 是压力型收尾的经验值（90 秒太少）。但软停省下的是 `budget - elapsed`（默认 600−480 = 120 秒）——用固定 240 秒会把「省下的两倍」还回去，与软停的目的（让出槽位）直接矛盾。

**选择**：新增纯函数 `remainingWrapUpMs(detail)`，取 `budgetMs - elapsedMs` 并钳制 [15s, 240s]，数不可用时回落到 240s（压力型 detail 没有这两个字段，行为不变）。

**否决**：把 `WRAPUP_TIMEOUT_MS` 直接调小到 120 秒——那会削掉压力型收尾的能力，而压力型是本功能的既有承诺。

### D3. 「没被问」必须留痕

本次缺陷能隐身一天，靠的正是「什么都没记」：130 行既无 `wrapUp` 也无 `salvageSkipped`。串行链只在 `contextPressure === true` 时写 `salvageSkipped`，软停型落在两者之间。

**选择**：跳过分支对 `pressure || softStop` 都写 `salvageSkipped`（含五个事实）。判据要求「`wrapUp` 或 `salvageSkipped` 至少出现其一」，让下一次同类断裂在账本上自己现形，而不是再靠人肉 grep 镜像。

### D4. `runWrapUpReport` 的 collector 必须自己结算

发送失败（会话刚被取消）时，`collectTurn` 已创建、`timeoutMs`（240s）定时器已挂、但没人结算它。这一条不是本 change 的主题，却是它逼出来的：新用例文件断言跑 50ms、`duration_ms` 却是 240917。修法是自建 abort map 并在 `finally` 里结算——幂等，正常路径是 no-op。

## Risks / Trade-offs

- **槽位占用**：收尾仍占用 worker 槽位（与串行链一致）。已按 D2 把占用上限从 240 秒压到「让出的预算」，但没有改成异步后台——那会让 `detail.wrapUp` 永远拿不到结果，账本失去意义。
- **重复 prompt 到已取消会话**：生产实测软停轮的收尾是瞬时 `ok:false`，不会挂住；测试里的假 bridge 也必须按这个形状应答，否则用例量的是超时而不是行为。
- **派发优先级不变**：本 change 不触碰 `resolveTurnBudgetMs`、软停比率、`FLEET_BUDGET_SOFT_STOP`。
