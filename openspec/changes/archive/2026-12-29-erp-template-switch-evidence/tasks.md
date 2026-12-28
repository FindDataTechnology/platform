# Tasks: erp-template-switch-evidence

## 1. 故事证据载体

- [x] 1.1 [implement / tide-implementer] 新增 `lib/erp-template-switch.js`（`switchTenantTemplate` 把已按行业模板初始化的存量租户从旧模板一字成套切到新模板：科目表 `chartOfAccounts`、科目映射 `accountMapping`、过账规则 `postingRules` 一次性整体替换；旧模板专有科目按「保留余额」`retain_balances` 明确处置——科目与切换时余额快照随切换退役 `status=retired`，不迁移、不改写历史分录、不再新增过账；`postSwitchEntry` 按切换后模板过账并拒绝发生日早于切换日的事件 `EVENT_BEFORE_SWITCH` 与命中退役科目的过账；`queryTenantBalances` 按已入账分录确定性重算余额，失败全部 fail-closed 且 store 不变）、`test/fixtures/erp/template-switch.json`（演示租户 `acme` 跨境模板 3 笔历史分录 → 2026-12-28 切换餐饮模板 → 切换后 2 笔按餐饮模板过账的完整判据样本，如实标注为仓内口径器样本、非线上实测回执）与 `test/erp-template-switch.test.mjs`（16 条单测）；扩展 `scripts/test-erp-stories.mjs` 增加 `us-erp-template-switch.acc-erp-ts-1` / `.acc-erp-ts-2` 两条场景判据；`acceptance.yaml` 以 `command-succeeds` 声明 2 条场景；`product-blueprints/erp.yaml` 为 `us-erp-template-switch` 登记 `links.changes: [erp-template-switch-evidence]` 并追加 history（version 10→11，status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-1` 与 `node scripts/test-erp-stories.mjs --story us-erp-template-switch --scenario acc-erp-ts-2`，两条均 `pass`；`node --test test/erp-template-switch.test.mjs` 16/16 pass
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs erp-template-switch-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`（11 story(ies) / version 11，strict 通过）与 `openspec validate erp-template-switch-evidence --strict`（Change 'erp-template-switch-evidence' is valid）

## Workflow follow-up

- 已用 `openspec archive erp-template-switch-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-template-switch-evidence/`，并把 `specs/erp-template-switch-evidence/spec.md` 合并进 `openspec/specs/erp-template-switch-evidence/spec.md`；归档后两条场景判据、单测与 `check-product-blueprint.mjs --strict product-blueprints/erp.yaml` 复跑仍通过。故事 `status` 保持 draft，由 Tide gate/verdict 按场景证据判定是否 verified。