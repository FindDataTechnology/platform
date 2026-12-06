# Tasks

## 1. 补齐状态计数

- [x] 1.1 `server/routes/misc.js:996-1013`：`/api/supervisor/status` 增加 `documentCount`/`documentByStatus`、`collectionCount`、`mcpToolCount`、`currentAgent`，读真实数据（db.listDocuments/listCollections/MCP 工具清单/当前 preset）。验证：面板显示真实文档/集合/MCP 工具/当前智能体数。
- [x] 1.2 读失败字段返回 `unknown` 而非 0。验证：故意让某计数源失败 → 显示未知，不显示 0。
- [x] 1.3 Health：按真实受管对象上报（或明确只声明本进程并删「列每个受管服务」承诺）。验证：MCP/运行时故障时 Health 变色或如实标注「仅本进程」。

## 2. 验收

- [x] 2.1 e2e `dashboard.spec.js`：断言计数非空且与真实数据一致；红绿对照（修前恒空）。
- [x] 2.2 真机：打开设置→运行状态，文档/集合/MCP/当前智能体显示真值；Health 可信。附证据。
