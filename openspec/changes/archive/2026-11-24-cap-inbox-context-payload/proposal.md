# Proposal

## Why

待办页一次读取返回 **522 条舰队拍板条目、649 KB**，其中 **507 条（94%）前端根本不渲染**。

实测（cell `1da519d4c1c0bf89`，2026-11-24）：

| 桶 | 条数 | 前端是否渲染 |
|---|---|---|
| `waiting` | 14 | 是（「等你」页签） |
| `inflight` | 1 | 是（「在途」页签） |
| `context` | **507** | **否 —— 前端只有两个页签，没有 context** |

`context` 是合法历史：492 条 `expired`（小时级清扫正常标记的）+ 14 条 `delivered` + 1 条 `rejected`。
问题不是数据错，是**读面把整库历史塞进一次响应**，而没有任何消费者读它。

代价是真金白银的：每次刷新待办要传近 1 MB（8 个 lane 合计），而 `expired` 条目会随运行天数**单调增长**——现在是 492 条，一个月后更多，没有上界。

## What Changes

- `fleet-decision` lane 的 `context` 桶加上界：每支舰队只保留最近 N 条可重开历史，并在返回值中声明「被省略了多少」。
- 省略 MUST 可见：响应携带 `omitted` 计数，使「没有更多历史」与「历史被截断」不可能同形。
- 不新增页签、不新增读面：`expired` 的重开入口仍是舰队车道自己的端点；本次只保证**读到的仍然可读**，而非保证「全部可读」。

**不改动**：`waiting`/`inflight` 的构成与计数（14/1，已与角标口径一致）；`fleets-db.js` 的 `listDecisions` 语义（其他调用方依赖「全取」）；任何写入路径。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `owner-inbox`: 「待办分『等你』与『在途』两页签」这条要求补上 `context` 桶的上界语义——现有规范只规定「过期不计入等你、仍可读取并重开」，未规定**一次读取能返回多少**，于是实现把所有历史都返回了。

## Impact

- `server/owner-inbox.js` 的 `readFleetDecisions`（单函数）。
- `owner-inbox` 的 spec 新增一条上界要求。
- 前端、小程序、原生**零改动**（三端都不渲染 context）。
- 不影响角标（`countOwnerOpenDecisions` 仍是 `open AND route='owner'`）。
