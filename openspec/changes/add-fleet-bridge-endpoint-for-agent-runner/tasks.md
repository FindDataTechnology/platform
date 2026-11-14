# Tasks — add-fleet-bridge-endpoint-for-agent-runner

## 1. 选路（先定方案再动手）**结论见 `design.md`：选同实现双前缀 + 回合令牌身份；env 身份被否（共享 patch 会造成错误归属）。**

- [x] 1.1 量两条方案的代价：集群内 Service + 鉴权 + identity 注入 vs runner 原生客户端（复用 fleetReporter 通道）
- [x] 1.2 定 identity 通道：`X-Fleet-*` 由谁写、如何绑定到「这一轮」（cell 车道是成员私有 patch 的 header）
- [x] 1.3 定失败可见性：端点不可达时写什么、由谁告警（当前 `failOnStartupError:false` 会静默吞）

## 2. 实现

- [ ] 2.1 端点/客户端落地，并让 runner 的 MCP 行（或原生调用）指向它
- [ ] 2.2 收窄与停用语义对齐 cell 车道（公开面裁内部编排面、显式停用优先）
- [ ] 2.3 网关侧补齐：若走 `mcpUrlFor`，先让名字可解析并带鉴权（判据是带凭据 `initialize` 有协议结果，不是状态码）

## 3. 守卫

- [ ] 3.1 单测：未声明这两个服务器的 pack，runner 回合仍拿到（含失败路径）
- [ ] 3.2 证明能红：撤接线 ⇒ 3.1 失败
- [ ] 3.3 端点缺失时的信号：断言留下可判失败而非静默

## 4. 规格与实证

- [ ] 4.1 `openspec validate add-fleet-bridge-endpoint-for-agent-runner --strict`
- [ ] 4.2 出片后：在 runner 上跑一轮原先缺桥的岗位，`report_status` 成功且 `fleet_list` 有返回
