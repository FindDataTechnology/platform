# Design: ability-v5-contract-attribution

- **列而非新表**：在既有 `ability_contract_events` 上追加可空 `ability_entries`，避免回填迁移；`initSchema` 用 `PRAGMA table_info` 检测（`facet-pg-store` 已将其翻译为 `information_schema.columns`）再 `ALTER TABLE ADD COLUMN`。
- **兼容字段**：继续写 `ability_ids` 并返回 `event.abilities`，现有消费方与过滤不受影响；新字段 `abilityEntries` 保留每条目 `version` 与可选 `digest`。
- **过滤语义**：`abilityId + version` 必须命中同一条目，避免多 ability 事件中 A 的 id 与 B 的 version 误配。
- **历史事件**：没有 `ability_entries` 的旧行返回 `version: null`，健康报告计入 `contract.unattributed`，不伪造版本。
- **健康统计一致性**：顶层契约桶口径不变；逐版本桶使用同一事件 `ok`/`violations`，仅按条目版本归桶，保证版本事件之和 + unattributed 等于顶层事件数。
