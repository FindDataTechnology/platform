# Tasks: gov-politics-watermark-api-evidence

## 1. 实现与契约形状判据

- [x] 1.1 新增 `lib/gov-watermark-api.js`：`readSourceWatermark` 按来源读取 stream_health 水位值/条目 id/更新时间（机读 + 毫秒字段 + JSON 无损）；从未成功来源返回 `state="no_watermark"` / `watermark=null`（非 0/空对象）；残缺/来源不匹配/未知来源 fail-closed
- [x] 1.2 新增合成契约样例 `test/fixtures/gov/watermark-api.json`（显式 `_fixture.not_a_receipt=true`，非 fd-info 实时回执）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-watermark-api.acc-gov-wm-1` / `acc-gov-wm-2` 场景判据及 `GOV_STORIES_WATERMARK_FILE` 变异入口
- [x] 1.3 新增 `lib/gov-watermark-api.test.mjs`（10 条单测覆盖有水位/无水位/残缺/包装/时间解析边界）
- [x] 1.4 新增 change 级 `acceptance.yaml`、`proposal.md`、`specs/gov-politics-watermark-api-evidence/spec.md` 与双侧登记（`product-blueprints/gov-politics.yaml` 的 `us-gov-watermark-api.links.changes`，version 10→11，status 保持 draft）

## 2. 验证

- [x] 2.1 复跑 `node --test lib/gov-watermark-api.test.mjs`，10/10 通过
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-api --scenario acc-gov-wm-1` 与 `--scenario acc-gov-wm-2`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-watermark-api-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml` 验证声明与蓝图