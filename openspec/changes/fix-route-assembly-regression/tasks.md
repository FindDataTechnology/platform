## 1. 闸与基线（先落，先红后绿）

- [ ] 1.1 写 `scripts/test-route-assembly.mjs`：从 `server.js` / `gateway/index.js` / `facet/index.js`
      出发递归跟随相对 import 求可达集，收集 `server/` `gateway/` `facet/` `lib/` 下所有
      `export function (register|create)*Routes`，任一符号在可达集内无调用点即失败。
      验证：在**当前 HEAD** 上跑 → 非零退出，且恰好点名 7 条（`createKfRoutes`、
      `registerCredentialDegradationRoutes`、`registerFleetCredentialPackRoutes`、
      `registerInputRequestRoutes`、`registerTeamCardRoutes`、另外两条见 1.2）。
- [ ] 1.2 写 `scripts/route-assembly-baseline.json`：7 条待恢复 + 2 条例外
      （`server/blueprint-author.js::registerBlueprintAuthorRoutes` 退役、
      `server/routes/bot-events.js::registerBotEventRoutes` 未跟踪在途），每条带
      `path` / `symbol` / `reason` / `date`。验证：基线补齐后闸绿；删掉任一条目的 `reason`
      再跑 → 红。
- [ ] 1.3 确认闸被单元套件的文件表收编（`scripts/test-*.mjs` glob 覆盖），
      并确认它**不**被 `node --test` 之外的方式绕过。验证：`node scripts/unit-shard.mjs --list`
      输出含 `scripts/test-route-assembly.mjs`。

## 2. 恢复路由装配（每条恢复后从基线删一条）

- [ ] 2.1 `server.js` 加回 `registerInputRequestRoutes(ctx)` + `startInputRequestExpiryJob(ctx)`
      （input-request lane：提卡/读/长轮询/作答/取消 + TTL 清扫）。
      验证：闸对 `registerInputRequestRoutes` 不再命中；`node scripts/test-input-request-host.mjs` 仍绿。
- [ ] 2.2 `server.js` 加回 `mountInputRequestMcp(ctx.app)`
      （streamable-HTTP MCP 端点；`INPUT_REQUEST_MCP_TOKEN` 未设时惰性 404）。
      验证：闸不再命中；`node scripts/test-input-request-http-mount.mjs` 仍绿。
- [ ] 2.3 `server.js` 加回 `registerTeamCardRoutes(ctx)`
      （团队卡发布/撤回 + `GET /api/teams/cards`，网关 `team-directory.js` 采样的就是它）。
      验证：闸不再命中；`node scripts/test-team-directory-cards-route.mjs` 仍绿。
- [ ] 2.4 `server.js` 加回 `registerCredentialDegradationRoutes(ctx)` 与
      `registerFleetCredentialPackRoutes(ctx)`（降级读面 + 舰队凭据规划，都是只读）。
      验证：闸不再命中；两个既有 route 测试仍绿。
- [ ] 2.5 `server.js` 加回 `createKfRoutes(app, ctx)` + `maybeStartKfSyncJob({ getDb: getKfDatabase })`
      + `ctx.kfSyncStatus` 接线（微信客服只读查询面 + 同步作业）。
      验证：闸不再命中；`node scripts/test-kf-routes.mjs` 仍绿。
- [ ] 2.6 `server.js` 加回 runner 双挂载：`registerFleetArchitectRoutes(ctx, { mount: "/api/runner-fleet/architect", readOnly: true })`
      与 `createFleetRoutes(app, ctx, { mount: "/api/runner-fleet/fleets", guard: runnerFleetVerbs })`，
      并恢复 `FLEET_BRIDGE_PATHS` 的 import 与 `runnerFleetVerbs` 定义（白名单只放
      `FLEET_BRIDGE_PATHS` 里的桥接动词）。验证：闸不再命中；
      `node scripts/test-runner-fleet-door.mjs` 仍绿；`agent-runner/fleet-bridge.js` 打的
      `/api/runner-fleet/architect/fleets` 在装配上存在。
- [ ] 2.7 `server.js` 补回 `createLocalAgentFeed({ ..., ownerEmail: ctx.cellUserEmail })`
      （裁决通道的路由键）。验证：装配后本地 roster feed 的条目带 `owner`，不再是 `null`。

## 3. 启动自愈（唯一动启动路径的一处，最后做、单独验）

- [ ] 3.1 先核 `server/runtime-boot.js` 的约定在 HEAD 仍成立：`ctx.ready.dsh`、
      `ctx.dshBootRetry`、`ctx.onDshReady`、`DSH_BOOT_RETRY_MAX=0` 回滚开关。
      验证：逐项 grep 到赋值点；任一不成立则本项拆到独立 change，不硬补。
- [ ] 3.2 约定成立则补回 `scheduleDshRuntimeRetry` 与 `ctx.dshBootRetry = scheduleRuntimeBootRetries({...})`，
      只在**瞬态**失败时排梯子。验证：`DSH_BOOT_RETRY_MAX=0` 时行为与当前一致（一次失败即停）；
      非瞬态错误（如 dsh 二进制缺失）不排梯子。

## 5. 闸判被推的字节（同一根因的第二个实例）

- [ ] 5.1 `scripts/lint-changed.mjs` 的 range 模式改为判该范围的 blob：落到临时目录、保持真实
      相对路径、显式 `--config-path`。验证：`node scripts/lint-changed.mjs --range 6fe58dc5f~1..6fe58dc5f`
      在**工作树是修好的版本**时仍非零退出，并输出 `noUndeclaredVariables`。
- [ ] 5.2 显式逃生口 `LINT_CHANGED_SOURCE=worktree`，未识别的值走严格路径。
      验证：设成 `worktree` 时判工作树并打印一行声明；设成 `banana` 时仍走严格路径。
- [ ] 5.3 新增 `scripts/test-lint-changed-source.mjs`：红证（真实历史提交对）+ 负对照（干净范围
      必须绿）+ 历史夹具消失时 skip 并打印原因。验证：`node --test scripts/test-lint-changed-source.mjs`
      4 条全绿。
- [ ] 5.4 确认该测试被单元套件文件表收编。验证：`node scripts/unit-shard.mjs --list | grep lint-changed-source` 有命中。

## 6. 收口

- [ ] 6.1 **红证**：临时注释掉 2.3 的 `registerTeamCardRoutes(ctx)` → 装配闸红并点名
      `server/routes/team-cards.js -> registerTeamCardRoutes` → 还原。
      验证：把这次红证的输出原文贴进 `reports/`。
- [ ] 6.2 全量校验：`npm run typecheck`、`npx biome check .`、`npm run web:build`、
      `npm run check:locales`、`node scripts/check-import-integrity.mjs` 全绿。
- [ ] 6.3 单元套件中与本 change 相关的既有用例全绿（input-request ×5、team-cards ×3、
      kf ×2、credential ×2、runner-fleet-door ×1、两条新闸）。
- [ ] 6.4 把「`unify-workbench-ui` 7.1 的 404 根因」写回该 change 的 tasks.md：
      不是网关未注册、也不是路由缺失，是 11-17 的装配塌方；本 change 修复后该项可关。
      验证：该行改写为实测事实并指向本 change。

## Workflow follow-up

- 恢复 2.6 之后，`agent-runner` 侧的 runner 车道需要在真机上验一次（runner 回合能打到自己的舰队工具）。
- 出片并滚四份同片后，在 pod 内按字面量核：`/api/input-requests` 与 `/api/teams/cards` 都不再 404。
- `openspec archive` 本 change（sync `server-route-assembly` 到主 specs）。
