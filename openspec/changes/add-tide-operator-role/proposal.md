---
story: none
story_exempt_reason: "tide 编制加第七岗 tide-operator——平台能力已在（cast 铸造、topology 闸、normalizeTaskPlan），缺的是 pack 声明与拓扑双账同步；产品故事由 tide 岗位包蓝图另行承接"
---
# Proposal: add-tide-operator-role

## Why

> 以下每条外部断言都带复跑命令与真实输出；外部仓以远端 main 为准。

- **真缺口：tide 六岗编制没有运维岗（双端核验，远端 main）。**
  `fleet-packs` 远端 main=`eb22904bd3cccf87daf15df54c5cbc0a18cb2df1`
  （`git ls-remote origin refs/heads/main` 实读）：

  ```bash
  gh api repos/FindDataTechnology/fleet-packs/contents/tide/tide-coding-roles/manifest.json?ref=main \
    -q .content | base64 -d | grep -c '"tide-operator"'
  ```

  真实输出：roles manifest（blob `c62f7feb`，92116 bytes）`grep -c '"tide-operator"'` = `0`。
  编制只有六岗（proposer/implementer/reviewer/verifier/steward/conductor），没有
  `tide-operator`。用户 2026-12-13 两次点破：「为什么是你操作，而不是运维岗操作？
  之前提过这个需求，现在还没有实现吗？」

- **今晚实测的四类 DiskPressure 全靠人肉（negative control：缺口真实存在）。**
  cheap-7 单一节点 24h 内五次 DiskPressure（13:2x / 13:4x / 14:46 / 19:21 / 19:29）：
  ① 宿主 cron 的 containerd-gc.sh 因 PATH 缺失从未删过却写 "done"；
  ② cheap-6 的 GC 脚本在机器上但从未排 cron；
  ③ `crictl rmp -a` 误杀 Running sandbox 打断 6 个活 pod；
  ④ taint 滞留致 kubelet 回探前公网持续 502。每种形态都可判、可写死——有 playbook
  的岗位按序执行并留证据即可，不需要会话现场判断力。

- **平台侧能力早已齐备（negative control：不是「没有能力」，是「没人声明」）。**
  - `server/tide-topology.js` 的 `TIDE_ROLE_TOOLS` 与 CLI 动词双账已有六岗登记，
    加第七岗是同一套闸的保护，不是绕过它。
  - `scripts/lib/harness-models.mjs` 的 `KNOWN_HARNESS_MODELS` 已支持模型表兜底
    （无表 harness 接受任意 model），新 harness 不会再被 `model_mismatch` 误拒。
  - `fleet-packs/tide/tide-coding-roles/template.json` 是铸造单一真源，`cast_fleet_template.py`
    重铸即可加岗。

- **模型表兜底是顺路修复（negative control：新 harness 现在会被误拒）。**
  `normalizeTaskPlan` 对无模型表的 harness 声明任意 model 时报 `model_mismatch`——
  装个新 harness 就能用被拒在门外。

## What Changes

1. **编制加第七岗 `tide-operator`**（fleet-packs/tide/tide-coding-roles）：
   persona = 集群运维岗，输入是告警/巡检发现，输出是「处置动作 + 证据落盘」；
   工具面 `TIDE_ROLE_TOOLS` 与 CLI 动词双账登记；不实施产品代码、不合并。
2. **首套 playbook（技能 `tide-node-incident-playbook`）**：把四类 DiskPressure
   形态固化成判据 → 动作 → 验证的步骤，含安全线（只清 notready、点名删除、
   永不空选择器、restart 前先取证）。
3. **编制闸同步**：`server/tide-topology.js` 的 slot 数与 pack 成员集合必须一致
   （六岗 → 七岗；双处不同改会判红，这是闸的保护，不是绕过它）。
4. **模型表兜底**（顺路修复）：新 harness 在 `KNOWN_HARNESS_MODELS` 无表时
   允许任意 model——否则「装个新 harness 就能用」会先被 model_mismatch 拒掉。

**Out of scope**：不改 fd-memory 的域词表/索引；不迁移历史判词页；不实施
集群基础设施变更（operator 只诊断 + 处置 + 留证据）；不把 playbook 写进
平台默认（声明必须由 pack 写）。

## Impact

- 代码面：`server/tide-topology.js`（slot 数 + 成员集合同步）、
  `scripts/lib/harness-models.mjs`（模型表兜底）。
- 跨仓面：`fleet-packs` 的 roles template + manifest 重铸（经 `cast_fleet_template.py`）。
- 行为面：编制从六岗变七岗；`normalizeTaskPlan` 对无表 harness 不再误拒。
- 安全面：operator 只诊断 + 处置 + 留证据，不实施产品代码、不合并。
- 基线：卡给定 `797066a616354f218ad3c940476ad07b0ab20474`（后续续跑波基线
  `b9734a1d335e6b6c82dbd04bbc87d57ce31553f3`，含前序 1.12 交付提交；2026-12-14
  复验：cast --check exit 0、topology grep 7 命中、role-preference.test.mjs 7/7、
  strict exit 0）。

## 判据

- 本 skeleton 自身：`node scripts/check-optimization-skeletons.mjs
  add-tide-operator-role` rc=0（四件齐 + `npx openspec validate
  add-tide-operator-role --strict` rc=0）。
- 实施验收（后续卡）：`cast --check` 无 drift；topology 闸七岗一致；
  playbook 技能存在且被 operator 岗 resources.skills 引用；
  `normalizeTaskPlan` 对无表 harness 不再误拒。