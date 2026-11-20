## 1. 闸与基线（先落，先红后绿）

- [x] 1.1 写 `scripts/test-route-assembly.mjs`：从 `server.js` / `gateway/index.js` / `facet/index.js`
      出发递归跟随相对 import 求可达集，收集 `server/` `gateway/` `facet/` `lib/` 下所有
      `export function (register|create)*Routes`，任一符号在可达集内无调用点即失败。
      实测：修复前在 HEAD 上红，点名 5 条（`createKfRoutes`、`registerCredentialDegradationRoutes`、
      `registerFleetCredentialPackRoutes`、`registerInputRequestRoutes`、`registerTeamCardRoutes`）。
      注意：任务书写的是 7 条，实际 5 条 —— `mountInputRequestMcp` / `startInputRequestExpiryJob`
      与 `registerInputRequestRoutes` 同属一条 lane，闸按符号判，不按 lane 判。
- [x] 1.2 写 `scripts/route-assembly-baseline.json`：最终只留下 2 条例外
      （`server/blueprint-author.js::registerBlueprintAuthorRoutes` 随 blueprint-studio 拆除退役、
      `server/routes/bot-events.js::registerBotEventRoutes` 当时未跟踪在途），每条带
      `path` / `symbol` / `reason` / `date`。验证：删掉任一条目的 `reason` → 闸红。
- [x] 1.3 闸被单元套件文件表收编。验证：`node scripts/unit-shard.mjs --list | grep test-route-assembly` 命中。

## 2. 恢复路由装配

- [x] 2.1 `registerInputRequestRoutes(ctx)` + `startInputRequestExpiryJob(ctx)` 已挂。
      验证：`server.js` 各 1 处；`node scripts/test-input-request-host.mjs` 11/11 绿。
      真机（`AUTH_MODE=none`，临时数据根）：`/api/input-requests` 返回 `403 {"error":"forbidden"}`
      —— 路由存在，403 来自鉴权闸；对照组 `/api/definitely-not-a-route-xyz` 返回 SPA 的 HTML 404。
- [x] 2.2 `mountInputRequestMcp(ctx.app)` 已挂（`INPUT_REQUEST_MCP_TOKEN` 未设时惰性）。
      验证：`node scripts/test-input-request-http-mount.mjs` 5/5 绿。
- [x] 2.3 `registerTeamCardRoutes(ctx)` 已挂。
      验证：真机 `/api/teams/cards` → `200 {"v":1,"sampledAt":…,"cards":[]}`；
      `node scripts/test-team-directory-cards-route.mjs` 13/13 绿。
- [x] 2.4 `registerCredentialDegradationRoutes(ctx)` 与 `registerFleetCredentialPackRoutes(ctx)` 已挂。
      验证：真机 `/api/credentials/degraded` → `200 {"degraded":[],"asOf":…}`；
      `/api/fleets/credential-plan` → `404 {"error":"Fleet not found"}`（路由在，缺 fleet id）。
      两个既有 route 测试 4/4 与 10/10 绿。
- [x] 2.5 `createKfRoutes(app, ctx)` + `maybeStartKfSyncJob({ getDb: getKfDatabase })` +
      `ctx.kfSyncStatus` 已挂。验证：真机 `/api/archive/kf/sync-status` →
      `200 {"ok":true,"scheduler":{"running":false,"disabledReason":"未启动"}}`；
      `node scripts/test-kf-routes.mjs` 12/12 绿。
- [x] 2.6 runner 双挂载已恢复（`/api/runner-fleet/architect` 只读 + `/api/runner-fleet/fleets`
      经 `runnerFleetVerbs` 白名单），`FLEET_BRIDGE_PATHS` import 与 `runnerFleetVerbs` 定义已回。
      验证：真机 `/api/runner-fleet/architect/fleets` → `503 {"error":"runner fleet bridge not
      configured"}`（路由在，token 未配）；`node scripts/test-runner-fleet-door.mjs` 12/12 绿。
- [x] 2.7 `createLocalAgentFeed({ ..., ownerEmail: ctx.cellUserEmail })` 已回。
      验证：`server.js:1` 处命中 `ownerEmail: ctx.cellUserEmail`。
      **未做**：没有在真机上读回 feed 条目确认 `owner` 非 null —— 需要一台已配对机器的 roster 请求。

## 3. 启动自愈

- [x] 3.1 核过约定在 HEAD 仍成立：`ctx.ready.dsh`、`ctx.dshBootRetry`（`server/context.js:304`）、
      `ctx.onDshReady`（`server/ws.js:1380`）、`DSH_BOOT_RETRY_MAX=0` 回滚开关（`server/runtime-boot.js`）。
- [x] 3.2 `scheduleDshRuntimeRetry` + `ctx.dshBootRetry = scheduleRuntimeBootRetries({...})` 已回
      （`server.js:1371`），只对瞬态失败排梯子。
      **未做**：没有制造一次真实的瞬态启动失败去观察自愈；`DSH_BOOT_RETRY_MAX=0` 的回滚路径
      只有静态核对。这是本 change 唯一一处只有静态证据的恢复。

## 5. 闸判被推的字节（同一根因的第二个实例）

- [x] 5.1 `scripts/lint-changed.mjs` 的 range 模式改为判该范围的 blob（临时目录 + 真实相对路径 +
      显式 `--config-path`）。验证：`--range 6fe58dc5f~1..6fe58dc5f` 在工作树是修好版本时仍
      非零退出，输出 9 处 `noUndeclaredVariables`。
- [x] 5.2 逃生口 `LINT_CHANGED_SOURCE=worktree` 已加，未识别取值走严格路径。
- [x] 5.3 `scripts/test-lint-changed-source.mjs`：4 条全绿（红证 / 判据源对照 / 干净范围负对照 /
      `--files` 路径）。
- [x] 5.4 被单元套件文件表收编。验证：`unit-shard.mjs --list` 命中。

## 6. 收口

- [x] 6.1 **红证**：在推送后的 `ca2fed1c9` 干净 worktree 里注释掉 `registerTeamCardRoutes(ctx)`
      → 装配闸红，`actual: [ 'server/routes/team-cards.js -> registerTeamCardRoutes' ]`；还原后绿。
      输出原文记在 `reports/red-proof-route-assembly.txt`。
- [x] 6.2 静态校验全绿：`node scripts/check-import-integrity.mjs`（415 个模块全部可解析）、
      `biome check` 对我的 4 个文件 0 问题。
      **未做**：`npm run typecheck` / `npm run web:build` / `npm run check:locales` 没有在本机跑
      （本机不跑全量构建的纪律；本 change 未改 web 侧，发布线 CI 覆盖）。
      `server.js` 上有 1 条 warning（`fingerprintOf: async (deployment)` 参数未用），
      已核实是 gitee/main 上的既有债，不是本 change 引入。
- [x] 6.3 相关既有用例全绿：7 个文件合计 **67 个测试全过**（input-request host 11 / http-mount 5 /
      team-cards 13 / credential-degradation 4 / fleet-credential-pack 10 / kf 12 /
      runner-fleet-door 12），加两条新闸 7 条。
- [x] 6.4 `unify-workbench-ui` 7.1 的根因已由另一并行会话写回该 change 的 tasks.md（记的是
      「本次出片用的源 `3235f2720` 里 server.js 就缺 9 个 import」，与实测一致）。

## Workflow follow-up

- runner 车道真机验收（runner 回合能打到自己的舰队工具）仍未做。
- 出片后 pod 内按字面量核 `/api/input-requests` 与 `/api/teams/cards` 不再是 404 —— 未做。
- `openspec archive` 本 change（sync `server-route-assembly` / `release-gate-integrity` 到主 specs）。
