# 2.2 线上行为回归：REGISTRY_URL 指测试桩的前后对拍 — 2026-12-11

- 任务：`openspec/changes/decouple-local-from-registry/tasks.md` 2.2
- 判据（任务原文）：有 `REGISTRY_URL` 时条目与变更前逐字段一致 — dump 对比（白名单差异列尽）
- 结论：**通过**。同一份桩数据下，远程条目 **3/3 逐字节一致（18 键 × 3 条 = 54 格，0 差异，键序相同）**；
  目录面从 3 → 34 的差量**全部**是白名单列「本地独有条目追加」（+31），`shadowed` 为 0（夹具无同名冲突）。
- 机器可读证据：`notes/registry-parity-2026-12-11.json`（每次运行的完整 dump，含 before/after 全量条目、API 行、请求日志）

## 一、装置与 A/B 口径

```
$ node openspec/changes/decouple-local-from-registry/notes/registry-parity-stub.mjs
registry-parity — REGISTRY_URL=http://127.0.0.1:58248
  baseline            88a3f112619d45bb3d90b55477b027f33e2e0e9e (2e44ee74c^)
  bridge blob         f5f72fe97836 vs HEAD f5f72fe97836 (identical — 差异只可能来自装配)
  stub requests       /api/servers, /api/skills, /api/agents, /api/virtual-servers, /api/servers, /api/skills, /api/agents, /api/virtual-servers
  remote entries      before 3 / after 3; appended local 31 (local-installed:1, local-snapshot:30)
  field diffs         0
  key order           same
  shadowed            0
  agents              before 2 / after 2; identical
  api rows            before 3 / after 34; remote diffs 0; appended 31
  json                …/notes/registry-parity-2026-12-11.json
结果: PASS（远程条目逐字段一致；差异只有本地追加）
EXIT=0
```

> 桩端口每次运行随机，上面是一次真实运行的输出；`registry-parity-2026-12-11.json` 是另一次运行的 dump，
> 两者除端口号/时间戳外判定相同（`before 3 / after 3 / 0 diff / +31`）。

- **桩**：脚本内起 `http://127.0.0.1:<随机端口>` 的 HTTP server，固定 JSON：
  - `/api/servers` 5 行（3 行启用：全字段 alpha、最小行 beta、组限制+自带 `mcp_endpoint` 的 gamma；
    1 行 `is_enabled:false`、1 行无 `path`，用于验证过滤在前后都成立）
  - `/api/skills` 空、`/api/agents` 2 行（a2a + link）、`/api/virtual-servers` 空
  - 请求日志见报告 `stub.requests`：两次刷新各 3 个列表读 + 1 个 virtual-servers 读，全部 `auth=false`（未设 token）
- **before**：`git show 88a3f1126:registry-bridge.js`（+ 其 import 闭包与数据文件）抽到临时目录，**独立进程**跑
  `initRegistryBridge`，等快照落地后 dump `getMarketEntries().mcpServers` / `getAgentEntries()`。
  这正是变更前 `facet/index.js:552` 的 `entriesFn: () => registryBridge.getMarketEntries().mcpServers ?? []`。
- **after**：当前工作树同一份 `getMarketEntries()` 快照喂给 `createLocalMcpCatalogSource`（与
  `facet/index.js:528-558` 同一条缝）→ `composeCatalogSources` 的产物。
- 关键隔离：`registry-bridge.js` 的 blob 在基线/HEAD **完全相同**（`f5f72fe97836…`），所以任何条目差异
  只可能来自本 change 改的装配层——A/B 打在正确的位置上。
- 基线子进程必须异步 spawn：桩跑在父进程里，`execFileSync` 会阻塞事件循环让桩回不了包（第一版真撞到
  `The operation was aborted due to timeout`，已改 `spawn`；记录在此免得下一轮再踩）。

## 二、逐列记录（远程条目，18 列 × 3 条，前 ≡ 后）

每条 `JSON.stringify(before) === JSON.stringify(after)`（含键序）；下表值是**变更前**的值，变更后逐格相同。

| 列 | parity-alpha | parity-beta | parity-gamma | 前后差异 |
|---|---|---|---|---|
| `name` | "parity-alpha" | "parity-beta" | "parity-gamma" | 0 |
| `displayName` | "Parity Alpha" | "parity-beta"（缺省回填 name） | "Parity Gamma" | 0 |
| `description` | "full-field fixture: tags/tool_list/license/provider/credential/annot…" | "" | "" | 0 |
| `category` | "Finance"（tags[0]） | "Registry" | "Registry" | 0 |
| `icon` | "box" | "box" | "box" | 0 |
| `configTemplate` | `{"url":"http://127.0.0.1:58248/parity-alpha/mcp","headers":{…}}` | 同形（beta 网关地址） | `{"url":"https://mcp.example.com/parity-gamma/mcp",…}`（registry 自带公开 mcp_endpoint 原样保留） | 0 |
| `installInstructions` | "Served through your MCP gateway. Fill in your gateway access token." | 同左 | 同左 | 0 |
| `origin` | "registry" | "registry" | "registry" | 0 |
| `groups` | []（visibility=public） | []（无 visibility） | ["ops"]（group-restricted 原样携带） | 0 |
| `toolList` | ["alpha_one","alpha_two","alpha_three"]（对象取 name、字符串原样） | null | null | 0 |
| `toolDetails` | [{"name":"alpha_one",…},{"name":"alpha_two",…}] | null | null | 0 |
| `license` | "Apache-2.0" | null（"N/A" 映射 null） | null | 0 |
| `providerOrganization` | "Acme Labs" | null | null | 0 |
| `numTools` | 3 | null | null | 0 |
| `tags` | ["Finance","Payments"] | [] | [] | 0 |
| `deployment` | "remote" | null | null | 0 |
| `annotations` | `{"human":{"zh":{…}},"provenance":{"source":"registry"}}` | null | null | 0 |
| `credentialRef` | "parity-alpha-cred" | null | null | 0 |

键数：3 条都是 **18/18 键**，`Object.keys()` 顺序相同（`keyOrderDiffs=[]`）。

## 三、白名单差异（列尽）

| 差异列 | 变更前 | 变更后 | 是否白名单 | 依据 |
|---|---|---|---|---|
| 远程条目 | 3 条 | 3 条，逐字节一致 | 否（应为 0 差异） | `parity.perEntry[].byteIdentical=true` |
| 条目总数 | 3 | 34（+31） | **是**：本地独有条目追加 | D1 本地优先；spec「远程配置时行为不变」判的是**远程条目**逐字段一致 |
| 本地独有条目 | 0 | 31 = `local-installed` 1 + `local-snapshot` 30 | **是** | 新增行为（本 change 的目的） |
| `shadowed`（本地被远程同名压掉） | —（旧代码无此概念） | 0（夹具无同名） | **是**（若 >0，远程赢并进该列） | `composeCatalogSources`；单测「2.1 有配置可达：同名远程赢…冲突进 shadowed」 |
| agents | 2 条 | 2 条，逐字段一致 | 否（应为 0 差异） | `parity.agentsIdentical=true` |
| `/api/mcp-catalog` 卡片行 | 3 行 | 34 行（远程 3 行 0 差异 + 追加 31 行） | **是**（同上追加） | `parity.apiRemoteDiffs=[]` |

追加的 31 条（名字逐个列尽）：

`chatwoot`(local-installed，来自随包 `packs/crm-desk-suite`)、`capability-catalog`、`eco-mcp-fetch`、
`eco-mcp-time`、`edu-catalog`、`facet-market-mcp`、`facet-ops-mcp`、`fd-cn-report`、`fd-daas-mcp`、
`fd-erp-ledger-mcp`、`fd-find-data-business-mcp`、`fd-health-config`、`fd-info`、`fd-legal-search-mcp`、
`fd-open-data-mcp`、`fd-paper-trading`、`fd-quant`、`fd-sentiment`、`fd-text-core`、`fd-zhengxin`、
`fd-zhengxin-reference`、`fd-zhesi-reference`、`infra-telemetry`、`law-bench`、`lex-ops-mcp`、`market-public`、
`marketing-signals`、`vaas-wanxing`、`wanxing-ops-mcp`、`wire-build-mcp`、`wire-ops-mcp`
（后 30 条全部 `local-snapshot`，来自 `market-catalog.json`）。

**没有第三种差异**：`fieldDiffs=[]`、`keyOrderDiffs=[]`、`missingRemote=[]`、`apiRemoteDiffs=[]`。

## 四、复跑

```bash
cd /Users/chengsishi/finddata/paas-tide-decouple2-wt
node openspec/changes/decouple-local-from-registry/notes/registry-parity-stub.mjs
# 期望：EXIT=0；remote before 3 / after 3；field diffs 0；appended local 31；api remote diffs 0

# 部署侧同一套对拍（可选，需可达 registry）：
node openspec/changes/decouple-local-from-registry/notes/registry-parity-stub.mjs --registry https://<registry>
```

## 五、覆盖边界（如实写）

- 这是**可复现的 registry 夹具**，不是生产 registry 的真实数据 dump。它证明的是：对同一份 registry
  响应，远程条目的字段集/值/键序在变更前后**逐字节相同**，差量只有本地追加。生产数据的差异（更多
  条目、annotation 内容）走的是同一个**未改动**的 `mapServer`（blob 相同），不改变字段形状。
- 本机 `node_modules` 为空、无 REGISTRY_URL 指向的实例，所以没跑生产 dump；`--registry <url>` 已留在
  脚本里，部署侧可直接复跑同一判据。
- 夹具里 skills 为空、agents 2 条；skills 投影不在本 change 的改动面（`registry-bridge.js` blob 相同）。
