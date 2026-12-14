# 滞后水位必须落在「最后一次成功拉取」，不是「最后一条消息」

## Why

两条通道的滞后判定都拿**最后一条消息的时间**当水位。这个选择不是笔误，是当时只有两个字段可用的
妥协（kf 规格里甚至写死了「MUST NOT 使用最后检查时间」——因为 `lastCheckedAt` 在**拉取失败**时也会
推进，它证明"试过"，不证明"拿到过"）。

妥协的代价在**安静的通道**上暴露：

```
实测（archive，5 天窗口）：
  第 1 天：1 条消息
  第 2..7 天：每轮拉取都成功，上游明确回"没有新消息"
  → lag.level = lost（滞后 6.0 天，缺口感不可补偿）
  → archive_loss 里记了一笔 144 小时
  → patrol 打开 history_unrecoverable，且永不自动关闭
```

拉取器每一轮都成功、上游每一轮都答复过"没有新的"，账本却记下"我们丢了 6 天"。

这不是"多一条噪音"，是两个方向的硬伤：

- **合规留痕**：客户拿到的导出里会带一条不存在的数据丢失记录。账本一旦会自己编造缺口，
  它作为证据的价值就没有了。
- **运维**：kf 是**客服**通道，一个客服号三天没人说话是常态。窗口 3 天 ⇒ `doctor` 会长期
  以 `lost` 阻塞、退出码 1，`activate` 也永远"未就绪"。假红久了，真红就没人看。

反方向也危险：如果把水位直接改成 `lastCheckedAt`，会立刻**洗白真正的断流**——拉取失败时它照样
推进，6 天全失败也会显示新鲜。这正是两条通道都专门防过的那个缺陷。

所以需要一个**第三个字段**：`last_success_at`（最后一次**成功**拉取的时刻）。它同时满足两边：
失败不推进（真断流进账）、成功空拉也推进（安静不算丢失）。

## What Changes

- `evaluateLag` 增加 `lastSuccessAt`，`warn` / `lost` 以它为水位；`lastCheckedAt` 退回它本来的
  职责（判 `never_checked` / `stalled`），两个字段各管一件事。
- 两条游标各加一列 `last_success_at`，**只在无异常的拉取周期结束时推进**；迁移对老库幂等
  （`PRAGMA table_info` 查过再加列，不裸 `ALTER`）。
- 水位缺失（老库升级后的第一轮）时**不得**判 `lost`：宁可 `never_checked` 让人去看，
  也不能沿用旧口径继续误记。这种"不知道"必须显示成"不知道"。
- 规格侧改两条 MODIFIED 需求：把水位从「最新成功拉取的消息时间」改成「最后一次成功拉取的时刻」，
  并补两个 Scenario（安静通道不得记丢失 / 真断流仍必须进账）。kf 那句「MUST NOT 使用最后检查时间」
  **保留**——它防的是把"试过"当"拿到过"，与新字段不冲突。

## Impact

- 受影响的 spec：`wecom-archive`（滞后要求 MODIFIED）、`wecom-kf`（3 天窗口要求 MODIFIED）
- 受影响的代码：`server/archive/window.js`、`server/archive/store.js`、`server/archive/ingest.js`、
  `server/archive/kf/store.js`、`server/archive/kf/ingest.js`、`server/archive/kf/doctor.js`、
  `server/archive/patrol.js`、`server/archive/acceptance.js`（滞后曲线口径一致）
- 不改变：同意闸门、归并去重、媒体队列、导出格式、丢失账本"只增不减"的语义
- 重新验：`scripts/rehearse-archive-outage.mjs`（真断流必须仍进账）与
  `scripts/rehearse-archive-acceptance.mjs`（滞后曲线仍逐日可相加）
