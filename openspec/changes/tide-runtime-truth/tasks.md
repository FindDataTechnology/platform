# 任务：tide-runtime-truth

- [ ] 1.1 `server/tide-gate-probes.js`：ci probe 三条件（无 remote ∧ 无 TIDE_CI_VERDICT_FILE ∧ 无 ci-snapshot）→ `{status:"not_applicable", reason:"no CI predicate source for a remote-less repo"}`；`server/tide-gate.js` 把 not_applicable 与 pass 同视为满意（verdict 计算处），读面写真名 — **verify**: 单测三例（无 remote→not_applicable 且整体可 pass；有 remote 但无 run→unknown 不变；有 verdict file→原路径）+ 旧测试全绿
- [ ] 1.2 `scripts/tide-run-backlog.mjs`：gate 事件 detail 增 `codeOrigin`（source|bundle，判据同模块 URL） — **verify**: 单测断言事件 detail 含 codeOrigin 且值正确；真跑一次看台账事件
- [ ] 1.3 `openspec validate tide-runtime-truth --strict` + 归档 — **verify**: 退出码 0

## 注意

- not_applicable **不得**静默升格 unknown 或 pass——读面三个词各自可辨（这是本 change 的判据核心）。
- 真 bundle 场景的 codeOrigin 判定在本机无法真跑（需重装全局包）——单测覆盖判定函数即可，真 bundle 记在 tide-runs-installed-bundle 卡。
