# 任务：add-tide-operator-role

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [x] 1.1 编制加第七岗 tide-operator（template.json 重铸 + topology 双账同步 + 技能引用）— **verify**: `cast_fleet_template.py --check` 无 drift + `grep -q '"tide-operator"' ../fleet-packs/tide/tide-coding-roles/manifest.json` + `grep -q 'tide-operator' server/tide-topology.js` + `grep -q 'tide-node-incident-playbook' ../fleet-packs/tide/tide-coding-roles/manifest.json`。跨三仓（pack/topology/validator），doubao 20min 不够。**验证（2026-12-14）**：`python3 ../fleet-packs/tooling/cast_fleet_template.py --check ../fleet-packs/tide/tide-coding-roles` → `CHECK OK: manifest.json 与铸造结果逐字段一致`（exit 0）；三条 grep 命中数 2 / 7 / 4，全非零
- [x] 2.1 review：逐条对拍 delta 与实现，含「编制闸认七岗」「playbook 触发」「模型表不误拒」三条 — **verify**: `npx openspec validate add-tide-operator-role --strict` + `node --test scripts/lib/role-preference.test.mjs`。**验证（2026-12-14）**：strict → `Change 'add-tide-operator-role' is valid`（exit 0）；`node --test scripts/lib/role-preference.test.mjs` → 7 pass / 0 fail
- [x] 3.1 verify：strict 复跑 — **verify**: `npx openspec validate add-tide-operator-role --strict`。**验证（2026-12-14）**：exit 0，`Change 'add-tide-operator-role' is valid`