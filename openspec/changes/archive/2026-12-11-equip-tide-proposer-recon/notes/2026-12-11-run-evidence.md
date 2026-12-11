# equip-tide-proposer-recon — 实施证据（2026-12-11）

岗位：实施岗（tide/equip-proposer）。基线 `a35ce5a29`。**未提交、未合并、未动生产 tag**——
按 Tide 纪律本轮由 gate 结算。

本 change 是**跨仓成对交付**（同 `2026-12-10-build-tide-pack-from-topology` §3.0 的先例）：

| 仓 | 检出 | 分支 | 本轮形态 |
|---|---|---|---|
| paas | `paas-tide-equip-wt` | `tide/equip-proposer` | 源码 + 单测，未提交 |
| fleet-packs | `~/finddata/fleet-packs` | 共享树（`tide/pack-v2`） | 两 pack 的 manifest/template，未提交 |

## 1 改了什么（逐文件）

### paas 侧

`server/tide-topology.js`
- `:38-39` 新增 `TIDE_MEMORY_SERVER = "fd-memory"` / `TIDE_MEMORY_TOOLS`：把「证据义务」钉到**记忆服务器**上。
- `:52` `TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch`（其余五岗一字未动）。
- `:126` `validateTideTopology({... roleTools = TIDE_ROLE_TOOLS})`：duty 矩阵可注入（与既有 `runtimePresets`
  同一手法），这是「只改一处必红 / 两处齐才绿」能被测出来的唯一缝。
- `:162-163` 新增：六个岗必须绑 `fd-memory`（否则「保留 memory_query」可被「干脆不绑记忆」空过）。
- `:180` 策略查表走注入的 `roleTools`。
- `:185-192` 「must keep memory_query/memory_read_page」**收窄到记忆服务器**——原实现在 per-server 循环里，
  一旦某个岗多绑一个 server（fetch），就会被要求在该 server 上带 memory_query，必红。

`server/tide-topology.test.js`
- `:6` 引入 `TIDE_ROLE_TOOLS`；`:46-49` 原「六岗 skills 必须只有 openspec 一件」改为「都含 openspec」。
- `:273-381` 新增 6 例：真包绿 / 只改 manifest 红 / 只改 topology 不误报 / fetch 不得外溢到别岗 /
  记忆义务不被空过 / 三件技能内联且只有 proposer 引用 / proposer 工具面边界负例。

### fleet-packs 侧

`tide/tide-coding-roles/manifest.json`
- `skills[]` +3：`tide-recon-web` / `tide-recon-github` / `tide-blueprint-map`（正文见本 change `pack-payload/skills/`）。
- `mcpServers[]` +1：`{registryName: "eco-mcp-fetch", allowTools: ["fetch"]}`。
- `tide-proposer.resources.skills` +3（保留 `tide-openspec-workflow` → 共 4 件）。
- `tide-proposer.resources.mcpTools` +1：`eco-mcp-fetch: ["fetch"]`。
- `tide-proposer.resources.mcpServers` +1：`eco-mcp-fetch`——**change 文本没写这条**，缺它声明是死的（见 F2）。

`tide/tide-coding-fleet/template.json`（真源）→ 重铸 `manifest.json`（派生）
- proposer `kpiSlots[]` +1：`{key: "external_evidence_cited", label: "外部证据引用", unit: "条"}`。
- proposer `cadence.promptTemplate`：读蓝图指向 `tide-blueprint-map`，新增「每条外部断言带出处…无出处按不可用」，
  `report_status` 增「external_evidence_cited 如实报数（0 是合法值）」。

`tide/tide-coding-roles/template.json`、`tide/tide-coding-fleet/template.json`
- `version 0.1.0 → 0.2.0`（lineage 标记；**产物 manifest 没有 version 字段**，真实版本递增由 publish 指派，见 F3）。

## 2 命令与真实输出

### 2.1 单测红 → 绿（受影响的单文件）

基线（未改任何东西）：`node --test server/tide-topology.test.js` → `tests 15 / pass 15 / fail 0`。

改完代码、**未改 pack**（红）：
```
✖ real packs: the proposer holds fetch and the widened pair is green
✖ red: the manifest declares fetch while the topology face was not widened
✖ red: fetch leaves the proposer lane only — another role may not bind it
✖ pack: the three recon skills are inlined and only the proposer binds them
✖ pack: the proposer's tool face stays inside the boundary the change drew
ℹ tests 22 / pass 17 / fail 5
```
（纯单测两例——「只改 topology 不误报」「记忆义务不被空过」——在红状态即已绿：它们不依赖 pack。）

pack 改完（绿）：
```
ℹ tests 22 / suites 0 / pass 22 / fail 0 / cancelled 0 / skipped 0
```

### 2.2 技能正文红线扫描（task 1.1/1.2/1.3 的 verify）

```
tide-blueprint-map.md: lines=49 hits=0
tide-recon-github.md: lines=50 hits=0
tide-recon-web.md: lines=45 hits=0
TOTAL HITS: 0
```
（扫描器：`fleet-packs/scripts/skill_redline_scan.py::scan_text`，即铸造前置用的同一支。）

`git ls-remote` 实跑（task 1.2 要求「至少 ls-remote 一条实跑过」）：
```
$ git ls-remote --heads origin | head -5
b90e0cd67580bcba7edc32afa432e2956c488dd1  refs/heads/feat/catalog-input-snapshot
b348a5948dac0c09644ec021c3c635e0e1e8ac96  refs/heads/fix-erp-fleet-runtime-missing
472e7459826b9af9dfd23c5e019bcbe38a11c941  refs/heads/fix-meta-line-gate-baseline
70d2f473028fd7127fb4b2cb91b9362f367b5eb2  refs/heads/fix-meta-line-gate-baseline-2
64582360de375e72126352c2bcb23bd6f55f311e  refs/heads/fix/hotel-pack-wire-allowtool
rc=0
```
`gh` 在盘：`gh version 2.90.0 (2026-04-16)`。

蓝图路径存在性：
```
$ python3 -c "import json;print(sorted(json.load(open('blueprints/ontology-builder/blueprint.json')).keys()))"
['_casting','acceptance','agents','board','boundary','dataSources','fleet','i18n','mcpServers','monitoring']
```
（技能正文引用的 `blueprints/ontology-builder/blueprint.json` 与 `blueprints/schema.md` 均在盘。）

### 2.3 pack 校验（task 2.1/2.2/5.3）

```
$ python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py --paas <本 worktree> --no-live \
    fleet-packs/tide/tide-coding-roles/manifest.json
validator: real validator (<worktree>/lib/pack-manifest.js)
  ! allowTools 未校验（读面不可用） [mcpServers[0].allowTools]
  ! allowTools 未校验（读面不可用） [mcpServers[1].allowTools]
✓ manifest.json (skills 4 / mcp 2 / agents 6)
rc=0
```
```
$ … fleet-packs/tide/tide-coding-fleet/manifest.json
✓ manifest.json (skills 0 / mcp 1 / agents 0)
rc=0
```
`module_bad_skill_ref` 未触发（rc=0 即证明：proposer 引用的 4 件全在 pack 自己的 `skills[]` 里）。

其余五岗逐字段对拍（HEAD vs 现在）：
```
role                 | mcpTools identical to HEAD | skills identical to HEAD
tide-dispatch        | True                       | True
tide-implementer     | True                       | True
tide-reviewer        | True                       | True
tide-verifier        | True                       | True
tide-steward         | True                       | True
tide-proposer        | False                      | False
non-proposer roles that changed: 0
```

### 2.4 topology 双处一致（task 3.1/3.2）

真包（重铸时的铸造前置闸自己跑出来的）：
```
$ PAAS_ROOT=<本 worktree> python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --no-registry-check
  skill redline scan: OK（无红线命中）
  registryName check: SKIPPED（--no-registry-check；未取得在册表）
cast -> …/tide/tide-coding-fleet/manifest.json
  parseFleetTemplate: OK
  validateTideTopology: OK（六岗 / 三预设 / harness 已验证 / 0 handoff；0 条告警）
  validatePackManifest: OK (✓ manifest.json (skills 0 / mcp 1 / agents 0))
cast rc=0
```
模板/派生对拍：
```
$ … cast_fleet_template.py tide/tide-coding-fleet --check --no-registry-check
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
```

夹具双书的「红」臂（见 2.1 红状态三例，均点名 `tide-proposer` 的 `'fetch'`）：
```
✖ red: the manifest declares fetch while the topology face was not widened
✖ red: fetch leaves the proposer lane only — another role may not bind it
```

### 2.5 cadence / KPI（task 4.1/4.2）

重铸 diff（`tide/tide-coding-fleet/manifest.json`，与 template 同步）：
```
+ "key": "external_evidence_cited", "label": "外部证据引用", "unit": "条"
- "promptTemplate": "本回合立账：读蓝图与产品上下文 → …"
+ "promptTemplate": "本回合立账：按 tide-blueprint-map 技能读蓝图与产品上下文 → …每条外部断言带出处（URL / gh 输出 / 蓝图条目路径），无出处的断言按不可用处理 → …"
```

### 2.6 openspec 严格校验（task 5.4 前半）

```
$ openspec validate equip-tide-proposer-recon --strict
Change 'equip-tide-proposer-recon' is valid
rc=0
```

### 2.7 eco-mcp-fetch 可达性（task 2.3）

```
$ curl -sS -o /dev/null -w "http=%{http_code} time=%{time_total}" --max-time 10 \
    https://mcp.finddatatech.cloud/eco-mcp-fetch/mcp
http=401 time=0.252654
```
本机**没有**该网关的 token（环境里只有 `OPENCLAW_GATEWAY_TOKEN`，属于另一套网关，未挪用）。
⇒ 记录不可达（401 / 无 token），按 design Open Question 的约定：技能降级路线（curl 经 proxy / 会话层 WebFetch）
为主，MCP 引用保留但不作为验收依赖。`tide-recon-web` §三 已写明这条降级。

## 3 发现（需要调度岗/主理人拍板的都在这里）

**F1（既有，非本变更引入）`tide-coding-roles/template.json` 早已废弃。**
`cast_fleet_template.py tide/tide-coding-roles --check`：
- 基线：`CHECK FAIL: drifted keys = ['agents', 'skills']`（template 里 `skills: []`、agents 无 resources/serving）
- 本轮后：`CHECK FAIL: drifted keys = ['skills', 'mcpServers', 'agents']`

roles 包的 manifest 是手维护的真源，template 是僵尸；仓内**没有**任何闸看 roles 的漂移
（`scripts/test_tide_build_gate.py:257` 只对 `FLEET_DIR` 跑 `--check`）。本轮**不**回填 roles template——
那会把三件技能正文与六个资源的第二份副本写进一个没人用、且缺 i18n 的文件，只会多一处漂移面。建议另立一条小 change
（要么删 template.json，要么把它变成真派生源）。

**F2（change 文本缺口，已在本轮补上）`resources.mcpServers` 是逐岗物化名单。**
`lib/pack-manifest.js:857 effectiveMcpTools` 按 `agent.resources.mcpServers` 过滤；只写 `mcpTools` 而不写
`mcpServers` 时，该 server 对 agent 不生效——测出来的（`✖ pack: effectiveMcpTools is the declared set`）。
tasks 2.2 原文本只提 `mcpTools`，本轮 applier 一并补 `mcpServers`。审核岗请按「两处都改」验收。

**F3 cast 的在册校验是 fail-closed，本机无法补齐。**
不带 `--no-registry-check` 时：`registryName check FAIL: 未取得在册 MCP 表（设 MARKET_REGISTRY_TOKEN 或
FD_REGISTRY_SERVERS_JSON 快照）… fail-closed`。本轮用 `--no-registry-check` 离线铸造并在输出留痕；
发布前必须由持 token 的一方重铸一次（或提供快照）。另：`parseFleetTemplate` 需要 paas 检出带 `node_modules`
（本 worktree 无），本轮用「临时软链 `paas/node_modules` → 跑 → 立刻删」的办法，已确认删除干净。

**F4（spec 文本 vs 仓内事实）蓝图没有 `scenes` / `pillars` / `roles` 这三个键。**
`fleet-packs/blueprints/*/blueprint.json` 的真字段是 `boundary / dataSources / fleet{members,orchestration} /
board / monitoring / acceptance / agents[] / mcpServers / skills / kind / i18n`（权威：`blueprints/schema.md` v2）。
`tide-blueprint-map` 按**真字段**写，并在正文里点明「不存在的键读出来是 undefined，不要据此断言缺段」。
task 1.3 的字面表述（boundary/scenes/agents/roles/pillars）按实际字段落地，请审核岗按此口径放行。

**F5（跨簇同文件冲突）`fleet-packs` 共享树在我开工前就脏了。**
`tide/tide-coding-roles/manifest.json` 里有另一簇（`acp-readonly-role-tool-face`）未提交的 `toolFace` 六条改动。
本轮 applier 是「读-改-写、只加自己的键」且带护栏（别岗若也绑 fetch 就拒写），六条 `toolFace` 原样保留；
提交时**必须按 hunk 拆**：`toolFace` 六行进 acp 那簇，`skills/mcpServers/proposer resources` 进本簇。
建议后续每簇各开 fleet-packs worktree，别再共用脏树。

**F6 真机验收（5.1）在本机做不了。** 需要 ignite 一个 proposer 成员并让它真跑一轮（LLM + fleet 运行时），
8GB 本机不具备条件。解除条件与判据见 tasks 5.1。
> **2026-12-11 补记**：5.1 已用「绑定 pack manifest 的 proposer persona + 4 件技能、由本会话 agent 执行」的方式真跑一轮，
> 产出与命令见 `notes/recon-run-2026-12-11.md`（未 ignite fleet 运行时）。

## 4 复跑清单（审阅者照抄即可）

```bash
# 1) 单文件单测（本机唯一允许的测试粒度）
cd ~/finddata/paas-tide-equip-wt && node --test server/tide-topology.test.js

# 2) 技能正文红线（三件，零命中）
cd ~/finddata/fleet-packs && python3 - <<'PY'
import sys,pathlib; sys.path.insert(0,'scripts')
from skill_redline_scan import scan_text
d=pathlib.Path.home()/'finddata/paas-tide-equip-wt/openspec/changes/equip-tide-proposer-recon/pack-payload/skills'
for p in sorted(d.glob('*.md')):
    h=scan_text(p.read_text(),file=p.name,field='content',name=p.stem)
    print(p.name,'lines',len(p.read_text().splitlines()),'hits',len(h))
PY

# 3) 两 pack 校验（需 paas 检出带 node_modules；临时软链后即删）
cd ~/finddata/fleet-packs
ln -s ~/finddata/paas/node_modules ~/finddata/paas-tide-equip-wt/node_modules
python3 ~/.agents/skills/facet-pack-builder/scripts/validate_manifest.py --paas ~/finddata/paas-tide-equip-wt --no-live \
  tide/tide-coding-roles/manifest.json tide/tide-coding-fleet/manifest.json
rm -f ~/finddata/paas-tide-equip-wt/node_modules

# 4) 重铸对拍（template 是单一手写源）
PAAS_ROOT=~/finddata/paas-tide-equip-wt python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check --no-registry-check

# 5) 四语覆盖
python3 scripts/check_locale_coverage.py

# 6) 严格校验
cd ~/finddata/paas-tide-equip-wt && openspec validate equip-tide-proposer-recon --strict
```
