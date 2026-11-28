# Tasks

## 1. 校验器：只拦没有解析器的占位符

- [x] 1.1 `memberClosureFindings()` 识别 `{{NAME}}` 形态且无 `PACK_ID` 解析器的引用，报 `fleet_preset_placeholder_unresolved`
- [x] 1.2 **不**对 `existing-persona` 要求命中本包 `agents[]`（它指向运行时 catalog）；`pack-preset` 的既有核对不变
- [x] 1.3 单测 3 条：existing-persona 指向包外 id 不报错 / 无解析器占位符报错 / `${param}` 豁免

## 2. 模板：双花括号改用参数系统

- [x] 2.1 `invest-trading-fleet` / `invest-morning-fleet`：补 `trade-risk` 风控 agent，`{{RISK_PERSONA}}` → 真实 id（这两个模板自带的岗就该自包含）
- [x] 2.2 `company-fleet`：4 个 `{{X_PERSONA}}` / `{{WANXING_CLUSTER}}` → `${param}`，`fleet.params` 声明 4 项（`required: false`）
- [x] 2.3 `content-factory-fleet`：`{{REVIEWER_PERSONA}}` → `${reviewer_persona}`，声明 1 项
- [x] 2.4 两个模板补 6 个未声明的 cron 参数（既有缺陷，带 default）

## 3. 验收

- [x] 3.1 9 个模板全部通过 `parseFleetTemplate`（除 `service-desk-fleet` 的既有编排错误，基线复现）
- [x] 3.2 全部模板 `memberClosureFindings` 为零
- [x] 3.3 蓝图套件 12 + 18 + 28 + 5 + 7 + 5 + 11 + 3 全绿
- [ ] 3.4 生产：重装「柏讯 · 投研交易舱」，确认风控岗不再是空岗
