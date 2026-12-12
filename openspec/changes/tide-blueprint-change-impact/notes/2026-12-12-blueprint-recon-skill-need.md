# 「产品蓝图发现/调研」技能缺口（用户 17:45 需求，b7 转达，协调岗事实输入）

## 试点结果（前置事实）

serious-text pilot 产物（product-blueprints/serious-text.yaml）经 b7 按六判据全过：
strict OK、6 story 全有 so_that、uses.domains 真实、out_of_scope 非空、引用的
market-catalog.json 与三个 MCP server 逐条核实为真、acceptance 全三段式可判。
组合可行，值得固化成技能。

## 缺口

现有技能各覆盖一段：tide-product-blueprint（格式/校验）、tide-recon-web/github
（取证纪律）、blueprint-brainstorm（宿主技能，但产出目标是 fleet 蓝图不是
product-blueprints）。缺「产品蓝图发现/调研」这一段：给一个领域 id，怎么从
既有代码/部署/市场目录/文档反推现状，怎么对外部方向调研，怎么合成合格蓝图。

## 建议设计（tide-product-blueprint-recon，或并进 tide-product-blueprint 第二模式）

- 发现模式（existing project）：输入=domains.json domain id；步骤=列现状证据面
  （services、market-catalog、domains.json entry、openspec specs、fd-memory 旧结论）
  →逐面取证（断言带路径:行或 gh api sha）→反推 vision/outcomes/roles（只写看得见
  的，缺的标「未实现」进 story given）→story 按「已实现挂 existing change / 未实现
  标 draft」区分。边界：不改代码、不改 domains.json、不立 change。
- 调研模式（new direction）：recon-web 三纪律 + 竞品/上游文档 + 场景推演；外部断言
  带可打开出处；单源不立项。
- 共用质量门（六判据固化进技能正文）。
- UX：openspec-explore 式——每轮一个决定、增量落草稿、末尾停等确认（确认方=b7）。
- 分发面三候选：①并进 tide-product-blueprint 第二模式节（b7 倾向，pack 零新增）；
  ②新独立技能+bump；③宿主技能。归提案岗定。
- 验收：securities-trading 或 investment-research 做第二试点（发现模式），过六判据
  后放量剩余 9 领域。

## 实测补记（b7 三轮对话，17:50）：标准回合结构 + 双向登记成本

serious-text 的质量对话跑出 3 轮：①自审（产方自报 10 条未取证断言 + story 实现判定
表；b7 抽验 3 条全属实；发现 r-ops 角色矛盾）；②修订（事实措辞修正、愿景 story 降
draft、角色收单、links.changes 实挂 4 个归档指针、version 2；**主动报告反向代价**
changes --strict 8 处 RELATION_ONE_SIDED）；③收口（授权补 4 个归档 proposal 的
stories: frontmatter）。

**技能正文必须固化的两条**：
1. **「出稿 → 自审一轮 → 修订 → 再机检」是标准回合结构**：产方自己找出的问题
   比外部审核多且深（10 条 vs 抽验 3 条即中 3 条）。
2. **links.changes 是跨文件双写**：蓝图侧挂指针后，change 侧 proposal 必须补
   stories: frontmatter，否则 changes --strict 报 RELATION_ONE_SIDED——这不是
   缺陷而是登记纪律的成本（tide.yaml「v1 暂不写 links.changes」注释即此成本
   记录）。白名单规划必须把对侧文件包含进来。
3. 质量判定由 b7 经 `tide review-state` 落 bl-tide-blueprint-change-impact--4.1/4.2，
   对话结论不活在消息里。
