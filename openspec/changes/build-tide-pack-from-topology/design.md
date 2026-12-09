# Design

## Context

实测形状（2026-12-09，`fleet-packs/tide/` 与 `paas-tide/`）：

- 手写源：`tide-coding-fleet/template.json`（264 行，`agents`+`fleet`+`console`+`monitoring`+`memory`+`mcpServers`+`_casting`）、`tide-coding-roles/template.json`（88 行）；壳字段 `cast.json`；产物 `manifest.json` 由 `tooling/cast_fleet_template.py::build_manifest` 派生。
- **漂移（已测）**：`template['fleet.orchestration'] = {mode:"pipeline", edges:[5 handoff]}`，`manifest['fleet.orchestration'] = {mode:"supervisor", edges:[]}`；`cast_fleet_template.py --check` → `drifted keys = ['fleet']`。来源：`tide-v2-task-lease-acp-workers` task 5.2 只改了 manifest.json，没回写 template.json。
- 拓扑闸：`server/tide-topology.js::validateTideTopology({rolesManifest, fleetManifest})` 检查六岗/三预设/harness/0-handoff/编排连通；单测 6 全绿（对当前 manifest 跑 → `ok:true, errors:0`）。本 change 立项时（2026-12-09）grep 全仓，它没有生产调用方（只命中自己的 test）。本 change 把它接进铸造前置——**这是新增的一个消费点，不声称唯一**：`add-blueprint-scaffold` 提案（另一分支）在生成期也调它，两处入口不同、互不冲突。
- 铸造前置：`cast_fleet_template.py::run_prevalidation` 跑 `parseFleetTemplate`（python→node 调 paas）+ `validatePackManifest`（facet-pack-builder wrapper）+ skill redline scan。**没有 tide 语义步**。

## Goals / Non-Goals

**Goals:** ①把既有漂移修回单一真源；②把 `validateTideTopology` 接进铸造前置，tide 编制在铸造前被判；③一条负向对照证明闸真会红；④漂移 `--check` 有文档化调用点。

**Non-Goals:** 不重造 blueprint 产线（那条在 `add-blueprint-scaffold` 提案，另一分支）；不给 `validateBlueprint` 加 tide kind；不改 `validateTideTopology` 的判据本身；不改六岗职责契约（`tide-coding-fleet` spec 不动）。

## Decisions

### D1. 先修漂移，让 template 成为单一手写源。

把 `template.json` 的 `fleet.orchestration` 回写成 `{mode:"supervisor", edges:[]}`，与 `manifest.json` 对齐（manifest 是真跑形态：tide-v2 把六岗从运行时六回合压成 conductor/worker/gate）。判据：修改后 `cast_fleet_template.py --check` 对 `tide-coding-fleet` 输出无 drift。

替代方案（改 manifest 回 pipeline）被否：supervisor 是运行时要的形态，回退即方向倒退。

### D2. 铸造前置加 tide 语义步，复用既有 python→node 调用模式。

`run_prevalidation` 里，当 `fleet_dir` 名或内容命中 tide 编制特征（如 `fleet.members` 的 ref 集合 == `TIDE_PERMISSION_ROLES` 六元组，或目录在 `tide/` 下）时，额外跑：

```python
script = (
  "import {validateTideTopology} from './server/tide-topology.js';"
  "import {readFileSync} from 'node:fs';"
  "const roles=...; const fleet=...; console.log(JSON.stringify(validateTideTopology({rolesManifest:roles,fleetManifest:fleet})));"
)
```

roles manifest 取 `tide-coding-roles/manifest.json`（同仓兄弟目录）。失败即 `SystemExit(f"validateTideTopology FAIL: {code}")`，与既有 `parseFleetTemplate FAIL` 同形态。

- **为什么复用 python→node 先例而非在 paas 起新 CLI**：`run_prevalidation` 已用这条通道调 `parseFleetTemplate`，加一步是同一依赖，不引入第二执行宿主。
- **为什么判据要限「tide 编制特征」而非只按目录名**：目录名可被任意模板占用，按内容特征（六岗 ref 集合 **相等**——`== TIDE_PERMISSION_ROLES` 六元组，不是 superset，否则含六岗+额外岗的模板会误判）判才不会误伤其它舰队模板。特征不命中就跳过（SKIPPED，与既有「无 fleet 段 SKIPPED」同约定）。
- **SKIPPED 对 tide 编制是 blocking，不是放行**：普通模板因「无 tide 特征」而 SKIPPED 合法；但**命中 tide 特征之后**若因 node/paas 缺失导致闸跑不起来，铸造 MUST 拒绝（fail-loud「无法验证 tide 编制」），MUST NOT 以 SKIPPED 静默放行——否则缺 node 的铸造机正好复现本 change 要消灭的「静默回退编制」。

### D3. 负向对照：闸必须能被证明会红。

新增 `fleet-packs/scripts/test_tide_build_gate.py`（或 .sh，取既有风格）：复制 template 到临时目录，注入一条 handoff 边 → 跑铸造前置 → 断言非零退出且错误码为 `TIDE_FLEET_HANDOFF_FORBIDDEN`；注入零改动 → 断言绿。对应工作区约束「每条判据要有负例自证」。

### D4. `--check` 漂移判据文档化调用点。

`cast_fleet_template.py --check` 已存在，只补：在 `tooling/README.md` 写明「改 tide 编制后须跑 `--check` 且绿；它接入（或在铸造流水线里）作为发布前最后一步」。若既有巡检链能收，则接入；不能则显式声明「靠发布流程执行」，不留暗债。

## Risks / Trade-offs

- **两仓同批**：模板修复在 `fleet-packs`，闸接线在 `paas-tide`。闸先到、真源后到 → 短暂红；须同批提交/同批推送。
- **误伤**：tide 特征判据写松会误把别的 fleet 模板拉进 `validateTideTopology`。缓解：判据按 `TIDE_PERMISSION_ROLES` 全命中，而非子集或目录名。
- **node 缺席**：见上「SKIPPED 对 tide 编制是 blocking」——命中 tide 特征后缺 node/paas ⇒ 铸造拒绝（报「无法验证 tide 编制」），不是 SKIPPED 放行。普通模板的 SKIPPED 与既有 `parseFleetTemplate` 语义一致。
- **`--check` 归档基线**：回写 template 后 `--check` 基线变化，须先确认 manifest 是「真跑形态」不是「另一次手改」，再以它为基线。

## 迁移 / 回滚

- 回写 template：`git checkout` 不可用于恢复（工作区纪律禁 `checkout --`）；改前把 manifest 的 `fleet.orchestration` 字节记为基线。回滚 = 把 template 的 orchestration 改回 pipeline（但那是错方向，仅在疑似误读时用）。
- 闸接线回滚：删 `run_prevalidation` 里新增的 tide 分支，或置环境开关。
