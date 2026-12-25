# ops-controlplane-ha Specification

## Purpose
控制面从 1 节点变 ≥3 节点 etcd 法定人数；MCP registry 解绑控制面节点单点；两条都用可机检判据说话。

## Requirements

### Requirement: 控制面节点数与 etcd 成员数达标

cheap 集群 SHALL 有 ≥3 个带 `node-role.kubernetes.io/control-plane=true` 的节点，etcd 成员数 SHALL 为 3；判据脚本 `scripts/check-control-plane-ha.mjs` 在真实输入上 SHALL 先红（1/1）后绿（3/3）。

#### Scenario: 现状判红
- **WHEN** 以当前集群输出（control-plane 节点 = 1、etcd members = 1）跑判据
- **THEN** exit 1，输出点名 `control-plane-nodes=1 < 3` 与 `etcd-members=1 < 3`

#### Scenario: 扩容后判绿
- **WHEN** 3 个 control-plane 节点 + 3 个 etcd 成员的 fixture 跑判据
- **THEN** exit 0

### Requirement: 停一台仍可用（演练留痕）

3 节点控制面就绪后 SHALL 做停 1 台（含 etcd leader）的演练：5 分钟内 `kubectl get nodes` 与 `kubectl get ns` 仍返回；演练记录（时间、停的节点、输出）落在 notes。

#### Scenario: 停一台
- **GIVEN** 3 成员 etcd 健康
- **WHEN** 停掉 1 台控制面节点
- **THEN** 5 分钟内 API 仍返回（≤ 1 次短抖动），故障节点标 NotReady；记录附真实输出

### Requirement: registry 不再是单点三件套

`fd-infra-deploy/mcp-registry/prod` 的无状态组件（registry / auth / mcpgw）SHALL 不再 `replicas: 1` + `hostNetwork` + 单节点 nodeSelector；入口 Caddy 的 mcp 上游 SHALL ≥2 且有 `health_uri`；判据脚本 `--manifests` 模式 SHALL 校验这两条。

#### Scenario: 清单判据
- **WHEN** 对修改后的 `mcp-registry/prod` 与 Caddyfile 跑 `check-control-plane-ha.mjs --manifests`
- **THEN** exit 0；旧清单（replicas=1 + nodeSelector cheap-6 + 单上游无 health_uri）跑同命令 exit 1 并点名
