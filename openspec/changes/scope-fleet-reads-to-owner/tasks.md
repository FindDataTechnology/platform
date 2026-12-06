# Tasks

- [x] 1. 数据面已落 gitee/main：`fleets-db.js listFleetCredentials({ ownerEmail })` JOIN fleets 按 owner 收窄（大小写不敏感）
- [x] 2. 读面已落 gitee/main：routes/fleets.js 以 `owned.user.email` 收窄凭据列表
- [x] 3. 交叉单测/test/fleet-owner-scoped-reads.test.mjs（两 owner 各持一支舰队，A 看不到 B）——3/3 绿；去掉收窄即红（未收窄返回 2 条）
- [x] 4. 补 `fleet-owner-surface` delta：`specs/fleet-owner-surface/spec.md`（总览坞按 owner 收窄；此前只有 `fleet-scoped-credentials`）。
- [ ] 5. 上线 ego：两账号各建舰队，后者读自己凭据列表看不到前者（需集群，交主窗口）