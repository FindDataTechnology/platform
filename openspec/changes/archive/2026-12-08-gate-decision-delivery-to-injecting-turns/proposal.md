# Proposal: gate-decision-delivery-to-injecting-turns

注入端与标记端对「边回合算不算一次送达」给出了相反答案。注入端
（`server/fleet-context.js` 的 `edge ? null`）在 dispatch / 接棒 / 扇出 / 唤醒
回合**不**渲染裁定段；标记端（`server.js` 的 `addOnFinished`）却只看
`state === "done"` + `memberId`，把该岗位所有 pending 裁决标成 delivered。

边回合确实带 `memberId`（`server/fleet-handoffs.js` 给 handoff/fanout 任务写
`origin.fleet.memberId`），所以一条刚被主人裁定的裁决会在岗位被上游唤起的
下一个边回合完成时被永久吞掉：它从没进过任何 prompt，却从此
`delivered_at` 非空，`listDecisions({pendingDeliveryFor})` 不再列它。

本 change 把「哪些回合算送达」显式化：注入缝在渲染时把 `deliveryMode`
（`patrol` / `edge`）写到任务记录上，手动送达写 `manual-delivery`；完成钩子
只在 `patrol` / `manual-delivery` 的 done 回合标记送达，`edge` 与未知
（无 `deliveryMode`）一律不标记——宁可让裁决留到下一个巡逻回合再送，也不能
把它吞掉。`markDelivered` 本身契约不变，只收紧调用条件。

实现在跨仓的 `finddata/openspec` change
`distinguish-edge-turns-from-decision-delivery` 下，本 change 是其 paas 侧
spec delta。
