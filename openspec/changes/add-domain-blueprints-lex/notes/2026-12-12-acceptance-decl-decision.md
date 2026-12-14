# acceptance.yaml 决策：不建（负向对照在案）

日期：2026-12-12（提案岗，`bl-tide-blueprint-change-impact--1.2` 回合）
对象：`openspec/changes/add-domain-blueprints-lex/`

## 结论

本 change **不建 `acceptance.yaml`**。六判据改由 proposal 的「六判据映射」表 + tasks.yaml 的卡级
acceptance 承接（1.1-1.4 strict / changes-strict；2.1 审核 note；3.1 全量复跑）。

## 依据（负向对照，真跑）

本仓 `acceptance.yaml` 的机读契约是**故事证据声明**（`lib/story-evidence-decl.js`）：
`story`/`scenario` 必须真实存在于产品蓝图，且该故事 `links.changes` 必须含本 change
（`validateAcceptanceDecl` 三条硬校验）。本 change `story: none`（产线载体，不交付故事）。

按「六判据直接写成 scenarios」的字面做法落一份样本，跑真校验：

```
ERROR openspec/changes/add-domain-blueprints-lex/acceptance.yaml
  add-domain-blueprints-lex.strict-green: 故事「add-domain-blueprints-lex」不在任何产品蓝图里
  [ACCEPTANCE_STORY_UNKNOWN]
rc=1
```

删除样本后：

```
$ node scripts/check-product-blueprint.mjs changes --strict
✔ strict 通过        rc=0
```

结论：硬写会同时踩「伪造故事证据」与「changes --strict 判红」两条线；不建是诚实且可过闸的选择。
若未来载体类 change 也需要 acceptance.yaml，需要先给 `story-evidence-decl.js` 增加非故事模式
（本轮不在文件白名单内，未改机制）。
