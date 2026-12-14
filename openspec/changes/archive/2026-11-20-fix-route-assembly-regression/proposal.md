## Why

`44d551270`（11-17，feat(first-run)）把 `server.js` 整份替换成了更旧的一版：它删掉 330 行，
其中 **8 类路由注册在它自己的父提交 `678c162c6` 里已经存在**，而被覆盖掉的那些特性提交
（`36d28a638` 输入卡、`a4f71a2e8` 团队卡、`b9ab28ab4` 降级记账、`efe959847` 凭据包、
`fadc1934a` 微信客服、`f4d261a3b` runner 桥、`83e99173d` 运行期自愈）**全部是
`678c162c6` 的祖先**。后果是这些能力在代码里完整存在、在 spec 里仍然写着、在 web 上仍有
调用方，却**从进程装配里消失**，三天无人发现。

现网症状之一已经写在 11-19 的生产截图里：`/fleets` 首屏「读取失败：HTTP 404」。

之所以能静默三天，是因为**没有任何一条门检「模块导出之后有没有被生产代码挂上」**：现有
测试全部自己 import 再自己 `register*(ctx)`（`scripts/test-input-request-host.mjs:48`
等 12 个文件），`check-import-integrity.mjs` 只查 import 能否解析、不查调用点，
生产探针也判不出来（网关身份闸把 404 与 401 抹成同一形状）。

## What Changes

- **补回 8 处装配**（全部复用已有实现，不写新逻辑）：
  - `registerInputRequestRoutes` + `startInputRequestExpiryJob`（`server/routes/input-requests.js`）
  - `mountInputRequestMcp`（`server/input-request-http.js`，`INPUT_REQUEST_MCP_TOKEN` 未设时惰性）
  - `registerTeamCardRoutes`（`server/routes/team-cards.js`）
  - `registerCredentialDegradationRoutes`（`server/routes/credential-degradation.js`）
  - `registerFleetCredentialPackRoutes`（`server/routes/fleet-credential-pack.js`）
  - `createKfRoutes` + `maybeStartKfSyncJob`（`server/archive/kf/{routes,scheduler}.js`）
  - runner 双挂载：`registerFleetArchitectRoutes({ mount: "/api/runner-fleet/architect", readOnly: true })`
    + `createFleetRoutes({ mount: "/api/runner-fleet/fleets", guard: runnerFleetVerbs })`，并恢复
    `FLEET_BRIDGE_PATHS` 的 import
  - `scheduleDshRuntimeRetry` 与 `ctx.dshBootRetry` 接线（`server/runtime-boot.js` 模块完整，只缺调用点）
- **补回 `createLocalAgentFeed({ ownerEmail: ctx.cellUserEmail })`**（一行，裁决通道的路由键）。
- **新增装配闸 `scripts/test-route-assembly.mjs`**：静态判定「每个导出的 `register*Routes` /
  `create*Routes` 是否存在生产调用点」，缺失即红并点名；有意不挂的进带理由的豁免基线。
  挂进 `test:unit` 文件表。
- **不 revert `44d551270`**：HEAD 在该提交之后又新增了 4 个注册
  （`registerMarketingEventRoutes` / `registerFlowRoutes` / `createTuningVerdictRoutes` /
  `registerOwnerInboxRoutes`），整块回滚会连带删掉它们。

非目标：
- 不改任何被补回模块的实现体、不改网关、不改 web。
- 不查「为什么那次提交能换掉父提交的文件」的流程根因（另立；本 change 只保证同样的塌方能被抓住）。

## 附：同一根因的第二个实例 —— 闸判的不是被推的字节

同一天（2026-11-20）又发生一次，形状不同但根因同类：

`6fe58dc5f` 把调用加回却漏掉 import，`server.js` 启动即 `ReferenceError`，main 连挂三笔提交。
**推送前的 lint 闸 `scripts/lint-changed.mjs` 当时读的是工作树，不是被推的字节**：它用 git range
取文件名，把文件名交给 biome，biome 读磁盘。共用 checkout 上另一个会话已把该文件在工作树里改好，
闸读到修好的那份，打印「Checked 8 files. No fixes applied.」并 exit 0。实测复现：

```
range=坏提交, worktree=好内容  →  Checked 8 files. No issues.  EXIT=0   ← 静默放行
range=坏提交, worktree=坏内容  →  推送被拦                      EXIT=1
```

同文件头的 2026-11-12 `agent-runner/manager.js` 事故（调用 `billingKeyFromHome` 未 import，
biome 能抓到而闸从未看那棵树）是同一类。同一个文件头写了两遍同类事故的注释，却没有一条断言。

因此本 change 追加：

- 修 `scripts/lint-changed.mjs` 的**判据源**：range 模式把该 range 的 blob 落到临时目录、按真实
  相对路径交给 biome，并显式传 `--config-path`（临时目录里没有 `biome.json` 会让 biome 回退默认
  规则，把干净提交判红——实测 `40331f08b` 出现「Sort these imports」）。`--files` 模式（CI 用）
  仍判工作树：CI 检出的就是被推的 sha。`LINT_CHANGED_SOURCE=worktree` 为显式逃生口，未识别的
  值一律走严格路径。
- 新增 `scripts/test-lint-changed-source.mjs`：用本仓历史里真实存在的「范围坏、工作树好」提交对
  当红证，并配「干净范围必须绿」的负对照 —— 没有负对照的话，「永远红」也能满足红证。
- 新增能力 `release-gate-integrity`：任何以上游 commit 范围为依据的闸，其被判内容 MUST 取自该
  范围本身，MUST NOT 取自可能被其他会话改写的工作树。

## Capabilities

### New Capabilities

- `server-route-assembly`: 服务端装配的可判定契约 —— 每个被导出以供注册的路由族必须在生产装配点
  被挂载（或在带理由的豁免基线中），未挂载即构建失败；该判据覆盖 cell 进程与网关两侧。
- `release-gate-integrity`: 发布前闸必须判**被发布的字节** —— 以上游 commit 范围为依据的闸，
  其被判内容 MUST 取自该范围本身，MUST NOT 取自可能被其他会话改写的工作树；闸 SHALL 有以真实
  历史为夹具的红证与一条负对照。

### Modified Capabilities

（无）

## Impact

- `server.js`（9 处定点插入，无删除）
- 新增 `scripts/test-route-assembly.mjs`、`scripts/route-assembly-baseline.json`
- `scripts/lint-changed.mjs`（判据源改为 range 的 blob + 显式 config-path + 逃生口）
- 新增 `scripts/test-lint-changed-source.mjs`
- `scripts/unit-shard.mjs` 的文件表（新测试自动被 `scripts/test-*.mjs` glob 收编，无需改）
- 恢复后可用的面：`/api/input-requests*`、`/api/mcp/input-request/mcp`、`/api/teams/cards*`、
  `/api/credentials/*`、`/api/fleets/credential-plan`、`/api/archive/kf*`、
  `/api/runner-fleet/{fleets,architect}*`、dsh 启动瞬态自愈
- 关掉 `unify-workbench-ui` 任务 7.1 的「404 是网关未注册还是路由缺失」——两者都不是