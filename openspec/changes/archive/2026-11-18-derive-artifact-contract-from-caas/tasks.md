## 1. 派生实现

- [x] 1.1 新增 `lib/artifact-contract.js`：`composeArtifactContract()` 读 `caas-forms.json`，形态名/标签来自表，平台规则留在代码。验证：`node --test lib/artifact-contract.test.js` 6 项全绿
- [x] 1.2 `server/agent-session.js` 的 remote-fork system message 改为调用它，源码里不再含形态字面量。验证：`grep -c "echarts 围栏" server/agent-session.js` 为 0

## 2. 判据升级

- [x] 2.1 `scripts/test-artifact-contract-guard.mjs` 改为「调用点真调用 + 函数真产出带硬规则的契约」。验证：5 项全绿
- [x] 2.2 红证：摘掉 `agent-session.js` 的调用点，守卫当场变红（已实测）

## 3. 验收

- [x] 3.1 文案逐句与原版一致，仅尾部多形态清单；长度 241 字符
- [x] 3.2 相关测试全绿：23 passed（契约 6 + 信封 12 + 守卫 5）
- [ ] 3.3 上产验证（等下一次 paas 出片窗口；本 change 不改运行时行为，只改文本来源）

归档豁免：2026-11-19 3.3 是上产验证，要等下一次 paas 出片窗口；本 change 只改文本来源、不改运行时行为。
