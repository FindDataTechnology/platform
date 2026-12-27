# Delta for tide-verify-evidence-bundle-evidence

## Purpose

锁定 `us-tide-verify-evidence-bundle` 故事的三条可执行证据判据与双侧登记：verify 卡 gate 追加 `verify-evidence-bundle` 且缺包/篡改/失配即 block（A1）；看板客户证据面只暴露客户安全投影与 4 张 390×844 截图（A2）；首份样板包 integrity 通过且单元/路由测试全绿（A3）。

## ADDED Requirements

### Requirement: verify / combined 卡的 gate 必须追加 verify-evidence-bundle 检查
`scripts/tide-regate.mjs` 对任意 verify 卡（`kind=verify` 或 taskId 以 `--review-verify` 结尾）SHALL 在 `gate.checks` 追加 `verify-evidence-bundle` 项；缺少/结构非法/篡改/changeId 不符/commit 不在候选链/customerView 不安全/UI 改动未带客户可见截图或视频时 MUST 判 `verdict=block` 且 `missing` 含 `verify-evidence-bundle`；其余四个必选检查 id（`file-whitelist`、`ci`、`acceptance`、`openspec`）MUST 保持不变，implement 卡 MUST NOT 追加该项。

#### Scenario: 缺包 verify 卡被 block 且必选检查 id 不变
- **WHEN** 运行 `node scripts/test-tide-stories.mjs --story us-tide-verify-evidence-bundle --scenario A1`
- **THEN** 退出 0；真跑 `tide-regate.mjs --dry-run --json` 对 verify 与 `--review-verify` 卡均恰好追加 1 项 `verify-evidence-bundle`（缺包 fail）、verdict=block 且 missing 含该项，四个必选检查 id 仍在；implement 卡不追加

### Requirement: 看板客户证据面只暴露客户安全投影且计数只算客户可见 artifact
`GET /api/tide/evidence-bundles` SHALL 只返回 `customerView.visible=true` 且通过脱敏校验的 bundle，其余计入 `skipped` 且不泄露路径/原因；`GET /api/tide/evidence-bundle` 与 `#/tide?view=evidence` 客户视图 MUST 展示客户标题/结论、场景预期与实测、客户可见截图或视频（经 `/api/tide/evidence` 200 且图片可加载）；计数 MUST 只统计客户可见 artifact；刷新与深链 MUST 能重现。

#### Scenario: 列表过滤、客户视图与深链锚可复跑
- **WHEN** 运行 `node scripts/test-tide-stories.mjs --story us-tide-verify-evidence-bundle --scenario A2`
- **THEN** 退出 0；真实 HTTP 面列表只含客户可见包（hidden 计入 skipped 不泄露），卡片客户计数 1 场景/4 artifact；客户视图仅 `ui-flow` 场景与 4 张经 `/api/tide/evidence` 的 200 image/png 390×844 截图；`App.tsx`/`HumanBoardView.tsx` 深链与客户视图锚在

### Requirement: 首份样板包 integrity 通过且单元与路由测试全绿
`docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/bundle.json` SHALL 通过 `verify-evidence-bundle.mjs validate`（verdict=pass），其 `customerView` MUST 仅含 `ui-flow` 场景与 4 张 390×844 customer 截图；`lib/verify-evidence-bundle.test.mjs` 与 `facet/verify-evidence-bundle-route.test.mjs` MUST 全绿。

#### Scenario: 样板包与测试判据可复跑
- **WHEN** 运行 `node scripts/test-tide-stories.mjs --story us-tide-verify-evidence-bundle --scenario A3`
- **THEN** 退出 0；validate 输出 `OK verify-evidence-bundle/1 … verdict=pass`，customerView 仅 `ui-flow` + 4 张真实 PNG 头 390×844 截图，`node --test` 24 tests 全绿（`# fail 0`）

### Requirement: 声明与蓝图双侧登记
`acceptance.yaml` SHALL 以 dotted 场景声明覆盖 `us-tide-verify-evidence-bundle` 的 A1/A2/A3 三条场景，且 `product-blueprints/tide.yaml` 的 `us-tide-verify-evidence-bundle.links.changes` MUST 含 `tide-verify-evidence-bundle-evidence`，故事 `status` MUST 保持 `ready`（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记可核
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs tide-verify-evidence-bundle-evidence` 与 `node scripts/check-product-blueprint.mjs --strict`
- **THEN** 两条命令均退出 0；声明 3 条 scenario valid，蓝图通过且 `us-tide-verify-evidence-bundle` 仍为 ready 并挂载该 change