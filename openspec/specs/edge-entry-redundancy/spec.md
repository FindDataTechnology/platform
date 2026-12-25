# edge-entry-redundancy Specification

## Purpose
全部 *.finddatatech.cloud 同时 000（不是 502——是**入口不可达**）。根因： DNS 所有域名只解析到 103.236.89.212（china-cheap-1），而该机与同岛 china-cheap-3 双机同时失联（公网 ICMP 100% 丢、mesh 无回包但 status 伪活）。 承载 edge Caddy 的那台机器是**全站单点**：它一死，lex/wire/mcp/wanxing/craw/ facet 全部消失，且没有任何远程杠杆（mesh/SSH/DERP 都不通）。

## Requirements

### Requirement: 公网入口不依赖单台机器

每个面向公网的域名 MUST 至少解析到两台不同的入口机，两台 MUST 都常驻同版本
edge 配置并可直接服务（`curl --resolve` 到各自 IP 均为 200）。告警判据 MUST 区分
`000`（入口不可达）与 `502`（后端问题），两者动作不同。

#### Scenario: 单入口机失联后站点仍可用
- **WHEN** 承载某域名的一台入口机失联
- **THEN** 该域名仍能通过另一台返回 200（DNS 轮询 + 客户端重试）

#### Scenario: 单 A 记录判红（负例，当前状态）
- **WHEN** 某域名 `dig +short` 只返回一个地址
- **THEN** 该域名判红并点名「入口单点」

#### Scenario: 000 与 502 分流告警
- **WHEN** 探针得到 000
- **THEN** 告警归「入口不可达」runbook（查 DNS/入口机），MUST NOT 混入「后端 502」的处置路径
