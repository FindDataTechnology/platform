# Tasks — add-bench-ops-tools

## 1. 客户端（`lib/bench-ops-client.js`）

- [x] 1.1 四个面各一个函数：`listWorkOrders` / `claimWorkOrder` / `completeWorkOrder` / `recordRun`；
      目标与凭据只来自 env（复用 `bench-proposal-client.js` 的 `resolveConfig` / `authHeaders` / `redact`），
      `transport` 作为注入缝（测试不开 socket）。
- [x] 1.2 `fleet_ref` 取自 `list` 响应；缺它就抛配置类错误、一个字都不发；`runner_ref` 由
      `fleet:<fleet_ref>/<post>#<round>` 拼出，`post` 含空白在发请求之前就拒。
- [x] 1.3 拒绝分类：`not_deployed`（裸 404）/ `not_found`（点名域或工单的 404）/ `forbidden`（403）/
      `conflict`（409）/ `invalid`（400/422）/ 可重试（5xx/超时/网络）；语义类一律不可重试。
- [x] 1.4 `created` 标志原样保留（`created:false` = 幂等命中）。

## 2. MCP 工具面（`server/bench-ops-mcp.js`）

- [x] 2.1 四个工具：`bench_work_order_list` / `bench_work_order_claim` / `bench_work_order_complete` /
      `bench_run_report`，描述里写清「什么时候该调」「拒绝是什么意思」。
- [x] 2.2 失败一律 `isError` 且带 `kind`（不可重试的标注），**不返回空列表**——
      空列表读作「什么都没发生」，那是一句假话。
- [x] 2.3 stdio 只在被当作子进程直接运行时启动（`launchedDirectly` 守卫），import 无副作用。

## 3. 接线

- [x] 3.1 `mcp.example.json` 加 `bench-ops` 条目：`server/bench-ops-mcp.js` +
      `envRefs: [BENCH_URL, BENCH_CONSUMER_TOKEN, BENCH_PROPOSAL_DOMAIN]`（与 `bench-proposal` 同三项，
      无新增凭据），`comment` 说明为什么必须走 refs（dsh 擦除形似凭据的环境名）。
- [ ] 3.2 真正启用前确认目标舰队确实在被派单（工具面是能力授予）；未确认前只留条目，不挂进生产 pack。

## 4. 测试（`scripts/test-bench-ops-client.mjs`，`node --test`）

- [x] 4.1 身份来自对端：列表读出 `fleet_ref`；缺 `fleet_ref` 拒绝；`runner_ref` 由对端 ref + 本回合 post 拼出；
      post 含空白在发请求前拒。
- [x] 4.2 404 两义：裸 404 → `not_deployed`（消息含 `BENCH_URL` 与确认动作）；点名域的 404 → `not_found`。
- [x] 4.3 409 / 403 的 kind 与「不可重试」；422 → `invalid`；503 → 可重试。
- [x] 4.4 只发一条认证头（`lbk_` → x-api-key，其余 → Bearer），且凭据不出现在错误文本里。
- [x] 4.5 `created:false` 在 claim / complete / run 三条路上都保留。
- [x] 4.6 MCP 壳：列表/认领/报送的输出形状；失败是 `isError` 且带 kind。

## 5. 验收

- [x] 5.1 `node --test scripts/test-bench-ops-client.mjs` **14 passed**；既有 `scripts/test-bench-proposal-client.mjs` 22 passed、`scripts/test-library-mount-chain.mjs` 2 passed（新增的 `mcp.example.json` 条目没破坏 MCP 挂载链）。
- [ ] 5.2 与知验台**同片**对跑一次：工单行、运行行（`origin=fleet`）、提案行、单元行四份证据都在
      （这一步要等 §6.3 的登记完成——没有登记就没有能通过校验的凭据）。
