# fd-memory-dev-domain — Design

## Context

- `agent-memory-declaration` 的 `schema` 轴已存在，`schema.key_by` 用领域键召回；但领域键表是封闭的。
- fd-memory 的 `DOMAIN_KEYS` 实际只有 `instrument/party/case_no/supplier/sku`；paas `pack-memory.js::DOMAIN_KEY_VOCABULARY` 与之 parity。
- tide 需要 `wave` / `change` 两个键；`case_no` 复合值会污染法务域召回，且无法按域过滤。

## Decisions

### D1 域与键在平台层封闭，pack 只消费

域集合与键集合都在平台代码里；pack 只能声明 `schema.key_by` 为已有键。理由与 `store.home` 不可寻址同：可分发的制品一旦能定义域，就能把数据写进别人的语义空间。

### D2 `dev` 域只放两个键

`wave`（波次 id）、`change`（OpenSpec change 名）。不放 `task`：任务 id 是更细粒度，先由台账主键承担，避免域键膨胀。后续要加键另立变更。

### D3 两侧词表同源生成

`DOMAIN_KEYS` 与 `DOMAIN_KEY_VOCABULARY` 从同一张表生成或由 parity 测试锁死；任一侧手改而另一侧没改，联调/发布门判红。避免「fd-memory 认、paas 不认」的半生效。

### D4 记忆是投影，台账是权威

`wave`/`change` 页由台账投影写入（`source: projection`），页里带 `ledger_ref`。读面先读台账，再读投影；投影缺失不阻塞读，投影过期标 `stale`。任何写路径 MUST NOT 用记忆页反写 `wave_ledger`。

### D5 兼容

已有五键页面与声明逐字节不变；旧 `case_no` 页不自动重归类。新键只在显式声明时生效；未声明 `schema.key_by` 的 pack 行为不变。

## Risks / Trade-offs

- [域太宽] `dev` 可能被塞进构建、发布等其它键 → 本变更只开 `wave`/`change`，新增键要另立变更。
- [投影延迟] 台账写入后记忆投影可能滞后 → 读面标 `stale` 并给 `ledger_ref`，不把投影当实时状态。
- [跨仓 parity] fd-memory 与 paas 两个仓 → parity 测试 + 发布门，不靠人记。
