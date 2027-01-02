---
name: tide-explore
description: 调研与蓝图管理（探索态）：对一个领域做事实调研（读台账/数据源/已有 change 与蓝图做核对），与 AI 共创蓝图和目标契约（benchmark/principles/anti_goals + 用户故事 Given/When/Then），落盘 product-blueprints/<domain>.yaml，改既有蓝图走同一 skill 产出 diff 给人看并抬版本重锁。当用户说调研一下这个领域、帮我想清楚该建什么、写一个蓝图、改某个领域的蓝图、改范式/规范时使用。不写代码、不实现——写蓝图前必须逐次确认。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

> **入口梯度**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`（逐级降级，语义等价）；档位与自检见 `tide-onboard`。

# 调研与蓝图管理（tide-explore）

> **stance 型 skill**：探索态，不写代码、不实现。每写一个蓝图文件前 MUST 向用户复述拟改内容并获确认——蓝图定稿永远在人在环。

## 第 0 步：入口自检

```bash
tide blueprint list        # 只读探测：该领域已有蓝图和是否在途 change
```
`root:null`（无 OpenSpec 根）是合法回答，不报错；只读探测不创建 root。

## Input

- `--domain <name>`：领域名，缺省时从用户话语中推断；**歧义时必须让用户选**（多个候选领域时列出让用户选，不替猜）。
- 改既有蓝图：先 `cat product-blueprints/<domain>.yaml` 读当前内容，再对话式告知要改什么。

## Handle states

- **If 蓝图已存在**：读现状，逐条核对哪些能力已覆盖，避免重复调研。
- **If domain 不明确**：列出候选让选，不替猜。
- **If 蓝图校验红**（`check-product-blueprint` 报缺 acceptance）：回共创步补判据，未通过前不得宣称「蓝图完成」。
- **If 用户要求写代码**：拒绝——explore 只产蓝图，不实现。

## 第 1 步：澄清领域（先分道）

问清楚：领域名（写入 yaml 的 key）、用户要解决什么问题、验收范围（哪些能力在范围内、哪些明确不做）。**先由 `tide-goal` 拍板 deep 还是 demo**——只有 deep 才落蓝图。网络调研走 `web-access` 纪律；本地事实核对读台账与数据源。

## 第 2 步：领域调研（事实核对）

1. 读已有 change 与蓝图（`tide blueprint list` / `tide blueprint list --product <domain>`），不重复已调研的工作。
2. 读台账确认数据源与覆盖范围。
3. 整理成「已有什么 / 缺什么 / 需新增什么能力」三段。

## 第 3 步：蓝图共创（对话式）

- 把「该领域要什么能力」一块一块聊清：每块给选项、标取舍、写清为什么这么选。
- 每条蓝图条目必须带**可触发的 acceptance 判据**：在真实数据上会红一次的负例；缺判据或恒不触发 = 蓝图不合法。
- **目标契约（deep 必写）**：`benchmark`（`frontier` 全球最强做法 / `gap` 我们差在哪 / `lead_criterion` 可验证的领先判据）、`principles[]`（不可妥协的理念）、`anti_goals[]`（做成什么样也算失败）。说不出三件套就退回 `tide-goal` 或改走 demo。

## 第 4 步：落盘前确认

**写任何蓝图文件前**，在回复正文完整打印拟写入的蓝图草稿（逐条故事 + acceptance 判据，不是只给路径或摘要）：
```
## 拟写入 product-blueprints/<domain>.yaml
- benchmark: frontier=<...> / gap=<...> / lead_criterion=<...>
- principles: <...> ｜ anti_goals: <...>
- 条目 1：<能力名> — acceptance: <Given/When/Then 判据>
- 条目 2：...
确认写入？(yes / 逐条改)
```
未获确认不得写盘。**对话即读面**：很多宿主（如 Claude）用户看不到本地文件——蓝图必须打印出来给人看，不能只落盘。

## 第 5 步：落盘

确认通过后写 `product-blueprints/<domain>.yaml`（扩展现有 schema，proposer 无需改动即可消费）。

## 第 6 步：闭环校验

```bash
node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml
```

退出码 0 = 蓝图合法；1 = 逐条点名（`STORY_ACCEPTANCE_MISSING` 等）→ 回第 3 步修判据。
坑：`check-product-blueprint` 默认（blueprints）模式才校验蓝图；`changes` 查 change 的故事声明、`audit` 只列 `story: none` 豁免——拿 `changes`/`audit` 的 0 当「蓝图合法」是接错判事环。

## 改既有蓝图（spec 变更）

同一流程走第 4→5→6 步（先 `cat product-blueprints/<domain>.yaml` 看现状）。
蓝图是 `spec`：内容变化必须抬 `version`，不得同版本原地改写；改前 `node scripts/durability.mjs check`，用户确认写盘后 `node scripts/durability.mjs lock --write` 再 `check`（仓库启用 durability 时）。领域范式升级按域走 `node scripts/domain-pattern-transition.mjs plan|apply`（5 套 0.5.0 已全领域 active，`ability-composition` 经 `ability-kits` 模块落地），不手抄整套新范式；新/改 Ability、pack 按 `ability-composition`（contract 必需，toolkit/components/dashboards 可选；pack 用 `abilityRefs` 引用不复制），细则见 `tide-flow` 的 durability 参考。

## Output

完成后再跑一次 `node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml`，向用户报告：
- 蓝图文件路径 + 条目数 + 校验结果（0 = 合法）；
- 失败时逐条点名缺什么（含具体条目与缺失字段）。

## Guardrails

- 不写代码——只产蓝图。
- 不替人拍板——每一个写盘动作都要人在环确认。
- 对话即读面：蓝图草稿整段打印在回复正文，不得用「已写到 product-blueprints/...」代替。
- 不用 `changes`/`audit` 模式的 0 冒充「蓝图合法」。
- 不自动起 change——蓝图定稿后由用户（或 `tide-flow`）决定下一步。
- 不把缺 `benchmark` 三件套的蓝图当深做蓝图。

## Entry types

- **模糊**（「调研一下这个领域」）→ 从话语推断 domain，歧义时让用户选。
- **点名**（「改 product-blueprints/xxx.yaml 的条目 3」）→ 直接读文件，改前确认。
- **续接**（旧会话上下文）→ 先 `cat` 看当前蓝图，再增量改。

## 与 proposer 的关系

蓝图落盘即被 proposer 的 sweep 消费（读 acceptance 判据自动拆 change card），不用手动喂。