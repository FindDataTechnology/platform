## 1. 形态判定（纯函数）

- [x] 1.1 `agent-runner/manager.js` 旁新增导出纯函数 `isBillingRejectionShape(e)`：认 `e.status`/`e.statusCode`/`e.response.status` ∈ {401,403}，或 message 匹配 `/^40[13]\b.*status code/i`；单测表驱动覆盖 `403 status code (no body)`、`401 Unauthorized`、`e.status=403`、以及**反例**（`500`、无 status 的普通 Error、`402`）各一例
- [x] 1.2 反例必须为 false——特别是上游 5xx 与超时类错误不得被当作计费候选；这条例用 `-32001`/`-32002` 的真实错误对象断言

## 2. 接入触发（不动停车判据）

- [x] 2.1 catch 内触发改为 `e?.code === -32003 || isBillingRejectionShape(e)`；验证既有 runner 测试零回归（`npm test` 全绿）
- [x] 2.2 形态命中但探测未判拒绝时：不停车，记 debug 日志 + 事件 `error_kind: billing_unconfirmed`；单测断言"探测 pass ⇒ 不 park 且 `isParked` 为 false"
- [x] 2.3 形态命中且探测判拒绝时：与 `-32003` 路径**同一条**停车逻辑（不复制第二份），断言 `billing_parked` 事件与 `-32012` 快速失败都成立

## 3. 事件载荷

- [x] 3.1 失败分支的 `turn_ended` 增 `error_kind`：`timeout`（`-32001`+budgetKilled）/ `child_exit`（`-32002`）/ `llm_failed`（`-32003`）/ `billing_unconfirmed`（形态命中未确认）/ `unknown`（其余无码）——逐分支单测
- [x] 3.2 成功分支断言 `error_kind` **缺席**（不是 null）；并断言未知消费方（只读既有字段的测试）不受影响
- [x] 3.3 断言 `billing_rejected` **不**出现在 `turn_ended`（时序决定的），判决只在 `billing_parked`

## 4. 收口

- [ ] 4.1 `openspec validate classify-out-of-band-billing-rejection --strict` 通过；paas 既有测试套全绿
  - 2026-11-10 实跑：520 文件切 13 批并行 → 19 红 → 逐条串行复核 → 剩 9 红。9 条已逐条定性
    （见他域 / 守卫型 / 环境，无一条加载本片代码，见 measurements §14）。项目自记基线
    `slim-unit-suite-runtime`：120 文件样本就有 25–30 条既有红。故「全绿」字面不成立，暂不勾。
- [ ] 4.2 上产后复现验证：对 `wx-alpha`（当前已暂停、计费键失效）先 `resume` 使其回到会失败的状态，观察应在**一个失败回合**内出现 `billing_parked`（而不是连续数周的 `rollover failed … 403` warn）；验证完再 `pause` 回去
  - **2026-11-10 实况：此条不成立，先别勾。** 演练证明探针用 runner 级 key（`/models` 200），而回合的 403 来自 agent 自己钉的 `pk_…`（已失效）；两把不是同一把 ⇒ 探针永远 pass ⇒ 永不 parking。这是设计盲点，不是分类器判据问题，详见 `measurements.md` §8。
  - 前置条件改为两条之一：(a) pin 捕获发生在探针之前，或 (b) 探针用子进程实际持有的那把 key。做完任一条再回来跑本条的复现。
  - 补丁 `f1de6a468` 已完成的是「让下一次失败自证原因」：三层里每个非决策分支现在都会写明 why。上产与 pod 内验收（platform + 两个 runner 三处均 `grep` 命中、BUILD-INFO 基线核对）见 `measurements.md` §9；此刻无活样本，warn 按设计沉默。
  - **2026-11-10 晚·挂起（SUSPENDED）**：前置条件已补齐（探针改读子进程那把 key、词表认 403
    `SUBSCRIPTION_NOT_FOUND`），修复也已回到 platform 片（`sha-528eea6`，pod 内
    `billingKeyFromHome=1` / `finalStatus=3` / `report-contract.js=1`，见 §13）。**剩下的唯一阻塞是
    权限：本任务要的那一次 `resume` 需要 owner 会话，而我没有、也不伪造身份。** 故挂起，不勾、不作废。

    **所需接口（两条，任选其一；都要求 owner 身份）**

    | 入口 | 形态 | 作用 |
    |---|---|---|
    | `POST /api/cron/:id/resume` | `server/routes/cron.js#router.post("/:id/resume")`（挂载于 `#app.use("/api/cron", router)`） | 直接 `cron.resumeJob(id)`，解除 job 级 pause |
    | `POST /api/fleets/:id/members/:mid/resume` | `server/routes/fleets.js#router.post("/:id/members/:mid/resume")`（经 `requireOwnedFleet`） | 置 `cadence.enabled=true` 并 `runReconcile`，成员级解除 |

    **为什么我打不进去（实测，不是没试）**：`3100` 是网关（`node gateway/index.js`），无会话即 `401`；
    cell 的 `/api/cron` 桥要求「loopback **且不带** `x-forwarded-email`」（`server/auth.js#isInternalChild`，桥身份 `cron@internal`），而网关代理真实用户时会注入该头 —— 两者互斥。
    `9310` 上 `/api/cron` 是 `404`，`9311` 直接回 `Invalid request`。

    **影响范围（resume 之后会发生什么）**

    - **只影响 `wx-alpha` 这一个岗位**：它的 home 里那把 key 实测 `403 SUBSCRIPTION_NOT_FOUND`，
      runner 路由那把 `200`。其余 agent 不受影响（全 cell 7 天内计费形状失败 0 条）。
    - **成本有界**：停车现在能判到自己那一层，所以预期是**一个失败回合内**落 `billing_parked`，
      之后 self-turn 与 digest 跳过、外来回合快速 `-32012`，不会再有第二个付费回合。
    - **可见面**：`billing_parked` 事件（带 `reason=no-subscription`、`detail`、`since`）、
      `turn_ended.error_kind=llm_failed`（发事件时判决还不可知）、健康看板转 `parked`。
    - **收尾**：验完调回 `pause`（job 级）即恢复现状；它复活前仍须换键或补订阅，停车只是止损不是修复。
    - **风险**：若停车因任何原因没触发，则该岗位按 cadence 继续每轮失败——这是挂起条目要 owner
      在场的原因（需要有人能在观察窗内立刻 `pause` 回去）。

## 5. 探针与子进程用同一把 key（4.2 的前提）

- [x] 5.1 `compose.js` 增 `billingKeyFromHome(home)`：按 `applyBillingKey` 写入的同一组 ref（命名 `apiKeyEnv` 优先、`LLM_API_KEY` 兜底）读回私有 home 的凭据；文件缺失/畸形返回 null（不猜）
- [x] 5.2 pin 记录携带 home（dsh 路径取 `spec.home`；pod 路径把逐成员 pin 移到 `materializePackHome` 之后，成员共用一个 home）；探针在**失败时**惰性读该文件，因此重新物化换了 key 不需要重记
- [x] 5.3 ACP 车道不传 home：它的 key 走凭据 env，记录值就是孩子用的值，行为不变
- [x] 5.4 home 那把与记录那把不一致时 warn 一次（前缀+长度掩码，不打印明文）——「探针通过」从此是关于**孩子那把**的结论
- [x] 5.5 拒绝词表补 `SUBSCRIPTION_NOT_FOUND`（403）→ reason `no-subscription`，与 `key-invalid`、`insufficient-balance` 分得开
- [x] 5.6 用例：先热身物化、再写一把没人 pin 的 home key → 探针必须带该 key 且停车（回退修复后此条转红，已实测）；另一条只验码→reason 映射
- [x] 5.7 `openspec validate --strict` 通过；billing-park / billing-shape / fleet-runs / agent-runner / credential-file-format 各套全绿
