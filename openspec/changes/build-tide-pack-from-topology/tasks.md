# Tasks

## 1. 修复既有漂移（fleet-packs）

- [ ] 1.1 记基线：`python3 -c "import json;print(json.dumps(json.load(open('tide/tide-coding-fleet/manifest.json'))['fleet']['orchestration'],ensure_ascii=False))"`，确认 manifest 为 `{"mode":"supervisor","edges":[]}`（真跑形态）。
- [ ] 1.2 回写 `fleet-packs/tide/tide-coding-fleet/template.json` 的 `fleet.orchestration` 为 `{"mode":"supervisor","edges":[]}`，与 manifest 对齐。
- [ ] 1.3 `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check` 输出无 drift（`drifted keys` 为空）。附命令输出到 change notes。

## 2. 拓扑闸接进铸造前置（fleet-packs）

- [ ] 2.1 `tooling/cast_fleet_template.py::run_prevalidation` 增 tide 分支：当 `template['fleet']['members']` 的 ref 集合 **相等** `TIDE_PERMISSION_ROLES`（六元组，不是 superset）时，经 node 调 `paas/server/tide-topology.js::validateTideTopology({rolesManifest: <tide-coding-roles/manifest.json>, fleetManifest: <本 template 铸出的 manifest 或 template 本身>})`。沿用既有 `shutil.which("node")` + `--input-type=module -e` 调用模式。
- [ ] 2.2 失败即 `SystemExit(f"validateTideTopology FAIL: {第一个错误 code} {error}")`，与既有 `parseFleetTemplate FAIL` 同形态。
- [ ] 2.3 **命中 tide 特征后 node/paas 缺失 ⇒ 拒绝铸造**（`SystemExit("无法验证 tide 编制：node/paas 不可用")`），MUST NOT 输出 SKIPPED 放行。判据限「六岗 ref 集合相等」，普通舰队模板（成员不是这六个）走 SKIPPED 不被误伤（其 SKIPPED 与既有 `parseFleetTemplate` 语义一致）。

## 3. 负向自证（fleet-packs）

- [ ] 3.0 **跨仓成对落地**：本 change 的改动横跨两个独立 git 仓——`fleet-packs`（修 `template.json` 真源 + 加铸造前置步 + 自测）与 `paas-tide`（如补薄读取器 + 单测）。两边**各自在自己仓、自己分支提交并推送**；两批改动作为一次成对交付推进，不单边落一半（否则 template 回写与闸接线任一先到都会让 `--check`/铸造短暂红）。tasks 里注明两仓各自的分支与 commit。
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
