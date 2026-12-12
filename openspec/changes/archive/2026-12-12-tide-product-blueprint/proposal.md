---
story: none
story_exempt_reason: "该 change 本身就是产出 tide 产品蓝图（product-blueprints/tide.yaml）——蓝图写入前故事尚无载体"
---
# Proposal: tide-product-blueprint —— 给 tide 自己立产品蓝图

## Why（用户 2026-12-12 03:15 点题）

「我们的核心目的是用 tide 做功能，而不是做功能；正确的工作方式比结果更重要；
tide 这种流程和正确的 AI-native 工作方式，才是我们在构建的真正的高价值的东西。」
「你到现在为止，你连 tide 的蓝图都没有做啊。」

事实核查：product-blueprints/ 现有 career.yaml（23 stories）、facet-core.yaml（5）、
tide-dashboard.yaml（4，只是看板面）、yizuo.yaml（4）。**tide 作为产品本体——
岗位编制、派发、台账、gate、证据、合并准入——没有任何 user story 载体。**
后果：所有 tide 自修（今晚 ~15 个 change）都只有机制面登记，没有故事级的「tide 承诺
了什么、哪些已验证、缺口在哪」的账；蓝图看板上的 TOTAL 永远不覆盖 tide 自身。

## What Changes

由提案岗起草 `product-blueprints/tide.yaml` v1（schema: product-blueprint/v1），
把 tide 的流程承诺写成 user stories（人对拍板 / agent 执行两侧），至少覆盖：

1. 派发（dispatch）：人给 change/意图 → 波次 + 卡 + 预算约束下的并行实施，全程台账可读。
2. 实施（implement）：实施岗在隔离树工作、不许造假勾、交付=判据真跑。
3. 验证（verify）：验证岗产证据（命令输出/截图/CI 结论），verdict 不归协调者。
4. 合并准入（steward）：implement/review/verify 三行齐备才合，协调者不许手 merge。
5. 台账与看板：任何时刻「谁在跑什么、卡在哪、证据在哪」可从台账/看板读出。
6. 证据组织化：每张卡的验收证据（含浏览器截图/视频）按 change 组织存储、看板可达。
7. 预算与安全：并发/配额/白名单；wip 提交不直进主线。
8. 蓝图驱动（本次点题的元故事）：tide 自身的演进也走 蓝图→故事→change→卡 的同一流程。

stories 的 acceptance 判据必须指向真实可跑判据物（现有 gate/台账/看板命令），
links.changes 只挂本仓现存 change。`node scripts/check-product-blueprint.mjs --strict`
与 `changes --strict` 双绿是卡的判据。

## Non-goals

- 不改任何机制代码；只产蓝图 + acceptance 声明。
- 不预测未来功能，as-is 为主：今晚已建的机制是故事的现实锚点。
