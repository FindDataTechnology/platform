# 四个方向的领域四问（游戏 / 硬件 / 健康 / 科研）

同一套脚手架，换领域只换 `domain-spec.yaml`。四份 spec 是**示例判断，不是结论**：Q1/Q2 请由懂该行业的人复核，Q3 成本是量级估计。

| 方向 | spec | Q1 校验器 | 等级 | Q3 单次成本 | Q4 目标 | 扫描结论 |
|---|---|---|---|---|---|---|
| 游戏 | `game.yaml` | 本地可跑：引擎 headless + 固定 tick 回放 | L1 | 3 min | 可测（首个分歧 tick） | ready |
| 硬件 | `hardware.yaml` | 本地可跑：ngspice 电路 / OpenFOAM CFD | L1 | 45 min | 可测（风扇噪声 dB(A)，±1.5） | ready |
| 健康 | `health.yaml` | 委托：CQL 执行引擎 + 机构 EHR 平台 | L2 | 2 min | 可测（规则一致率 ±0.5%） | ready |
| 科研 | `research.yaml` | 本地可跑：Lean 4 kernel + 统计复算 | L1 | 10 min | 可测（未通过检查条数 = 0） | ready |

复跑：`node scripts/verification-scan.mjs --spec docs/verification/domain-specs/<name>.yaml`

## 继承的行业基准（不自建）

- 电路：ngspice（BSD-3-Clause，SPICE3f5 后继，批处理可脚本化）
- 流体/声学：OpenFOAM（GPL v3，含声学求解能力）
- 临床规则：HL7 CQL（标准 + 官方 CQL-to-ELM 参考实现 + 执行引擎生态），跨平台表型已有 precision/recall 100% 的公开验证
- 形式化数学：Lean 4 + Mathlib（小可信内核，可被独立 kernel 复核）
- 游戏确定性：固定 tick 步长 + 逐 tick 状态哈希 + headless 回放；逐 tick 断言比“只看终态”更能抓住规则错误

## 每个方向的“到不了哪”

- 游戏：只判回放一致，不判玩法与手感；实时网络对抗的因果判定不在覆盖内
- 硬件：主流器件与标准工况有算例，长尾小家电要自建 case 与网格；仿真误差本身可能大于容差（INV-2 要先核）
- 健康：只覆盖已写成 CQL 的指南/表型；不覆盖真实临床终点与个体化风险；本地无患者数据，只能是 L2 代理校验
- 科研：形式化只覆盖能被写成命题的部分；不判实验设计与数据采集是否合理

## 谁先开工

游戏成本最低（3 min/次）且证据形态最简单（哈希对比），适合当第二领域样板（已落地 `samples/verification/game-tick-replay/`）。
硬件单次成本最高但价值最直接（长尾小家电），建议先在一个具体型号上把网格与算例固化，再谈批量。
健康与科研都需要外部数据/合作方，先做接口与判定，不要承诺覆盖率。
