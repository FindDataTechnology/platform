# Tasks

> 收口记录 2026-12-08：代码已在 gitee/main（`f8d206583`，含 `5cc795cf8` / `8133f8872` / `0c79fe49b`），
> 下列 path:line 均以 main `52cc46642` 树为准（worktree `/tmp/cmw` = `52cc46642` + `node_modules` 软链）。
> 0.1/0.2/1.1/1.2/1.3/1.4/2.1/2.2 已按证据勾选；3.x 仍等新片（cm15 lane 修 tool-scope/preset 的 closed-world 后部署）。

## 0. 基线与红证（先红后绿）

- [x] 0.1 记录第八片真机基线：新 pod `platform-55c56bd7ff-j97wm`、cell `3fdc7b8e8ac03b68`（pid 72 / port 43355），`GET /api/debug/tool-registry?filter=commitment` 连续 12 次读数为 `total=101 / servers=11 / matches=[]`；patch 27 条、`--dump-config` 27 条、`mcp-preflight` `state:ok`、同 pod `node fetch` 网关 initialize 200。证据写入 `evidence/sh4/domains/g7-cm-15-slice8-2026-12-08.json`。
  - 验证：证据件同时含“绿层清单”和“断点一句”，可直接作为本 change 的 Why。
  - 证据：`notes/0.1-baseline-2026-12-08.txt` — 12 次读数逐条（`101/11/matches=[]`，byServer 固定 11 名）、三代 child 时间线、四层绿、断点一句；原件 `.scratch/change-digest-2026-12-08/evidence/sh4/domains/g7-cm-15-slice8-2026-12-08.json`。
  - 命令：`curl -s -H "x-cloud-gateway-secret: <cell secret>" "http://127.0.0.1:43355/api/debug/tool-registry?filter=commitment"`（不带 `x-forwarded-email`）→ 12 次全同。
- [x] 0.2 写红用例：`test/mcp-tier-boot.test.mjs` 的第一条断言用旧公式（`env.MCP_STARTUP_TIERING !== "0"`）在 `PLATFORM_MCP_HOTSWAP=0` 下返回 true。验证：未改实现时该用例红，改后绿。
  - 命令：`node -e 'const old=e=>e.MCP_STARTUP_TIERING!=="0";console.log(old({PLATFORM_MCP_HOTSWAP:"0"}))'` → `true`（红）。
  - 证据：`test/mcp-tier-boot.test.mjs:19-29`（断言 `mcpTieringEnabled({PLATFORM_MCP_HOTSWAP:"0"}) === false`）；实测
    `old(red): true  new(green): false`；输出留存 `notes/0.2-2.2-red-green-2026-12-08.txt`。
  - 反证：把 `dsh-profile.js:1101` 的 `mcpTieringEnabled` 换回旧表达式，`:19` 用例即红（`true !== false`），回滚即绿。

## 1. 实现：让声明等于交付

- [x] 1.1 `dsh-profile.js` 新增 `mcpTieringEnabled(env)`：`MCP_STARTUP_TIERING === "0"` 或 `PLATFORM_MCP_HOTSWAP === "0"` 时返回 false；`server.js` 的 `tieredStartup` 改由它决定。验证：`test/mcp-tier-boot.test.mjs` 三条 tiering 断言全绿；hot-swap 关闭时 boot 只写全量 patch。
  - 证据：`dsh-profile.js:1101`（`export function mcpTieringEnabled`）、`server.js:1060`（解构导入）、`server.js:1399`（`const tieredStartup = mcpTieringEnabled();`）、`server.js:1440`（`coreOnly: tieredStartup`）、`server.js:1444-1447`（`wakeMcp.tiered` / `deferred` 只在 `tieredStartup` 为真时非 0）。
  - 命令：`node --test test/mcp-tier-boot.test.mjs` → `tests 3 / pass 3 / fail 0`；`tiering is on only when a hot-swap can deliver its deferred half` 绿。
  - 反向自证：同一 env `{PLATFORM_MCP_HOTSWAP:"0"}` 下 `tieredStartup=false` → `coreOnly=false`，`deferred=0`，patch 一次写全量；旧行为（`tieredStartup=true`）走 `server.js:1618` 的 `[mcp-tier] deferred … hot-swap off` 分支，即第八片的三代 core-only 形态。
  - 待真机：新镜像启动日志无 `[mcp-tier] deferred …` 行、`wrote N MCP server(s)` 一次到全量 —— 这一条只能在新片上读，归入 3.x 证据，此处不预支。
- [x] 1.2 `dsh-bridge.js` 增加 `CHILD_DIAG_LINE` 并把 child 的装载/apply/mount 失败行以 `[dsh-bridge] child: ...` 转发（`MCP_CLIENT_LINE` 保留给 `mcp_timeout_count` 指标）。验证：构造一条不含 `mcp-client(` 的失败行，日志出现且保留 server 名。
  - 证据：`dsh-bridge.js:47`（`CHILD_DIAG_LINE` 正则，模块作用域导出）、`:583`（stderr 转发）、`:595/:598`（stdout 转发，协议帧被 `MCP_CLIENT_LINE` 与 `CHILD_DIAG_LINE` 双双挡掉，不会刷屏）；`MCP_CLIENT_LINE` 仍从 `lib/wake-metrics.js:25` 导入，`mcp_timeout_count` 口径不变。
  - 2026-12-11 闸口补测：判据从「内联正则 + 一次性 `node -e`」升级为**可 import 的导出 + 常驻单测**。原 `CHILD_DIAG_LINE` 声明在 `#spawn` 方法体内，测试无法引用；现提到模块作用域（`dsh-bridge.js:47`）并 `export`，转发两处（`:583`、`:595/:598`）行为逐字不变。新用例 `test/mcp-tier-boot.test.mjs:89`（`child diagnostics: a mount failure without mcp-client( is forwarded by name (1.2)`）按桥的真实转发顺序分类四条实测行：`plugin mcp-client: failed to load …` → `child`、`failed to apply plugin … (board-read)` → `child`、`mcp-client(…): connection attempt failed: timed out` → `mcp-client`、JSON-RPC 协议帧 → 不打印。
  - 命令：`node --test test/mcp-tier-boot.test.mjs` → 先红 `SyntaxError: The requested module '../dsh-bridge.js' does not provide an export named 'CHILD_DIAG_LINE'`（`pass 0 / fail 1`）；导出后绿 `tests 4 / pass 4 / fail 0`。
  - 命令（就地取源码里的正则，避免抄写漂移）：
    `node --input-type=module -e '…readFileSync("dsh-bridge.js") → 取 CHILD_DIAG_LINE 字面量; import {MCP_CLIENT_LINE} from "./lib/wake-metrics.js"; …'`
  - 输出：
    `client=false diag=true  <- plugin mcp-client: failed to load fd-commitment-registry`
    `client=false diag=true  <- failed to apply plugin @cordisjs/plugin-mcp-client (board-read)`
    `client=true  diag=true  <- mcp-client(fd-commitment-registry): connection attempt failed: timed out`
    `client=false diag=false <- {"jsonrpc":"2.0","id":1,"result":{}}`
  - 结论：无 `mcp-client(` 前缀的 mount 失败行（第八片丢失的那 18 条）现在会带 server 名进平台日志；协议帧仍不打印。
- [x] 1.3 `server/dsh-mcp-delivery.js` 的 `missingDeclaredServers` / `createMcpRosterVerifier`（commit `8133f8872`）接入 `server.js` 的 `ctx.dshVerifyMcpRoster`；`server/routes/packs.js` 安装响应带 `mcpRoster{declared,registered,missing,repaired,verified}`。验证：`test/mcp-roster-verify.test.mjs` 8/8；`test/mcp-tier-boot.test.mjs` 的 27→11 红、重建后绿。
  - 证据：`server/dsh-mcp-delivery.js:209`（`missingDeclaredServers`）、`:215`（`createMcpRosterVerifier`：读 registry → 缺则空闲一次重建 → 有界重读 → 仍缺 `verified:false` 并点名；busy 时 `deferred:true`）、`server.js:1689`（`ctx.dshVerifyMcpRoster` 接线）、`server/routes/packs.js:613-623`（install 先重跑 `ctx.dshUpdateMcp` 再 verify，响应带 `mcpRoster`）。
  - 命令：`node --test test/mcp-tier-boot.test.mjs test/mcp-roster-verify.test.mjs test/mcp-gateway-deployment-credential.test.mjs` → `tests 19 / pass 19 / fail 0`（3+8+8）。
  - 关键断言：`test/mcp-tier-boot.test.mjs:31-59` — 27 声明 / 11 在册时 `verified=false`、`missing.length===16`、名单前三位 `srv-11..13`；一次重建后 `repaired=true`、`verified=true`、`restarts===1`（不是重试环）。`test/mcp-roster-verify.test.mjs:15-118` 覆盖 unverified 只报告、busy 推迟、registry 不可读不盲重启、空声明不读 registry。
- [x] 1.4 反向自证：把 `mcpRoster` 的 `verified` 强制为 true（或删掉 install 后的 verify 调用），`test/mcp-tier-boot.test.mjs` 的“27 declared vs 11 registered”必须红；恢复后绿。
  - 做法：把 `server/dsh-mcp-delivery.js` 的 `repair:false` 提前返回 `verified:false` 改成 `verified:true`（其余不动）。
  - 输出（红）：`✖ 27 declared vs 11 registered: red before repair, green after one rebuild` / `AssertionError [ERR_ASSERTION]: 11/27 must not read as installed`；`tests 3 / pass 2 / fail 1`。
  - 还原后（绿）：`tests 3 / pass 3 / fail 0`。结论：这条用例真的钉住「未挂载不得读成已安装」，不是空转。
- [x] 1.5 重装/已存在条目同样要证明：`declaredMcpServers(report)`（`server/dsh-mcp-delivery.js:230`）把 status `installed|reused|bound` 都算作“本 cell 现在应当挂载”的声明；`server/routes/packs.js:620` 改用它（原实现只收 `installed`，重装回 `reused` 时 `mcpRoster` 直接缺席，正是第八片形态的下一跳）。验证：reused/bound 的 report 旧公式读出 `[]`、新函数读出两条名单。
  - 命令：`node --input-type=module -e '…旧 filter vs declaredMcpServers…'` → `old(red): []  new(green): ["fd-commitment-registry","fleet"]`。
  - 单测：`test/mcp-roster-verify.test.mjs:193`（dedupe / trim / 非数组 / 无名条目 / unavailable 与 awaiting-local-binding 不得计入）。
  - 未覆盖：route 级（express + store）无既有测试座；真实路径由 3.3 的 install 响应 `mcpRoster.verified:true` 收口，仍等新片。
- [x] 1.6 busy 延迟必须有投递通道，且两处重启共用同一 busy 判据：`verifyMcpRoster.drainIfIdle()`（`server/dsh-mcp-delivery.js:363`）把 busy 时声明的集合留到回合边界；`server.js:1676` 的 `ctx.drainDeferredCredentialRestart`（cron 回合前调用）先排凭据、再排 roster；`sharedChildBusy(ctx)`（`:247`，web 流 / taskTurnRegistry / sessionCollectors / worker 池）同时供 `server.js:1672` 与 `:1692` 使用，消除 2026-10-24 打断 3/9 fleet 回合的判据漂移。
  - 单测：`test/mcp-roster-verify.test.mjs:212`（busy 矩阵）、`:224`（busy 布防→边界一次重建→二次 drain 空转）、`:258`（边界后仍缺，如实 `verified:false` 并点名）、`:278`（`repair:false` 不布防）。
  - 命令：`node --test test/mcp-roster-verify.test.mjs` → `tests 16 / pass 16 / fail 0`（含 `:292` 两次安装合并到一次边界验证）。
- [x] 1.7 spec「重建后仍缺失」那句日志落地：`server/dsh-mcp-delivery.js:356-359` 只对 `connectState` 里根本没有条目的 server 打 `child never registered N declared server(s) (mcp-client mount failure): …`；有 `connectState=failed/reconnecting` 的按连接问题走 `why` 行的 `lastError`，不被误标成 mount 失败。验证 `test/mcp-roster-verify.test.mjs:316`：同一轮里 `never-seen` 进 mount-failure 行、`connect-failed` 不进。

## 2. 单测红绿

- [x] 2.1 `node --test test/mcp-tier-boot.test.mjs test/mcp-roster-verify.test.mjs test/mcp-gateway-deployment-credential.test.mjs` 与 `node scripts/test-dual-credential.mjs` 全绿，记录 tests/pass/fail 计数。
  - 命令与输出：
    `node --test test/mcp-tier-boot.test.mjs test/mcp-roster-verify.test.mjs test/mcp-gateway-deployment-credential.test.mjs`
    → `tests 19 / suites 0 / pass 19 / fail 0 / duration_ms ≈366`
    `node scripts/test-dual-credential.mjs` → `tests 10 / pass 10 / fail 0`
  - 环境：gitee/main `52cc46642`，worktree `/tmp/cmw`（`node_modules` 软链自 `/Users/chengsishi/finddata/paas/node_modules`）。
- [x] 2.2 红证留存：旧公式 true、`verified:false`（16 missing）两条输出写入本 change 的 `notes/`。
  - 证据：`notes/0.2-2.2-red-green-2026-12-08.txt` — 含 `old(red): true  new(green): false`、`verified:false / missing.length===16 / srv-11..13` 的断言原文与跑法、1.4 的红绿输出、2.1 的 19/19 与 10/10 计数。
- [x] 2.3 2026-12-10 在本工作树（tide/consume2 `67c5e380d`）整轮复跑，含 1.5/1.6 新增用例：`node --test test/mcp-tier-boot.test.mjs test/mcp-roster-verify.test.mjs test/mcp-gateway-deployment-credential.test.mjs` → `tests 28 / pass 28 / fail 0`（3+17+8）；`node scripts/test-dual-credential.mjs` → `10/10`；回归面 `node --test test/mcp-deferred-mount.test.mjs` → `17/17`。
  - 环境须知：仓库 `engines: node>=22`；本机 PATH 默认的 v20.20.2 会在 `packages/core/src/lib/surfaces.ts` 报 `ERR_UNKNOWN_FILE_EXTENSION`，用 v26.13.0 即绿；`node_modules` 软链到 `paas/node_modules`（`.gitignore:6`）。证据：`notes/1.5-1.6-roster-proof-2026-12-10.txt`。
  - 2026-12-11 在 `tide/mcpchild`（HEAD `ea39329ad`，node v26.13.0，同上软链）整轮复跑（含 1.2 新增的转发判据用例）：`node --test test/mcp-tier-boot.test.mjs test/mcp-roster-verify.test.mjs test/mcp-gateway-deployment-credential.test.mjs` → `tests 29 / pass 29 / fail 0`（4+17+8）；`node scripts/test-dual-credential.mjs` → `10/10`；`node scripts/test-mcp-tiering-gate.mjs` → `3/3`；回归面 `node --test test/mcp-deferred-mount.test.mjs` → `17/17`；`node scripts/test-wake-metrics-parser.mjs` → `4/4`；`openspec validate converge-mcp-child-tool-registry --strict` → `is valid`。

## 3. 真机验收（部署后由本 lane 复验）

> 等待：cm15 lane 修完 tool-scope/preset 的 closed-world 并 ship 新片后，本 lane 在 cell `3fdc7b8e8ac03b68` 上复验下列三条再勾。
>
> 2026-12-10 复验本树时仍 BLOCKED：本机无 kubectl，`ssh fd-deploy` 12s 超时（`connect to host 124.220.7.175 port 22: Operation timed out`），读不到真机；slice 10（`sha-5a541e3`）已记录未达标。解除条件：新片（含本 change + ingress hang 修复）部署后，在三个 cell 上跑 `scripts/verify-cellmcp-rollout.mjs` 与 `GET /api/debug/tool-registry?filter=commitment`，读数达标再逐条勾。
>
> 2026-12-11 再复验，仍 BLOCKED，三类事实（均本机实测）：① `kubectl` 现在有（`/opt/homebrew/bin/kubectl`，`cheap`/`cheap-ts` context 均可达），但 `fd-prod/deploy/platform` **0 ready**——新 pod `platform-686b49d89c-2kz5h` Pending、旧 pod `…-vhhv5` `ContainerStatusUnknown`，condition `MinimumReplicasUnavailable`，没有可读的 cell 端口；② 现役镜像 `ccr.ccs.tencentyun.com/law-bench/platform:sha-e2720c9`（2026-12-10 gitee/main snapshot）**已含本 change 全部代码**（`server/dsh-mcp-delivery.js` 有 `missingDeclaredServers/createMcpRosterVerifier`、`dsh-profile.js` 有 `mcpTieringEnabled`、`dsh-bridge.js` 有 `CHILD_DIAG_LINE`、`server/routes/packs.js` 有 `mcpRoster`）——即 3.1 的红**不是缺本 change**，卡点仍是 ingress hang（harness change `diagnose-mcp-streamable-http-ingress-hang` **不在本树**）；③ 3.1 点名的 `scripts/verify-cellmcp-rollout.mjs` 不在本分支，只存在于 `integrate/cellmcp-deploy`（`03a47dfc9`、`9545f52a8`），要在本分支复验须先并过来或照其口径手跑。`ssh fd-deploy` 仍超时（`124.220.7.175:22`）。

- [ ] 3.1 `GET /api/debug/tool-registry?filter=commitment` 出现 6 条 `mcp__fd-commitment-registry__*`（`create_commitment` / `get_commitment` / `get_verdict` / `mark_stale_verdicts` / `record_verdict` / `register_criterion`）；`byServer` 覆盖 patch 声明的 27 个 server。
  - slice 9（`sha-8619014`）复验未达标，保持未勾。证据：`notes/3.1-3.3-slice9-2026-12-08.txt`。
  - 真读数：三 cell `filter=commitment` 均 `matches=[]`（`1da519d4…` 212/19、`2b043ce0…` 97/9、`3fdc7b8e…` 144/11）；全量 matches 仅 `mcp__fleet__auditor_submit_verdict` 命中 verdict，无 commitment 六工具。`3fdc7b8e…` patch 声明 `fd-commitment-registry`，但 registry `byServer` 无此 server，`connectState` 无条目（未走到 connect 握手）；同 cell 缺 `actions, capability-catalog, fd-commitment-registry, fd-find-data-business-mcp, fd-legal-search-mcp`。
  - slice 10（`sha-5a541e3`）复验仍未达标，保持未勾。证据：`notes/3.1-3.3-slice10-2026-12-08.txt` + 原始读数 `notes/3.1-3.3-slice10-rollout-2026-12-08.json`；脚本 `scripts/verify-cellmcp-rollout.mjs`。
  - 真读数：三 cell 六工具全缺（`fd-commitment-registry::create_commitment/get_commitment/get_verdict/mark_stale_verdicts/record_verdict/register_criterion` 均不在册）；`3fdc7b8e…` registry 107/10，commitment `connectState=connecting attempt 24`（相邻读数 `reconnecting attempt 22, lastError="MCP operation timed out"`）。名册缺声明：`1da` `actions, bench-proposal, fd-erp-ledger-mcp, input-request, library`；`2b` `actions`；`3fdc` `actions, capability-catalog, fd-commitment-registry, fd-erp-ledger-mcp, fd-find-data-business-mcp, fd-legal-search-mcp`。
  - 三层定位（3fdc，均有证据行，见 notes 三层小节）：registry 条目已登记（`extension_configs` 行 `760954e3…`，enabled=1，url+credentialRef=registry）；allowlist 已放（pack manifest allowTools 六工具全列，tool-filter 三面含 commitment）；pack manifest 已声明（`sZCzVC4Jg6NOdg5JfdPFdQ` v3，mcp 数组含该 server）。三层非根因；卡点是 child wire 握手超时未完成 tools/list 注册，传输 hang 归 harness change `diagnose-mcp-streamable-http-ingress-hang`。`1da/2b` 为安装面未带入（extension_configs 无 commitment 行）。
  - 2026-12-11：部署面不可读（见节首三类事实），保持未勾。本 turn 只做代码面复验，未产生真机读数。
- [ ] 3.2 平台 chat 需求方套装首试：`get_commitment("cm-seed20261206")` + `get_verdict("v-seed20261206")` 真调成功，产出一份**不写入**的承诺草稿；`commitment-registry.db` 的 `criteria/commitments/verdicts` 前后仍为 4/2/2。
  - 本片未执行：commitment server 未挂进 child registry（见 3.1），无工具入口；未对生产 chat 发起草稿写入，DB 4/2/2 计数未在本片复验。保持未勾。
  - slice 10（`sha-5a541e3`）仍未执行：六工具不在册（见 3.1 slice10），无 `get_commitment`/`get_verdict` 入口；DB 4/2/2 未复验。保持未勾。
- [ ] 3.3 交叉自证：同 pod 内 `curl`/`node fetch` 网关初始化 200，且 install 响应里 `mcpRoster.verified:true`、`missing:[]`；chat 回合不再出现“4 steps 无正文”。
  - 本片部分读数（证据同上 notes）：preflight `fd-commitment-registry` `state=ok / initialize 200`（`credentialRef=registry`，`checkedAt 2026-12-08T09:14:40.861Z`）。slice9 观测到的 401 后经 slice10 分层定位：出自 MCP 网关 ingress（`WWW-Authenticate` realm/resource_metadata），不是上游 key 吊销、也不是 runner 拒；不记为「凭据 401」。roster 对照一轮：`3fdc7b8e…` 缺 5 个声明 server，按 `createMcpRosterVerifier` 口径 `missing` 非空 → `verified:false`；本片未触发 pack install，install 响应的 `mcpRoster.verified:true / missing:[]` 未在真机观测；chat “4 steps 无正文” 回合未复验。保持未勾。
  - slice 10（`sha-5a541e3`）复验（证据 `notes/3.1-3.3-slice10-2026-12-08.txt`）：preflight 仍 `state=ok initialize 200`（`credentialRef=registry`，`checkedAt 2026-12-08T10:26:35.347Z`）。401 拒层已定位：无凭据 initialize 由 MCP 网关 ingress 返回 `401`，`WWW-Authenticate: Bearer realm="mcp", resource_metadata=…/.well-known/oauth-protected-resource`，body `{"error":"Authentication required"}`；带 patch `wgk-EG0m…` 令牌 initialize **200**、`tools/list` 200（367ms）——runner 不拒、上游 key 未拒，401 是网关 ingress 对缺失/无效 Bearer 的拒绝。roster：`3fdc` 缺 6 个声明 server → `verified:false`；install 响应 `mcpRoster.verified:true/missing:[]` 与 “4 steps 无正文” 回合仍未观测。保持未勾。
- [ ] 3.4 回填 `onboard-commitment-market-solution` 1.5：`domain-demo-channels.json` 的 `verified_at/evidence` 与目录 demo 字段，跑 `check_demo_channels.py` / `check_domain_catalog.py`，再勾 1.5（本 change 不勾 1.5，由 `onboard-commitment-market-solution` / cm15 lane 勾；本 change 只写交叉引用）。