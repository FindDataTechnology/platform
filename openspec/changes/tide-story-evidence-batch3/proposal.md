# tide 故事证据 · 第三批（18 场景）

## Why
tide 域 24 条 ready 故事已实现但无证据链。第三批挑 18 条可在 CLI/台账/代码锚上客观判定的场景，全部实跑绿。

## What Changes
- `scripts/test-tide-stories.mjs` 增 18 条断言（CLI 结构/退出码/事件口径/代码锚）。
- `product-blueprints/tide.yaml` 给 17 条故事补挂本 change。
- `acceptance.yaml` 声明 18 场景。

## Capabilities
- **tide-evidence**：第三批 18 场景的可执行判据与双侧登记。

## Impact
只加证据链；不改产品行为。需真机/浏览器/跨仓真派的场景（另 ~41 条）如实不在本批。
