# Design

## Context

见 `proposal.md`。`GET /api/v1/usage` 用平台自己的 `LLM_API_KEY` 认证，返回 `items[]`，每行有 `created_at`、`actual_cost`、tokens、model。分页上限 100，响应带 `pages`。

## Decisions

### D1 按执行窗口归属，不造 run id

卡片没有 `run_id`，但历史行有 `time`。归属规则：一行 usage 的时间落在某张卡片 `[首行时间, 末行时间]` 内即归它。paas 主链是单串行，窗口天然不重叠；一旦重叠（并发/fleet），该行判 ambiguous，不归任何卡片。

### D2 一次读、纯函数归属

板面一次拉取覆盖所有卡片时间跨度的 usage，再用纯函数 `attributeUsage(rows, cards)` 分配；不在路由里对每张卡各发一次请求。

### D3 读失败只降级 USD

usage 不可达/未配 key 时 `costById` 为空，卡片不带 `cost_usd`，读面显示 unknown 与原因；板面照常返回，不因计费读面失败而 500。

### D4 tokens 与 USD 并存

tokens 是执行历史自己的归因，USD 是结算真相；两者都可读，互不推导。USD 缺失时 tokens 仍在。

## Risks / Trade-offs

- [时间窗归属在并发下可能重叠] → 重叠即 unknown，不重复计；宁可少报不可多报。
- [用量页按日分页] → 一次最多拉 10 页 × 100；超出的窗口判 unknown，不静默截断成小数字。
- [平台 key 权限] → 只读自己的 usage；无 key 即 unknown。
