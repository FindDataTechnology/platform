# Tasks: ability-v5-contract-attribution

- [x] 1. `ability_contract_events` 增加 `ability_entries` 列与旧库迁移；`recordContractEvent`/`listContractEvents` 支持版本归因与过滤
- [x] 2. `getAbilityHealth` 输出逐版本契约桶与顶层 `unattributed`
- [x] 3. `GET /api/abilities/contract-events` 支持 `version`，新增 `facet ability events` CLI 与客户端类型/查询
- [x] 4. `#/abilities` 健康面板展示逐版本契约通过数与未归因提示，五语言 locale
- [x] 5. 补 store/route/CLI/client/运行时归因测试，更新 docs 与 OpenSpec，跑回归与静态检查并推送 `gitee/main`（不部署线上）
