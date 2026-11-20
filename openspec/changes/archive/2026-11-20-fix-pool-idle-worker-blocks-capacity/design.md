## Context

`server/worker-slots.js` 的 `scheduleNext()` 是唯一派发点：

```js
const placeable = (id) => {
  …
  if ([...workers].some((w) => !w.busy && w.persona === persona && (!w.humanPriority || human))) return true;
  if (workers.size + spawning < cap) return true;      // ← 容量按「worker 个数」
  return human && !humanExtraOut;                      // ← 人优先额外槽
};
```

`workers` 里的 worker 是**终身绑定岗位**的（`spawnWorker(persona)` 把岗位烤进私有 mcp patch），所以「一个空闲 worker」只有在岗位也匹配时才是可用槽。实现却把 `workers.size` 整个当成"已占用名额"，于是：

```
cap=4 · busy=2 · idle=2 · queued=6  →  一条也派不出去
```

`idle=2` 的那两个 worker 岗位与队列不匹配；它们要等 `REAP_SCAN_MS=60s` 的扫描发现自己 `lastUsedAt > 5min` 才被回收，名额才回来。每次岗位切换都可能白等最多 5 分钟，混合岗位下的有效并发约为 cap/2。

## Goals / Non-Goals

**Goals**

- 让"满池"与"满负荷"对齐：空闲且岗位无人等待的 worker 必须在有任务等槽时立刻让位。
- 不改任何既有语义：cap 上限、岗位终身绑定、idle reap、人优先额外槽、广播事件面。
- 回收有日志、可判据。

**Non-Goals**

- 不做 worker 复用跨岗位（岗位烤在 mcp patch 里，改绑需要重建，等于换 worker）。
- 不动 `FLEET_MAX_INFLIGHT`（舰队级准入闸，另一个维度，本次未被它卡住：队列里 5 条来自 5 个不同舰队）。
- 不改 idle reap 超时（5 分钟是成本控制，不是这次的病）。

## Decisions

### D1：在 `placeable` 里加"可回收"判据，在派发分支里执行回收

`placeable` 会被 `findIndex` 对多个 id 反复调用，MUST 保持无副作用。因此：

- 纯谓词 `hasRetirableIdle(persona)`；
- 真正的回收 `retireIdleWorker(persona)` 只在确定派发该 id 时调用一次。

`placeable` 的最后一行由 `return human && !humanExtraOut;` 扩为：

```js
const beyond = workers.size + spawning >= cap;
if (!beyond) return true;
if (human && !humanExtraOut) return true;      // 人优先额外槽，先于回收
return hasRetirableIdle(persona);              // 名额可换岗
```

顺序很重要：**人优先额外槽先试**。否则一次人唤醒会先把别的岗位的空闲 worker 回收掉，白白重建一个。

### D2：可回收 = 空闲 ∧ 岗位 ≠ 目标岗位 ∧ 该岗位没有排队任务

```js
function hasRetirableIdle(persona) { return retireCandidate(persona) !== null; }
function retireCandidate(persona) {
  const wanted = new Set();
  for (const id of waiting) {
    const t = engine.getRecord(id);
    if (t?.preset) wanted.add(t.preset);
  }
  const spare = [...workers].filter((w) => !w.busy && w.persona !== persona && !wanted.has(w.persona));
  if (!spare.length) return null;
  return spare.reduce((a, b) => (a.lastUsedAt <= b.lastUsedAt ? a : b)); // 最久未用
}
```

`wanted` 覆盖**所有**排队任务（含当前这条，但当前这条的岗位 ≠ 候选岗位，不影响判定）。为什么必须排除"其岗位仍有排队任务"的 worker：那些轮次本来就在等这个 warm worker，抽走它等于让它们重新冷启动，把一次的等待换成两次。

### D3：回收 = 从 `workers` 同步摘除 + `stopBridge`（异步、best-effort）

```js
function retireIdleWorker(persona) {
  const w = retireCandidate(persona);
  if (!w) return false;
  workers.delete(w);              // 同步摘除：名额立刻回到池里
  if (w.humanPriority) humanExtraOut = false;
  stopBridge(w.bridge);           // 与 idle reap 同一条关停阶梯
  emitPoolState();
  console.log(`[worker-pool] retired idle ${w.id} (persona ${w.persona}, unused ${Math.round((Date.now()-w.lastUsedAt)/1000)}s) so ${persona} can take the slot`);
  return true;
}
```

用既有 `stopBridge`（`shutdown()` → `close()` 回退），与 reap 完全同路；不新造关停路径。

### D4：`beyondCap` 的判定要在回收之后重算

现有分支：

```js
const beyondCap = workers.size + spawning >= cap;
if (beyondCap) humanExtraOut = true;      // 旧逻辑把"超额"一律当作人优先槽
```

改成：

```js
let beyondCap = workers.size + spawning >= cap;
if (beyondCap) {
  if (human && !humanExtraOut) {
    humanExtraOut = true;                 // 人优先额外槽：先不动别人的 worker
  } else {
    if (!retireIdleWorker(persona)) return;
    beyondCap = workers.size + spawning >= cap;   // 回收后应已为 false
  }
}
```

`return` 只在"确实无路可走"时发生——此时 `placeable` 也不可能对该 id 返回 true（同一判据），所以不会把其它可派任务挡在 `waiting` 里。

### D5：不加开关

行为是 spec 判据的直接实现（"slot frees"包含"该槽的岗位已无人等待"），没有需要灰度的场景。回滚 = 回退镜像。加一个 env 只会多一条"开关没开却以为是常态"的读面。

## Risks / Trade-offs

| 风险 | 判据 / 缓解 |
|---|---|
| 回收后 spawn 失败，名额白白丢掉一个 warm worker | 失败走既有 `.catch` → `spawning--` → `engine.runOnPrimary(id)`；回收只是把"5 分钟后本来也会被 reap 的"worker 提前关掉，最坏回到今天的路径 |
| 稳态抖动：任务交替需要两个岗位，反复重建 worker | `retireCandidate` 只取**最久未用**，且排除"岗位仍有排队任务"的，天然保留热的那个；1 秒内连续同一岗位的轮次会命中 `Reuse an idle same-persona worker` 分支 |
| 与 idle reap 竞争：回收的 worker 同时被 reap 扫描到 | `workers.delete(w)` 后 `reapTimer` 的 `[...workers]` 快照里已无它；`stopBridge` 幂等（`shutdown()` 内部的 EOF 阶梯），重复关停无害 |
| 把 `humanExtraOut` 回收掉却忘了复位 | `retireIdleWorker` 里显式复位；design 的这条就是实现 checklist |
| 评测/测试拿到 0 回收，看起来"改了个寂寞" | 单测必须先证明**能红**：在旧实现上跑同一条用例（idle 不匹配 + queued>0）应断言失败 |

## Migration Plan

1. 代码 + 单测进 `server/worker-slots.js`，先在本机 `node --test` 上红→绿。
2. 出片（只 2 文件 delta），按既有发布通道回填 `image-publish`。
3. 线上验证：`/api/tasks/stats` 的 `idle>0 && queued>0` 组合应在秒级内消失；`queue staleness` 丢弃计数在早高峰窗口内应显著下降（对照今日 3h/11 条）。
4. 回滚：镜像回退到上一 tag（本次无配置、无数据迁移）。

## Open Questions

- 早高峰结束后，`*/20` 与 `*/30` 这类短周期监控是否仍会在 10 分钟墙上被丢？本 change 只修"名额被钉住"，不承诺"等待一定低于 10 分钟"——若回收后仍被丢，剩下的杠杆是剪枝（同岗位重复排期、实验舰队）而不是继续加槽。
- `TASK_WORKER_MAX=6` 是否还有价值？建议先让本修复跑一个完整早高峰再判断：若 `busy` 能稳定顶到 4，则 4 已经够用，6 只是更多内存。
