# 真导出与技能实查证据（2026-12-11）

分支 `tide/blueprint`，基线/HEAD `f0e4d93f120a1e68c8690452d096cfdd16d3122d`。
本机 8GB：不 build、不跑全量；下列命令全部在本机实跑，输出为原文摘录。

## 一、先说一个存量缺陷：live base 直导在基线就是红的

`node scripts/plaza-export.mjs --base https://facet.finddatatech.cloud --site-base https://agent.finddatatech.cloud --out /tmp/plaza-bp-live`
在**本分支**得到（G3 判红、零产物）：

```
G3 materials/mcp-artx-lane-z70l4xna.md: MCP tool surface incomplete (0/1)
G3 materials/mcp-artx-ref-lb.md: MCP tool surface incomplete (0/2)
```

用 `git archive f0e4d93` 解出**基线副本**（零改动）跑同一条命令，输出逐字相同：

```
G3 materials/mcp-artx-lane-z70l4xna.md: MCP tool surface incomplete (0/1)
G3 materials/mcp-artx-ref-lb.md: MCP tool surface incomplete (0/2)
```

两条 depth 端点实测：

```
$ curl -s https://facet.finddatatech.cloud/api/mcp-catalog/artx-lane-z70l4xna
{"error":"Server not found"}
$ curl -s https://facet.finddatatech.cloud/api/mcp-catalog/artx-ref-lb
{"error":"Server not found"}
```

结论：这是**上游注册表与详情面不一致**（列表声明 toolCount 1/2、详情 404），不是本 change 的回归；
G3 拦下它是对的。修它属另一条 change（改上游数据或详情面），本 change 不放宽任何闸。

## 二、真导出（同一套闸，材料面用 live 回放）

为了让三新物种走完整管线并在 1072 基线上量出计数，把 live 生产的 1072 条材料（`https://agent.finddatatech.cloud/catalog.json`，
`count 1072`、`categoryEnumVersion 1`）与**本仓真实三源**投影出的 36 条合并成回放基座，再跑导出器的
`--allow-stale --previous` 通道（该通道就是为「材料面冻结、其余照跑」设计的，`stale:true` 如实标在产物里）：

```
$ node scripts/plaza-export.mjs --base http://127.0.0.1:9 --site-base https://agent.finddatatech.cloud \
    --out /tmp/plaza-bp-out --allow-stale --previous /tmp/prev/catalog.json
plaza-export OK: 1108 materials (packs 162 / skills 112 / mcp 32 / facades 33 / official-data 733
  / components 9 / domains 15 / capabilities 12 / tools 616), stale=true, as of 2026-12-10
```

1072 + 9 + 15 + 12 = **1108**。产物：`catalog.json` / `counts.json` / `llms.txt` / `llms-full.txt` /
`infrastructure.md` / `marketplace.json` / `snapshot.json` / `materials/`（1108 页）。

计数与源文件逐项对拍（`/tmp/plaza-bp-out/catalog.json` × 三个源文件）：

```
source files: {"components":9,"publicDomains":15,"totalDomains":16,"capabilities":12}
catalog counts: {"packs":162,"skills":112,"mcpServers":32,"facades":33,"officialData":733,
                 "components":9,"domains":15,"capabilities":12,"tools":616}
equal: true
```

domain 是 16 域里排除 1 个 `visibility:internal`（实际是 **yizuo-platform**，不是 design.md 写的
gateway-m2m —— 该域已不存在），故 15；`categoryEnumVersion` 1→2，`categories` 追加三物种后为

```
["pack","skill","mcp","facade","official-data","component","domain","capability"]
```

三处机器面同计数（`llms.txt` / `infrastructure.md` 与 `counts.json` 的 9 / 15 / 12 一致）：

```
Components (9)
Business domains (15 public)
Capability axes (12)
| component | 9 | 范式组件（facet-components 的 capability index） |
| domain | 15 | 公开业务域（internal 域不入册） |
| capability | 12 | 平台能力轴 |
| pack | 162 | 可安装的功能集快照 |
```

三物种抽样（形状齐备，五语槽位与 as-of 都在）：

```
component: component:data-table  missing=[]  locales=5  asOf=1.0.0
domain:    domain:serious-text   missing=[]  locales=5  asOf=2026-12-06T10:23:14+00:00
capability: capability:data-intelligence missing=[] locales=5 asOf=2026-12-01
```

`counts.json` 的 `blueprint` 键**常在不省**：本次回放没有跑投影，故为 `null`（`stale:true` 同时标着材料面
冻结）；fresh/fixture 跑则带 `{sources, excludedInternal, localeFallbacks}`。这样读方不必按模式分支。

## 三、技能实查（客户场景：带筛选列表的管理页）

按 `tide-platform-map` 第三节命令原样跑：

```
$ curl -s https://agent.finddatatech.cloud/catalog.json | jq '{count, categoryEnumVersion, counts}'
{"count":1072,"categoryEnumVersion":1,...}                    # live 仍是 v1：三物种尚未上生产

$ jq '{count, categoryEnumVersion, counts}' /tmp/plaza-bp-out/catalog.json
{"count":1108,"categoryEnumVersion":2,"counts":{...,"components":9,"domains":15,"capabilities":12}}
```

component 物种命中（`data-table` / `filter-bar` / `master-detail` 三条都在，且都带 guidePath）：

```
component:data-table	schemas/data-table.schema.json	A resource collection (keys, models, services, audit rows) with more than ~10 rows.
component:master-detail	schemas/master-detail.schema.json	A collection where reading one record is as common as scanning the list.
component:filter-bar	schemas/filter-bar.schema.json	A list with two or more filters, at least one of them non-text.

component:data-table	docs/for-agents/data-table.md
component:master-detail	docs/for-agents/master-detail.md
component:filter-bar	docs/for-agents/filter-bar.md
```

capability-index 命中（技能第二节原命令）：

```
$ jq -r '.components[] | [.id, .schemaPath, .guidePath] | @tsv' packages/facet-components/schemas/capability-index.json
data-table	schemas/data-table.schema.json	docs/for-agents/data-table.md
master-detail	schemas/master-detail.schema.json	docs/for-agents/master-detail.md
...
```

指南的 "When to use" 首句（`filter-bar`）：

```
- A list with two or more filters, at least one of them non-text.
- Filters must be shareable as a URL.
```

domain / capability 也各出真实命中：

```
domain:serious-text	public	2026-12-06T10:23:14+00:00	Legal and government text search often returns keyword hits
capability:data-intelligence	web	Open data sources land in one semantic schema
capability:crawl-platform	internal	A crawl runtime that goes live from a per-source manifest
```

外部技能货架那条源按技能写的「先探活」实测为 404（`https://facet.finddatatech.cloud/api/extensions/external/search`
部署版本无此路由），技能正文已写「非 200 就如实说这条源不可用」，与实况一致。

## 四、单测与校验

```
$ node --test scripts/test-plaza-export.mjs
ℹ tests 41  ℹ pass 41  ℹ fail 0

$ node --test scripts/test-supply-catalog-projections.mjs
ℹ tests 14  ℹ pass 14  ℹ fail 0

$ node --test scripts/test-supply-catalog-facade.mjs   # 与上一文件合并跑
ℹ tests 25  ℹ pass 25  ℹ fail 0

$ openspec validate platform-blueprint-catalog --strict
Change 'platform-blueprint-catalog' is valid        # rc=0

$ node openspec/changes/platform-blueprint-catalog/pack-payload/apply-roles-skills.mjs --check
OK: manifest already carries the payload             # rc=0（幂等）
```

`scripts/test-supply-catalog.mjs` 需要 express，本机无 node_modules 跑不了，交 CI（改的只是枚举断言
「十物种 v4」）。

## 五、留给主理人的手势

- `openspec/specs/` 的 sync 与 `openspec archive` 属主理人：本岗只跑 `validate --strict`，不动主 specs、不归档。
- live base 的两条坏 MCP depth 需另立 change 修上游；修好前生产 catalog.json 会停在 v1 / 1072。
