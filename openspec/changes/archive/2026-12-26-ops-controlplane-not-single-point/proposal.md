---
lane: deep
stories: [us-control-plane-not-single-point]
---

## Stories

- us-control-plane-not-single-point — 控制面与 MCP registry 不再单点

# Proposal: ops-controlplane-not-single-point — 控制面扩到 3 节点 etcd 法定人数，MCP registry 解绑单节点

## Why

- **实测（2026-12-19 事故）**：cheap 集群 8 节点里只有 **cheap-6** 带 `node-role.kubernetes.io/control-plane=true` + `node-role.kubernetes.io/etcd=true` —— 唯一控制面 + 嵌入式 etcd；它上面还压着约 20 个业务 Pod（24%）；MCP registry 栈（registry / auth / mcpgw / mongod）`replicas: 1` + `hostNetwork: true` + `nodeSelector` 钉在 cheap-6（`100.64.0.13:18080`），cheap1 的 Caddy `reverse_proxy 100.64.0.13:18080` 只有单上游。结果：cheap-6 整机离线 37.7h → 集群 API 37.7h 不可用（8 个节点的 k3s-agent 全在 `dial tcp 100.64.0.13:6443: connect: connection timed out`）、14 个公网域名 502/503、`mcp.finddatatech.cloud` 502（岗位包 v6 发布门也 503）。事故记录：`docs/incident-2026-12-20-cheap6-control-plane-outage.md`；`finddata/docs/ops/placement-analysis.md` 早先也点名「唯一的控制面 + etcd 节点，这是结构性问题」。
- **目标契约**：`product-blueprints/ops.yaml` v12 的 `us-control-plane-not-single-point`（A1/A2/A3）。
- **benchmark**：frontier = Kubernetes 官方高可用拓扑（3 或 5 个 control-plane 组成 etcd quorum；etcd 官方建议 3 成员容忍 1 故障）+ 无状态服务多副本跨节点 + 入口多上游带主动健康检查。gap = 1 server + 1 etcd 成员、registry replicas=1 钉死同节点、Caddy 单上游 —— 任一整机故障即全集群控制面消失。lead_criterion = 控制面节点 ≥3、etcd 成员 = 3；停掉 1 台（含 etcd leader）后 5 分钟内 `kubectl get nodes` 仍返回；registry 不再「replicas=1 + 单节点 nodeSelector + 单上游」三件套。
- **为什么现在**：事故刚发生、节点刚恢复；窗口一过就回到「靠运气」。治本（本 change）与对症（`ops-external-probe-operator-cards` 等）一起做。
- **非目标**：不迁业务数据/DB 数据；不改 xinru / tencent / zihan 等其他集群；不做多集群容灾。

## What Changes

1. **判据 + 迁移剧本**
   - `scripts/check-control-plane-ha.mjs`（新）：读节点清单（k8s API JSON 或 fixture）数 `node-role.kubernetes.io/control-plane=true` 节点数；读 etcd 成员清单（`etcdctl member list` 文本或 fixture）数成员数；输出命名缺口（`control-plane-nodes=1 < 3` / `etcd-members=1 < 3`），exit 1。`--manifests <dir>` 模式顺带校验 registry 清单不再是单点三件套（replicas ≥2 或去掉单节点 nodeSelector；Caddy 上游 ≥2 且有 `health_uri`）。
   - `docs/runbooks/control-plane-ha.md`（新）：把 cheap-4 / cheap-7（或两台 liuliang）提升为 k3s server 的步骤（同 cluster token；`--server https://100.64.0.13:6443`）→ etcd 1→3；停一台演练；回滚步骤（移除成员 / 从快照恢复）；注明 cheap-6 无本机 ssh 公钥的权限前置。
2. **MCP registry 解绑单节点**（`fd-infra-deploy/mcp-registry/prod/*.yaml` + `fd-infra-deploy/edge/Caddyfile`）：
   - 无状态组件（registry / auth / mcpgw）去 `hostNetwork`，改 Service + replicas ≥ 2 + 跨节点反亲和；mongod 保留单实例（或 Service 化）但不再与控制面同节点绑定。
   - 入口：Caddy `mcp` 块上游 ≥2 节点（NodePort）+ `health_uri` 主动健康检查（学 lawbench-mcp 块已有写法），不再单上游 `100.64.0.13:18080`。
3. **控制面与业务分离（明确不在本 change 实施）**：`placement-analysis.md` 第 4 项（打 taint / 迁走 20 个业务 Pod）留作 HA 完成后的独立 change；本 change 只保证容量对照表在剧本里先写清楚。

## Capabilities

### New Capabilities
- `ops-controlplane-ha`: 控制面 HA 判据、迁移剧本与 registry 解绑的验收契约。

## Impact

- paas-tide：`scripts/check-control-plane-ha.mjs`（新）、`scripts/test-check-control-plane-ha.mjs`（新）、`docs/runbooks/control-plane-ha.md`（新）。
- fd-infra-deploy：`mcp-registry/prod/*.yaml`（registry/auth/mcpgw/mongod 的 nodeSelector / replicas / hostNetwork）、`edge/Caddyfile` 的 mcp 块（或 `tools/edge_caddyfile.sh` 模板）。
- 真机：cheap-4 / cheap-7 变 k3s server；etcd 成员 1→3；变更窗口需 owner 批准（cheap-6 当前无本机 ssh 公钥，步骤可由 owner 执行或先补授权）。