# Design — ops-controlplane-not-single-point

## Context

- cheap 集群 8 节点：`cheap-6` 是唯一 `node-role.kubernetes.io/control-plane=true` + `node-role.kubernetes.io/etcd=true` 的节点；`cheap-5` / `cheap-8` 当前有 `disk-pressure` taint；cheap-6 上约 20 个业务 Pod（24%）。
- `fd-infra-deploy/mcp-registry/prod`：`registry.yaml` / `auth-server.yaml` / `mcpgw.yaml` / `mongodb.yaml` 全是 `replicas: 1` + `hostNetwork: true` + `nodeSelector` 指 cheap-6（注释：2026-11-12 从 cheap-8 迁到 cheap-6，因为 4G 机型装不下）。
- `fd-infra-deploy/edge/Caddyfile:152-157`：mcp 块单上游 `100.64.0.13:18080`；注释写明「Do NOT add the old cheap-8 address back：Caddy 默认随机负载均衡、无被动健康检查，两上游实测 1/3 请求 502」。
- 2026-12-19 事故：cheap-6 整机离线 37.7h → 全部 8 节点的 k3s-agent 无法连 `100.64.0.13:6443`、14 域 502/503。

## Goals / Non-Goals

**Goals**
- 控制面 3 节点 + etcd 3 成员；停 1 台（含 leader）API 仍可用。
- registry 栈不再 pin 在控制面节点：无状态组件多副本/跨节点，或入口多上游 + 健康检查。
- 可机检的判据脚本（fixture 可测），迁移剧本可复制。

**Non-Goals**
- 不迁数据库/业务数据；不动其他 5 个 k3s 集群（xinru/tencent/zihan…）。
- 不做多集群容灾；不引入新 CNI / 新存储。
- 不把 mongod 强行做成 replica set（单实例 Mongo 可接受，先把「钉在控制面节点」解掉）。

## Decisions

- **D1 etcd 法定人数 3 优先于「迁走 etcd」**：k3s 原生支持多 server（embedded etcd）；3 成员容忍 1 台整机故障，正好覆盖这次的失效模式。候选节点：cheap-4、cheap-7（当前无 disk-pressure taint、负载低）；执行前先核对内存/磁盘余量与 k3s 版本一致（v1.36.3+k3s1）。
- **D2 迁移剧本先写、机检判据先红**：`scripts/check-control-plane-ha.mjs` 现在跑真实集群必须红（control-plane-nodes=1、etcd-members=1），扩完转绿。这样「做到了没有」不靠口述。
- **D3 registry 解绑走最小可行**：先让无状态三件（registry / auth / mcpgw）脱离 hostNetwork 与单节点 nodeSelector（Service + replicas 2 + podAntiAffinity），mongod 用 Service 暴露给它们；Caddy 上游 ≥2 节点 NodePort + `health_uri`（复用 lawbench-mcp 块写法）。不再追求「registry 独立成第二个集群」。
- **D4 权限前置写进剧本**：cheap-6 无本机 ssh 公钥（实测 `Permission denied (publickey,password)`）；把 cheap-4/7 提 server 需要 cluster token / 在 cheap-6 上操作的权限——剧本里写明「由 owner 在窗口执行，或先补授权」，Tide 不绕过。
- **D5 控制面与业务分离放 milestone 2**：HA 完成、演练过后再打 taint / 迁 Pod；先用容量对照表证明不会把别的节点打爆（`placement-analysis.md` 的教训：单节点 85% vs 41%）。

## Benchmark 对照

- frontier：Kubernetes HA 拓扑（3/5 control-plane + etcd quorum）、etcd 3 成员容忍 1 故障、无状态服务反亲和多副本、Caddy `health_uri` 主动检查。
- gap：1 server/1 etcd、registry replicas=1 钉死同节点、单上游。
- lead_criterion：见 acceptance A1–A3（可机检：节点标签计数 / etcd 成员数 / 停 1 台后 5 分钟内 kubectl 仍返回 / manifest 判据）。

## Risks / Trade-offs

- [扩容控制面要重启 k3s server / 重写 etcd 成员，窗口内有风险] → 先取 etcd 快照（`/var/lib/rancher/k3s/server/db/snapshots/`）；按 k3s 官方「单节点 → 多 server」流程（单节点需 `--cluster-init` 才可加 server；若现网是 sqlite 需先迁 embedded etcd，剧本含两种分支）；一次只加一台，加完确认 quorum 再下一台。
- [cheap-4 / cheap-7 内存小] → 先看 `free -m` 与 requests 余量（剧本第一步）；不够则选 liuliang 节点。
- [Caddy 多上游无健康检查会 1/3 502] → 必须配 `health_uri`（已有先例）；判据脚本 `--manifests` 会校验 `health_uri` 存在。
- [tide 的实施岗没有 cheap-6 的 ssh 权限] → 标 `cls: env-gated`，notes 记 BLOCKED 原因与已备好的命令清单，交由 owner 执行。

## Migration Plan

1. 写 `check-control-plane-ha.mjs` + 测试 + `docs/runbooks/control-plane-ha.md`（先在真实输出上跑一次：应红）。
2. `fd-infra-deploy` 改 registry manifests + Caddy 块，跑 `--manifests` 判据。
3. 窗口内（owner 执行/授权）：cheap-4 → server → 确认 3 人 quorum → cheap-7 → server → `etcdctl member list`=3 → 停 1 台演练 → 记录证据。
4. milestone 2：控制面 taint + 业务 Pod 迁移（对照表）。
5. 回滚：etcd 快照恢复 / 移除新 server 成员（`etcdctl member remove` + 停 k3s）；registry manifest 回退上一版。

## Anti-goals（做错即失败）

- 没取 etcd 快照就动成员（回滚路断）。
- 只为「控制面 N=3」而加两个没有 quorum 验证的空壳（停 1 台就挂 = 没做到）。
- Caddy 加多上游却不加 `health_uri`（重演 1/3 502）。