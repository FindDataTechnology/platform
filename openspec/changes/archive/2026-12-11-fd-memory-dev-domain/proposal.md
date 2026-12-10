# fd-memory-dev-domain — Proposal

## Why

tide 需要按「波次 / change」召回工作记忆，但 `schema.key_by` 背后的领域词表是封闭的：fd-memory 的 `DOMAIN_KEYS` 只有 `instrument`、`party`、`case_no`、`supplier`、`sku`，paas 的 `DOMAIN_KEY_VOCABULARY` 必须与之 parity，pack 自己加不了键。结果只能拿 `case_no` 塞 `tide:wave:change` 这类复合值，语义滥用，且召回面无法按域过滤。领域化不是「再写一个 memory 工具」，而是把 `dev` 域的两个键进平台词表。

## What Changes

- 领域词表新增 `dev` 域：`wave`、`change` 两个键。
- `DOMAIN_KEYS`（fd-memory）与 `DOMAIN_KEY_VOCABULARY`（paas）同时扩展，任一侧缺失即判红。
- `schema.key_by` 接受 `wave` / `change`；召回与注入结果携带 `domain=dev`。
- `wave` / `change` 的权威是波次台账（SQLite），记忆页只是投影；记忆页不得反写台账。
- 未知域/键仍拒收并列出全量已知键；pack 不得自定义域。

## Capabilities

### Modified Capabilities

- `agent-memory-declaration`: `schema` 轴的封闭词表增加 `dev` 域，并规定投影与权威边界。

## Impact

- fd-memory：`src/db.ts::DOMAIN_KEYS`、召回/注入的 domain 字段。
- paas：`lib/pack-memory.js::DOMAIN_KEY_VOCABULARY`、`pack-manifest.js` 的 `schema.key_by` 校验。
- tide：`tide-coding-fleet` 可声明 `memory.schema.key_by=wave`，按波次召回。
- 兼容：已有 `instrument/party/case_no/supplier/sku` 页面与声明不变；不自动把旧 `case_no` 页重归类。
