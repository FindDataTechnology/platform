# 设计：轮换判据按历史行的类型分流

## 问题形状

轮换门在 `runExecutionTurn()` 开头，三支并集：

```js
const overflowAsked = t.rotateNextSession === true;
const lastOutcome = t.history[t.history.length - 1];
const lastFailed = Boolean(lastOutcome) && lastOutcome.success !== true;
if (t.trigger === "schedule" && (overflowAsked || lastFailed || shouldRotateSession(t.history))) { … }
```

`lastFailed` 是唯一按**形状**而不是按**类型**读历史的地方，而同文件已经 import 了
`classifyHistoryEntry`——读方唯一入口，注释明写「新写入的条目靠 kind；旧条目靠形状回退……
别在调用方再写一遍 if」。

## 决定：按 kind 分流，而不是再写一遍 if

```js
export function rotationCause(t, { window, ratio } = {}) {
  if (!t || t.trigger !== "schedule") return null;
  if (t.rotateNextSession === true) return "overflow";
  const last = Array.isArray(t.history) ? t.history[t.history.length - 1] : null;
  if (classifyHistoryEntry(last) === HISTORY_KIND.EXECUTION && last.success !== true) {
    return "failed_round";
  }
  if (shouldRotateSession(t.history, { window, ratio })) return "context_pressure";
  return null;
}
```

`classifyHistoryEntry` 对旧数据（无 `kind`）已经做了形状回退：`{success:null, missed:N}` ⇒
`MISSED`；`EXECUTION_STATES.has(state)` ⇒ `EXECUTION`；其余 ⇒ `META`。所以这个改动对存量行
同样正确，不需要迁移。

## 为什么记 `sessionRotatedCause`

`sessionRotated: true` 现在是三支并集，行上不记成因。2026-11-15 审计 6 行轮换时，我只能靠
「上一行 success + token 数值」反推，其中一支还反推不出来。把成因写在执行行上，读方就不必
再猜——这与仓里 `softStop` / `contextPressure` / `skippedReason` / `wrapUp` / `salvageSkipped`
是同一套做法（「不标原因的话，读面只能对着 error 文本猜」）。

存量行没有这个字段是**正常的**：它是增量遥测，不是判据的输入。任何按它做的统计都必须
先判字段在不在（缺字段＝该行出自本次改动之前）。

## 未解的一支（本 change 不处理，记在案）

按现行三条规则反推，2026-11-15 的 1,004 行轮换里有 **123 行**对不上：上一行成功、
token 远低于阈值（例如 28,931 / 32,371 / 43,892，阈值 89,600）。我排除了两种解释：

- **不是「上一轮还没收尾、这一轮就起跑」**：69 个可算的样本里，`this.start − (prev.start +
  prev.duration)` 中位数 3,228 秒、只有 1 个为负 ⇒ 不是重叠写序。
- **不是老版本规则**：这些行分布在 11-10 至 11-15，今天仍有 3 行。

剩下一条**未验证的假设**：`if (!ok && overflowed) t.rotateNextSession = true;` 没有 trigger
守卫，而消费它的地方有（`t.trigger === "schedule"`）⇒ 一个**手工/catch-up 回合**溢出会把
粘性标记留给**下一次排期轮**去消费。若成立，说明真溢出确实发生过（只是行上不留痕），
那本 change 记的 `sessionRotatedCause: "overflow"` 正好让下一次能直接看见。

本 change 的修法与这一支无关：`missed` 那一支（93 行）是确定的，因为它不依赖任何未知通路。
