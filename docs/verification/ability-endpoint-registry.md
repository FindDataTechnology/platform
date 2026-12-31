# 能力端点注册表：多机 ACP 会话调用跑在别的机器上的 ability（真机纵切）

`openspec/changes/ability-endpoint-registry`。解决的问题：平台 ability 永忆（`fd-memory`）/ 知库（`library`）
跑在 Mac 上，Windows work 节点（`win-xinru3` 等）启动的 doubao ACP 会话调不到它们——
`Tool "memory_read_page" was not found or is not available` / `Tool "list_library" …`。

## 结论先行

| 面 | 结果 |
| --- | --- |
| 能力端点注册表 `ability-endpoints/1` | 已实现（`facet/cli/ability-endpoints.mjs`）+ 单测 |
| 义务行优先注册表、回落本机、无密审计 | 已实现（`acp-obligations.mjs` / `platform-connections.mjs`） |
| plain work 会话挂平台义务 MCP 行 | 已实现（`work-mcp.mjs: buildPlatformObligationsPlan` + `work-session.mjs` 合并） |
| 车道名/传输映射 + Windows 基础 env | 已实现（`acp-mcp-rows.mjs`、`stdio-mcp-env.mjs`） |
| 单测 | 98 pass / 0 fail（`facet/cli/{acp-mcp-rows,stdio-mcp-env,acp-obligations,work-mcp,ability-endpoints,platform-connections,work-session}.test.mjs`） |
| 真机纵切卡 | **pass ×10**：r2 / r3（前两版 dist）、r5–r10 六连 pass（`4DEE89FA41E5`）、r11（fleet 自动 rollout 的 main 构建 `8AE07DDB`）、**r12（最终 dist `B51A4C53663D` = `origin/main` 构建）**，均 4/4 验收项、`verdict.outcome=pass`；另有一次未复现的 r4 异常失败（见「遗留 / 注意」观察项） |
| 合并落地 | 已并入 `origin/main` = `8ffc6b08a8`（2026-12-31；`feat/ability-endpoint-registry` 已推送 gitee）；期间合并过 main 多次前进（`b9b7847060`、`c78949d449`、`87834764b0`、`76c14f58db`）|
| 会话装配审计行 | `work-session.mjs` 在 `openAcpSession` 前向 stderr 输出一行 `[work-session-mcp] {taskId, harness, pack, rows, platformMcp{mode,rows,wired,skipped,endpointRegistry}, …}`（无密），落盘在节点 `C:\facet\root\work-up.log` |

真机落盘证据（`win-xinru3` 的 `C:\facet\ws\facet\mcp-proof.txt`）：

```
fd-memory story=us-wxr-leader-observability
library docs=1
library first=doc-registry-proof-20261231
REGISTRY_OK
```

`verdict`（`work show` 读回；r2 = 2026-12-30T23:40:45Z，r3 = 2026-12-30T23:51:27Z，两轮都是 4/4）：

```json
{"outcome":"pass","items":[
  {"id":"proof-artifact","kind":"file-contains","outcome":"pass"},
  {"id":"fd-memory-hit","kind":"file-contains","outcome":"pass"},
  {"id":"library-hit","kind":"file-contains","outcome":"pass"},
  {"id":"final-reply","kind":"output-contains","outcome":"pass"}],
 "failed":[],"unknown":[]}
```

## 拓扑

```
win-xinru3 / win-xinru2-acp / win-admin            Mac (203.0.113.10)
┌───────────────────────────┐    tailnet     ┌────────────────────────────────┐
│ facet work up (dist)      │ ─────────────▶ │ fd-mcp-gateway :7392           │
│ ~/.facet/ability-endpoints.json (432 B)    │  ├─ /mcp/fd-memory  (永忆)      │
│   fd-memory → url+Beaer    │                │  ├─ /mcp/library    (知库)      │
│   library   → url+Beaer    │                │  └─ /mcp/bundle/platform-core  │
│ ACP session/new.mcpServers │                └────────────────────────────────┘
│   doubao: stdio bridge ────┼── http ────────▶ 上面的 MCP 端点 (Bearer)
│   claude/codex: http 行    │
└───────────────────────────┘
```

- 注册表（每台节点一份，部署物，不进仓）：
  `{"schema":"ability-endpoints/1","endpoints":{"fd-memory":{"url":"http://203.0.113.10:7392/mcp/fd-memory","headers":{"Authorization":"Bearer <tailnet token>"}},"library":{...}}}`
- 来源优先级：env `FACET_ABILITY_ENDPOINTS`（内联 JSON）→ env `FACET_ABILITY_ENDPOINTS_FILE` → `<FACET_ROOT|~/.facet>/ability-endpoints.json`。
- 审计摘要不含令牌：`endpointRegistry` 只记 `ok/source/path/names/invalid`。
- 网关服务：launchd `cloud.finddata.fd-mcp-gateway-tailnet`（`~/Library/LaunchAgents/cloud.finddata.fd-mcp-gateway-tailnet.plist`），
  DB `fd_mcp_gateway`，`mcp_gateway.servers` 3 行（ciyuan-admin / fd-memory / library）。
- 知库调用留指纹的样本文档：`facet.main.documents` 的 `doc-registry-proof-20261231`（名「能力端点注册表真机验收样本」）。

## 排查时间线：为什么第一张卡没过

第一张真机卡 `ability-endpoint-registry-win-xinru3-20261231` 失败（`predicate_failed`），模型在
`mcp-proof.txt` 里如实写了 `Tool "memory_read_page" was not found or is not available`。

1. **本机线级测试证明 facet 侧装配是对的**（fake ACP agent 捕获 `session/new`：doubao-acp → 两行 stdio 桥行）。
   同一份代码在 Mac 上对真 `doubao acp serve` 也一次过（`session/new` 成功，见第 5 步）。
2. **在 xinru3 直接对 `doubao.exe acp serve` 做 wire 级探测**（不经 facet）：带 `mcpServers` 的
   `session/new` 立刻返回
   `-32603 Internal error: MCP server startup failed` /
   `reason=mcp_server_start_failed, state=FAILED, errorCode=HELPER_UNAVAILABLE`（两行都这样）。
3. **用探针 stdio server（落盘 START 日志）替换 bridge**：helper 从未把 node 跑起来（无 START）。
4. **native 日志**（`doubao-20261231.log` MCP_DIAGNOSTIC）：
   `stage=MCP_INITIALIZE category=MCP_PROTOCOL duration_ms≈750 program="node.exe"`，
   message `STDIO MCP initialize failed: discover and legacy initialize both failed`。
5. **同版本对照 Mac（2.41.1）**：`env:[]` 也能起 —— helper 会给子进程补 `__CF_USER_TEXT_ENCODING`；
   真实 bridge 行在 Mac 上 `session/new` 成功。
6. **在 Windows 探针的 mcpServers 行里显式带 env**（`SystemRoot/windir/SystemDrive/ComSpec/PATH/TEMP/TMP/USERPROFILE/APPDATA/LOCALAPPDATA/HOMEDRIVE/HOMEPATH`）：
   helper 立刻拉起 node → 探针 `START` 落盘（cwd=`C:\facet\ws\facet`，argv 正确）→ `server/discover` 到达。
7. 换真实 bridge 两行 + 上述 env：`session/new` 成功；模型经 `tool_search` 找到
   `mcp__acp_0f1cb75e3e25ebd1__memory_read_page` 并发起调用（探针未实现 `session/request_permission`
   应答，停在那里；权限应答与完整闭环由 facet ACP 客户端负责，见下面 r2 卡）。

**根因**：doubao 2.41.1 Windows 的 stdio MCP helper 把行里声明的 `env` 原样当子进程环境块；
`env: []` → 空环境块 → `node.exe` 起不来 → 所有行 `HELPER_UNAVAILABLE`、`session/new -32603`。

> 说明：第一张卡（`-20261231`，旧 dist `F3CE691511BD`）的 doubao 会话（pid 2440）在 native 日志里
> 没有任何 `__mcp_scope__` MCP_STATE 记录、也没有 -32603 记录 —— 即那次 `session/new` 没带
> mcpServers 行；为何没带未能逐条追平（那次进程启动/覆盖时序无留痕，仅记录为观察项）。
> 第二张卡（`-r2-20261231`，dist `6EF7ADAEE928`）的会话（pid 4564）里两个 `__mcp_scope__`
> connector 都到了 READY：fd-memory 10 tools（07:40:55）、library 11 tools（07:40:58），
> 4/4 验收项 pass。上表 1–7 是「带行到底能不能行」的独立真机探针结论（不经 facet），
> 它解释了 Windows 上为什么必须补基础 env。

## 修在哪（单一线上边界）

- `stdio-mcp-env.mjs`（新）：`stdioBaseEnv({env, platform})` 纯函数，win32 取白名单 12 项，其它平台 `[]`。
- `acp-mcp-rows.mjs`：`mcpRowsForHarness({..., stdioEnv})` —— 仅 stdio transport（doubao）的行合并
  基础 env（行自身 env 优先、同名不重复）；http harness 行不受影响。
- 调用点三处都注入 `stdioEnv: stdioBaseEnv({env, platform})`：`work-mcp.mjs` 的 `buildWorkMcpPlan` 与
  `buildPlatformObligationsPlan`、`facet.js` 的 `packMcpPlan`。

## 真机部署记录（2026-12-31）

| 节点 | dist sha256 前 12 | 注册表 | 状态 |
| --- | --- | --- | --- |
| `win-xinru3` | `B51A4C53663D`（最终版；覆盖两处 dist 目录） | 432 B 无 BOM | task `facetwork` Running；r2/r3/r5–r12 真机卡 pass |
| `win-xinru2-acp` | `B51A4C53663D` | 432 B | task `facetwork-xinru2` Running，心跳正常 |
| `win-admin` | `B51A4C53663D` | 432 B | task `facetwork` Running（豆包账号额度耗至 2027-01-05，只做非模型验证） |

dist 迭代：
- `6EF7ADAEE928`（4,707,903 B）—— 特性分支上构建（含 Windows stdio 基础 env 修复），r2 pass；
- `CC5954AA1CBD`（4,713,827 B）—— `adcbd0996d` 合并 `origin/main` 后重建，r3 pass；
- `CE2DF1BA9096`（4,718,192 B）—— 再合 `origin/main`（含 `c78949d449` goal-loop 车门；`facet/cli` 只改 `goal-commands.mjs`）后重建，r4 **fail**（未复现，见观察项）；
- `4DEE89FA41E5`（4,718,783 B）—— 加会话装配审计行后重建，r5–r10 六连 pass；
- `8AE07DDB1F80F611`（4,719,832 B）—— **不是本次铺的**：节点上并行的 fleet 自动 rollout 在 08:19:11 把 `C:\facet\cache\facet-8ae07ddb1f80f611.js` 写进 dist，覆盖了刚铺的 `b51a4c53`（main 构建，含注册表能力、不含审计行）；r11 在这版上 pass；
- `B51A4C53663D`（4,720,423 B）—— 合并 `76c14f58db` 后重建；`origin/main` 推到 `8ffc6b08a8` 后重铺三台，r12 pass（审计行在，见 `work-up.log`）。

铺法：`facet/cli/dist` 打包 zip → 各节点 `C:\facet\cache\facet-dist-<sha>.zip`
→ 解压复制到 `@finddatatechnology/facet/dist`（pnpm 实路径 + 顶层各一份）→ 重启任务。

## 复现

```bash
# 验收脚本（4 场景）
node openspec/changes/ability-endpoint-registry/acceptance/ability-endpoint-registry.mjs
# → ability-endpoint-registry: 4/4 scenarios PASS

# 单测
node --test facet/cli/{acp-mcp-rows,stdio-mcp-env,acp-obligations,work-mcp,ability-endpoints,platform-connections,work-session}.test.mjs

# 真机卡（已跑过，留档）
FACET_WORK_STORE_URL='postgres://…@127.0.0.1:5432/facet_work?schema=fleet' \
  node facet/cli/dist/facet.js work show ability-endpoint-registry-win-xinru3-r12-20261231 --space tide --json
# → lastRunState=committed / verdict.outcome=pass / lastHolder=win-xinru3
# 审计行：在节点 C:\facet\root\work-up.log 里 grep work-session-mcp → rows 应为 ["fd-memory","library"]
```

## 遗留 / 注意

- 网关地址在 tailnet（`203.0.113.10:7392`）；不在 tailnet 的节点要另配可达地址。
- 节点上的注册表里是 Bearer 头；换 token 时要同步刷新各节点的 `~/.facet/ability-endpoints.json`（运维动作）。
- 修正过一次网关数据事故：`library` server 的 args 曾指向被 runtime GC 的 release 路径
  （`list_library` 报 `MODULE_NOT_FOUND`）；已改指 `~/.facet/runtime/current/server/library-mcp.js` 并
  `launchctl kickstart -k` 生效（library-mcp.js 有相对 import，不能单文件拷贝）。
- 未纳入本次验收：Mac 本机 `~/.facet/ability-endpoints.json`（Mac 仍走本机义务路径）；`facet-core` 未挂进
  plain work 会话（仅义务两项 fd-memory/library）。
- 观察项（未追平）：r4（`ability-endpoint-registry-win-xinru3-r4-20261231`，2026-12-31T00:00:16Z，dist `CE2DF1BA9096`）
  失败形同 r1：模型报 `Tool "memory_read_page" was not found`、`C:\facet\ws\facet\mcp-proof.txt` 写着两行 ERROR，
  且 doubao 原生日志该次会话没有任何 `__mcp_scope__` connector 记录（= session/new 未带 MCP 行）、也无 `-32603`。
  之后加 `[work-session-mcp]` 审计行重建 dist `4DEE89FA41E5` 连跑 r5–r10 六连 pass，审计行每次都显示
  `rows:["fd-memory","library"]`、`mode:"stdio"`、`endpointRegistry.ok:true(source:"file")`——r4 的成因没有更细的
  日志可查（当时没有审计行、也没留 session/new 原文），列为观察项；若再出现，先在 `work-up.log` 看该卡的
  `[work-session-mcp]` 行：若行在而工具仍缺，问题在 doubao ACP 侧；若行缺/为空，看行里的 reason/skipped。
- r1 的失败由 Windows stdio 基础 env 修复解释（当时 dist 无 `stdio-mcp-env` 注入 → helper 空 env → node 起不来）。
- 节点上有**并行的 fleet 自动 rollout**：会把 main 构建 `C:\facet\cache\facet-<sha>.js` 写进 dist 并重启 `work up`
  （08:19:11 就用 `8ae07ddb` 覆盖了刚铺的 `b51a4c53`，`work-up.log` 里也能看到两次 `up` 紧挨着）。所以
  「手动铺完 dist 后，另有构建在几分钟内把 dist 换掉」是常态；r4 那种「刚铺完新 dist 却出现旧行为」的未解失败
  也以此为最大嫌疑，但当时没有审计行，无法坐实。结论：把代码推上 `origin/main` 才是让所有节点持续跑对的唯一办法
  （现在 main=`8ffc6b08a8` 已含本 change；节点现为 `B51A4C53663D`）。
