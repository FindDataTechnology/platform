# Tasks — fleet-scoped-bench-credentials

## 1. 存储面

- [ ] 1.1 `server/routes/fleets-db.js` 建表 `fleet_credentials(id, fleet_id, kind, token,
      updated_at)`，`(fleet_id, kind)` 唯一；upsert/读/删三个函数；伴随既有 fleets 表的
      建库迁移路径（老库打开时补建表）。
- [ ] 1.2 管理 API：`PUT /api/fleets/:fleetId/credentials/:kind`（写入/轮换）与
      `GET /api/fleets/:fleetId/credentials`（列表，只回指纹不回明文）；校验 fleet 存在
      （幽灵 fleet_id 拒绝入库，这是把幽灵教训前移到写路径）、token 非空。

## 2. 解析与投递

- [ ] 2.1 `server/fleet-credentials.js`（新）：`resolveForFleet(db, fleetId, kind)`、
      `listKinds(db)`、`soleHolder(db, kind)`（恰一支判定）；读不到库抛配置类错误（不静默）。
- [ ] 2.2 `dsh-profile.js applyMemberOverrides` 加 bench 分支：凭据行存在 ⇒ 覆盖
      `BENCH_FLEET_TOKEN`/`BENCH_FLEET_REF`；行缺席/幽灵 ⇒ 删 bench 两行 + 一次性 warn
      点名原因。**MUST NOT 回落 process.env。**
- [ ] 2.3 成员补丁缓存键从 `member-<persona>` 扩成 `member-<persona>@<fleetId>`（同 persona
      跨舰队不串号）；旧键只在该成员无舰队归属时使用。
- [ ] 2.4 共享补丁组装处加「恰一支」判定：0 支 ⇒ bench 行缺席；1 支 ⇒ 带那一枚；≥2 支 ⇒
      bench 行缺席且 warn 点名「按成员授予」。判定读表不缓存。
- [ ] 2.5 轮换投递：写 API 触发 `ctx.dshUpdateMcp` 重写；header 值变化走
      `authorizationHeadersChanged` → 忙时轮界投递（不新造机制，只验证这条链对新行生效）。

## 3. 判据与测试

- [ ] 3.1 `scripts/test-fleet-credential-store.mjs`（node --test）：upsert/读/删、唯一约束、
      幽灵拒绝；`resolveForFleet` 三态（有行/无行/幽灵）；`soleHolder` 三档（0/1/≥2）。
- [ ] 3.2 组装层测试：成员补丁覆盖两值、幽灵删行、歧义删行；共享补丁 0/1/≥2 三档；
      缓存键含 fleetId（同 persona 两舰队 → 两个补丁文件、各自值）。
- [ ] 3.3 `scripts/check-fleet-credential-store.mjs` 只读判据（行↔名册对上、判不出 exit 2），
      `--self-test` 三档红证 + 一条绿路。
- [ ] 3.4 既有测试不红：`test-bench-ops-client.mjs`（envRefs 清单断言）与
      `test-library-mount-chain.mjs` 仍绿；mcp.example.json 不改（引导语义在文档，不在清单）。

## 4. 验收

- [ ] 4.1 `openspec validate fleet-scoped-bench-credentials --strict` 绿。
- [ ] 4.2 本机全量相关套件跑一遍并记录基线对比口径（沿用「相对基线无差异」判零回归）。
- [ ] 4.3 生产侧只读核对一次：`fleet_1793422472811_i28xac` 的引导种子行建立后，
      `check-fleet-credential-store` 绿、`check-bench-fleet-binding` 仍绿。
- [ ] 4.4 出片与滚动单独走窗口（dsh-profile 在镜像里）；遵守「镜像/GitOps 同一时刻只允许
      一个会话在动」；滚动后 pod 内核 `writeMemberMcpPatch` 新分支生效（worker 车道一份
      成员补丁里 bench 行带该舰队 ref）。
- [ ] 4.5 add-bench-ops-tools 3.2 的解除条件达成后，回那条 change 勾 3.2 并注明本 change。

## 5. 挂账

- [ ] 5.1 引导种子的建立是生产写操作（一条凭据行），需要与在役令牌属主确认时机；
      未建立前共享补丁 0 支 ⇒ bench 行缺席 ⇒ 提案员工具消失——**种子必须与出片同批**。
- [ ] 5.2 轮换的运维手册（谁在知验台重签、谁调管理 API）留给运行册，不在本 change。
