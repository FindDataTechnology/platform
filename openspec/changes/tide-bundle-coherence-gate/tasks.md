# 任务：tide-bundle-coherence-gate

- [ ] 1.1 收编路径的 bundle-coherence 检测 + 自动 rebundle + 双端对拍 gate — **verify**: 触碰 bundle 模块的 change → 自动对拍；不一致 → gate block 带 diff；TIDE_BUNDLE_GATE=off 可关。**对拍判据=verified 计数逐值比较（今天 facet tide 0 vs 源码树 1 的活教材），不是只比退出码**
