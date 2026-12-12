# Design: add-domain-blueprints-lex（识律线领域蓝图产线）

## Context

- `web/public/domains.json` 共 16 个领域，识律线 4 个：`serious-text`（:50）、`data-ontology`（:374）、
  `serious-social`（:623）、`bench`（:895）。
- `product-blueprints/` 现有 6 份蓝图，覆盖 3/16 领域；识律线试点产物 `serious-text.yaml` v2
  （commit `0eee5de40`，6 story / 12 场景，strict rc=0）。
- 载体决策（`tide-blueprint-change-impact/notes/2026-12-12-blueprint-authoring-via-proposer.md`）：
  蓝图工作走 `add-domain-blueprints-<line>`，每领域一卡；首批试点 2 份，b7 审过后放量。
- 质量判据六条与「先审计后新增」纪律：`tide-blueprint-change-impact/design.md` D8。

## Goals

- 识律线 4 个领域各有一份可过 `check-product-blueprint --strict` 的产品蓝图，且 `changes --strict`
  不因新蓝图回归。
- 每张领域卡可独立派发、独立判红；review/verify 两卡只判质量与复跑，不新写蓝图正文。

## Decisions

### D1 产线 = change，领域 = 卡（不新开编制、不新建目录约定）

沿用载体决策：一个线一个载体 change，每领域一张 `kind: implement` 卡（1.1-1.4），卡的
`files[]` 就是该领域唯一蓝图文件。`role: tide-proposer`——蓝图起草是提案岗职责（用户 12-12
「提案岗本来就该有做蓝图的功能」）。不新建「蓝图岗」，也不把蓝图塞进既有 change。

### D2 载体 change 声明 `story: none`

载体 change 不交付任何产品故事：蓝图是产品意图文本，serious-text 的 6 条故事已由试点蓝图
挂到真实交付单（`add-vertical-sample-packs` 等）。若把本 change 挂上那些故事，会把「产线通过」
伪装成「故事被交付」——`story: none` + `story_exempt_reason` 是既有 relation 规格的合法通道
（`tide-blueprint-change-impact/design.md` D4 的 waive 同款理由格式）。

### D3 不建 `acceptance.yaml`：六判据落卡级 acceptance

本仓 `acceptance.yaml` 的机读契约是故事证据声明（`lib/story-evidence-decl.js`）：
`story`/`scenario` 必须真实存在，且蓝图侧 `links.changes` 必须含本 change。本 change
`story: none`，没有可诚实声明的故事场景；硬写会伪造证据且 `changes --strict` 判红。
六判据改为：1/3 由 strict 机检承接（`BLUEPRINT_OUT_OF_SCOPE_EMPTY`、`USES_DOMAIN_UNKNOWN` 等），
2 由 strict 的三元组/场景判据承接，4/5/6 由 review 卡 2.1 产出的
`notes/2026-12-12-six-criteria-review.md` 承接（`path:line` 抽查记录）。映射表在 proposal
`## 六判据映射` 一节，随 change 一起审。

### D4 无规格 delta（`skip_specs: true`）

蓝图不是平台行为，其机检是 `check-product-blueprint --strict`，不是 openspec 的
Requirement/Scenario（`tide-blueprint-change-impact/design.md` D8-3）。给本 change 写 spec delta
会把产品意图复制成第二份规格、制造双源。

### D5 review / verify 两卡只判不写

- 2.1 review（`tide-reviewer`）：六判据逐条对拍；验收 = 审核 note 存在且含「六判据」结论。
- 3.1 verify（`tide-verifier`）：最终树复跑全量 `--strict` + `changes --strict` 两条命令。
- 两卡 `files: []`，不新写蓝图正文——避免「审核顺手改稿」把判据对象改掉。

## Risks

| 风险 | 处置 |
|---|---|
| 领域卡把未实现能力写成 ready | review 卡 2.1 按六判据 4/5 抽查；试点 v2 已示范「目标行为 vs 今天不可判过」写法 |
| `data-ontology` / `serious-social` / `bench` 的 domains.json 条目信息不足 | 卡内允许先审计后起草；证据不足的断言标「未取证」，不写结论（recon 纪律） |
| 新蓝图把 `changes --strict` 打红（story 双侧登记） | 每卡验收自带 `changes --strict`；蓝图内 story 的 `links.changes` 只写真实存在的 change id |
| 后续线复制本骨架时漏 `skip_specs`/`story: none` | 本目录作为模板；迁移节写明三条必带字段 |

## Migration

1. 卡 1.1 准入 serious-text v2（已在树，不改内容），把「首产物」纳入产线记录。
2. 卡 1.2-1.4 各自独立起草（互不依赖），每卡提交自己的蓝图文件。
3. 2.1 review 收口六判据；3.1 verify 全量复跑。
4. 其他线（wire / constellation / erp）复制本骨架，替换 `<line>` 与领域清单。
