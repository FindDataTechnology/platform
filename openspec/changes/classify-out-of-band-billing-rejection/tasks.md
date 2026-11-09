## 1. 形态判定（纯函数）

- [ ] 1.1 `agent-runner/manager.js` 旁新增导出纯函数 `isBillingRejectionShape(e)`：认 `e.status`/`e.statusCode`/`e.response.status` ∈ {401,403}，或 message 匹配 `/^40[13]\b.*status code/i`；单测表驱动覆盖 `403 status code (no body)`、`401 Unauthorized`、`e.status=403`、以及**反例**（`500`、无 status 的普通 Error、`402`）各一例
- [ ] 1.2 反例必须为 false——特别是上游 5xx 与超时类错误不得被当作计费候选；这条例用 `-32001`/`-32002` 的真实错误对象断言

## 2. 接入触发（不动停车判据）

- [ ] 2.1 catch 内触发改为 `e?.code === -32003 || isBillingRejectionShape(e)`；验证既有 runner 测试零回归（`npm test` 全绿）
- [ ] 2.2 形态命中但探测未判拒绝时：不停车，记 debug 日志 + 事件 `error_kind: billing_unconfirmed`；单测断言"探测 pass ⇒ 不 park 且 `isParked` 为 false"
- [ ] 2.3 形态命中且探测判拒绝时：与 `-32003` 路径**同一条**停车逻辑（不复制第二份），断言 `billing_parked` 事件与 `-32012` 快速失败都成立

## 3. 事件载荷

- [ ] 3.1 失败分支的 `turn_ended` 增 `error_kind`：`timeout`（`-32001`+budgetKilled）/ `child_exit`（`-32002`）/ `llm_failed`（`-32003`）/ `billing_unconfirmed`（形态命中未确认）/ `unknown`（其余无码）——逐分支单测
- [ ] 3.2 成功分支断言 `error_kind` **缺席**（不是 null）；并断言未知消费方（只读既有字段的测试）不受影响
- [ ] 3.3 断言 `billing_rejected` **不**出现在 `turn_ended`（时序决定的），判决只在 `billing_parked`

## 4. 收口

- [ ] 4.1 `openspec validate classify-out-of-band-billing-rejection --strict` 通过；paas 既有测试套全绿
- [ ] 4.2 上产后复现验证：对 `wx-alpha`（当前已暂停、计费键失效）先 `resume` 使其回到会失败的状态，观察应在**一个失败回合**内出现 `billing_parked`（而不是连续数周的 `rollover failed … 403` warn）；验证完再 `pause` 回去
