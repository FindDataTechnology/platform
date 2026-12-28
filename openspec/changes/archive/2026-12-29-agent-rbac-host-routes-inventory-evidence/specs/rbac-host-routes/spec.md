# Delta for rbac-host-routes

## ADDED Requirements

### Requirement: 宿主 facet/server Express 路由只读盘点基线

`scripts/rbac-host-inventory.mjs` SHALL 以只读静态扫描盘点 `facet/` 与 `server/` 的 Express 路由（不启服务、不碰 DB）：解析同文件 `app.use("<prefix>", [guard,] routerVar)` 挂载前缀、工厂注册函数默认挂载 `{ mount = "/api/x" }`、同文件字符串常量 `${NAME}` 与 `for (const x of [...])` 列表模板展开；扫描结果 MUST 按 `METHOD path` 去重、排序且重复扫描一致，`total` MUST 等于 `reads + writes`，`writes` MUST 等于 `mappedWrites + unmappedWrites`；按服务分组 MUST 与汇总统计自洽，`--service <prefix>` 与 `--json` MUST 输出与全量扫描同口径的可查明细。

#### Scenario: A1 盘点基线可复跑且关键服务写路由全部已映射
- **GIVEN** 仓库内 `scripts/rbac-host-inventory.mjs` 与 `test/rbac-host-inventory.test.mjs`
- **WHEN** 运行 `node scripts/rbac-host-inventory.mjs && node --test test/rbac-host-inventory.test.mjs`
- **THEN** 首行输出 `HOST_INVENTORY total=1007 reads=504 writes=503 mappedWrites=480 unmappedWrites=23`（2026-12-29 基线 66aa4e32f1 实测；未映射 23 条 = `/api/rbac` 控制面 8 条 + 待 facet-host 生成器收编的宿主业务写路由 15 条：`/api/investment-research` 9、`/api/legal-text` 4、`/api/fleets` 1、`/api/securities-trading` 1；原 961/484/477/469/8 为 2026-12-29 早先快照），且 `total = reads + writes`、`writes = mappedWrites + unmappedWrites`；`/api/acp-chat` 有 28 条写路由（≥基线 24）且 `mappedWrites=28 / unmappedWrites=0`，`/api/packs` 有 1 条写路由且 `mappedWrites=1 / unmappedWrites=0`；契约测试 `tests 5 / pass 5 / fail 0`（扫描覆盖 facet/ 与 server/、去重、重复扫描一致、CLI 汇总行与扫描统计及分组加总一致、默认挂载/常量/for-of 模板展开、`--service`/`--json` 输出）