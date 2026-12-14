---
story: none
story_exempt_reason: "蓝图产线（缺口→提案岗回合出蓝图草案），产品故事由各领域蓝图自身承接"
---

# Proposal: tide-blueprint-sweep

## Why

用户 2026-12-14 02:40 点名：「大量蓝图没有被补齐，蓝图的故事和验证资料也没有做，
很多领域的蓝图还是没有上线，之前要求你盯着这块的」。

实况（同日实测）：`domains.json` 登记 16 领域，`product-blueprints/` 只有 10 份，
drive 报 **9 个缺口**：investment-research / securities-trading / gov-politics /
marketing / education / video-creation / wanxing / erp / ecommerce。

机制上已有生产者（`add-blueprint-gap-scan` 让 drive 发 `drive.proposal_suggestions`）
和消费者修复（`tide-proposer-proactive-round` 立 launcher 拍），但**蓝图产出本身
还没有一条在跑的产线**——本 change 就是那条产线的载体：常驻提案岗回合，每拍取
N=2 个缺口领域，按 `tide-product-blueprint` 技能产出蓝图草案（vision/problem/
outcomes/roles/user_stories 含 acceptance/out_of_scope/uses.domains/history），
strict 通过后落 `product-blueprints/<domain>.yaml`。

## What Changes

每拍（launcher TICK % 120）：若 `product-blueprints/` 覆盖的领域 < domains.json，
起 `--role proposer` 回合处理前 2 个缺口领域。产物 = 蓝图 yaml（strict 过）。
缺口清零后本拍自停（gaps 为空不烧预算）。

## 判据

- 正例：一拍后缺口数下降、对应 yaml 出现且 strict 过。
- 负例：无缺口时不起回合。
- 故事质量：每条 story 的 acceptance 必须可判（given/when/then 指向可执行命令或
  真实数据源），不得写「将会支持」这类空话（criterion-must-fire-on-real-data）。
