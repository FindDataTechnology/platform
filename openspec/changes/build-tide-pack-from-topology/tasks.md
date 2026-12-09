# Tasks

## 1. 修复既有漂移（fleet-packs）

- [ ] 1.1 记基线：`python3 -c "import json;print(json.dumps(json.load(open('tide/tide-coding-fleet/manifest.json'))['fleet']['orchestration'],ensure_ascii=False))"`，确认 manifest 为 `{"mode":"supervisor","edges":[]}`（真跑形态）。
- [ ] 1.2 回写 `fleet-packs/tide/tide-coding-fleet/template.json` 的 `fleet.orchestration` 为 `{"mode":"supervisor","edges":[]}`，与 manifest 对齐。
- [ ] 1.3 `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check` 输出无 drift（`drifted keys` 为空）。附命令输出到 change notes。

## 2. 拓扑闸接进铸造前置（fleet-packs）

- [ ] 2.1 `tooling/cast_fleet_template.py::run_prevalidation` 增 tide 分支：当 `template['fleet']['members']` 的 ref 集合 == `TIDE_PERMISSION_ROLES`（六元组全命中）时，经 node 调 `paas/server/tide-topology.js::validateTideTopology({rolesManifest: <tide-coding-roles/manifest.json>, fleetManifest: <本 template 铸出的 manifest 或 template 本身>})`。沿用既有 `shutil.which("node")` + `--input-type=module -e` 调用模式；node 或 paas 缺失时输出 `validateTideTopology: SKIPPED (…原因)`，不冒充 OK。
- [ ] 2.2 失败即 `SystemExit(f"validateTideTopology FAIL: {第一个错误 code} {error}")`，与既有 `parseFleetTemplate FAIL` 同形态。
- [ ] 2.3 判据限「六岗 ref 全命中」，普通舰队模板（成员不是这六个）走 SKIPPED，不被误伤。

## 3. 负向自证（fleet-packs）

- [ ] 3.1 新增闸自测（`fleet-packs/scripts/test_tide_build_gate.py` 或 .sh，取仓内既有风格）：复制 `tide-coding-fleet/template.json` 到临时目录，注入一条 handoff 边 → 跑铸造前置 → 断言非零退出且错误码 `TIDE_FLEET_HANDOFF_FORBIDDEN`。
- [ ] 3.2 同测第二臂：不注入 → 铸造前置退出为绿。证明闸非恒绿。
- [ ] 3.3 把该自测接入既有闸链（`check_meta_line_all.sh` 或就近的 run 列表），或文档化执行点。

## 4. 漂移检查执行点（fleet-packs）

- [ ] 4.1 `fleet-packs/tooling/README.md` 补一段：改 tide 编制后须跑 `cast_fleet_template.py <dir> --check` 且绿；写明它是否为发布前自动化的一步，或仅人工执行及理由。
- [ ] 4.2 若既有发布流程（`fd-infra-deploy` 或 `publish_pack.py` 邻域）能容纳，把 `--check` 接成发布前一环；不能则在 4.1 显式声明「人工执行」为已接受状态，不留暗债。

## 5. 验收

- [ ] 5.1 复跑 §1.3（无 drift）+ §3（负例红、正例绿）全过，输出贴 change notes。
- [ ] 5.2 `paas-tide` 侧 `node --test server/tide-topology.test.js` 仍 6/6 绿（闸本体未改，仅接线）。
- [ ] 5.3 `openspec validate build-tide-pack-from-topology --strict` 通过。
