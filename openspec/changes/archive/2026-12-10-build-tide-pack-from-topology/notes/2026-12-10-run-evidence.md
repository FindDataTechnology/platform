# 2026-12-10 本轮实现证据（backlog-1796888163453）

分支：`paas-tide/topology-doc`（本树，基线 `ba3e98b0f`）+ `fleet-packs/tide/pack-topology`（未提交，Tide 结算）。
跑法全程带 `PAAS_ROOT=<含 server/tide-topology.js 的 paas 检出>`；本机 `/Users/chengsishi/finddata/paas` 没有
`server/tide-topology.js`，故用本树 `paas-tide-topo`。

## 头号发现：本 change 的三条前提在当前基线都不成立

| proposal/design 的前提 | 2026-12-10 实测 | 证据 |
| --- | --- | --- |
| manifest 是 `supervisor/[]`（真跑形态），template 是 `pipeline/5 边` → 漂移 | **两边都是 `pipeline/5 边`**，`--check` 绿 | 见下 §1 |
| `cast_fleet_template.py --check` → `drifted keys = ['fleet']` | `CHECK OK`（无 drift） | 见下 §1 |
| `tide-topology.test.js` 6/6 绿 | **2 绿 / 4 红**（基线 `ba3e98b0` 原文件） | 见下 §5.2 |

来源：`fleet-packs` 的 `3a10ebb`（2026-12-06 `roles v3 / fleet v5`）把两个包按 **persona-only** 重铸并公开上架；
tide-v2 的 supervisor 形态与「逐岗 `resources.mcpTools` 收窄」只活在 `tide/pack-v2` / `impl/tide-pack-gate`
那条分支上，从未并入本线。本 change 的文档是在那条分支的形态下写的。

因此 **闸一旦接上，本仓 tide 编制就会被拒铸**——而这是真判据，不是误伤：roles v3 的 manifest 自己写着
「工具面引用 fd-memory 五件，逐岗经 `resources.mcpTools` 收窄」，数据却六个岗都不声明，
于是每个岗都拿到包级全量 `fd-memory`（含 `memory_handoff_begin` / `memory_handoff_accept`）——
正好撞上 `TIDE_ROLE_TOOLS` 的「除合并岗外谁都不许有 handoff 工具」。这是**已上架包承诺与数据不符**，
不是闸太严。

## §1 漂移基线（真跑）

```
$ python3 -c "import json;print(json.dumps(json.load(open('tide/tide-coding-fleet/manifest.json'))['fleet']['orchestration'],ensure_ascii=False))"
{"mode": "pipeline", "edges": [{"kind": "handoff", "from": "tide-dispatch", "to": "tide-proposer"},
 {"kind": "handoff", "from": "tide-proposer", "to": "tide-implementer"},
 {"kind": "handoff", "from": "tide-implementer", "to": "tide-reviewer"},
 {"kind": "handoff", "from": "tide-reviewer", "to": "tide-verifier"},
 {"kind": "handoff", "from": "tide-verifier", "to": "tide-steward"}]}
# template.json 同一份（逐字段相等）
$ python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check
  skill redline scan: OK（无红线命中）
CHECK OK: manifest.json 与铸造结果逐字段一致
```

结论：1.2 的「回写 supervisor」**不是修漂移，而是换形态**（pipeline → supervisor 是运行时分派语义变更：
supervisor 给全队 all→all dispatch 权，pipeline 靠声明链）。1.2/1.3 因此不由本轮替用户拍板，见 BLOCKED。

## §2 铸造前置接线（真跑）

`fleet-packs/tooling/cast_fleet_template.py`

- `:315` `TIDE_SIGNATURE_ROLES` 六元组
- `:323` `_paas_root()`——`PAAS_ROOT` 优先，默认留历史路径
- `:328` `_tide_signature()`——能读 paas 就以 `TIDE_PERMISSION_ROLES` 为准（正则解析），读不到用本地副本
- `:346` `_fleet_member_refs()`
- `:355` `run_tide_topology_prevalidation()`——集合**相等**才判；roles 缺文件 / node / paas 任一缺失 → `SystemExit`
- `:430` 接进 `run_prevalidation`（`parseFleetTemplate` 之后、`validatePackManifest` 之前）
- `:25` §4 执行点写进模块 docstring（`tooling/README.md` 不在本轮白名单）

真实编制数据上的判定（临时树副本，不动仓内产物）：

```
$ PAAS_ROOT=…/paas-tide-topo python3 tooling/cast_fleet_template.py $T/tide/tide-coding-fleet --repo-root … --no-registry-check
  parseFleetTemplate: OK
cast ROLLED BACK -> …/manifest.json（原文件已还原）
validateTideTopology FAIL: TIDE_SKILL_MISSING roles pack must declare 'tide-openspec-workflow' with full SKILL.md content (frontmatter name+description)（另有 16 条：TIDE_ROLE_SKILL_MISSING×6, TIDE_ROLE_MCP_TOOLS_REQUIRED×6, TIDE_IMPLEMENTER_SERVING, TIDE_HARNESS_NOT_DECLARED, TIDE_FLEET_MODE, TIDE_FLEET_HANDOFF_FORBIDDEN）
exit=1
```

产物回滚、错误码点名、`--check` 之外的路径确实过了 prevalidation——三件事都成立。

岗位包（roles）不受影响（无 fleet 段 / 非六岗 → 显式 SKIPPED 后照常铸造）：

```
  parseFleetTemplate: SKIPPED（岗位包无 fleet 段）
  validateTideTopology: SKIPPED（非 tide 编制：成员 ref 集合 ≠ 六岗）
  validatePackManifest: OK (✓ manifest.json (skills 0 / mcp 1 / agents 6))
exit=0
```

## §3 负向自证（7 臂全绿）

```
$ PAAS_ROOT=…/paas-tide-topo python3 scripts/test_tide_build_gate.py
1. 本仓当前模板（pipeline + 5 边）被判红，且两个错误码都点名。 ... ok
2. §1.2 形态 + 注入一条 handoff 边：点名错误码、产物原字节回滚。 ... ok
3. 同一份不注入：绿——证明上面那一红是真判据，不是恒红。 ... ok
4. 岗位包少 duty 工具面：判红并点名——roles 侧判据没有为绿放水。 ... ok
5. 命中六岗特征但 paas 不可用：拒绝铸造，不得 SKIPPED 放行。 ... ok
6. 成员 ref 集合不是六岗：拓扑步显式 SKIPPED，不误伤普通舰队模板。 ... ok
7. 本仓 tide 编制自身不得漂移（template 是单一手写源，manifest 只派生）。 ... ok
Ran 7 tests in 6.8s
OK
```

臂 2/3/4 的 template 是「§1.2 落盘之后」的形态（`supervisor` + 0 边），臂 1 专门判**当前真形态**；
roles 侧另建**声明齐全**的 fixture（六岗 `resources` + 实施岗 `serving`）。fixture 只补声明面，
persona/description 全部照抄仓内岗位包。

## §4 漂移检查执行点

写进 `tooling/cast_fleet_template.py:25` 的模块 docstring：改 tide 编制后 MUST 跑
`--check` 且绿；它不是 `publish_pack.py` 的一环（发布流程不跑派生对拍），执行点是
`scripts/test_tide_build_gate.py` 的臂 7（随自测跑，不靠人记得）。
未接 `scripts/check_meta_line_all.sh`：那份 run 列表不在本轮白名单（改动面外）。

## §5 验收复跑

- 5.1：§1 基线见上（`CHECK OK`）；§3 七臂全绿。✅
- 5.2：**不成立**。`node --test server/tide-topology.test.js` → 9 tests / 5 pass / 4 fail；
  其中 4 红是基线上就红的（用 `ba3e98b0` 原文件跑同一套件复现：6 tests / 2 pass / 4 fail），
  本轮新增的 3 条 reader 测试全绿。基线证据见下：

```
$ git show ba3e98b0:server/tide-topology.{js,test.js} → 隔离目录 → node --test
✖ real tide packs validate: 6 roles, 3 runtime presets, supervisor, 0 handoffs
✔ red: re-adding one handoff edge is rejected
✖ red: dropping the workflow skill from a role is rejected
✖ red: widening a tool outside the pack allowlist is rejected
✖ red: pipeline mode and undeclared harness are rejected
✔ red: a role mapped into two runtime presets breaks the collapse
ℹ tests 6  ℹ pass 2  ℹ fail 4
```

- 5.3：`openspec validate build-tide-pack-from-topology --strict` → `Change 'build-tide-pack-from-topology' is valid`。✅

## BLOCKED 与解除条件

**B1（§1.2，P0）— `tide-coding-fleet/template.json` 的形态切换要用户拍板。**
两仓数据现在自洽（pipeline/5 边），改 supervisor/[] 是**运行时语义变更**（all→all 分派权），
不是消除漂移；且改完仍不能铸（B2 未解），仓内验收者在 `--check` 之外看不到任何改善。
解除：明确裁定「tide 舰队走 supervisor/0 边」，则改 `template.json` 一行 + 用铸造器重出
`manifest.json` + 复跑 `--check`（预计 `CHECK OK`）。该 JSON 也不在本轮白名单内。

**B2（§3.2/§5.2，P0）— roles v3 缺逐岗声明，闸在真实数据上不可能绿。**
解除：在 `tide/tide-coding-roles/template.json` 给六岗补回
`resources.skills: ["tide-openspec-workflow"]` + `resources.mcpTools: {fd-memory: <duty 面>}`、
给实施岗补 `serving: {protocol:"a2a", harness:"claude-code"}`，并把 `tide-openspec-workflow`
的 SKILL.md 正文放回 `skills[]`（现只存在于 `tide/pack-v2` 分支），重铸 roles；
再解 B1 后重铸 fleet。**该文件不在本轮白名单**，且等于把已上架的 persona-only 形态改回声明面，
属产品裁定，不由本轮代做。
注：`server/tide-topology.js` 的判据**未改**（change Non-Goal）——不能靠放宽判据换绿。

**B3（§4.1）— `tooling/README.md` 不在本轮白名单。**
解除：把 `cast_fleet_template.py:25` 那段原样贴进 `tooling/README.md` 一节即可（定稿文字已写好）。

**B4（§3.0）— 本轮不提交。**
按 Tide 纪律「Do NOT git commit / Do not search…」结算由 gate 做，故 tasks 3.0 的两仓分支+commit 引用待提交后回填。
工作区：`fleet-packs`（`tide/pack-topology`，2 文件 +1 新文件）、`paas-tide-topo`（`tide/topology-doc`，2 文件）。

## 本轮改了哪些文件

fleet-packs（`tide/pack-topology`）：
- `tooling/cast_fleet_template.py`（+116/-2）
- `scripts/test_tide_build_gate.py`（新增，7 臂）

paas（`tide/topology-doc`）：
- `server/tide-topology.js`（+44：`TIDE_PACK_DIRS` / `tidePackPaths` / `readTidePackInputs`）
- `server/tide-topology.test.js`（+3 臂 / `FP_PACKS_ROOT` 支持）

未动：`tide/tide-coding-fleet/{template,manifest}.json`、`tide/tide-coding-roles/*`、`tools/README`、
`scripts/check_meta_line_all.sh`（皆在本轮白名单外，且 B1/B2 属用户裁定）。
