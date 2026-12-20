---
name: tide-explore
description: 调研与蓝图管理（探索态）：对一个领域做事实调研（读台账/数据源/已有 change 与蓝图做核对），与 AI 共创蓝图（对话式把「该领域要什么能力/怎么验收」聊清），落盘 product-blueprints/<domain>.yaml，改既有蓝图走同一 skill 产出 diff 给人看。当用户说调研一下这个领域、帮我想清楚该建什么、写一个蓝图、或改某个领域的蓝图时使用。不写代码、不实现——写蓝图前必须逐次确认。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

> **入口梯度**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`（逐级降级，语义等价）；档位与自检见 `tide-onboard`。

# 调研与蓝图管理（tide-explore）

> **stance 型 skill**：探索态，不写代码、不实现。每写一个蓝图文件前 MUST 向用户复述拟改内容并获确认——蓝图定稿永远在人在环。

## 第 1 步：澄清领域

问清楚：领域名（写入 yaml 的 key）、用户要解决什么问题、验收范围（哪些能力在范围内、哪些明确不做）。网络调研走 `web-access` 纪律；本地事实核对读台账与数据源。

## 第 2 步：领域调研（事实核对）

1. 读已有 change 与蓝图（`tide blueprint list` / `tide blueprint list --product <domain>`）做事实核对——不重复已调研的工作。
2. 读台账确认数据源与覆盖范围。
3. 调研结果整理成「已有什么 / 缺什么 / 需新增什么能力」三段。

## 第 3 步：蓝图共创（对话式）

- 把「该领域要什么能力」一块一块聊清：每块给选项、标取舍、写清为什么这么选。
- 把「怎么验收」写成可触发的 acceptance 判据——不是「能跑通」而是「在真实数据上会红一次的负例」。
- 蓝图条目必须含可触发的 acceptance 判据：条目缺判据或判据在真实数据上恒不触发 = 蓝图不合法。

## 第 4 步：落盘前确认

**写任何蓝图文件前**，向用户逐条复述：

```
## 拟写入 product-blueprints/<domain>.yaml
- 条目 1：<能力名> — acceptance: <判据>
- 条目 2：...
确认写入？(yes / 逐条改)
```

未获确认不得写盘。

## 第 5 步：落盘

确认通过后写 `product-blueprints/<domain>.yaml`（扩展现有 schema，proposer 无需改动即可消费）。

## 第 6 步：闭环校验

```bash
node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml
```

退出码 0 = 蓝图合法（schema `product-blueprint/v1`、必填字段、Given/When/Then、版本单调，规则在 `lib/blueprint-rules.js` 的 `validateBlueprint`；`--strict` 把警告——如版本未 bump——也升级为错误，这是 spec 点名的判红源）；退出码 1 = 违反逐条点名（条目缺 acceptance 报 `STORY_ACCEPTANCE_MISSING`，见 `lib/blueprint-rules.js` 对 `user_stories[].acceptance` 的校验）——回到第 3 步修判据，**未通过前不得宣称「蓝图完成」**。

坑：`check-product-blueprint` 有三个 mode，别接错判事那一环——默认（blueprints）模式才校验蓝图文件（不传路径时扫描 `product-blueprints/` 下全部 `.yaml/.yml`）；`changes` 模式查 change 的 story 声明；`audit` 模式只列 `story: none` 豁免清单。拿 `changes`/`audit` 的 0 当「蓝图合法」是把判据接到了不判该对象的那一环（verification-chain-must-reach-the-judge）。

`tide blueprint audit` 走的是同一校验器的 audit 模式（`scripts/tide-blueprint.mjs` 的 `auditExemptions`）：它只列 change proposal 的 `story: none` 豁免清单，对「蓝图条目缺 acceptance」返回 0、不承担判红；拿它的 0 当「蓝图合法」同样是接错了判事那一环。

## 改既有蓝图

对已有 yaml 的增删改走同一 skill：

1. 先 `cat product-blueprints/<domain>.yaml` 看当前内容（或用 `tide blueprint list --product <domain>` 列出条目）。
2. 对话式告知要改什么——AI 给出 diff。
3. 用户确认后写入。
4. `node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml` 验证（带上路径只核该文件；不带路径则核 `product-blueprints/` 全部蓝图）。

## 什么时候用

- 新领域启动：还没 change，先想清楚该领域要什么能力、怎么验收。
- 已有蓝图要调整：改判据、加条目、删过期能力。
- 人和 AI 一起想清楚一个领域的边界与验收标准。

## 人不该期望什么

- explore 不写代码——它只产蓝图。
- explore 不自动起 change——蓝图定稿后由用户（或 `tide-flow`）决定下一步。
- explore 不替人拍板——每一个写盘动作都要人在环确认。

## 失败了怎么办

- `check-product-blueprint` 红：按点名条目回去补 acceptance 判据——判据必须能在真实数据上触发，否则闸永远判「不合法」。
- 蓝图 schema 字段不确定：读现有蓝图的 schema 参考，或用 `tide blueprint show <storyId>` 看合法条目形状。

## 与 proposer 的关系

explore 产蓝图 → proposer 的 sweep/proactive 轮自动消费补全：proposer 读蓝图里的 acceptance 判据自动拆 change card。explore 不需要手动喂给 proposer——蓝图落盘即被 sweep 消费。