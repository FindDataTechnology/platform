# Proposal

## Why

tide 的编制（六岗/三运行时预设/工具面/harness）不是"构建"出来的，是**两份手写 JSON**：`fleet-packs/tide/tide-coding-fleet/{template,cast}.json` 手写，`manifest.json` 由 `tooling/cast_fleet_template.py` 派生。这套形状没有任何一处机器兜底，2026-12-09 实测已经漂：

- `template.json` 的 `fleet.orchestration` 仍是 `pipeline` + 5 条 handoff，而线上 `manifest.json` 是 `supervisor` + 0 条（`tide-v2` 只改了 manifest，没回写 template）。
- `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check` → `CHECK FAIL: drifted keys = ['fleet']`。**重铸一次就把编制回退成串行六岗链**，而这正是 tide-v2 要消灭的形态。
- 专判「恰好六个岗 / conductor-worker-gate 三预设 / 实施岗 harness=claude-code 且 verified / 0 条 handoff 边」的 `server/tide-topology.js::validateTideTopology` **没有任何生产调用方**——全仓只有它自己的单测在调。铸造前置（`cast_fleet_template.py::run_prevalidation`）只跑 `parseFleetTemplate` + `validatePackManifest`，两者都只看形状，不看 tide 语义。
- blueprint 产线（validate→approve→cast→trial）本身完整，但 `validateBlueprint` 的 kind 闭集只有 `team | agent`，tide 只能退化成普通 team 蓝图，tide 专属约束仍靠人工。

一句话：**tide 的编制今天既非单一真源、也无闸。** 漂移能静默进市场，重铸能静默回退。

## What Changes

- **编制单一真源**：先修掉既有漂移（`template.json` 回写 `supervisor` + 0 handoff，与 manifest 对齐），此后 `template.json` 是单一手写源，`manifest.json` 只由铸造器派生、不手改。
- **拓扑闸接进铸造前置**：`tooling/cast_fleet_template.py` 的 prevalidation 增加一步——对含 tide 编制特征的模板跑 `validateTideTopology`（经 node 调 paas 侧既有函数，沿用 `parseFleetTemplate` 已有的 python→node 调用先例），失败即红、点名错误码。
- **负向对照**：新增一条闸自测——往 `template.json` 加回一条 handoff 边，铸造前置必须判红；不加则绿。证明闸会真的在真实数据上触发（不是恒绿）。
- **漂移判据升格**：`cast_fleet_template.py --check` 的 drift 结果接入既有闸/巡检（至少文档化调用点），漂移不再只能靠人跑。

## Capabilities

### New Capabilities

- `tide-pack-build`: tide 编制包的构建契约——单一手写真源（template）、manifest 只派生不手改、铸造前置必过 `validateTideTopology`、拓扑错误在铸造前被点名，覆盖六岗/三预设/harness 声明/0 handoff 的结构不变量。

### Modified Capabilities

（无。`tide-coding-fleet` 的岗位职责契约不变，本 change 只改变"编制从哪里来、由什么闸保证"，属新增构建能力。）

## Impact

- **代码**：
  - `fleet-packs/tide/tide-coding-fleet/template.json`（回写 `supervisor` + 0 handoff，修漂移）；
  - `fleet-packs/tooling/cast_fleet_template.py`（prevalidation 增 `validateTideTopology` 步；`--check` 文档化）；
  - `paas/server/tide-topology.js`（如需要，补一个从 manifest 取 roles/fleet 的薄读取器；既有 `validateTideTopology` 本体不改）；
  - 测试：`fleet-packs` 侧负向对照脚本、`paas` 侧既有 `tide-topology.test.js` 补一条「铸造前置拒绝漂移 manifest」的接线断言。
- **数据**：无库迁移；重铸产物仍是同一市场 pack，仅 `_casting`/版本号递增。
- **依赖**：铸造前置经 node 调 paas 函数，与既有 `parseFleetTemplate` 调用同一模式。普通模板缺 node 时 SKIPPED 的既有约定保留；但**命中 tide 编制特征后**缺 node/paas ⇒ 拒绝铸造（报「无法验证 tide 编制」），不以 SKIPPED 放行——否则缺 node 的铸造机正好复现本 change 要消灭的静默回退。
- **风险**：① 回写 template 会改变 `--check` 的基线，须与 manifest 字节级对齐后再提交；② 闸只在 tide 模板触发，不得误伤其它舰队模板（判据须限「含 tide 编制特征」）；③ 跨仓（fleet-packs + paas）两处提交须同批落，否则闸接线先到、真源后到会短暂红。
