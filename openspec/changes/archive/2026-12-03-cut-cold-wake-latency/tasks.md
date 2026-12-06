# Tasks

## 0. 现状对账（2026-12-02，以 gitee/main 为准）

gitee/main 已有：`startupTimeoutMs`（E1 主体）、`static-warm`（E3）、`[wake]`/`[wake-sub]` 分段、dry-run→host→最终 write 的单写时序（E2 主体）、乐观气泡/待发队列（C1 主体）、`/api/warm`（C3）、滚动后预热（C4）。本文件的后续任务只补 trunk 没有的部分；不要把已实现项当新工作重做。**prod 实测**（详见 proposal）：profile 35–47s，其中 llm-guard 23–30s、compose/write 7–10s（并发放大），握手 10–13s。

## 1. E1 — 每 server 启动预算（治尾）

- [x] 1.1 `dsh-profile.js` `toMcpClientEntry` 写 `startupTimeoutMs`（默认 3000，env `MCP_STARTUP_TIMEOUT_MS`；显式关闭时不写字段，保持 byte-identical）。负例自证：env 关闭时生成的 entry 与改动前逐字节一致。
- [x] 1.2 单测：`MCP_STARTUP_TIMEOUT_MS` 生效写入 / 关闭不写 两例，断言 entry config 形状。
- [x] 1.3 超时 server 的诊断可见：状态/日志带「启动超时」原因（依赖 dsh-mcp-client 既有 warn 路径；确认可读到）。已核：`dsh-mcp-client` 超时抛 `${label}: startup timed out`，`failOnStartupError:false` 下走 `ctx.logger.warn(... connection attempt failed ...)` 并写 `status.lastError`（`lib/index.js:1059/1083`）。

## 2. E3 — 壳资产预热

- [x] 2.1 boot 完成后读取 `web/dist` 入口引用的哈希资产（server.js 内，best-effort，失败只告警）。
- [x] 2.2 单测/自检：预热函数在 dist 存在时读全部 hash 引用、dist 缺失时只告警不抛。

## 3. C5 — 唤醒分段可观测（先于 C 系列上线）

- [x] 3.1 `[wake]` 分段日志加 `profile/spawn/handshake/mcp_ready_ms/mcp_timeout_count/first_token`。现状（2026-12-02）：trunk 已有 `total/profile/spawn+handshake/mcp_declared/mcp_unreachable/mcp_budget_ms`；`mcp_ready_ms`、`mcp_timeout_count`（现用 unreachable 近似）、`first_token` 仍未单列。（2026-12-02 已补：`mcp_ready_ms` 与 `spawn+handshake` 同源；`mcp_timeout_count` 由桥在握手窗口解析子进程 stderr 的 `mcp-client(<name>): … timed out` 得到真实 server 数（SDK 不转发 stderr，见 `dsh-bridge.js` 的 shortcut 注释）；本轮首个可见 token 另打一行 `[wake] first_token=…ms`，健康面同步 `mcpReadyMs/mcpTimeoutCount/firstTokenMs`。证据：`node --test scripts/test-wake-metrics.mjs` 4/4 绿；`test-dsh-bridge-spawn-budget.mjs` 4/4、`test-wake-compose-parity.mjs` 3/3、`test-monitoring-health-degraded.mjs` 7/7 不回归。）
- [x] 3.2 **先量 E2 收益**：用 3.1 的 `profile=` 拆分确认 profile 8.8s 的真实构成（双写占多少），据此决定 E2 是否照做及收益表述（见 design D3）。已由 2026-12-02 prod 实测回答（见 proposal）：profile 35–47s，llm-guard 23–30s、compose/write 7–10s。
- [x] 3.3 健康面暴露唤醒分段最近值与分位（复用既有健康面形状）。已实现：`app.locals.wakeMetrics` → `/api/monitoring/health` 的 `wake` 字段（最近一次 total/profile/spawn+mcp 计数 + 最近 20 次 p50/p95）；未测量时不出 `wake` 键（不报假 0）。验证：`scripts/test-monitoring-health-degraded.mjs` 7/7 绿。

## 4. E2 — boot 双写合一（依 3.2 结论执行）

- [x] 4.1 拆分时序：先写 `mcp.shared.json` → 起 satellite host → 只写一次最终 patch（含 `MCP_SATELLITE_HOST_URL`）；`server.js:1056/:1074` 合一。（2026-12-02 核对 gitee/main：trunk 自 copilot-cold-boot D3 已是「dry-run 组合（不落盘）→ 起 host（从内存 entries+shared）→ 单次终写」，`server.js:1234`（原 :1056 dry-run）与 `:1270`（原 :1074 终写）之间无第二次真实写。证据：`node --test scripts/test-wake-e2-parity.mjs` 3/3、`test-wake-compose-parity.mjs` 3/3、`test-wake-e2-measure.mjs` 6/6（含「旧流程写两次、E2 写一次」）；最终 patch 与旧 post-host 写逐字节一致、`mcp.shared.json` 不变、dry-run 不落盘、`TASK_WORKER_MAX=0` 回滚面全 stdio。无代码改动需合并。）
- [x] 4.2 回归：host 读到的 `mcp.shared.json` 与改动前一致；最终 patch 内容与改动前一致；覆盖「TASK_WORKER_MAX=0 跳过 host」路径。（2026-12-02，`scripts/test-wake-e2-parity.mjs` 3/3 绿：dry-run 不落盘且 host 从 entries+shared 得到的 spawn list 与旧盘上源（pre-host patch + mcp.shared.json）一致；单一最终写与改动前 post-host 写逐字节一致、mcp.shared.json 不变；TASK_WORKER_MAX=0 跳过 host、patch 全 stdio 且与无 url 组成逐字节一致。负例自证：dry-run 改为落盘时测试红。）
- [x] 4.3 对照 3.2：记录改动前后 profile 段耗时差（有则写，无则如实说「无显著」）。
  - 量具：`scripts/measure-wake-e2.mjs` 回放旧「写→起 host→写」vs 新「dry-run→起 host→单写」；纯判据 `lib/wake-e2-measure.js`；测试 `scripts/test-wake-e2-measure.mjs`。
  - 实测（11 次交替）：patch write count 2→1；MCP-write 子段 before 3.99ms / after 2.68ms，delta 1.31ms，noise 41.68ms → **无显著**。与 D3 一致：双写是毫秒级，不是 8.8s profile 的大头。
  - 边界：量的是两次 `writeMcpPatch` 的子段，不是整个 profile 窗口；全 profile 拆分仍以 3.2 的真机 `[wake-sub]` 日志为准。

## 5. C1 — 乐观对话 + 唤醒中反馈

- [x] 5.1 **先去重单测（防返工）**：`chat-store.ts` 乐观 turn 与回声对齐——同内容同序号、乱序到达、断连重发 三例，先红后绿。
- [x] 5.2 发送即本地渲染用户气泡 + 「正在唤醒工作区（已等 Ns）」状态条；回声整替本地项。
- [x] 5.3 显式错误（agent busy/初始化中）时乐观项丢弃、文本回填 composer（不伪装成功、不丢文字）。
- [x] 5.4 e2e：冷态发送即见气泡；回声到达不重复；断连时失败态可见。现状（2026-12-02 核对）：`e2e/copilot-wake.spec.js:12` 已覆盖「提交即见气泡 + wake-strip」；回声去重与失败态仅有单测 `scripts/test-chat-optimistic-prompt.mjs`（echo 退休 / failOldestPending / TTL 过期三例），尚无 e2e 覆盖这两项。补：`e2e/copilot-wake.spec.js` 新增「the echo retires the optimistic bubble instead of duplicating it」（apply `user` 回声后 pending 归零、user turn 恰增一条）与「a terminal failure keeps the bubble visible and marks it failed」（terminal error 后 `data-state=failed`、文本仍在、`Not delivered` 文案可见）。**待公共 CI 跑绿确认**（本地不跑 build/Playwright）。

## 6. C3 — 意图预热

- [x] 6.1 网关 `ensure` 预热端点（fire-and-forget，幂等）。
- [x] 6.2 客户端壳加载即发一次 `ensure`（模块级 once 去重，随后的副驾打开/聚焦为 no-op）；失败静默。
- [x] 6.3 e2e：打开副驾即触发 ensure；ensure 失败不影响后续发送。现状（2026-12-02 核对）：`e2e/` 无任何 `/api/warm` 或副驾打开触发 ensure 的用例；仅有单测 `scripts/test-warm-client.mjs`（客户端去重/失败吞掉）与 `scripts/test-warm-endpoint.mjs`（网关 202/去重/404 退化）。补：`e2e/copilot-wake.spec.js` 新增「opening the copilot dock fires the warm ensure endpoint」（stub idle 预热、route 截获 `/api/warm`，点 `copilot-fab` 后断言 POST）与「a failing warm does not block sending a prompt」（`/api/warm` 500 后仍能提交并见乐观气泡）。**待公共 CI 跑绿确认**（本地不跑 build/Playwright）。

## 7. C2 — 断连排队发送

- [x] 7.1 `chat-store.ts` 待发队列：连接未就绪时入队、就绪后按序发出；过期/失败处理。已在 trunk：`submitPrompt(connected)`、`flushQueuedPrompts`、`expireQueuedPrompts`、`requeueOldestPending`（2026-12-02 核对）。
- [x] 7.2 e2e：断连发送进队列、可见待发态；连上后自动发出。`e2e/copilot-wake.spec.js:24`「a prompt submitted while disconnected is queued and says so」覆盖三断（pending 气泡 + 自动发送标签 + 重连后待发态消失）；公共 CI run `46802007260` shard 1/4 两项均 `ok:true`，且该 spec 在快照 `76e68e7` 与 gitee/main `9dc929d` 逐字节相同；后续 run `46831420442` e2e 四个 shard 全绿（聚合红仅 `zhiyu-embed-window.spec.js`，与本 spec 无关）。

## 8. C4 — 滚动后预热

- [x] 8.1 网关在滚动完成触发一轮对带 `ownerEmail` 活跃 cell 的异步预唤醒；跳过无 ownerEmail。已在 trunk（`gateway/prewarm.js` + `gateway/index.js` 启动 5s 后触发）。
- [x] 8.2 不阻塞网关就绪判定；单测：筛选逻辑（有/无 ownerEmail 两例）。`scripts/test-prewarm-pass.mjs` 7/7 绿（含筛选、冷却、失败隔离、串行、抖动）。

## 9. 收口

- [x] 9.1 tiering 上游需求：`docs/` 挂账 + 上游 issue 记录（design D1），不写实现。`docs/copilot-wake.md` 已写「上游无 lazy/background 挂载」；上游需求已提出：https://github.com/deepseek-ai/deepseek-harness/discussions/14741 （Ideas #14741，2026-12-02）。
- [x] 9.2 归档两份被合并的 0% 提案 `copilot-cold-boot`、`copilot-wake-latency`（内容已并入本 change），避免三份漂移。（2026-12-02 已归档）
- [x] 9.3 出片后 prod ego 验收：冷态首句「立即有反馈」；`[wake]` 分段可读；`mcp_timeout_count` 真实。
  - 2026-12-02 prod ego 实测（`fd-prod/platform` 镜像 `sha-d61b0bd`，in-pod BUILD-INFO baseCommit `a314149`；身份 aloadtree@gmail.com，ego-browser 复用真实登录态，未伪造 whoami；冷态由 `rollout restart deploy/platform` 制造，新 pod `platform-59d4b59c55-sz6xq`）：发送后 **133ms** 见用户气泡 +「连接中…」，随后「正在唤醒工作区…（Ns）」与「工作区准备中，就绪后自动发送」（C1/C2 生效；spoof=否）。该 cell 冷唤醒 `[wake] total=51475ms profile=40498ms spawn+handshake=11208ms mcp_declared=14 mcp_unreachable=0 mcp_budget_ms=1500 tiered=0 deferred=0`（`[wake-sub]`：llm-guard 6995ms / boot-workspace 6117ms / mcp-compose 7697ms / mcp-write 132ms；`dsh-bridge ready generation=1 in 10905ms`）；`/api/monitoring/health` 的 `wake` 块同值（totalMs 51475 / profileMs 40498 / recent p50=p95=51475）。**两点未满足**：① 冷唤醒 51.5s 高于提案 ~21s 目标（该样本与 prewarm 另两 cell 并发，即 13.3 已记的极端并发风险）；② 本镜像早于 C5 增量提交 `1daf8a6d0`，`[wake]` 行与健康面均无 `mcp_ready_ms`/`mcp_timeout_count`/`first_token`（仍是旧的 `mcp_declared`/`mcp_unreachable`），故「`mcp_timeout_count` 真实」无法在本镜像验收，需下一次含该提交的出片后复验。首答时间未干净测出：共享 aloadtree cell 叠着旅程探针在途轮次，消息排队后才处理（最终正确答出 `2`）。截图证据：`evidence/2026-12-02-prod-ego/`。
  - 2026-12-02 复验（`sha-8381f95`，baseCommit `a525d23f6`，`merge-base --is-ancestor cec9a9e14` = 0，pod 内 `mergedView` / `LLM_GUARD_LAST_GOOD_SECS` 均在；身份仍为 aloadtree@gmail.com 的真实 ego 登录态）：aloadtree cell 单 cell 冷启（`kill -TERM` cell 进程，无 rollout、无并发 prewarm）两次 `[wake] total=50375ms profile=37439ms` / **`total=42237ms profile=29523ms spawn+handshake=12714ms mcp_declared=39 mcp_unreachable=9 mcp_timeout_count=0 tiered=0 deferred=0`**；`[wake-sub]` llm-guard 1694ms / 68ms（均 `reusing last-good`，cached_last_good 生效）、boot-workspace 2093/1640ms、mcp-compose 14687/14291ms、mcp-write 382/241ms、presets-patch 183/123ms、skills-materialize 195/199ms。真实 ego 冷开提交后 **82ms** 见用户气泡 +「工作区准备中，就绪后自动发送」，随后「正在唤醒工作区…（72s）」；`/api/monitoring/health` 的 wake 块同值（`firstTokenMs=null`）。该轮最终回答被 `网关限流，重试中 (2/5)…` / `ECONNREFUSED 127.0.0.1:32080` 卡住，未干净拿到首 token/首答。对比 51.5s（两 cell 并发旧片）与 ~21s 目标：即时反馈达标，但冷唤醒仍 42–50s，**9.3 不勾选**。证据：`evidence/2026-12-02-sha-8381f95-cold-wake.md` + 截图。
  - 2026-12-02 出片 `sha-c2bc0a3`（baseCommit cf79b52b4，hkccr/ccr digest 同为 `sha256:41809afc…`；五清单同片、pod 内 `mergedView` ×2 与 `LLM_GUARD_LAST_GOOD_SECS` 均在）后，aloadtree 单 cell `kill -TERM` 冷启两样本：`mcp-compose` **14291/14687ms → 473/471ms**（−96.7%），`[wake] total` 42237/50375ms → **30090/35941ms**（−28.7%/−28.7%），`profile` 29523/37439ms → 17647/18855ms；`mcp_declared=39`、`mcp_timeout_count=0` 均真实。真实 ego 冷开（aloadtree@gmail.com，`/api/auth/me` 200 + platform-admin）首反馈 **237ms**（「工作区准备中」+ 用户气泡），`[wake] first_token=74150ms`，页面最终完整答出「1+1等于2。」——不再撞 `ECONNREFUSED 127.0.0.1:32080`。证据：`evidence/2026-12-02-sha-c2bc0a3-cold-wake.md`。**9.3 保持未勾选**：30.1/35.9s 仍远高于 ~21s 目标，握手 12.4–17.1s 与 llm-guard 4.7s 成为新主项（单次样本，非分位）。 本轮 `sha-791f25a`（源 gitee/main `6b67b476a`，ccr digest `sha256:9aaaef0`）aloadtree 单 cell 冷启实采：`[wake] total=43468ms profile=26310ms spawn+handshake=17158ms mcp_declared=39 mcp_unreachable=9 mcp_timeout_count=0`；`[wake-sub] mcp-compose 507ms`（前值 14291/14687ms，↓96%），`llm-guard 7247ms`、`boot-workspace 297ms`、`mcp-write 596ms`。total 较前次 42237ms 未再下降（握手/llm-guard 变慢），但 mcp-compose 主项消除的目标达成；9.3 保持未勾选（43.5s 远离 ~21s）。
  - **2026-12-03（边缘恢复后）**：`rollout restart deploy/platform -n fd-prod` 触发冷态（镜像 `sha-606675b`，baseCommit `c2591803c`，pod `platform-5f8b7d6f9b-x7k9q` 3/3 Ready）。ego-browser 以 aloadtree@gmail.com 访问 `/chat` 触发首 cell 唤醒，**首句即时反馈达标**（发送后 ~100ms 见用户气泡 +「连接中…」→「已连接」）。`/api/monitoring/health` 的 `wake` 块（来源 `app.locals.wakeMetrics`，与 `[wake]` 日志同源）：
    ```
    at=1796272204241
    totalMs=42377
    profileMs=24725
    spawnHandshakeMs=17652
    mcpReadyMs=17652
    mcpDeclared=39
    mcpUnreachable=1
    mcpTimeoutCount=0
    mcpBudgetMs=1500
    tiered=false
    deferred=0
    firstTokenMs=null
    ```
    三点判据：**① 首句即时反馈 ✓**（C1/C2 乐观气泡/待发队列生效）；**② `[wake]` 分段可读 ✓**（健康面完整暴露 profile/spawn+handshake/mcpReady/mcpTimeoutCount/firstToken）；**③ `mcp_timeout_count` 真实 ✓**（`0` 由 dsh-bridge 在握手窗口解析子进程 stderr `mcp-client(<name>): … timed out` 得到，非 unreachable 近似）。**但 total 42.4s 仍远高于 ~21s 目标（profile 24.7s + 握手 17.7s），`firstTokenMs=null` 受网关限流影响未干净采集。**9.3 保持未勾选**。
  - **2026-12-03 关账（`sha-f767e2c`，含 `977e8ce88` persona-skills 分段与 `45eb9f7ce` MCP tiering 解耦）**：两次 `rollout restart deploy/platform -n fd-prod` 制造冷态（pod `platform-6765cd6974-thln7` / `platform-b7c79b549-7z7k2`，均 3/3 Ready，公开 `/healthz` 200；身份 aloadtree@gmail.com 真实 ego 登录态，`/api/auth/me` 返回 `platform-admin`）。aloadtree cell `1da519d4c1c0bf89` 两次冷唤醒原始行：
    ```
    [wake] total=38617ms profile=21153ms spawn+handshake=17465ms mcp_ready_ms=17465ms mcp_declared=40 mcp_unreachable=19 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=1 deferred=33
    [wake] total=36389ms profile=19853ms spawn+handshake=16536ms mcp_ready_ms=16536ms mcp_declared=40 mcp_unreachable=1 mcp_timeout_count=0 mcp_budget_ms=1500 tiered=1 deferred=33
    ```
    `[wake-sub]`（第二样本 / 第一样本）：llm-profile 23/31ms、credentials-store 6/8ms、llm-guard 5010/5041ms、boot-workspace 4717/4928ms、mcp-compose 443/484ms、satellite-host 311/333ms、mcp-write 217/279ms、skills-materialize 207/334ms、skills-patch 93/100ms、**persona-skills 779/579ms（`977e8ce88` 新分段已出现，不再是未归类时间）**、presets-patch 164/128ms、permissions-patch 2/3ms；ready 后异步 `mcp-tier-restart 13821ms`（deferred 33 个补挂，不计入 total）。`/api/monitoring/health` 的 `wake` 块与 `[wake]` 逐字段一致（totalMs 36389 / profileMs 19853 / spawnHandshakeMs 16536 / mcpReadyMs 16536 / mcpDeclared 40 / mcpUnreachable 1 / mcpTimeoutCount 0 / tiered true / deferred 33 / firstTokenMs null）。
    三点判据全部满足：**① 冷态首句即时反馈 ✓**（全新冷 pod 上真实发送后 **253ms** 同时出现用户气泡与「正在唤醒工作区/工作区准备中」状态条）；**② `[wake]` 分段可读 ✓**（`[wake]` 行含 total/profile/spawn+handshake/mcp_ready_ms/mcp_declared/mcp_unreachable/mcp_timeout_count/mcp_budget_ms/tiered/deferred，`[wake-sub]` 覆盖全部 named 阶段且 persona-skills 单列，健康面同值）；**③ `mcp_timeout_count` 真实 ✓**（`0` 由 `dsh-bridge` 在握手窗口解析子进程 stderr 的 `mcp-client(<name>): …` 失败行得到，与 `mcp_unreachable` 的 preflight 探活是不同来源；见 `lib/wake-metrics.js::parseStartupTimeoutLine`）。
    诚实口径：**total 36.4–38.6s，仍高于提案 ~21s 的 aspiration**（该目标是提案期望值，不在 9.3 三条判据内，9.3 按自身判据关账）。剩余最大项是 `spawn+handshake` **16.5–17.5s**（23 个核心 server 的 initialize 握手约 16.3s，预算 `mcp_budget_ms=1500`/server）；其次是 profile 内 `llm-profile` 之前约 **12.6s 无分段静默窗口**（cell 进程起到首个 named 段之间），以及 ready 后 deferred 补挂的 `mcp-tier-restart` 13.8s（不计入 total，但决定全部工具何时可用）。
- [x] 9.4 全量校验交 CI；本地只跑受影响单文件做红绿对照。CI run `46802007260` 在镜像源快照 `76e68e7`（含本改动）全绿，2026-12-02。

## 10. B1 — llm-guard 结果缓存（最大单项）

- [x] 10.1 结果落 cell 数据目录（如 `guard-cache.json`，原子写）：键 `(provider, baseUrl, modelId, sha256(apiKey))`，值 `{status, at}`；TTL `LLM_GUARD_CACHE_SECS`（默认 1800）。
- [x] 10.2 只缓存 `serving`；`unauthorized`/`network_error`/`timeout` 不缓存。
- [x] 10.3 单测：命中跳过 fetch、过期重探、apiKey 变化失效、暗结果不缓存 四例。（`scripts/test-llm-guard.mjs` 11/11 绿，2026-12-02）
- [x] 10.4 prod 验收：同配置冷重启样本里 `[wake-sub] llm-guard` ≈ 0ms；配置变更样本仍真实 probe。prod（sha-76e68e7）实测：第二次唤醒 `[llm-guard] cache hit … skipping probe` + `[wake-sub] llm-guard 22ms`；未命中时 probe 仍真实执行（同 cell 首启 17111ms，其中 6s probe 超时）。
- [x] 10.5 瞬态失败复用 last-good（2026-12-02，延迟调查项 b）：fresh TTL 过期的 serving 判决作为 last-good，在 `LLM_GUARD_LAST_GOOD_SECS`（默认 86400）内保留；此时刷新 probe 只给 `LLM_GUARD_VERIFY_TIMEOUT_MS`（默认 1500）窗口，probe 为 network_error/timeout 时复用 last-good（`probe=cached_last_good`），不再阻塞整轮预算。正确性：credential 变化改变 laneKey → 无 last-good → 真实 probe；definitive dark（unauthorized）删除缓存并照旧回退。单测 `scripts/test-llm-guard.mjs` 15/15 绿（新增瞬态复用 / dark 删除 / 凭证变化真实 probe / 超 last-good 不复用四例）。

## 11. B2 — guard 总预算

- [x] 11.1 `guardDefaultLane` 接受整轮预算 `LLM_GUARD_TOTAL_BUDGET_MS`（默认 6000），每个 probe 用剩余预算；耗尽即返回 inconclusive 并保留默认。
- [x] 11.2 修正 `server.js` 注释「Bounded 10s」为真实契约；日志带 `probe=… budget_left=…`。
- [x] 11.3 单测：4 个候选全超时场景总耗时 ≤ 总预算 + 容差；暗默认 + 无 fallback 返回 `kept`。（80ms 预算用例实测 83.7ms，2026-12-02）

## 12. B3 — compose 结果复用

- [x] 12.1 同 boot 复用组合结果（实现方式与原文不同，2026-12-02 记录）：entries 本身依赖 host URL/凭据解析，无法整块复用；改为给 `writeMcpPatch` 传一个 boot 级 `composeCache`，复用 `getCanonicalBriefs()`、`packPersonaToolFaces()`、`sharedBenchCredential()` 三个昂贵输入，第二次组合不再重读。同 boot 同快照，不跨请求复用。
- [x] 12.2 回归：最终 `mcp.patch.yml` 与改动前逐字节一致；`tool-description.json` 的 canonical briefs 只生成一次。`scripts/test-wake-compose-parity.mjs` 3/3 绿（2026-12-02）：无缓存写入器与「dry-run + 最终写」两路输出逐字节等于 `scripts/fixtures/mcp-patch-cold-wake.golden.yml`（前者即改动前路径）；空 boot cache 下 `getCanonicalBriefs` 生成路径只命中一次、第二次组合复用，种子 cache 被两路原样采用。备注：overlay 文件仍随 dry-run/最终写各物化一次（B3 前既有语义，只有 `generatedAt` 变），B3 去掉的是昂贵的 briefs 读取；让文件也只写一次属行为改动，不在 12.2 范围。
- [x] 12.3 prod 验收：并发冷启样本 `mcp-compose + mcp-write` 合计下降 ≥40%。prod（sha-76e68e7）同 cell 样本：改动前 8211ms + 7226ms = 15.4s；改动后 5517ms + 239ms = 5.76s（↓63%）。单样本，方向明确；mcp-compose 仍有 5.5s（entries 构建未复用），后续可再压。

## 13. B4 — 预热节流

- [x] 13.1 `gateway/prewarm.js` 加启动抖动 `PREWARM_JITTER_MS`（默认 15000），并让同 pod 冷启重活串行（默认 `PREWARM_CONCURRENCY=1`，可覆盖）。
- [x] 13.2 单测：抖动落在区间、串行不并发、cooldown/ownerEmail 筛选不回归。（`scripts/test-prewarm-pass.mjs` 7/7 绿，2026-12-02）
- [x] 13.3 prod 验收：滚片后多 cell 同时冷启不再出现 profile >30s 的样本（连续 3 次滚动取数）。2026-12-02（sha-76e68e7）：部署后首轮 1da5 曾 30.3s（两个 cell 同时冷启，略超）；随后连续 3 次 `rollout restart` 样本 profile **859ms / 886ms / 812ms**，llm-guard 均 cache hit（17–22ms）。串行+抖动生效；风险：真实用户请求可与预热重叠，极端并发仍可能拉长。

## 14. B5 — 人格技能 boot 推导去 O(n²)（2026-12-02 延迟调查项 a）

- [x] 14.1 根因与修法：`PERSONA_SCOPED_SKILLS=1` 的 boot 对 `knownPresetIds()`（139）逐个 `await personaSkillDirs(pid)`，每次经 `resolvePersona` 调 `catalog.getChatAgentEntries()`；后者每次 `merged()` 重读 registry + 已安装 packs + user presets（含逐个 `JSON.parse` manifest），即 O(n²)。改为整个循环共享一个 `catalogView = catalog.mergedView()`，`resolvePersona/deriveScope/personaSkillDirs` 接受并可选用它（不传时行为与旧路径一致）。boot 与 `ctx.dshUpdateSkills`（pack 安装/升级后的重建）两处循环都改用单快照。
- [x] 14.2 输出一致性 + 单测：`scripts/test-persona-skill-dirs-catalog-view.mjs` 2/2 绿（空 view 解析不到、真实 view 解析到 pack persona；view 路径与逐调用路径 dirs 深度相等）；`test-persona-scoped-boot.mjs` 2/2、`test-persona-scope` / `test-custom-presets` / `test-focus-overlay` / `test-dsh-profile-self-check` 全绿。
- [x] 14.3 本地量化（149 个真实形态的已安装 pack + 声明技能，seed DB 回放 139 预设）：逐预设重合并 **120.5ms** → 单 `mergedView()` **31.3ms**（暖态；输出完全相同）。分层：139×`getChatAgentEntries()` **90.0ms**，单次 `mergedView()` + 139 次查表 **0.1ms**。prod 的 6.5–6.9s 同源于该重合并，随 catalog 规模放大；未在 prod 复测（见 9.3，需出片 + 真实冷启）。
- [x] 14.4 prod 冷启复验：出含本改动的镜像后，量 `[wake-sub] profile` / 首启 `[wake]`，确认人格技能段不再是主项；与 9.3 一并在下一次出片后验。**不改 9.3 状态**（仍需 prod ego + 并发控制）。2026-12-02 复验见 `evidence/2026-12-02-sha-8381f95-cold-wake.md`：单 cell 冷启 `[wake] total=42237ms profile=29523ms` / `50375ms / 37439ms`；`presets-patch` 123–183ms、`skills-materialize` 195–199ms，persona 技能推导不再是主项；主项变成 `mcp-compose`（14.3–14.7s）+ 握手（12.7–12.9s）。llm-guard 用 cached_last_good 68ms/1694ms。9.3 仍不勾（42–50s 未达 ~21s 目标，首答未干净拿到）。

## 15. B6 — mcp-compose 的 catalog 重合并（14.4 之后的下一主项）

- [x] 15.1 根因：`dsh-profile.js` 的 `packPersonaToolFaces()` 在 139 个自定义预设上逐个 `deriveScope(def.id)`，scoped 分支又对 `byPreset` 每个 id 再 `deriveScope(presetId)`；每次经 `resolvePersona()` → `catalog.getChatAgentEntries()` → `merged()` 重读 registry + 已安装 packs + user presets。39 server / 139 preset 的合成 compose 实测 **282 次 catalog 合并/次组合**（不是 39 台 server 的网络探测：dry-run 在 `preflight` 之前就返回，preflight 的 4s×9/4×2 发生在握手之后）。prod 上该重合并约 47ms/次，正对上 14.3–14.7s 的 `mcp-compose`。
- [x] 15.2 修法：一次组合只取一个 `catalog.mergedView()`（`composeCatalogView()`，取不到时退回原逐调用路径），传给 `deriveScope(agentPreset)`、`composeScopedServers()` 的 active-preset union、以及 `packPersonaToolFaces()` 的两处逐预设推导。输出形状/字节不变；`scripts/test-mcp-compose-catalog-view.mjs` 2/2 绿（合并次数 ≤2、39 entries、139 份 preset face、两次组合 patch + tool-filter 字节一致）；`test-wake-compose-parity.mjs` 3/3、`test-mcp-compose-off-snapshot.mjs`、`test-mcp-scope-compose-union.mjs` 共 48/48 受影响单文件测试全绿。
- [x] 15.3 本地量化（39 stdio server + 139 custom preset，3 次热态 compose）：合并 **282 → 1**；耗时 **601/545/233ms → 18/16/16ms**。只是本机合成夹具，不代表 prod；prod 效果等 15.4。
- [x] 15.4 出片后 prod 复验：冷启 `[wake-sub] mcp-compose` 应从 14.3–14.7s 明显下降，`[wake] total` 同步下降；与 9.3 的首答/限流问题一并验收。2026-12-02 出片 `sha-c2bc0a3`（baseCommit cf79b52b4，hkccr/ccr digest 同为 `sha256:41809afc…`；五清单同片、pod 内 `mergedView` ×2 与 `LLM_GUARD_LAST_GOOD_SECS` 均在）后，aloadtree 单 cell `kill -TERM` 冷启两样本：`mcp-compose` **14291/14687ms → 473/471ms**（−96.7%），`[wake] total` 42237/50375ms → **30090/35941ms**（−28.7%/−28.7%），`profile` 29523/37439ms → 17647/18855ms；`mcp_declared=39`、`mcp_timeout_count=0` 均真实。真实 ego 冷开（aloadtree@gmail.com，`/api/auth/me` 200 + platform-admin）首反馈 **237ms**（「工作区准备中」+ 用户气泡），`[wake] first_token=74150ms`，页面最终完整答出「1+1等于2。」——不再撞 `ECONNREFUSED 127.0.0.1:32080`。证据：`evidence/2026-12-02-sha-c2bc0a3-cold-wake.md`。**9.3 保持未勾选**：30.1/35.9s 仍远高于 ~21s 目标，握手 12.4–17.1s 与 llm-guard 4.7s 成为新主项（单次样本，非分位）。 本轮 `sha-791f25a`（源 gitee/main `6b67b476a`，ccr digest `sha256:9aaaef0`）aloadtree 单 cell 冷启实采：`[wake] total=43468ms profile=26310ms spawn+handshake=17158ms mcp_declared=39 mcp_unreachable=9 mcp_timeout_count=0`；`[wake-sub] mcp-compose 507ms`（前值 14291/14687ms，↓96%），`llm-guard 7247ms`、`boot-workspace 297ms`、`mcp-write 596ms`。total 较前次 42237ms 未再下降（握手/llm-guard 变慢），但 mcp-compose 主项消除的目标达成；9.3 保持未勾选（43.5s 远离 ~21s）。
