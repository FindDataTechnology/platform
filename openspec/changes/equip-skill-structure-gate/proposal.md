---
stories: [us-tide-harness-usage-skill]
---

## Stories

- us-tide-harness-usage-skill

# Proposal: equip-skill-structure-gate — 把「openspec 级的 skill」变成可执行判据

## Why（用户 2026-12-15 原话）

「优化 facet 和 tide 的 skills，我是说在 claude code 这样的 ai harness 使用的时候的
skills，我希望 facet 和 tide 的 skills 能达到 openspec 接近的水平」。

实测差距（2026-12-15 量化，不是印象）：

| 组 | 技能数 | 行数范围 | 中位 |
|---|---|---|---|
| openspec-*（5） | 5 | 174–355 | ~221 |
| tide-*（7） | 7 | 34–69 | ~51 |
| facet-*（4，pack 内） | 4 | 47–75 | ~66 |

但行数只是表象。逐份对照后，openspec 技能的**结构**是它可用的原因：

1. **环境自检前言**：第一步永远是「这个项目有没有 openspec root」的只读探测
   （`openspec list --json` 读 `root`），`root:null` 是一种合法回答而不是错误；
   且明确「不要作为副作用创建 root」。
2. **Input 推断契约**：参数缺省时怎么从上下文推断、歧义时必须提示——写死在
   skill 里，不是让模型即兴。
3. **状态机步骤**：每步绑定一条 CLI `--json` 输出，`Handle states:` 给每个
   state（blocked / all_done / 其他）明确动作和暂停条件。
4. **成功输出契约**：「Output On Success」块规定完成后向用户报什么格式。
5. **Guardrails** 独立成节：明确什么不许做。
6. **入口分型**：「用户模糊地来」vs「明确点名」走不同分支。

tide/facet 现有 skill 缺的正是 1/3/5/6：`tide-dispatch` 信息很密但没有
「Handle states」分支和 guardrails 节；`tide-status` 没有输出契约；
`tide-onboard` 有档位判定但没有入口分型。

**立过一半的事**：`tide-skill-suite`（在途，1.1-1.3 lane 正在跑）补的是
**缺的技能**（tide-role / tide-explore / tide-flow）。本 change 补的是
**既有技能的骨架**——两者正交互补，不重复。

## What Changes

- **新机检闸 `scripts/check-skill-structure.mjs`**：对 tide-guide 与
  facet-guide 两个 pack 的每个 SKILL.md 判六条结构规则（规则集本身走
  openspec 级纪律，阈值先证会在真实数据上触发）：
  1. 环境自检段存在（`## 第 0 步` 或等效的入口自检标题 + 至少一条只读探测命令）；
  2. Input 推断段存在（参数缺省与歧义的处理写明）；
  3. 至少两个 `Handle states` 式分支（state → 动作对）；
  4. 成功输出契约存在（完成后报告什么）；
  5. guardrails 节存在（不做清单）；
  6. 入口分型存在（模糊进入 vs 明确进入）。
  规则以 warning 分级：strict 模组下全红；默认模式只报告不失败（落地期
  允许存量债，ratchet 白名单在 `scripts/skill-structure-baseline.json`）。
- **逐技能补骨架**：对 11 个 tide/facet 技能（不含 facet-pack-builder——
  它已达 323 行且自带工作流）按上述六条改写。内容不重写、只重排：现有
  的事实性内容（入口三级探测、harness 矩阵、坑位）全部保留，并入新骨架。
- **闸接入**：`check-skill-structure.mjs` 进 CI 的 guides 作业（与
  `check-tide-usage-matrix.mjs` 同处），先以 ratchet 白名单上线，逐技能
  消债后白名单归零。
- **tide-skill-suite 的 1.2/1.3 新技能（tide-role/tide-explore/tide-flow）
  生来即过本闸**——tasks.yaml 的 acceptance 增补一条
  `node scripts/check-skill-structure.mjs --only <skill>`。

## 判据

1. 闸自测：为六条规则各写正负例 fixture（`scripts/check-skill-structure.test.mjs`），
   含一条真实负例——用今天的 `tide-status/SKILL.md` 跑，必须报出
   INPUT_CONTRACT / HANDLE_STATES / OUTPUT_CONTRACT / GUARDRAILS 四处缺失
   （证明闸会在真实存量上触发，不空转）。
2. 真实数据：闸对 tide-guide + facet-guide 存量跑，**存量红数 = 白名单数**
   （ratchet 不虚报不掩盖）；对 openspec-* 五份跑，`--dry-run` 应大部分绿
   （openspec 是参照系；不达标的条目说明规则定得过严，需调规则而非改 openspec）。
3. 消债闭环：11 个技能改写后白名单归零，CI guides 作业全绿。

## 不做

- 不改 openspec 技能本身（它是参照系，不是对象）。
- 不写第二个 `check-tide-skill-sync`（安装副本同步已有闸，本闸判的是结构）。
- 不做「语义质量」判定（信息是否准确另有评审岗与测试）；本闸只判结构骨架。
