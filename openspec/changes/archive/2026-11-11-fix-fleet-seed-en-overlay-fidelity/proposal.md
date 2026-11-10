# fix-fleet-seed-en-overlay-fidelity

## Why

`test-official-locale-gate.mjs` 已全绿（4530 条 / 0 红），但它只查**字段存在**，不查**信息是否等价**。
逐句对照后发现：多个 fleet seed 的 `i18n.en.description` 是**压缩译**，系统性丢掉了两类宣告性内容：

1. **编导段（编排语义）**——谁向谁派活、边是显式还是全舰隐式、被动岗靠什么唤醒；
2. **铸造与真源样板**——「铸造上架时 packId/占位符按脚本补齐；本文件是清单真源，测试钉住其必须通过 fleet 段预校验」。

这两类不是修辞：第 1 类决定英文读者能否理解舰队怎么运转；第 2 类说明本文件的地位（真源）与它受哪个闸约束。

## 判据（约束③：可验证的一侧）

**硬判据 = 语义锚点覆盖**，不用"长度够不够"当标准：

| 锚点 | zh 触发 | en 必须有对应 |
|---|---|---|
| 铸造 / packId | `packId` 或 `铸造` | `packId` 或 `minting` |
| 真源 + 测试钉住 | `真源` 或 `测试钉住` | `source of truth` 或 `pinned by` |
| 降级 / 空态 | `降级` 或 `空态` | `downgrade` / `empty-state` / `vacant` |
| `{{fleetContext}}` | 出现该占位符 | 必须原样出现 |
| dispatch / 派活 | `dispatch` 或 `派活` | `dispatch` |
| only / 仅 / 不得 | `仅` / `不得` / `禁止` / `paper-only` | `only` / `must not` / `never` / `no real` |

外加**逐句审计**：zh 的每个句子都要能在 en 里找到对应句（最后以人工对读为准，锚点只作机器初筛）。

## 候选清单（2026-11-10 实测，en/zh 字符比 + 缺失锚点）

| seed | en/zh | 缺失锚点 | 判定 |
|---|---|---|---|
| `company-fleet` | **1.00** | 铸造/packId、真源+测试钉住、dispatch/派活 | **本单第一个** |
| `service-desk-fleet` | 1.14 | 同左 + 编导段（入站唤醒 event 边） | 候选 |
| `invest-morning-fleet` | 1.11 | 同左 + `{{fleetContext}}` | 候选 |
| `intel-brief-fleet` | 1.17 | 铸造/packId、真源+测试钉住 | 候选 |
| `content-factory-fleet` | 1.31 | 同左 + 编导段（trigger→handoff 流水线） | 候选 |
| `product-intro-fleet` | 2.08 | 降级/空态 | 候选（程度轻） |
| `fleet-architect` | 2.49 | 真源+测试钉住 | 候选（程度轻） |
| `invest-trading-fleet` | 3.71 | 无 | 参照（本单之前的样板） |

**结构层无缺口**：7 个 seed 的 `i18n.en`、`agents.*.name`、`fleet.i18n.en.name`、成员 `title`、
KPI `label` 已全部 1:1 对齐；`guide` / `notes` / `skills` 除 architect 的 notes（已覆盖）外均未声明。
所以本单**只补信息量，不补结构**。

## 决定记录（约束③）

- **以"语义锚点 + 逐句对应"为判据，不用字符比当门槛**：字符比只是初筛（`company` 1.00 最可疑），
  真正判定靠「zh 每句在 en 有无对应」。理由：长度可以靠啰嗦凑够，而漏掉"显式 dispatch 边、
  非全舰 implicit"这种短句恰恰是信息损失。
- **英译沿用各文件已有的 `fleet.i18n.en` 术语**（如 `Research` / `Portfolio construction`），
  不另造一套。
- **不做"润色式重写"**：只补被丢掉的句子，保留原有措辞，让 diff 可逐句核对。
- **本单先改 `company-fleet` 一个**（缺口最多、压缩最狠），其余按上表逐个跟进。

## What Changes

`docs/fleet-templates/company-fleet.seed.json` 的 `i18n.en.description` 补回被丢掉的三处：
agents 上限 3 与 existing-persona 引用岗的因果、`编导段` 的 supervisor dispatch 语义
（显式 dispatch 边、非全舰 implicit）、铸造上架与真源/闸的样板句；并把 萬星成员的说法改回
zh 的"a2a optional 成员（缺位降级）"，不再误写成 "runner-seat reference post"。

## Capabilities

（无 —— 仅补展示层英译信息量。）

## 回滚点

只改一个 seed 的 `i18n.en.description` 字符串；`git revert` 即还原，无 schema / 无迁移 /
不涉计费或授权列（约束②）。

## 验证

- 锚点扫描：`company-fleet` 缺失项 **0**
- `node --test scripts/test-official-locale-gate.mjs` → 5/5 绿（结构层不回归）
- 逐句对读：zh 4 句在 en 均有对应（人工核对，结果贴在提交信息里）
