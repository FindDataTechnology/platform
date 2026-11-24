# Design

## 缺陷形状

```
                     ┌─────────────── 有测试 ───────────────┐
server.js            │                                      │
ctx.triggerFleetHandoffs ──?──> igniteFleetEdges ──────────> 下游任务
   (无 resolveTarget)              (入口抛 TypeError)         被创建
        ▲                                ▲
        │                                │
   没有测试覆盖                     有测试覆盖（但都自己传 resolveTarget）
```

两侧都绿，接缝红了七天。这不是「测试不够多」，是**测试选错了接缝**。

## D1 · 修复就一行，不动结构

```js
      rosterPresetId,
+     resolveTarget: resolveFleetTarget,
      chainFor: (edgeKind) => ctx.fleetTurnLedger?.chainFor?.(ledgerTurn, edgeKind) ?? null,
```

`resolveFleetTarget` 已在 `server.js:79` 导入（`routes/fleets.js` 导出），`ctx.triggerFleetEventWake` 与 `fl...` 两处已用同款写法。不做「让 `fleet-handoffs.js` 自己 import」——那个文件刻意保持单向依赖，自己 import 会与 `routes/` 形成环（原注释已写明）。

## D2 · 回归测试必须钉在调用点，不是函数边界

判据：**把修复还原回去，这条测试必须红**。做法：

1. 用现有测试基建起一个真 cell server（`scripts/` 里已有多个 `startServer` 型辅助，`test-process-hygiene` 规格规定了进程组清理）。
2. 经 REST/REST 或直接 `ctx` 造一支只有两岗、一条 handoff 边的舰队。
3. 让上游岗跑完一轮（用既有 stub turn 通道，不接真模型）。
4. 断言：下游岗存在一条新任务，且 `origin.fleet.memberId` 指向上游。

第 4 步在今天 HEAD 上是红的——这正是它的价值。

不采用的方案：给 `igniteFleetEdges` 加默认 `resolveTarget`（会掩盖同类遗漏，且与 11-15 的设计意图相反）。

## D3 · 调用点扫描（防复发）

单一实现、单点判据：

```
扫描 server.js 顶层（非测试、非注释）中每个
  igniteFleetEdges( / triggerFleetEventWake( / deliverFleetEventWake( 调用
断言其对象字面量包含 resolveTarget 或 resolveFleetTarget
```

- 白名单：**显式**列出「确实不需要解析」的调用点（目前为空），每条带一行理由；空即代表「全部都需要」。
- 失败信息必须指名行号与缺失的参数名，不能只说「扫描失败」。
- 不做 AST 解析器（仓库已用 biome，但没有暴露查询面）；用一层括号配对 + 字面量提取即可，且自带一条自检（构造一个缺参数的样例字符串，断言扫描判它为红）——否则扫描器自己可能是哑的。

## 风险

| 风险 | 处置 |
|---|---|
| 修复后接棒链突然「开始工作」，积压的旧边一次性点火 | 边点火按「回合身份 + 边种类 + 目标岗位」幂等（`agent-fleet-orchestration` 已有此 requirement），且只在上游**新回合收口**时评估，不会追溯历史 |
| 接线测试依赖真进程，慢且易 flaky | 归入 e2e 的 smoke 档而非 unit 档；若超过 20s 则降级为「起 server + 直调 ctx」的进程内变体 |
| 扫描器误报（多行调用、变量拼接） | 白名单机制 + 自检样例；宁可报红让人加白名单，也不静默放行 |
