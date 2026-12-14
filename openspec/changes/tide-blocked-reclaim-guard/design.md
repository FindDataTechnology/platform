# Design: tide-blocked-reclaim-guard

## D1 树未变的判据

与 add-judge-verdict-idempotency 同一把尺：`git log -1 --format=%ct -- openspec/changes/<change>`。
树的 commit 时间晚于该卡最新 `task.gate`(block) 事件 → 树变了 → 允许重跑。
判据纯函数化（`reclaimDecision({status, forced, treeChangedSince})`），runner 传值，
测试可对真台账复跑。

## D2 skip 不是终态

skip_blocked 保留 blocked 状态与事件轨迹，人工/升级机制（escalate 事件、rework 泵）
仍可介入；`--force-redo` 与树变化是两条逃生口。不发明新状态。

## D3 drive 侧与 runner 侧互补

runner 侧守卫防「重跑同一 blocked 卡」；drive 侧过滤防「为 needs 不可满足的 change
白白 spawn lane」。两侧都收敛到同一判据，任一侧单独生效都不会比现状差。

## D4 为什么 3ms 封顶在 run 内存里

立即死亡的会话（spawn 失败/瞬时错误）在台账上 indistinguishable 于正常快回合；
用 settle 时长 <1s 判据 + 同 run 计数即可，无需持久化（跨 run 重试仍受 children 闸）。
