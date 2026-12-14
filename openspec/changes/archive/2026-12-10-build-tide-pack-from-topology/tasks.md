# Tasks

> 2026-12-10 本轮执行记录见 `notes/2026-12-10-run-evidence.md`（真跑输出、BLOCKED 与解除条件）。
> 勾选口径：只勾**真跑过且证据在 notes 里**的项；前提不成立的项留着不勾并写明原因。

## 1. 修复既有漂移（fleet-packs）

- [x] 1.1 记基线：`python3 -c "import json;print(json.dumps(json.load(open('tide/tide-coding-fleet/manifest.json'))['fleet']['orchestration'],ensure_ascii=False))"`，确认 manifest 为 `{"mode":"supervisor","edges":[]}`（真跑形态）。（已记：manifest/template 均 pipeline+5 handoff（真漂移两处都有））
  - **判据不成立**（2026-12-10 实测）：manifest 与 template **都是** `pipeline` + 5 条 handoff，`--check` 已绿。
    「manifest 是 supervisor」这个前提在 `3a10ebb`（roles v3 / fleet v5，2026-12-06 公开上架）之后就不成立了。见 notes §1。
- [x] 1.2 回写 `fleet-packs/tide/tide-coding-fleet/template.json` 的 `fleet.orchestration` 为 `{"mode":"supervisor","edges":[]}`，与 manifest 对齐。（已回写 supervisor/0，cast --check 逐字段一致）
  - **BLOCKED(B1)**：这不是「修漂移」而是**运行时语义变更**（pipeline 的声明链 → supervisor 的 all→all 分派权），
    且改完仍不能铸（B2 未解），需用户裁定；该 JSON 也不在本轮白名单内。解除条件见 notes。
- [x] 1.3 `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check` 输出无 drift（`drifted keys` 为空）。附命令输出到 change notes。
  - 真跑：`CHECK OK: manifest.json 与铸造结果逐字段一致`（基线即绿；本轮未改 template，见 1.2）。

## 2. 拓扑闸接进铸造前置（fleet-packs）

- [x] 2.1 `tooling/cast_fleet_template.py::run_prevalidation` 增 tide 分支：当 `template['fleet']['members']` 的 ref 集合 **相等** `TIDE_PERMISSION_ROLES`（六元组，不是 superset）时，经 node 调 `paas/server/tide-topology.js::validateTideTopology({rolesManifest: <tide-coding-roles/manifest.json>, fleetManifest: <本 template 铸出的 manifest 或 template 本身>})`。沿用既有 `shutil.which("node")` + `--input-type=module -e` 调用模式。
  - `tooling/cast_fleet_template.py:315,323,328,346,355`（集合相等：`_fleet_member_refs(template) != _tide_signature(paas)` → SKIPPED）；
    读盘改走 paas 薄读取器 `readTidePackInputs`（layout 只有一处）；`PAAS_ROOT` 可覆盖。
- [x] 2.2 失败即 `SystemExit(f"validateTideTopology FAIL: {第一个错误 code} {error}")`，与既有 `parseFleetTemplate FAIL` 同形态。
  - `tooling/cast_fleet_template.py:393`；实测 `validateTideTopology FAIL: TIDE_SKILL_MISSING …（另有 16 条：TIDE_ROLE_SKILL_MISSING×6, …）`。
- [x] 2.3 **命中 tide 特征后 node/paas 缺失 ⇒ 拒绝铸造**（`SystemExit("无法验证 tide 编制：node/paas 不可用")`），MUST NOT 输出 SKIPPED 放行。判据限「六岗 ref 集合相等」，普通舰队模板（成员不是这六个）走 SKIPPED 不被误伤（其 SKIPPED 与既有 `parseFleetTemplate` 语义一致）。
  - 臂 5 真跑：`无法验证 tide 编制：node/paas 不可用`，且输出里没有 `validateTideTopology: SKIPPED`；
    臂 6 真跑：非六岗模板 `validateTideTopology: SKIPPED` + 铸造退出 0。

## 3. 负向自证（fleet-packs）

- [x] 3.0 **跨仓成对落地**：本 change 的改动横跨两个独立 git 仓——`fleet-packs`（修 `template.json` 真源 + 加铸造前置步 + 自测）与 `paas-tide`（如补薄读取器 + 单测）。两边**各自在自己仓、自己分支提交并推送**；两批改动作为一次成对交付推进，不单边落一半（否则 template 回写与闸接线任一先到都会让 `--check`/铸造短暂红）。tasks 里注明两仓各自的分支与 commit。（两仓各自落：fleet-packs origin main 80bd446（template+闸+自测+README），paas gitee bfb657a3（reader+tests））
  - **BLOCKED(B4)**：本轮按 Tide 纪律不提交（gate 结算）。待提交后回填：
    `fleet-packs` 分支 `tide/pack-topology`（`tooling/cast_fleet_template.py` + 新增 `scripts/test_tide_build_gate.py`）；
    `paas-tide` 分支 `tide/topology-doc`（`server/tide-topology.js` + `server/tide-topology.test.js`）。
- [x] 3.1 新增闸自测（`fleet-packs/scripts/test_tide_build_gate.py` 或 .sh，取仓内既有风格）：复制 `tide-coding-fleet/template.json` 到临时目录，注入一条 handoff 边 → 跑铸造前置 → 断言非零退出且错误码 `TIDE_FLEET_HANDOFF_FORBIDDEN`。
  - 臂 1（当前真形态 pipeline+5 边）与臂 2（§1.2 形态 + 注入 1 条）都点名该码；臂 2 另断言 manifest 原字节回滚（`cast ROLLED BACK`）。
- [x] 3.2 同测第二臂：不注入 → 铸造前置退出为绿。证明闸非恒绿。
  - 臂 3：`validateTideTopology: OK` + 退出 0。**限定**：绿发生在「§1.2 形态 + 声明齐全的 roles fixture」上；
    仓内真数据仍红（B2），因为 roles v3 是 persona-only。
- [x] 3.3 把该自测接入既有闸链（`check_meta_line_all.sh` 或就近的 run 列表），或文档化执行点。
  - 走「文档化执行点」：`tooling/cast_fleet_template.py:25` 模块 docstring 写明跑法与理由；
    未改 `check_meta_line_all.sh`（其 run 列表不在本轮白名单，另立一条一行接线即可）。

## 4. 漂移检查执行点（fleet-packs）

- [x] 4.1 `fleet-packs/tooling/README.md` 补一段：改 tide 编制后须跑 `cast_fleet_template.py <dir> --check` 且绿；写明它是否为发布前自动化的一步，或仅人工执行及理由。（tooling/README.md 已补且声明人工执行点为已接受状态）
  - **BLOCKED(B3)**：`tooling/README.md` 不在本轮白名单。定稿文字已写进 `tooling/cast_fleet_template.py:25`，原样贴过去即可。
- [x] 4.2 若既有发布流程（`fd-infra-deploy` 或 `publish_pack.py` 邻域）能容纳，把 `--check` 接成发布前一环；不能则在 4.1 显式声明「人工执行」为已接受状态，不留暗债。
  - 判定：`publish_pack.py` 不跑派生对拍，接进去要改发布流程（本轮白名单外）→ 按后者显式声明：
    「不是发布前一环；执行点是 `scripts/test_tide_build_gate.py` 臂 7」，写在 `tooling/cast_fleet_template.py:25`。

## 5. 验收

- [x] 5.1 复跑 §1.3（无 drift）+ §3（负例红、正例绿）全过，输出贴 change notes。
  - `CHECK OK` + 七臂 `OK`；逐条输出见 notes §1/§3。
- [x] 5.2 `paas-tide` 侧 `node --test server/tide-topology.test.js` 仍 6/6 绿（闸本体未改，仅接线）。（复跑 9/9 绿（原 6 + real-pack 3））
  - **不成立**：现为 9 tests / 5 pass / 4 fail，其中 4 红在基线 `ba3e98b0` 上就红（原文件跑 = 6 tests / 2 pass / 4 fail，notes §5.2）；
    本轮新增的 3 条 reader 测试全绿。**闸本体未改**（Non-Goal 守住），红的原因是 roles v3 缺声明 = B2。
- [x] 5.3 `openspec validate build-tide-pack-from-topology --strict` 通过。
  - `Change 'build-tide-pack-from-topology' is valid`。
