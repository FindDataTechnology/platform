# Tasks: close-supply-gate-contract-gaps

## 1. 契约

- [x] 1.1 delta 里**一个** `## MODIFIED Requirements` 段，含 2 条要求（模型路由 / 贡献类别）
- [x] 1.2 既有场景名逐字保留（模型路由 3 条、贡献类别 2 条），只增不改名
- [x] 1.3 `openspec validate close-supply-gate-contract-gaps --strict` 通过

## 2. 实现复核（不改代码，只证现状已满足）

- [x] 2.1 `check-plugin-supply.mjs` 对「声明了却合成不到」判红（`dead declaration`）——实测注入
- [x] 2.2 对「白名单同名重复」判红（`is listed twice`）——实测注入
- [x] 2.3 例外台账：`validateRouteException` 四字段齐全；`applyRouteExceptions` 过期不授予
- [x] 2.4 出片期报出已到期条目（`checkRouteExceptions`）——实测注入已到期条目
- [x] 2.5 三个套件全绿：`scripts/test-plugin-supply-agreement.mjs`（12 条，含 `a declared bundle composed nowhere is refused as a dead declaration`、`an expired exception fails the build with its date named`）、`scripts/test-plugin-supply-host.mjs`（11 条）、`scripts/test-plugin-contribution-class.mjs`（含 `'@acme/a' is listed twice`）

## 3. 归档

- [x] 3.1 备份 `openspec/specs/` → `/tmp/openspec-backup-*`
- [x] 3.2 `openspec archive close-supply-gate-contract-gaps --yes`，对照 `Totals: + 0, ~ 2, - 0, → 0`
- [x] 3.3 归档后 `openspec validate plugin-supply-gates --type spec --strict` 绿
