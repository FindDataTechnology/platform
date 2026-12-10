# 复核记录 · 2026-12-09 · 会话 finddata-bb（跨会话独立核验）

## 前提核验（bb 自行执行，非转述）

1. ✅ `server/tide-topology.js::validateTideTopology` 零生产调用方——全仓 grep 只命中定义、自身 test、本 proposal/design 的引用文本。
2. ✅ drift 真实：`template.json` 的 `fleet.orchestration = {mode:"pipeline", edges:[5 handoff]}`；`manifest.json = {mode:"supervisor", edges:[]}`。
3. ✅ `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check` 实测输出 `CHECK FAIL: drifted keys = ['fleet']`。

## 边界判断

- 与 `add-blueprint-scaffold`（proposal/mobile-delivery-changes 分支 fbd7ba44a，未合 main）**不冲突、互补**：scaffold 在生成期调 `validateTideTopology`，本 change 在铸造前置调；两处入口不同。specs 不得声称"唯一调用点"。
- D2 判据（六岗 ref 集合相等才触发）判对；风险在 SKIPPED 语义——已修订为 tide 编制缺 node/paas ⇒ 拒铸造。

## 修订（commit 282131d5b，bb 复查通过）

1. SKIPPED 对 tide 编制改 blocking。
2. 六岗判据钉死为 `==` 集合相等，非 superset。
3. tasks 3.0 跨仓成对落地。
4. 去"唯一生产调用方"等绝对措辞。

## 实现期提醒（bb 提出）

fleet-packs 与 paas-tide 是真·两个独立 git 仓。3.0 的"成对提交"落地时，两边 branch 名 + commit 须**互相引用写进本 change notes**，否则日后查不到对端。
