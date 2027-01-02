---
name: tide-goal
description: 目标对齐与分道：先和用户把目标、世界级判据、理念与边界聊透，再让用户选「往深了做（deep）/ 先做个 demo 看（demo）/ 快修（fix）」。当用户提出一个想法、需求、目标，或问「要不要做深/先做个 demo」时，先读本技能。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(node:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

> **入口梯度**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`（逐级降级，语义等价）；档位与自检见 `tide-onboard`。

# 目标对齐与分道（tide-goal）

> 任何需求进 `tide-flow` 之前先过这里。**不先分道就立 change，是治理成本失控的根源。**

## 第 0 步：入口自检

```bash
tide status              # 只读探测：有没有在途波次/change
tide blueprint list      # 只读探测：该领域有没有既有蓝图
```
`root:null` 是合法回答，不报错、不建 root。

## Input

- 用户的一句话想法/需求；`--domain <name>` 缺省从话语推断。**歧义或候选多个时列出让用户选，不猜。**
- 已有 change 续跑（用户点名 change id）→ 不重走本 skill，直接去 `tide-flow`。

## Handle states

- **If 是缺陷、CI 红、小修（≤2 文件且不改公共接口）**：走 fix 车道——直接修+定向测试+提交，不立 change，不写目标契约。
- **If 目标没说清（要解决什么/给谁/怎样算成）**：进入第 1 步目标对齐（grilling 轮次），每轮 2–4 问、每问给出你的推荐答案；能自己查代码/数据的不问人。
- **If 用户已选 demo**：定时间盒（≤1 天）与一个问题；产物是 `docs/demos/<slug>.md` + 可运行原型；结束做去/留决策。
- **If 用户已选 deep**：写目标契约 → 蓝图故事 → 战役（milestones）→ 交 `tide-flow` 推进；立 change 时按体量选内置开发流程（`tide flow list`：默认完整 `tide-full`；中小改 `tide-simple`；环境依赖 `tide-env-gated`；调度/合并/判据面不用 `tide-hotfix`）。
- **If 目标是持续高吞吐迭代（多 story 批量实现）**：不改走 deep 单 change 波次，转 `tide-sprint` 用开发模式 Sprint；默认 `fast-sprint`，复杂领域/行为/契约/调研/测试风险/跨阶段分别考虑 `ddd`/`bdd`/`spec-driven`/`discovery`/`tdd`/`hybrid`，方案评审用 `solution-design`；先 `facet mode recommend --goal "..."` 或 `facet mode list`，`facet mode use <id|auto>` 激活。

## 第 1 步：目标对齐（deep 必做，grilling 式）

把 7 项聊透，每项写结论（不是「已确认」）：

1. **现实问题**：今天发生什么、代价多大（可量化）。
2. **给谁**：哪个角色、什么场景。
3. **为什么现在**：不做的代价。
4. **成功判据**：哪条用户故事的 Given/When/Then 在真实数据上**先红后绿**。
5. **世界级基准**：`frontier`（全球最强做法/产品，具名）/ `gap`（我们差在哪）/ `lead_criterion`（凭什么判定领先，可验证）。说不出 → 退回调研或 demo。
6. **理念/原则**：不可妥协的设计或价值原则。
7. **不做/反目标**：`out_of_scope` 与 `anti_goals`（做成什么样也算失败）。

## 第 2 步：分道拍板（必须问用户）

> 「这个要**往深了做**（对齐目标→蓝图故事→战役→厚 change），还是**先做个 demo 看**（≤1 天原型，不走 change），还是只是**快修**？」

附上你的推荐与代价。**不得替用户选；用户答完才算分道完成。**

## 第 3 步：deep 落盘（对话即读面）

1. 把目标契约 + 故事草稿**全文打印在对话里**（`benchmark` 三件套、`principles`、`anti_goals`、至少一条带 Given/When/Then 的故事）→ 用户确认或逐条改。
2. 写/改 `product-blueprints/<domain>.yaml`（可选字段 `benchmark` / `principles` / `anti_goals`）。
3. 跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml`，非零不宣称完成。
4. 把目标拆成**战役**：3~6 个能力里程碑（milestone），每个是用户可感知的能力增量（不是台账活）。第一个里程碑交 `tide-flow` 立厚 change。

## 第 4 步：动作治理边界（涉及生产发布 / 删除 / 外部副作用时）

若目标包含发布上线、不可逆变更或对外副作用，在目标契约里写清（而不是把原则硬编码进 Goal Loop）：

- **哪些动作**需要约束（在 `config/governance/actions/` 声明 `action-descriptor/1`，如实标 `read/reversible/irreversible`）；
- **哪些 scope**（workspace/project/service/ability/action）在什么环境需要流程（默认内部测试/迭代保持自动；生产发布可按需绑定 `production-release-approval` 预置模式或客户自定义模式）；
- **「完成」是否包含生产发布**：若包含，说明由哪个人/角色审批 `action_approval`（`facet attention` / 看板），以及执行回执如何 `consume-approval`。

范式细节见 facet-guide 的 `facet-governance` 技能与 `docs/action-governance.md`。动作治理默认不绑定模式即保持现状；L5 只是生产发布的可选模式，不是平台强加原则。

## Output

完成后向用户报告：
- 分道结论（deep / demo / fix）+ 一句理由；
- deep：目标契约摘要（含 `benchmark` 三件套）+ 蓝图路径 + 机检结果 + 战役里程碑列表 + 下一步命令；
- demo：时间盒与要回答的问题；fix：直接给修复提交。

## Guardrails

- 不写代码——本 skill 只产目标契约与蓝图；也不建 change（交 `tide-flow`）。
- 说不出 `frontier` 与 `lead_criterion` 就不算世界级目标——宁可退回 demo。
- 不把目标契约只在文件里落盘——必须完整打印在对话正文。
- 不跳过 `check-product-blueprint --strict`。

## Entry types

- **模糊**（「我有个想法/这个方向该怎么做」）→ 从第 0 步自检 + 第 1 步目标对齐开始。
- **点名**（「走 tide-goal」「先做个 demo」「目标对齐 <domain>」）→ 直接进对应分支。