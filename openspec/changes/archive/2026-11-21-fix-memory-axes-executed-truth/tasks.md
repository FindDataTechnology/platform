## 1. 让 `executed` 说真话

- [x] 1.1 `lib/pack-memory.js`：`EXECUTED_MEMORY_SUBKEYS` 收敛为 `["process.distill"]`，注释写明判据
      （必须能指出消费方）与三条实测证据（`memoryNamespaceFor` 常量、注入梯子读 fleet 画像、
      采集路径无授权闸）；`write.authority` 注明其"执行"形态是正文纪律 + 清单校验。
- [x] 1.2 `fd-agent-graph/fd_agent_graph/memory_decl.py`：`EXECUTED_SUBKEYS` 同口径收敛，docstring
      同步（该仓是 roster 离线校验方，两份实现必须一致）。
- [x] 1.3 判据：对 `{store:{home:"fleet"}, read:{scope:"off"}, write:{authority:"shared"}}` 调
      `memoryRows()`，三轴的 `executed` 必须是 `false` 且都进 `unexecutedMemory()` 清单；
      `process.distill` 仍为 `true`。先证明这条断言在改前是红的。

## 2. 挂上 pack 预览的四轴四列

- [x] 2.1 `server/routes/memory.js` 新增 `GET /api/memory/declaration?packId=<id>`：
      - 只收 `packId`（形状非法 → `pack_id_invalid`），根键由 `packMemoryRootKey()` 推出，
        不接受调用方给 `rootKey`（与 `/api/memory/policy` 同一条边界）；
      - 未登录 → 401 `unauthenticated`；记忆服务未配置不是这条的失败条件（它读的是本地概率清单）；
      - `knowledge.memory` 作为 `read` 轴等价写法并入（`normalizeKnowledgeProfile`，`enabled:false`
        等价 `scope: "off"`）；
      - 响应：`{ packId, policy_root, scope: "pack", rows, not_executed, source: "declaration" }`；
      - 装不到 manifest → 404 `pack_not_installed`（不要静默返回一张全默认的表，那是"看起来正常"）。
- [x] 2.2 `web/src/api/memory.ts` 增 `getPackDeclaration(packId)`；`MemoryDrawer.tsx` 在既有的
      policy 表上方加「声明（pack 要求什么）」与「生效（记忆服务里存什么）」两个分区标题，
      未执行行沿用既有琥珀徽章。不动那 27 个脏的 web 文件。
- [x] 2.3 新增 `scripts/test-pack-memory-declaration-read-face.mjs`：
      - 七行齐全且顺序稳定（`store.home, read.scope, read.budget, write.authority,
        process.distill, process.promote_after, cold_after_days`）；
      - 未声明的行 `declared: null` + `inherited_from: "platform"`；
      - `store.home: "fleet"` → `declared:"fleet"`, `executed:false`, 在 `not_executed` 里；
      - `knowledge.memory: {enabled:false}` → `read.scope.declared === "off"`；
      - 只收 `packId`：带 `rootKey` 查询参数时**忽略**它（不得把它当作用域）。

## 3. 文档

- [x] 3.1 `docs/creating-packs.md` §3.2：「`process` 里有两个键当前不会执行」改成实测表
      （四轴逐条列出有没有消费方 + 证据），并指向新端点「去哪儿看生效值」加一行。
- [x] 3.2 说明 `write.authority` 的执行形态：它进的是正文纪律与清单校验，不是运行期闸——不要读成
      「写了就会拦住」。

## 4. 验证与归档

- [x] 4.1 `node scripts/check-memory-vocabulary-parity.mjs` 全绿（两仓同口径后仍绿；process 轴对拍不受影响）。
- [x] 4.2 `node --test scripts/test-pack-memory-declaration.mjs scripts/test-pack-memory-policy.mjs
      scripts/test-pack-memory-landing.mjs scripts/test-pack-memory-declaration-read-face.mjs` 全绿。
- [x] 4.3 `fd-agent-graph`：`python3 -m pytest tests/test_memory_decl.py`（或该仓既有跑法）全绿。
- [x] 4.4 `node scripts/design-lint.mjs` 无新增违规。
- [ ] 4.5 `openspec validate fix-memory-axes-executed-truth --strict`，再 `openspec archive`；
      归档后 `openspec validate pack-memory-declaration --type spec --strict`。
- [ ] 4.6 出片上产（公开快照线）+ 线上实测：`GET /api/memory/declaration?packId=…` 返回七行四列，
      未登录 401、非法 packId 400。
  - **2026-11-17 线上实测（部分成立，不勾）**：
    ① **端点已在役**：`fd-prod/platform-…` 的 `/app/server/routes/memory.js` 含该路由
    （`app.get("/api/memory/declaration", …)`）⇒ 4.6 的「出片上产」这半已由别处完成，不必再出片。
    ② **「未登录 401」已实测通过**：pod 内 `GET http://127.0.0.1:3100/api/memory/declaration?packId=bad`
    与 `?packId=000000000000000000000000` → 两条都 **401** `{"error":"Authentication required"}`。
    ③ **「七行四列」与「非法 packId 400」判不了**：路由第一句是
    `if (!req.user?.email) return 401`（`server/routes/memory.js:251`），**只认用户会话、没有内部令牌旁路**
    ⇒ 没登录态时 packId 校验分支根本走不到（`?packId=000000000000000000000000` 也是 401 而不是 400）。
    ⇒ 本项按「缺登录凭据」判不出，不勾；解开只需用测试账号登录后跑两条（真 packId 看七行四列、
    非法 packId 看 400），无需任何代码改动。

## 后续（不属本条，另开 change）

- [ ] 5.1 `store.home` 真正生效：成员物化时按 `home` 选命名空间——落点
      `@finddatatechnology/yongyi-client` 的 `memoryNamespaceFor` + fd-memory 的令牌铸法（`fleet` 需
      `d/<pack>` 的 pod 令牌，`person` 需 `u/<person>`）。这是外部包变更，需单独出版本。
- [ ] 5.2 `read` 轴真正生效：把 pack 声明接进 `server/fleet-context.js` 的注入梯子。先要裁决继承顺序
      （pack 声明 vs `fleets.knowledge_profile`），否则就是第二个来源。

## 归档豁免

归档豁免：2026-11-21 4.6 未做——端点与 401 已线上实测（0271180d0），七行四列 / 非法 packId 400 分支需用户登录态，无常驻测试账号
归档豁免：2026-11-21 5.1/5.2 明属另开 change（store.home 需外部包发版、read 轴需继承顺序裁决）
