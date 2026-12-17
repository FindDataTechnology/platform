# ops-cluster-evidence Specification

## ADDED Requirements

### Requirement: ops 故事的证据取自活集群实况

ops 蓝图的 ready 故事 SHALL 以 kubectl/Caddyfile/runbook 的真实读数为证据；
判据 MUST 在集群可达时给出四态（pass/fail/unknown），unknown 不得冒充 pass。

#### Scenario: 磁盘压力可判
- **WHEN** 跑 `us-disk-pressure-cycles.A1`
- **THEN** 所有节点 DiskPressure=False 判 pass，任一 True 判 fail 并点名

#### Scenario: OOM 计数可判
- **WHEN** 跑 `us-node-memory-budget.A3`
- **THEN** 24h 内 OOMKilling 为 0 判 pass，≥1 判 fail 并附最后一条

#### Scenario: 单点钉死如实红
- **WHEN** 跑 `us-single-point-freedom.A2`
- **THEN** 存在 hostname 钉死的 deploy 即 fail 并点名（当前 14 个）
