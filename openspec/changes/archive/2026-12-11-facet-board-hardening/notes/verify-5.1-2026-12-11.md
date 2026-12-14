# 5.1 验收证据 — 双读面一致性（真实例、真台账）

- 方式：`FACET_HOME=/tmp/facet-boardacct PORT=3311 HOST=127.0.0.1 TIDE_DB=~/.facet/tide.db node facet/index.js`（隔离实例，读共享真台账，loopback local 身份）
- 数据：匿名 401（本实例 localMode 需 loopback bind，0.0.0.0 时 401 = 身份面正常）；loopback 下两读面均 200
- 一致性：`/api/tide/overview` 24 个 open-wave 任务 ⊆ `/api/tide/tasks` 57 行；交集 24，overview 无 tasks 面缺失项
- 字段对齐：overview 行 `{taskId,changeId,status,gateVerdict,updatedAt}`；tasks 行同名字段；**verdict 比对 0 处不一致**
- gate verdict 可见性：每行皆携 `gateVerdict`（如 bl-facet-board-hardening: unknown + gateMissing=[ci,acceptance,openspec] — 如实缺项标记，非假绿）
- 复跑：起实例后 `curl :3311/api/tide/overview` + `/api/tide/tasks`，以 taskId 集合与 verdict 字典比对
