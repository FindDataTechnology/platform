# 任务：tide-bundle-coherence-gate

- [x] 1.1 收编路径的 bundle-coherence 检测 + 自动 rebundle + 双端对拍 gate — **verify**: 触碰 bundle 模块的 change → 自动对拍；不一致 → gate block 带 diff；TIDE_BUNDLE_GATE=off 可关。**对拍判据=verified 计数逐值比较（今天 facet tide 0 vs 源码树 1 的活教材），不是只比退出码**
  - 验证（2026-12-12）：`node --test scripts/test-tide-regate.mjs` → 4/4 pass（含 runner 装配断言）；受影响单文件 `test-auto-regate` 8/8、`test-tide-whitelist-derive` 3/3、`test-role-binding-gate` 3/3、`test-steward-probe` 16/16、`tide.test` 32/32 全绿。
  - 绿/红对照（真进程、真 JSON）：`runBundleCoherence({repo: 本仓, files:["scripts/tide-run-backlog.mjs"]})` → `pass`，verified 逐板相等（career 1/1 … yizuo 3/3），rebuild 如实报 `build_failed`（本机无 esbuild）。红测同一路径把 bundle 端 career.verified 减一（G12 形态）→ `block`，diff=`boards[career].kpis.verified 0≠1`，run 记 exit 1。
  - 零开销：纯文档/python 改面 → `no_bundle_modules`；无 bundle 入口的仓 → `no_bundle_entry`；`TIDE_BUNDLE_GATE=off` → `disabled`——三者起进程数均为 0。
