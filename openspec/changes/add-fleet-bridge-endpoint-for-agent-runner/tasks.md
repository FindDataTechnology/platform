# Tasks — add-fleet-bridge-endpoint-for-agent-runner

## 1. 选路（先定方案再动手）**结论见 `design.md`：选同实现双前缀 + 回合令牌身份；env 身份被否（共享 patch 会造成错误归属）。**

- [x] 1.1 量两条方案的代价：集群内 Service + 鉴权 + identity 注入 vs runner 原生客户端（复用 fleetReporter 通道）
- [x] 1.2 定 identity 通道：`X-Fleet-*` 由谁写、如何绑定到「这一轮」（cell 车道是成员私有 patch 的 header）
- [x] 1.3 定失败可见性：端点不可达时写什么、由谁告警（当前 `failOnStartupError:false` 会静默吞）

## 2. 实现

- [x] 2.1 端点/客户端落地，并让 runner 的 MCP 行（或原生调用）指向它　**已落**：`/api/runner-fleet/{fleets,architect}` 双前缀（`server.js`）、`server/auth.js` 的 `runnerFleetGate`（503/401/allow）、两个 MCP 子进程的 `FLEET_MCP_BRIDGE_PREFIX` + bearer、runner 侧 `agent-runner/fleet-bridge.js`（每 pod 一个卫星 host，探针通过才给 origin）与两处 `#withFleetBridge` 注入。验证=`scripts/test-runner-fleet-bridge.mjs` 10/10
- [x] 2.2 收窄与停用语义对齐 cell 车道（公开面裁内部编排面、显式停用优先）　**已落**：runner 挂载只注册 `FLEET_BRIDGE_PATHS` 这七个桥动词（其余 404，含建/改/暂停/批处理），architect 面 `readOnly:true` 只留 3 个 GET（draft/apply 404）；停用由两个 env 同时缺失即惰性（`state:"off"`，不写行）表达。验证=同套件「narrowing」两例 + 红证
- [x] 2.3 网关侧补齐：若走 `mcpUrlFor`，先让名字可解析并带鉴权（判据是带凭据 `initialize` 有协议结果，不是状态码）　**本方案不走 `mcpUrlFor`**：实测该网关只有 20 台数据面、无 fleet 面，故端点由 runner 自己的卫星 host 提供（`/<name>/mcp`，与 cell 车道同一实现）。此条不适用，非遗漏

## 3. 守卫

- [x] 3.1 单测：未声明这两个服务器的 pack，runner 回合仍拿到（含失败路径）　**已落**：`scripts/test-runner-fleet-bridge.mjs` 10 例（门三态、白名单、只读裁切、`turn_token` 穿前缀归类、rows 形状、两处组成点、boot 惰性/探针失败）
- [x] 3.2 证明能红：撤接线 ⇒ 3.1 失败　**已证**：本轮逐个撤四处（per-pod `#withFleetBridge`、bearer 比较、architect 的 `if (!readOnly)`）⇒ 对应用例全红（4 fail / 6 pass），还原后复跑 10/10
- [x] 3.3 端点缺失时的信号：断言留下可判失败而非静默　**已落**：探针失败 ⇒ 不给 origin（不写死行）+ `<homeRoot>/.fleet-bridge-status.json` 记 `state:"missing"`/原因；两例单测分别断言惰性与探针失败

## 4. 规格与实证

- [x] 4.1 `openspec validate add-fleet-bridge-endpoint-for-agent-runner --strict`　**绿**（含新增的 `auth` MODIFIED delta 与 `agent-fleet-report-lane` 四条 scenario）
- [ ] 4.2 出片后：在 runner 上跑一轮原先缺桥的岗位，`report_status` 成功且 `fleet_list` 有返回
