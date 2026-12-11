# audit-ledger-plugin 实施记录（2026-12-11，tide/audit-ledger）

本波次实施的是蓝图 `product-blueprints/facet-core.yaml` 的 **ac-pad-1 / ac-pad-2** 的
**真执行对象**：判据从「测试夹具里的假 app」升级为「真 pack 目录 + 真宿主 + 真 loopback HTTP」。

## 落了什么

| 文件 | 作用 | 行数 |
|------|------|------|
| `packs/audit-ledger/manifest.json` | pack manifest + `facetPlugin` 段 + 一条最小 skill（inline content，raw `validatePackManifest` 绿） | 24 |
| `packs/audit-ledger/facet-plugin/index.mjs` | 插件 entry：`GET /audit/events`、`GET /audit/ping`、`activate(ctx)` 订阅 + 历史补账 | 131 |
| `packs/audit-ledger/README.md` | 装/看/卸三行 + 三个注意点 | 22 |
| `facet/plugin-host.js` | 审计事件订阅注入点（`activate(ctx)` 的 `ctx`）+ 事件分发 + 停用净化 | +46 / −1（代码 31） |
| `test/audit-ledger-plugin.test.mjs` | ac-pad-1/2 三断言链 + 负例 + 订阅 + 纯函数（8 条测试） | 327 |

没有动 `lib/plugin-contribution-spec.js`（理由见下「surface 词表不需要改」）。

## 偏离一：插件 id 是 `audit`，不是 `audit-ledger`（**需主理人确认**）

change 的字面稿写 `facetPlugin.id: "audit-ledger"` + `provides.routes: ["/audit/*"]` +
`surfaces: ["audit-events"]`。这三样**在现有宿主契约下无法同时成立**——不是配置问题，是
`facet-plugin-host` 的命名空间判据（本 change 明确「只消费它，不动它」）：

```
$ node --input-type=module -e 'import {validateFacetPlugin} from "./lib/plugin-contribution-spec.js"; ...'
A as-written errors:
 [{"error":"route '/audit/*' is outside this plugin's namespace '/audit-ledger/' — a plugin may only mount under its own id",
   "entry":"facetPlugin.provides.routes[0]"},
  {"error":"surface 'audit-events' is outside this plugin's namespace (must be 'audit-ledger', 'audit-ledger-…' or 'audit-ledger/…')",
   "entry":"facetPlugin.provides.surfaces[0]"}]
B id=audit errors: []
```

判据链（`lib/plugin-contribution-spec.js:464` `pluginOwnsPath`、`:498` surface 前缀）与我改不了的两条
产品事实硬碰：① 蓝图 ac-pad-1/2 点名的面是 `/audit/events`；② spec 要求 surface 名
`audit-events`。两者都要求**插件 id 是 `audit`**。

**选择**：包目录/包名保持 `audit-ledger`（pack id），`facetPlugin.id = "audit"`（路由与 surface 的
命名空间）。这是本仓既有惯例的读法——`facet/plugin-host.js:116` 的注释本来就拿 `/audit/runs`
配 id `audit` 举例，`test/facet-plugin-host.test.mjs:72` 的夹具也是 `id:"audit"` + `/audit/*`。

**若主理人要保住 `id: "audit-ledger"`**，需要另行裁定（两条都超出本簇白名单）：
- (a) 把蓝图的判据面改成 `/audit-ledger/events` 与 surface `audit-ledger-events`；或
- (b) 放宽 `pluginOwnsPath` 允许「id 是包 id、路由首段是短名」——等于给命名空间判据开口子，不建议。

## 发现二：surface 词表不是封闭表（tasks 2.2 不需要改代码）

任务 2.2 的前提是「surface 白名单若封闭」。实测**不封闭**：`validateSurfaces`
（`lib/plugin-contribution-spec.js:483-513`）只校验「surface 属于本插件命名空间」这一条规则，
没有词表。`audit-events` 因以 `audit-` 开头而天然合法（上面 B 的 `[]` 就是证据），未知 surface
照旧被拒（`test/facet-plugin-host.test.mjs` 的 1.1 形状负例）。因此本 change 不改
`lib/plugin-contribution-spec.js` 一个字节。

## 发现三：宿主原来**没有** activate 注入点（tasks 2.1 是真缺口）

`facet/plugin-host.js` 的 `activate()` 此前只读 `impl.routes` / `impl.registerAdapter`，
不调用任何 `impl.activate`——插件无法看到自己的装卸。补的注入点（+46/−1）：

- `STATE_DIRNAME = "state"`、`auditListeners`（按 plugin id 归组）；
- `audit()` 落盘**之后**逐订阅者分发（订阅者抛错只哑自己，不带崩装载）；
- `activate()` 里组装 `ctx = { pluginId, stateDir, events, onAuditEvent }` 并 `await impl.activate(ctx)`；
- `deactivate()` / 激活失败路径 `auditListeners.delete(id)`——「停用后不再收到通知」是结构上的。

两处超出「≤15 行」的地方与理由（合计 +46 行，其中代码 31 行、注释 13 行、空行 2 行）：

1. **`events` 历史快照（4 行）是必需的**：`install()` 先落 `add` 事件、激活在之后（`import()` 异步），
   只订阅会永远错过「我被装上了」。这也是 spec Requirement「安装后面可见」Scenario 能成立的前提。
2. **`stateDir` 注入（3 行）是 spec 自己要求的**（spec.md「宿主审计事件订阅点」与 design D1：
   事件存储必须在插件 state dir）。

事件分发本体是 8 行，没有一处出现宿主身份分支（ac-oct-2 词面判据：`test/facet-plugin-host.test.mjs`
的 ac-oct-2 那条仍绿）。

## 验收：ac-pad-1 / ac-pad-2 逐条证据

复跑命令（单文件，本机不跑全量）：

```bash
node --test test/audit-ledger-plugin.test.mjs      # 8 pass
node --test test/facet-plugin-host.test.mjs        # 29 pass（零行为漂移）
```

### ac-pad-1 → **pass**

> given: facet-core 在运行，既有 API 回归哨兵套件全绿 / when: 安装 audit-ledger 插件包 /
> then: 新面 `/audit/events` 返回 200 且出现一条本次安装事件；核心 `git status` 输出为空

- **200**：`ac-pad-1 装真包 → GET /audit/events 200…`（test:76）——真 `createPluginHost`（tmpdir 插件仓）
  `install({source: packs/audit-ledger})` → 真 `node:http` 服务挂 `host.middleware()` → `fetch` 拿到 200 JSON。
- **本次安装事件**：同一测试断言台账里 `action:"add"` 且 `declarationHash === declarationHash(manifest.facetPlugin)`、
  `operator === "tide-test"`、`at` 是 ISO；行形状恰好五个字段 `{at, action, pluginId, declarationHash, operator}`。
- **核心 git status 空**：`3.1 核心零写入`（test:181）——装/卸全链前后 `git status --porcelain` 逐行相同
  （仓内原有的 `.facet-acp-sessions.json` 运行时改动在 before/after 两侧同形，不出现在 delta 里）。
- 「API 回归哨兵全绿」由 CI 的全量套件承担（本机 8GB 不跑全量，见 AGENTS.md）。

### ac-pad-2 → **半 pass + 半 BLOCKED**（具名缺口，不粉饰）

> then: `/audit/events` 返回 404，既有哨兵仍全绿，核心 `git status` 仍为空

- **停用（disable）= 404 ✓**：`ac-pad-2 停用 → 404…`（test:129）。收尾棒故意是「一律 200 index.html」的
  SPA 模拟，404 只可能是宿主自己答的（`plugin 'audit' is disabled`），不是软 200。
- **卸载（remove）= 宿主不再拥有该面，但核心链路答 200 ✗**：`ac-pad-2 卸载 → …`（test:152）。
  `host.remove()` 后注册表无此 id → `knownIds` 不含 `audit` → `dispatch` 交下一棒；而
  `facet/index.js:711-712` 的 SPA 兜底对任何非 `/api/`、`/auth/` 的 GET 都答 `200 index.html`。
  **BLOCKED**：`GET /audit/events` 在真进程里拿到的是 SPA 外壳 200，不是 404。
  - 解除条件（二选一，都超出本簇白名单，需裁定）：
    (a) `facet/plugin-host.js` 为已卸插件留 id 墓碑（卸载后仍答 404，重装时清墓碑）——会改变「命名空间释放」语义；
    (b) `facet/index.js:712` 的 SPA 正则排除「曾经/现在属于插件」的首段（需知道 id 全集，等于把插件清单读进核心 = 违反
        「核心不认识任何插件」判据，不建议）。
  - 测试目前**如实断言** 200 并写好了失败信息（「若这行红了：核心链路已不再用 SPA 兜底答插件命名空间——请把
    tasks 3.2 的 BLOCKED 消掉」），所以修好它的那一版会自动提醒消 BLOCKED，缺口不会被静默遗忘。

## chain-probe 欠账（tasks 4.1）

`fd-infra-deploy/tools/chain-probes.json` 在**另一个仓**（当前分支 `lane-hi-reader-probes`），
本簇白名单不含它 → 不写，登记为欠账。该文件现有 `line: "facet"` 只有 1 条（`commitment_market_probe.py`，
`probe_only`）。要补的条目（可直接粘）：

```json
{
  "line": "facet",
  "chain": "插件装卸三态：装（/audit/events 200 + 一条安装事件）→ 停用（404，非 SPA 软 200）→ 卸载（宿主摘面）",
  "probe": "fd-infra-deploy/tools/facet_plugin_ledger_probe.py",
  "probe_repo": "fd-infra-deploy",
  "probe_ref": "origin/main",
  "reader": null,
  "state": "probe_only",
  "expected_red": false,
  "_note": "探针本体的判据已在 paas 仓内以 test/audit-ledger-plugin.test.mjs 落地（真 pack + 真宿主 + 真 loopback）；本条目欠的是「对已部署 facet 实例跑同一三态的探针脚本 + 定时读者」。四态：0 三态全中 / 1 变异（装后 200 但无安装事件）/ 2 无凭据（FACET_OPERATOR 或登录态缺失）/ 3 实例不可达。卸载态因 facet/index.js:712 的 SPA 兜底当前是 200 外壳，探针须按「宿主摘面」判据（body 不是插件 JSON）而不是按 404 判，直到 ac-pad-2 的 BLOCKED 解除。"
}
```

`state` 只能是 `probe_only`（探针脚本还没写）；写探针之前不许填 `electrified`——闸
`check_chain_probes.py` 会核「探针存在 + 读者存在 + 读者最近成功」。

## 没做的事（按指令）

- **没有 commit / 没有合并 main**：tide 结算本回合。
- **归档（`openspec archive`）没做**：归档是合并后的收尾步；`openspec validate audit-ledger-plugin --strict`
  已 exit 0，归档命令留给主理人：`openspec archive audit-ledger-plugin --yes`。
- **没跑全量测试**：本机 8GB。受影响的两个单文件已跑（8 + 29 全绿），全量交 CI。
- **没跑 `facet plugin list` CLI**：`facet/cli` 依赖 `better-sqlite3` 等，工作树无 `node_modules`。
  测试里断言的是 CLI 读的同一份投影（`host.list()` 的 `id/packId/state/routes/surfaces`）。
