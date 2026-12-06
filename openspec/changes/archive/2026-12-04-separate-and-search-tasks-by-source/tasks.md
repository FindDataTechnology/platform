# Tasks

## 1. 来源分类（我的自动化 vs 舰队节奏）

- [x] 1.1 在 `TasksPage` 派生 `source`：舰队节奏 = 由舰队岗位派生的 job（判据用现有字段：`clusterName` 存在，或 `sessionTitle` 含「·」，或 `target` 指向 fleet member）；其余 = 我的自动化。集中一个 `classifyJob(job)` 纯函数并单测。
  - 归档后按复核更正判据：只信 `sourceTag.fleetId ?? origin.fleet.fleetId`（与引擎 `fleetTagOf` 同源）；标题中点仅当前缀匹配 owner 真实舰队名 `^<fleet.name> ·` 才算；`clusterId/clusterName` 不再兜底（用户可手工绑 cluster）。
- [x] 1.2 页头分面切换（tabs 或 segmented）：「我的自动化」/「舰队节奏」/「全部」。默认「我的自动化」。
- [x] 1.3 每个舰队节奏 job 可点回所属舰队（用 `clusterName`/`clusterId` → `/fleets` 深链）。

## 2. 搜索

- [x] 2.1 页头加搜索框（placeholder 复 `tasks` 的 locale 键），对 `sessionTitle`/`name`/`prompt`/`clusterName` 子串过滤，与 `projectFilter` 组合。
- [x] 2.2 搜索为空结果时给「无匹配」而非「还没有自动化」。

## 3. 分页/虚拟化 + 计数

- [x] 3.1 1189 条不得全量渲染：改分页（每页 50，带上一页/下一页 + 页码）或窗口化；保留「显示更多」可，但不能一次性挂 12k 节点。
- [x] 3.2 页头显示「我的自动化 N 条 · 舰队节奏 M 条（共 K）」。

## 4. 空态诚实

- [x] 4.1 `tasks.empty` 新手引导只在「我的自动化」视图计数为 0 时出现；「全部」/「舰队节奏」视图各自的空态文案区分。

## 5. 验收

- [~] 5.1 真机 ego（aloadtree，1189 条）：默认落在「我的自动化」；搜索能定位到具体 job；切换「舰队节奏」看到岗位节奏；渲染节点数显著下降（对比 before 12,466）。
  - 待出片后真机复测。before 已实测：`/api/cron` 1189 条、sourceTag.fleetId 1167 条、标题含「·」1171 条。
- [~] 5.2 负例：仅舰队节奏 0 用户任务 → 「我的自动化」空态引导 + 「舰队节奏」有内容；用户任务 1 条 → 无空态。
  - 判据由渲染条件（sourceFilter==="mine" 且 filteredJobs 为空且无搜索/项目筛选）保证；浏览器级负例待出片后补测。
- [x] 5.3 `classifyJob` 单测覆盖：clusterName 有/无、sessionTitle 含「·」、target 为 fleet member、普通用户任务。