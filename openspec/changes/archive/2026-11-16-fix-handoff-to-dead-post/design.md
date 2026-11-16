# 设计：把存活判据搬到每条造回合的入口

## 判据放在哪：一份，可注入

现有判据在 `server/routes/fleets.js:244`（`dispatchTargetRunnable`），它闭包了 `resolveFleetTarget`（= `resolveTarget`）。四条入口分散在三个模块 + 一个路由，其中 `server/fleet-handoffs.js` 与 `server/fleet-event-wake.js` 是 `server.js` 的依赖注入式 seam（函数签名收 `{ db, engine, ... }`），不 import 路由模块。

三选一：

1. **各入口自己写一份解析** —— 否决。这正是「第二套判据」：`resolveTarget` 有七个分支（persona/auditor/cluster/tool/bot/a2a/未知类型兜底判死），复制一份必然分叉，而分叉的两边各自都能绿。
2. **让 `fleet-handoffs.js` / `fleet-event-wake.js` 反向 import 路由模块** —— 否决。`server.js` 同时 import 两者与路由，反向依赖把 seam 变成环；出片时 ESM 环的失败形态是「某个函数在特定加载顺序下是 `undefined`」，不是启动即崩。
3. **判据搬进独立小模块（纯函数、零依赖），解析器由调用方注入** —— 采用。

新增 `server/fleet-target-runnable.js`：

```js
export function targetRunnable(target, resolve) {
  if (!target) return { ok: false, error: "the target post no longer exists" };
  if (target.targetKind === "cluster" || target.targetKind === "tool") return { ok: true };
  const r = resolve({ targetKind: target.targetKind, targetId: target.targetId });
  if (r?.alive === true) return { ok: true };
  return { ok: false, error: `post '${target.title}' is parked: its target ${target.targetKind}/${target.targetId} no longer exists — restaff it before dispatching` };
}
```

`server/routes/fleets.js` 保留既有导出名，改为薄壳：`export const dispatchTargetRunnable = (t, resolve = resolveFleetTarget) => targetRunnable(t, resolve);` —— 既有单测（`scripts/test-dispatch-target-runnable.mjs` 6 例）因此**一字不改仍然绿**，同时它成为「搬家没搬坏」的回归证据。

解析器注入：`server.js` 第 76 行已经 `import { resolveFleetTarget }`，把它加进两个 seam 的 deps 对象（`igniteFleetEdges` 的 1725 行、`triggerFleetEventWake` 的 1708 行）。缺省值**不给**——`targetRunnable` 拿到 `resolve` 为 `undefined` 时会在调用处抛，而不是静默放行。静默放行是这次要修的病本身。

## 四条入口各自「拒绝」长什么样

拒绝形态不能统一，因为四条入口的调用方不同——统一成一种会有一条显得不对劲，而「不对劲」正是日后被删掉的那条。

| 入口 | 拒绝形态 | 理由 |
|---|---|---|
| 接棒边 | 不建任务 + `member_turn_events` 失败行（`runtime_not_ready`） | 已有先例：链深越界、工具岗缺 `args` 两处就是这么拒的。调用方是人（上游回合已结束），没有 HTTP 可以回。 |
| 事件唤醒 | 同上 | 同上。入站消息是外部 webhook，回不了 4xx——账本行是唯一可读的出口。 |
| 拍板送达 | 409 | 路由，主人点的按钮；该分支其余形态（passive cluster post）已是 409。 |
| 委托-persona | 400 | 路由，与其既有「unknown market agent」同档：都是「你点的这个目标不存在」。 |

`error_kind` 用 `runtime_not_ready` 而不是 `other`：它与今天「工具岗缺 args」同类（目标面不可运行），而这个值在既有运维读数里已经被理解，不引入第八个枚举。

## 为什么不 MODIFY 派发那条需求

`agent-fleet-orchestration` 里已有「派发只发生在一个可能成功的岗位上」（2026-11-15 归档时新增）。把它的正文改成通用规则会让**需求名与正文不符**（名字写的是派发）；而重命名需求在 MODIFIED 里表现为「删一条 + 加一条」，且 AGENTS.md 记着场景名不能重命名。新增一条只讲「其余入口」的需求，代价是两段散文相邻、代码上仍只有一份判据——这个代价可以接受。

## 测试策略

- **判据搬家不搬坏**：`scripts/test-dispatch-target-runnable.mjs` 原样跑（6 例），全绿即证薄壳等价。
- **新用例** `scripts/test-target-runnable-entrances.mjs`：用假 resolver 直接驱动四条入口的拒绝路径（不启 HTTP），断言「不造任务 + 写对账本行 + 活目标照常」。接棒与唤醒的 seam 本来就是函数式注入，能直接调。
- **路由两条** 挂现成夹具：`scripts/test-fleet-decision-lane.mjs` 已有 `persona-dead` 的 `ALIVE` 桩，加一条「execute-now 到死岗位 → 409 且不建任务」；`scripts/test-delegation-admission.mjs` 加一条「persona 不在 roster → 400」。
- **红证**（每处一次）：把 `targetRunnable` 临时改成恒返回 `{ ok: true }`，上面对应的用例必须转红；只留一处红证等于没证——四个入口姿势不同，错法也不同。

## 刻意不做

- **不碰 `cron` 建作业**：`preset` 写成 `websearch::web_search` 而不带 `tool:` 是写入面形状问题（`addJob` 归成 `persona`），与「目标活着吗」不是同一个问句。产线 12 条、最近 11-13T03:05Z，另开 `fix-cron-preset-shape`。
- **不改 `reconcileFleet`**：它已经是正确的那一层（`!target.alive` ⇒ `pauseJob`），本变更只补「暂停挡不住的那些入口」。
- **不给四条入口加开关**：没有 `ENFORCE_*` 环境变量。开了可关的判据会在第一次误拒时被关掉，然后没人再打开。
