# 任务：tide-operator-patrol

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [x] 1.1 巡检清单 + 判据脚本 — **verify**: `node scripts/check-operator-patrol.mjs --checklist-only`（checklist 五段齐、每段有 command 与数值阈值、含 2026-12-20 回放基线、无「视情况而定」；缺 checklist 的负例先红）
- [x] 1.2 launcher 接线 — **verify**: `bash -n scripts/tide-launch.sh && node scripts/check-operator-patrol.mjs`（`maint_run operatorpatrol` 3600s，`--role operator`，`--force-redo bl-tide-operator-patrol--1.1`）
- [x] 2.1 验证（verify，与 review 合并） — **verify**: `openspec validate tide-operator-patrol --strict && node scripts/check-operator-patrol.mjs && bash -n scripts/tide-launch.sh`

## 收尾记录（2026-12-28，pkt-044）

- 本 change 已于 2026-12-26 归档到 `openspec/changes/archive/2026-12-26-tide-operator-patrol/`，主 spec 已并入 `openspec/specs/operator-patrol/spec.md`（`openspec validate operator-patrol --strict` 通过；`tide-operator-patrol` 名字只在归档前有效）。
- 归档后发现 `scripts/check-operator-patrol.mjs` 仍写死活跃路径 `openspec/changes/tide-operator-patrol/notes/patrol-checklist.md`，验收判据转红。已改为活跃路径优先、缺省回退 `openspec/changes/archive/*-tide-operator-patrol/notes/patrol-checklist.md`；两处都缺仍红（负例不破）。
- 复验：`node scripts/check-operator-patrol.mjs --checklist-only` → `OK (checklist-only)`；`node scripts/check-operator-patrol.mjs` → `OK (checklist+launcher)`；`bash -n scripts/tide-launch.sh` 通过；`openspec validate operator-patrol --strict` → `Specification 'operator-patrol' is valid`。
- 新增 `scripts/test-check-operator-patrol.mjs` 钉住活跃路径 / 归档路径 / 缺清单红 / launcher 未接线红四种形态。