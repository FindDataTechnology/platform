# 设计：工作池读面的排序与槽位算数

## Context

两个既有事实决定了本 change 的形状：

1. `lib/wave-ledger.js::listTaskLedger` 的 SQL 排序是 `priority DESC, created_at, task_id` —— 建卡序，不是池序。任何「池里第一张」的语义若直接读它，都会把 `queued` 高优卡排在 `running` 卡之前。
2. `TASK_ACTIVE_STATES` 含 `blocked`（关波次要能看见它）。若拿「活跃行数」当池占用量，卡死的卡会永久占槽 —— 与 12-12 22:35 修的 L3 是同一族问题（那次修的是跨 mode 抢槽，这次是池内 blocked 占位）。

## Goals / Non-Goals

**Goals**

- 一个只读、确定、可测的池读面：池序 + 槽位。
- 判据能判红：同一份输入，旧读法与池读法必须给出不同次序。
- 读面在**真台账**上被验过一次（不是只有纯函数单测）。

**Non-Goals**

- 不改台账写入、不改状态机、不改 `tide drive` 的 mode 排序。
- 不宣称「调度已按池序取卡」—— 本 change 只交付读面；若要让 dispatch 消费，需要另立 change 并在真波次上量分配效果（见 Risks）。
- 不做 UI。

## Decisions

**D1 状态序优先于优先级序。** `POOL_RANK = running 0 < leased 1 < offered 2 < ready 3 < queued 4`。理由：读者先要知道「谁在动」，再要「下一张该谁」；优先级只在同态内比较。若优先级压过状态，一张 pri=9 的排队卡会把在跑的卡挤到第二位，读面就退化成「台账排序换了实现」。

**D2 blocked 单列，不进 rows、不减 ceiling。** `splitPoolRows` 把 blocked 分出来；`poolSlots` 的 `freeToPool = ceiling − rows.length`。理由：blocked 不可派发，算它占槽等于让一张卡死的卡持续扣住 ready 的额度。blocked 仍要能被看见（读者要知道为什么池子空），所以单列点名而非丢弃。

**D3 决胜键落到 task_id。** 状态 → priority DESC → created_at ASC → task_id ASC。同毫秒建的卡若没有最后这键，读面取决于输入迭代顺序，同一本台账两次读出两种排面，测试也无法固定。

**D4 只读，`readPoolFace` 是唯一 IO。** 其余全是纯函数，测试可以逐条钉；IO 只做「选波次 + 读两表」，不写、不领、不起波次。

## Risks

- **读面被当成调度决策**：有人看到「池序」就以为 dispatch 已按它取卡。缓解：proposal 与 spec 都写明本 change 只交付读面；要接 dispatch 另立 change，并在真波次上量分配差异（否则就是 criterion-must-fire-on-real-data 的反面：判据没有真实消费者）。
- **ceiling 语义与波次字段不一致**：`wipLimit` 缺省回退 `capacity × 2`，与既有 WIP 口径（容量 × 2）一致；若将来 wipMultiplier 变化，ceiling 走 `wipLimit` 真值，不重算。
- **bundle 漏拷**：`tide pool` 只在源码树可用、安装版 404。缓解：`build-facet-tide.mjs::CLOSURE` 同提交登记。

## Migration

无 schema 变更、无数据迁移。`pool` 是新动词，旧命令行为不变（`usageText` 多两行）。
