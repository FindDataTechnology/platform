# bootstrap-override — 1.3 由协调岗直做（2026-12-16 17:3x）

## 事实

1.3（claim 竞争退避+3 轮具名跳过）是修「卡派不出去」的机制本身。实测：
本卡 17:11、17:12 两轮派发都被同一竞争打回（offer→52s stale reclaim→queued），
正是它要修的缺陷形态——lane 起不来是因为台账锁竞争，而修锁竞争的卡自己也
被它挡住。这是用户 2026-12-15 授权的 bootstrap 例外通道的教科书场景：
「绝对必要时介入 tide 开发流程排卡点」。

## 做了什么（最小面）

`scripts/tide-run-backlog.mjs`：stage=claim/start 失败后——指数退避
（200ms 起 2s 封顶）+ 同卡 3 轮失败 → `task.ledger_contended` 事件 + 本 run
剩余轮次跳过（`ledgerContendedSkip`）。纯增量 ~30 行，两条邻测复跑绿。

## 真判据不豁免

1.2 的并发注测（双进程同 wave ×20 轮）仍需 lane 交付——它判的是 closeWave
竞态不是本文件。1.3 自身的机制验证：下轮观察真实派发中 ledger_contended
是否只在竞争时出现（事件面可查）。

## 审计

提交信息带 tide(bl-tide-wave-close-idempotent-fix--1.3) 锚 + 本 note。
