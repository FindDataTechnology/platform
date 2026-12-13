# Design: tide-budget-slot-discipline

## D1 为什么必须动调用方而不是 admitSession

`admitSession` 的语义（落行、计窗口、按 harness 帽）被 conductor、lane、单测多处
依赖。把「排队不算 live」塞进 admitSession 会让「落了一行就是一次新会话」这个
不变量在所有调用方处变模糊。调用方纪律最窄：预检只读、派发时恰好一次 admit。

## D2 预检的判据（只读推算）

```
liveNow = sessionBudgetStatus().live            // open 行
remaining = maxLive - liveNow - admittedWaiting // 本 run 已 admit 未开始
canTake  = remaining > 0 && hourlyRemaining > 0 && harnessLive < cap
```

`admittedWaiting` 是**本 run 内存集合**（不是行）：预检刚通过、真 admit 还没落行的
那几张。这样就算预检与真 admit 之间有间隙，也不会超发。

## D3 refusal 唯一写入点

`admitSession` 内部已经写 refusal（recordBudgetRefusal）。本 change 删掉预检处的
refusal 写入与 `refusedThisRun` 冗余写，`refusedThisRun` 只在真 admit 失败时更新。

## D4 与 b7 回退版的差异

| | b7 版（已回退） | 本 design |
|---|---|---|
| 窗口计数 | 预 admit 落行 → 翻倍 | 预检不落行 |
| refusal 行 | 两处写 | 只 admitSession 写 |
| fixture 影响 | 未处理 | 显式列为验收项 |
