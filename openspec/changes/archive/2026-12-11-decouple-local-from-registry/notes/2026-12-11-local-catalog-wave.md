# decouple-local-from-registry — 实施记录（波次 backlog-1796979134041-mggsce）

- 分支：`tide/plugin-host`
- 基线：`b9fd3f3220335a7faa210b0c15d5f14a75d821e8`
- 实施环境：本机（8GB；**不跑全量测试**，`node --test` 只跑单文件；`node_modules` 为空）
- 同波次另一条 change：`facet-plugin-host`（其记录见 `changes/facet-plugin-host/notes/2026-12-11-plugin-host-wave.md`）
- 本记录每条「真实输出」都是本机原样粘贴。

## 一、已交付面（逐任务）

| 任务 | 落点 | 验证 |
|---|---|---|
| 1.1 本地目录投影（pack 声明 + 快照 + 来源标注） | `facet/mcp-catalog-local.js:130` `projectPackDeclarations`、`:168` `projectSnapshotDoc`、`:206` `projectLocalCatalog`、`:57` origin 常量 | 1.1 组 6 条全绿 |
| 1.2 两源同形 | `facet/mcp-catalog-local.js:34` `MCP_SPECIES_FIELDS`（18 键）、`:66` `speciesEntry`（唯一出口） | 1.2 组 3 条全绿 |
| 2.1 数据源切换（本地默认 / 远程可选 / 失败降级） | `facet/mcp-catalog-local.js:260` `composeCatalogSources`、`:340` `createLocalMcpCatalogSource`；装配 `facet/index.js:497/527/533` | 2.1 组 6 条全绿（含 index.js 装配源码判据） |
| 3.1 零依赖链探针 | `scripts/probe-local-zero-dependency.mjs:64` `installNetworkGuard`、`:291` `runChain` | 四态真跑：0/0/1/2（见第三节） |
| 3.2 探针 ↔ 蓝图判据对拍 | 探针输出 `[ac-lzd-1]` / `[ac-lzd-2]` 行；`--json` 的 `blueprint` | 单测钉住「另一模式必须 exercised:false」 |

## 二、红前 / 红后

红前（基线 `b9fd3f322`）：

```
$ node -e "import('./registry-bridge.js').then(m=>{console.log('mcpServers:',m.getMarketEntries().mcpServers.length,'skills:',m.getMarketEntries().skills.length,'agents:',m.getAgentEntries().length,'source:',m.getCatalogSource())})"
mcpServers: 0 skills: 0 agents: 0 source: none        ← 未配置 REGISTRY_URL 时目录面就是空的（本波次要改的事实）

$ git cat-file -e HEAD:facet/mcp-catalog-local.js
fatal: path 'facet/mcp-catalog-local.js' exists on disk, but not in 'HEAD'
$ git cat-file -e HEAD:scripts/probe-local-zero-dependency.mjs
fatal: path 'scripts/probe-local-zero-dependency.mjs' exists on disk, but not in 'HEAD'
$ git show HEAD:facet/index.js | grep -c "mcp-catalog-sources"
0
```

红后（当前工作树）：

```
$ node --test facet/mcp-catalog-local.test.mjs
ℹ tests 21
ℹ pass 21
ℹ fail 0
ℹ duration_ms 1092.551625
```

过程里一次真红（改代码不改断言）：`readBundledPacks` 用例原先断言 `crm-desk-suite` 声明的是 `crm-desk`，
实测是 `chatwoot`（见 `packs/crm-desk-suite/manifest.json`）——断言写错了，改成按真实声明断言。

## 三、探针四条真跑（可复跑）

### 3.1 `--dns-block`（ac-lzd-1 判据成立）

```
$ node scripts/probe-local-zero-dependency.mjs --dns-block
零依赖链探针 — 模式 dns-block（ac-lzd-1）
  PASS  install          probe-local-echo-pack → /var/folders/…/facet-probe-zero-dep-Pf3qrA/installed/probe-local-echo-pack/manifest.json
  PASS  list-packs       installed 1 + bundled 10
  PASS  catalog-source   32 entries; registry=skipped
  PASS  aggregate        origin=local-installed
  PASS  exit-call        stdout frames=3; text=echo:offline
  PASS  board            servers=32; depth=200
  目录条目数: 32
  外部请求记录: 0 条（其中泄漏 0 条）
  [ac-lzd-1] PASS  封 *.finddatatech.cloud 时目录面=32 条、泄漏=0 条
  [ac-lzd-2] NOT-EXERCISED  全断网时同一条链（切换模式再跑一次才算数）
结果: PASS（零外部请求 + 全链可用）
EXIT=0
```

32 条 = 1 条夹具 pack 声明 + 1 条随包 pack 声明（`packs/crm-desk-suite` 的 `chatwoot`）+ 30 条
`market-catalog.json` 快照（`_meta.as_of=2026-11-26T14:19:35.556Z`，去重后）。

### 3.1 `--offline`（ac-lzd-2 判据成立）

```
$ node scripts/probe-local-zero-dependency.mjs --offline
零依赖链探针 — 模式 offline（ac-lzd-2）
  …（六步全 PASS，同上）
  目录条目数: 32
  外部请求记录: 0 条（其中泄漏 0 条）
  [ac-lzd-1] NOT-EXERCISED  封 *.finddatatech.cloud 时目录面=32 条、泄漏=0 条
  [ac-lzd-2] PASS  全断网时同一条链（切换模式再跑一次才算数）
结果: PASS（零外部请求 + 全链可用）
EXIT=0
```

### 3.1 负例：判据真的会红（exit 1）

```
$ REGISTRY_URL=https://registry.finddatatech.cloud node scripts/probe-local-zero-dependency.mjs --dns-block
[registry-bridge] legacy fetch failed (keeping last-good): probe-blackhole(dns-block): registry.finddatatech.cloud
  …（install/list-packs/catalog-source/aggregate/exit-call/board 仍全 PASS，catalog-source: 32 entries; registry=unavailable）
  外部请求记录: 3 条（其中泄漏 3 条）
    LEAK fetch registry.finddatatech.cloud ← https://registry.finddatatech.cloud/api/servers?limit=500&offset=0
    LEAK fetch registry.finddatatech.cloud ← https://registry.finddatatech.cloud/api/skills?limit=500&offset=0
    LEAK fetch registry.finddatatech.cloud ← https://registry.finddatatech.cloud/api/agents?limit=500&offset=0
  [ac-lzd-1] FAIL  封 *.finddatatech.cloud 时目录面=32 条、泄漏=3 条
结果: FAIL（见上面 FAIL / LEAK 行）
EXIT=1
```

这条同时证明「远程失败不拖垮本地」：泄漏致命，但目录仍 32 条、六步全 PASS。

### 3.1 环境起不来（exit 2）

```
$ node scripts/probe-local-zero-dependency.mjs --dns-block --boot
  FAIL  boot             ERR_MODULE_NOT_FOUND Cannot find package 'express' imported from …/facet/index.js
  结果: UNJUDGEABLE（环境起不来，判不出）
EXIT=2
```

判不出就是判不出（不写成通过）。

## 四、判据证据

### 1.2 同形（字段集逐键相等）

```
$ node --test facet/mcp-catalog-local.test.mjs
✔ 1.2 同形：本地投影的字段集 == 物种契约 == 远程 mapServer 产物
```

远程那份样本是**逐键抄自** `registry-bridge.js:270-325` 的 `mapServer()` 返回值（18 键）。本地/快照/远程
三条的 `Object.keys().sort()` 三者相等；本地条目**不带** `visibility` 键（否则 `visibleTo()` 的
fail-closed 闸会把它判成不可见——这条单独有用例）。

### 2.1 三态（无配置 / 有配置可达 / 有配置不可达）

```
✔ 2.1 无配置：registry 源标 skipped，目录完全由本地源供（不发起远程读取）
✔ 2.1 有配置可达：远程条目逐字段保留（同名远程赢），本地独有条目追加，冲突进 shadowed
✔ 2.1 有配置不可达：远程标 unavailable + 原因，本地目录照常（不拖垮）
✔ 2.1 有配置但远程空快照：按 unavailable 记（空目录不是成功）
✔ 2.1 已装 pack 读不动（DB 未起）不致命：随包 pack + 快照仍然构成目录面
✔ 2.1 index.js：默认路径注入本地组合源 + 注册 /api/mcp-catalog-sources
```

「无配置」那条用计数器钉住**零调用**（`remoteCalls === 0`），不是靠读代码相信。

### 3.2 蓝图对拍

探针文本输出含 `[ac-lzd-1]` / `[ac-lzd-2]` 两行；`--json` 输出：

```json
"blueprint": {
  "ac-lzd-1": { "exercised": true,  "pass": true,  "judge": "封 *.finddatatech.cloud" },
  "ac-lzd-2": { "exercised": false, "pass": null,  "judge": "另一模式未执行（用 --offline / --dns-block 跑）" }
}
```

### 语法与回归

```
$ node --check facet/index.js && node --check facet/mcp-catalog-local.js && node --check scripts/probe-local-zero-dependency.mjs
（三个文件全部通过）

$ node --test test/facet-plugin-host.test.mjs          # 同波次另一条 change + ac-oct-2 的机器判据
ℹ tests 29
ℹ pass 29
ℹ fail 0

$ git grep -nE 'hosted|isCloud|PAAS_MODE' -- 'facet/*.js' 'facet/cli/*.js' 'lib/plugin-contribution-spec.js' 'lib/pack-manifest.js' …
（15 行存量命中，全部在 product-blueprints/facet-core.yaml 的 allowlist 里；新文件 facet/mcp-catalog-local.js 0 命中）
```

## 五、BLOCKED（本机做不了，附解除条件；tasks.md 里故意不勾）

### 2.2 「有 REGISTRY_URL 时条目与变更前逐字段一致」

- **状态**：BLOCKED(needs-environment)
- **事实**：需要一条可达的 registry 做 dump 前后对拍；本机 `node_modules` 为空、无 REGISTRY_URL 指向的实例。
- **已做的替代证据**：单测「有配置可达」对远程条目做 `assert.deepEqual(wire, REMOTE_FIXTURE)`——远程条目
  在合并里是**原样保留**（`composeCatalogSources` 先铺远程，本地只追加远程没有的名字）。
- **解除条件**：部署侧跑 `GET /api/mcp-catalog` 前后对拍，白名单差异只有「本地独有条目被追加」
  与「`shadowed` 列出的同名条目走远程版本」。

### 4.1 「真跑一次 `--dns-block` 探针，证据落 notes」

- **状态**：BLOCKED(needs-environment)
- **事实**：按本轮指令 4.1 属环境门。本机跑的是**数据面 + 路由面 + 真 stdio 出口调用**的链（第三节已贴原样输出），
  但 HTTP 服务面（`--boot`）在本机 exit 2（无 express），系统级 DNS 黑洞（/etc/hosts 或 resolver）也没有改。
- **解除条件**：一台 `npm ci` 完的干净机器（或 CI runner）上跑
  `node scripts/probe-local-zero-dependency.mjs --dns-block --boot`，把输出行 + 目录条目数贴回本节。
- 本机**没有**把这一条写成「已验证」：`--boot` 如实 exit 2。

### 4.2 归档

- validate 已真跑：`openspec validate decouple-local-from-registry --strict` → `Change 'decouple-local-from-registry' is valid`，`rc=0`。
- **归档不做**：归主理人在合并后执行（归档前先备份 `openspec/specs`）。

## 六、事实校正（免得下一轮按错前提干活）

1. **`initSupplyCatalog` 的 mcp 物种不从这里来**。它只管 facade / data-anchor / bench 三个源 +
   `registry.agentEntries`（`facet/supply-catalog.js:1244-1282`）；mcp/skills 物种由
   `initFacetMcpCatalog`（`/api/mcp-catalog`）与 extension-store 各自供。所以 2.1 的可执行改动落在
   **MCP 目录面的 entriesFn** + 新增的来源读面，而不是 `initSupplyCatalog` 函数体（那个文件不在白名单）。
2. **agent 那条腿本来就是零依赖**：`registry-bridge.js:984-987` 在 `source==="none"` 时直接 return，
   快照恒空、不发请求；`facet/index.js` 的 try/catch 又兜了一层。本波次只是把「为什么空」显式化
   （`/api/mcp-catalog-sources` 的 `agents.state`），没有改行为。
3. **同名优先级**：D1 写「同 id 时 pack 声明优先」。但在**配置了远程**的部署上，spec 的
   「远程配置时行为不变（逐字段一致）」更硬——所以合并顺序是「远程条目原样在前，本地只补远程没有的
   名字」，被压掉的本地条目进 `sources.shadowed`（可观测，不静默）。本地域内（installed vs snapshot）
   仍按 D1：pack 声明优先。
4. **`market-catalog.json` 的条目带 `mcp.finddatatech.cloud` 端点**。这是**可装清单**的声明地址
   （装完之后出口调用的目的地），不是目录读取的地址；探针的「零外部请求」判的是**目录/链的读取**，
   出口调用用的是本地 stdio 夹具。不要把「快照里有我们域名」当成「本地依赖我们的服务器」。
5. **CLI 不在本波次白名单**：本波次未动 `facet/cli/facet.js`（`plugin` 命令是上一波的）。

## 七、白名单解读（需调度岗确认）

**新增了 `facet/mcp-catalog-local.test.mjs`（不在字面白名单）**。理由与上一波同一口径：

- 纪律要求「每条 change 完成前跑受影响的单文件测试」；本仓 unit 跑道 `scripts/unit-shard.mjs` 的
  `UNIT_DIRS` 含 `{ dir: "facet", test: *.test.mjs }`，所以放在模块旁边既会被 CI 跑到，也符合仓内
  「测试与被测模块同目录」的约定（`facet/session-routes.test.mjs` 同款）。
- 若闸门按字面白名单判，这一个文件会被判越界——请调度岗确认或补白名单。

其余改动全部在字面白名单内：`facet/index.js`、`facet/mcp-catalog-local.js`、
`scripts/probe-local-zero-dependency.mjs`、`product-blueprints/facet-core.yaml`、
`openspec/changes/decouple-local-from-registry/**`。

## 八、蓝图判据逐条对拍（两条 change 合并视图）

操作指令要求「两条 change 的蓝图判据逐条对拍并在 notes 留证据」。`product-blueprints/facet-core.yaml`
的六条判据状态如下（本波次更新了 lzd 两条；oct/pad 四条的明细证据在
`changes/facet-plugin-host/notes/2026-12-11-plugin-host-wave.md` 第三/四节）：

| 判据 | 状态 | 本波次动作 / 证据位置 |
|---|---|---|
| ac-oct-1 两宿主同 sha、差异只在插件清单 | `partial`（BLOCKED: 需第二台真机对拍 sha） | 未变；代码面「无宿主类型字段」+ `GET /api/plugins` 的 `{core, plugins}` 读面在上一波已证 |
| ac-oct-2 核心零功能级宿主分支 | `pass-with-allowlist` | 本波次自检：作用域 15 行存量命中全部在 allowlist；新文件 `facet/mcp-catalog-local.js` 0 命中，`facet/index.js` 新增装配无宿主条件；`node --test test/facet-plugin-host.test.mjs` → 29/29 |
| ac-pad-1 装即多一面 / 停用即 404 / 卸即撤干净 | `pass` | 未变（上一波 2.1 组 5 条 + 2.3 审计） |
| ac-pad-2 不得覆盖核心路由 / 不得声明 tool | `pass` | 未变（上一波 1.1 三负例 + 2.2 覆盖 `/api/packs` 被拒） |
| ac-lzd-1 封我们域名时全链可用 | `partial` → 数据面/路由面真跑绿，`--boot` 留环境门 | 第三节 `--dns-block` exit 0 / 32 条 / 0 泄漏；负例 exit 1 |
| ac-lzd-2 全断网同一条链 | `partial` → 同上 | 第三节 `--offline` exit 0 / 32 条 / 0 泄漏 |

「partial 而不是 pass」的原因写在两张判据的 `blocked_by` 里：HTTP 服务面需要 express，
本机工作树没有；系统级 DNS 黑洞/断网没有真做（黑洞是探针在进程内对 fetch/dns/net 真打桩）。

## 九、复核清单（reviewer 用）

```bash
node --test facet/mcp-catalog-local.test.mjs        # 21/21
node --test test/facet-plugin-host.test.mjs         # 29/29（回归 + ac-oct-2 机器判据）
node scripts/probe-local-zero-dependency.mjs --dns-block   # exit 0，32 条，0 泄漏
node scripts/probe-local-zero-dependency.mjs --offline     # exit 0
REGISTRY_URL=https://registry.finddatatech.cloud node scripts/probe-local-zero-dependency.mjs --dns-block  # exit 1 + 3 条 LEAK
openspec validate decouple-local-from-registry --strict    # rc=0
git diff --stat                                            # 只应看到本记录列出的文件
```
