# 领域 Ability 组装补齐：securities-trading

- [x] 阅读 `domains/securities-trading/pattern-modules/transaction-fulfillment/ability-kits/README.md` 与 `domains/securities-trading/pattern-modules/transaction-fulfillment/ability-kits/implementation.json`，确认本领域尚缺的交付面或 pack 语义引用
- [x] 落地本领域 Ability 交付面（contract/toolkit/components/dashboards，含宿主注入边界与测试）或为该领域 pack 增加 `abilityRefs`（禁止复制实现）
- [x] 在 `domains/securities-trading/pattern-modules/transaction-fulfillment/ability-kits/implementation.json` 登记真实证据路径（交付面入口/契约测试/pack manifest），不得只指向平台 `lib/ability-composition.js`
- [x] 更新 `domains/securities-trading/pattern-modules/transaction-fulfillment/ability-kits/README.md` 勾选交付面/引用/测试清单并说明消费方式
- [x] 运行 `node scripts/domain-docs-patrol.mjs --json` 确认该领域 abilityKitGaps 为 0，并运行 `node scripts/check-domain-patterns.mjs --strict`

> 完成记录：`abilities/paper-trading-conversation@1.0.0`（contract）由 `packs/wire-securities-trading` 通过 `abilityRefs` 语义引用；契约测试见 `abilities/domain-ability-kits.test.mjs`。
