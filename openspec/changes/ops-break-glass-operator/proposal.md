---
stories: [us-disk-pressure-cycles]
---

# Proposal: ops-break-glass-operator

## Why

用户 2026-12-13 两次点破（原话）：「为什么是你操作，而不是运维岗操作？之前提过这个需求，现在还没有实现吗？」

今天的实测序列（cheap-7 单一节点，24h 内五次 DiskPressure）：13:2x / 13:4x /
14:46 / 19:21 / 19:29 每次都靠「正好在线的会话手拨 kubectl 删尸体 + restart k3s」
止血；b7 代为操作后被用户指为越权——因为**编制里没有运维岗**，运维动作只能
落在「不是任何岗位的人」头上。这同一缺口让每次救火的经验都堆不进机制：

1. 宿主 cron 的 containerd-gc.sh 因 PATH 里没有 k3s 的 bin 目录，五轮循环里
   一个字节都没删过，却每轮往日志写 "done"（修复后 FORCE 实测释放 6.8G）；
2. cheap-6 的 GC 脚本在机器上，但**从未排过 cron**——「脚本在但没人调」；
3. 修复脚本时 `crictl rmp -a` 把 Running sandbox 一起杀，打断 6 个活 pod；
4. taint 在盘已恢复后仍滞留，kubelet 回探前公网持续 502。

四种形态全是**可判、可写死**的：有 playbook 的岗位按序执行并留证据即可，
不需要会话现场判断力。

## What Changes

1. **编制加第七岗 `tide-operator`**（fleet-packs/tide/tide-coding-roles）：
   persona = 集群运维岗，输入是告警/巡检发现，输出是「处置动作 + 证据落盘」；
   工具面 `TIDE_ROLE_TOOLS` 与 CLI 动词双账登记；不实施产品代码、不合并。
2. **首套 playbook（技能 `tide-node-incident-playbook`）**：把今晚四种形态
   固化成判据 → 动作 → 验证的步骤，含安全线（只清 notready、点名删除、永不
   空选择器、restart 前先取证）。
3. **编制闸同步**：`server/tide-topology.js` 的 slot 数与 pack 成员集合必须一致
   （六岗 → 七岗；双处不同改会判红，这是闸的保护，不是绕过它）。
4. **模型表兜底**（顺路修复）：新 harness 在 `KNOWN_HARNESS_MODELS` 无表时
   允许任意 model——否则「装个新 harness 就能用」会先被 model_mismatch 拒掉。

## 判据要点

- 编制包 `cast --check` 无 drift；`validatePackManifest` 过；topology 闸
  七岗一致；
- playbook 技能存在且被 operator 岗 resources.skills 引用；
- `normalizeTaskPlan` 对 harness 无模型表时不再误拒（负例：装个无模型表的
  harness 声明任意 model → 放行；有模型表的 harness 仍拒跨家族模型）。
