# Tasks

- [x] 1. `runDueDigests` 可写探针 + 失败不推进（server/fleet-digest.js）
- [x] 2. `out` 补 `failed: 0` 初值（NaN bug）
- [x] 3. 负例测试×2 + 归档不变例（scripts/test-fleet-owner-iteration.mjs，红→绿实证）
- [x] 4. `DigestSub.lastSentAt` 类型 + `OwnerBoardStrip` 渲染 + 5 语言 i18n
- [ ] 5. 上线 ego（真身份aloadtree 订阅→隔轮确认digest会话+坞面状态）——需集群，交主窗口
- [ ] 6. 失败路径手工验（app.db 指不可写路径）——需集群，交主窗口
