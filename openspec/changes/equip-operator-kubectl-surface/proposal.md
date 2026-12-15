stories: [us-cluster-object-hygiene]
---

# Proposal: equip-operator-kubectl-surface — 给运维岗装 kubectl 操作技能与工具面

## Why（2026-12-16 00:3x 用户提问实证）

用户问「十几台服务器为什么不够用」。实测 cheap 集群：48 核 /37.8 GiB 容量，
**CPU 75% 闲置、内存结构性撑爆**——fd-prod namespace 206 个 pod 中 **63 Error +
57 Completed + 5 ContainerStatusUnknown + 4 Unknown**（近 70 尸），947 个 Job +
125 CronJob 历史未清，cheap-6 吃 6.6G(85%) 而 cheap-4 仅 3.2G(41%) 调度不均。
不是容量不够，是**没人做卫生**。

而运维岗（tide-operator）现状：persona 有安全线（crictl rmp 只清 notready /
永不空选择器 / restart 前取样 / 查 PV affinity / GC 阈值对照常态水位——全是对的），
但 **skills = 0、mcpServers = 0**——没有可复用的操作手册，每单靠 persona 自由发挥。
用户裁决（2026-12-16 00:35）：「先给运维岗装技能再派」。

## What Changes

1. **新技能 `kubectl-ops`**（挂 tide-operator 的 skills，内容与安全线逐条对齐）：
   - 卫生四件套：尸体 pod 清理（按 owner 点名）/ Job 历史清理（先 dry-run 计数）/
     CronJob historyLimit 校准 / 节点调度不均排查（top nodes vs top pods）。
   - 安全删的选择器纪律：**永不空选择器**；每条删除命令先 `--dry-run=server` 或
     先 `get ... -o name` 点名；分 namespace/分 owner 限定。
   - 证据契约：每步「kubectl 前后对比」落 notes（用户裁决的 report_status 槽位）。
2. **fleet-packs 侧接线**（跨仓，env-gated）：`tide-coding-roles/manifest.json` 的
   tide-operator.agents.skills 增 `kubectl-ops`；模板真源 template.json 同改后重铸。
   验收 = `node scripts/check-skill-pointer-validity.mjs` 与 cast 闸绿。
3. **不做**：不给 operator 挂集群 admin 凭据（它用本机 kubeconfig，与现 persona 一致）；
   不改 operator persona 安全线（它们是对的，技能是其操作化）。

## 判据（每条带负例）

1. 技能结构闸：`node scripts/check-skill-structure.mjs --pack fleet-packs/tide/tide-coding-roles` rc=0
   （若该 pack 不适用此闸则用 check-skill-pointer-validity）。
2. 内容负例自证：技能里每条删除命令必须带点名选择器或 --dry-run 前置——写一条
   `kubectl delete pods -n fd-prod` 裸命令必须被审岗判掉。
3. 跨仓：manifest 的 operator.skills 含 kubectl-ops 且 template.json 同步（双侧一致）。
