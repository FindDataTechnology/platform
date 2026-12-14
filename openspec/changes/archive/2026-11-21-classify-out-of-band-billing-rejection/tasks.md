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
  - **前置 0（2026-11-10 22:0x 新增，必须先过）：现役产物里得真有这个机制。**
    原判据只问「有没有 `billing_parked`」，而它在观测上与「产物里没有修复」完全同形 ——
    22:0x 的现役 platform 片 `sha-f5764d0` 正是后者（四条判据全 0、`BUILD-INFO` 无 `baseCommit`）。
    所以复现前先跑这一段，**全过才有讨论信号的意义**：

    ```bash
    P=$(kubectl -n fd-prod get pods -o name | grep -E "pod/platform-[a-z0-9]+-" | head -1 | cut -d/ -f2)
    kubectl -n fd-prod exec "$P" -c platform -- sh -c \
      'grep -c "export function billingKeyFromHome" /app/agent-runner/compose.js;
       grep -c "homeKey ?? pin.keyValue" /app/agent-runner/manager.js;
       grep -c "SUBSCRIPTION_NOT_FOUND" /app/agent-runner/manager.js;
       grep -c "the probe uses the key in the private home" /app/scripts/test-agent-serving-billing-park.mjs'
    # 期望四行都 ≥1；任一为 0 ⇒ 先修片，别谈复现（measurements.md §16）
    ```

    bump 侧已固化：`fd-verify-platform-image <image:tag>` 把这四条作为固定断言，
    不过就拒绝 bump（见 `fd-infra-deploy/tools/`、README「出片 bump 硬门」）。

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

  - **2026-11-10 晚·三层归属已查实（写清，避免下次又按错层操作）**

    | 层 | 载体 | `wx-alpha` 实测值 |
    |---|---|---|
    | cron job | 该 cell `data/cron-store/jobs.json` 里某条 job 的 `paused` 字段 | **`false`** —— `job_1794021161960_fzhibc`，`status: scheduled`，`cron: 30 7 * * *`，`nextRun 2026-11-11T07:30Z` |
    | fleet 成员 cadence | cell `fleets.db` → `fleet_members` 的 `cadence.enabled` | **`true`**（`m_1794021161956_ldtxbf`，`fleet_1794020982668_e8xvho`） |
    | 部署级 agent | 注册表 entry 的 `metadata.paused` | **`true`** —— runner `/health` 显示 `state: "paused"` |

    **结论：cron job 的 `paused` 是 job 级字段，不是 person 级。** 现在唯一拦住它的是第三层
    （部署级 `metadata.paused`），写入方是 `gateway/packs.js#pauseAction` 挂的
    `POST /api/packs/:id/deployments/:agentId/resume`（deployer 或 admin 身份；`kill` 是 admin 的
    同款写入口）。cron 的 `/:id/resume` 与 fleet 成员的 `/members/:mid/resume` 都不是当前生效的那道闸。

  - **2026-11-10 晚·owner 授权后的最小复现清单（按顺序照做）**

    **0. 前置核对（只读，不需要授权）**

    ```bash
    # a) 修复在不在片里（三处都要是 1 / 3 / 1）
    kubectl -n fd-prod exec deploy/platform -c platform -- sh -c \
      'grep -c "export function billingKeyFromHome" /app/agent-runner/compose.js;
       grep -c "finalStatus" /app/server/fleet-events.js;
       ls /app/server/report-contract.js >/dev/null && echo 1'
    # b) 它的 key 是不是还该死（home 那把 403、路由那把 200）
    RUNNER=$(kubectl -n fd-prod get pods -o name | grep 'agent-runner-c' | head -1 | cut -d/ -f2)
    kubectl -n fd-prod exec "$RUNNER" -c runner -- sh -c \
      'cd /app && node --input-type=module -e "import {billingKeyFromHome} from \"./agent-runner/compose.js\"; import {readFileSync} from \"node:fs\"; const home=\"/data/packs-4FHjSKpibRr2d0_9BXaCqQ-wx-alpha\"; const k=billingKeyFromHome(home); const p=JSON.parse(readFileSync(\"/data/llm-providers.json\",\"utf8\")).providers[0]; console.log(\"child=\",k.slice(0,6)+\"(\"+k.length+\")\",\"route=\",p.apiKey.slice(0,6)+\"(\"+p.apiKey.length+\")\")"'
    # c) 当前确实是部署级暂停
    kubectl -n fd-prod exec "$RUNNER" -c runner -- sh -c \
      'curl -s http://127.0.0.1:8790/health | grep -o "{.*wx-alpha[^}]*}"'   # 期望 state: "paused"
    ```

    **1. 解闸（owner 会话，二选一）**

    ```bash
    # 主路径：部署级 resume（当前生效的那道闸）
    POST /api/packs/4FHjSKpibRr2d0_9BXaCqQ/deployments/wx-alpha/resume    # gateway/packs.js#pauseAction
    # （packageId=4FHjSKpibRr2d0_9BXaCqQ、agentId=wx-alpha，取自 runner /health 的 path）
    # 观察：≤5 分钟内生效（接口回 effectiveWithinSecs=300），再查 /health 应变 non-paused
    ```

    **2. 只跑一个回合（不要等每日 cadence）**

    ```bash
    POST /api/cron/job_1794021161960_fzhibc/run                # server/routes/cron.js#router.post("/:id/run")
    # 返回 ok/already/state；ok=false 附 message（paused / queued-already）都是正常答复
    ```

    ⚠️ **已知分流风险**：该 job 的 `lastRun`（2026-11-10T07:30Z）失败原因是
    `connect the MCP market first — … registry credential`，**不是计费 403**。若它仍先卡在这道门，
    本回合不会走到 LLM，也就不会出现 `billing_parked` —— 那就不是停车没修好，而是复现路径被更早的
    门挡住。此时先修 MCP 凭据，或改用一个「只差计费键」的岗位来跑本条。

    **3. 判定信号（三选一即可，按可靠性排序）**

    | 信号 | 怎么读 | 判据 |
    |---|---|---|
    | 停车日志 | `kubectl -n fd-prod logs "$RUNNER" -c runner \| grep "parked — the billing gate rejected"` | 出现 `<key> parked — the billing gate rejected its key (no-subscription)` |
    | 停车事件 | `billing_parked` 事件（`agent-runner/manager.js#fleetEmit`） | 载荷含 `reason=no-subscription`、`detail=SUBSCRIPTION_NOT_FOUND`、`since` |
    | 状态面 | `curl -s http://127.0.0.1:8790/health`（runner 内） | 该 agent 条目出现 `parked: {reason, since}`；`state` 仍是五态之一（parked 是**旁注**，不替代五态） |

    反证（说明「没修好」而不是「没触发」）：`turn_ended.error_kind=llm_failed` 却没有 `billing_parked`，
    且日志里出现 `failed a turn but NOT parked — probe verdict "<why>"` —— 那行 why 会直接说是哪一层没走到。

    **4. 回滚点（观测窗 ≤10 分钟，超时立刻回退）**

    ```bash
    POST /api/packs/4FHjSKpibRr2d0_9BXaCqQ/deployments/wx-alpha/pause     # 与 resume 同一条路径的反向
    # 复核：/health 该条目回到 state: "paused"，且 10 分钟内无新回合、无 billing_parked
    ```
    停车成功**不等于**可以放着不管：`wx-alpha` 的 home key 仍是 403，复活前必须换键或补订阅；
    停车只是止损。

## 5. 探针与子进程用同一把 key（4.2 的前提）

- [x] 5.1 `compose.js` 增 `billingKeyFromHome(home)`：按 `applyBillingKey` 写入的同一组 ref（命名 `apiKeyEnv` 优先、`LLM_API_KEY` 兜底）读回私有 home 的凭据；文件缺失/畸形返回 null（不猜）
- [x] 5.2 pin 记录携带 home（dsh 路径取 `spec.home`；pod 路径把逐成员 pin 移到 `materializePackHome` 之后，成员共用一个 home）；探针在**失败时**惰性读该文件，因此重新物化换了 key 不需要重记
- [x] 5.3 ACP 车道不传 home：它的 key 走凭据 env，记录值就是孩子用的值，行为不变
- [x] 5.4 home 那把与记录那把不一致时 warn 一次（前缀+长度掩码，不打印明文）——「探针通过」从此是关于**孩子那把**的结论
- [x] 5.5 拒绝词表补 `SUBSCRIPTION_NOT_FOUND`（403）→ reason `no-subscription`，与 `key-invalid`、`insufficient-balance` 分得开
- [x] 5.6 用例：先热身物化、再写一把没人 pin 的 home key → 探针必须带该 key 且停车（回退修复后此条转红，已实测）；另一条只验码→reason 映射
- [x] 5.7 `openspec validate --strict` 通过；billing-park / billing-shape / fleet-runs / agent-runner / credential-file-format 各套全绿

## 归档豁免

归档豁免：2026-11-21 4.1 以非 strict validate 通过为准（strict 仅三条 >500 字告警；9 条既有红见 measurements.md §14，无一条加载本片代码）
归档豁免：2026-11-21 4.2 未做——探针改用子进程持有 key 的修复已在役（agent-runner/manager.js isBillingRejectionShape + #probeBillingPin），但集群无活计费拒绝样本，留待自然复现
