---
story: none
story_exempt_reason: "bundle 陈旧从人记纪律变 gate 判（G12 四次实证）——机制面"
---
# Proposal: tide-bundle-coherence-gate

## Why（2026-12-12，G12 一晚四咬）

`facet tide`（全局 shim）跑的是 `facet/cli/dist/facet.js` bundle；源码树的修复不重建 bundle
就不生效。今晚四次实证：F23（board 源）、跨波+F25、F28（merge 卡证据）各咬一次，每次都是
「main 已修、用户面还是旧世界」——`facet tide blueprint list` 显示 verified 0/23 而源码树 1/23。

现行防线是 checklist 里的人类自觉（「改读面必 build-facet-cli + 双端对拍」）。G12 的频率
（一夜四次）说明自觉不可靠。

## What Changes

1. runner 收编路径末尾：检测本批 change 的交付文件是否触碰进 bundle 的模块
   （`scripts/tide-*.mjs`、`lib/story-verdict.js`、`lib/blueprint-rules.js`、`server/tide-*.js` 等），
   命中则自动 `build-facet-cli` + 双端对拍（同一命令走 `facet tide` 与源码树，逐字段比对输出）。
2. 双端对拍不一致 → 本批 gate 结论降为 block（附 diff），不得静默收编。
3. 开关 `TIDE_BUNDLE_GATE=off`（缺省开）。

## 判据

- 改 `scripts/tide-blueprint.mjs` 的 change 收编时自动触发 rebundle + 对拍（模拟删 bundle 新符号 → gate block）。
- 不改 bundle 模块的 change（如 python 仓）零额外开销（不触发构建）。
- 双端对拍字段级相等才算过（human 输出与 --json 均比对关键字段）。
