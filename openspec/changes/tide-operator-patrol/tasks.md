# 任务：tide-operator-patrol

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 巡检清单 + 判据脚本 — **verify**: `node scripts/check-operator-patrol.mjs --checklist-only`（checklist 五段齐、每段有 command 与数值阈值、含 2026-12-20 回放基线、无「视情况而定」；缺 checklist 的负例先红）
- [ ] 1.2 launcher 接线 — **verify**: `bash -n scripts/tide-launch.sh && node scripts/check-operator-patrol.mjs`（`maint_run operatorpatrol` 3600s，`--role operator`，`--force-redo bl-tide-operator-patrol--1.1`）
- [ ] 2.1 验证（verify，与 review 合并） — **verify**: `openspec validate tide-operator-patrol --strict && node scripts/check-operator-patrol.mjs && bash -n scripts/tide-launch.sh`