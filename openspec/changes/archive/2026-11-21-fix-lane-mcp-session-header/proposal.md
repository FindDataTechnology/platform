# fix-lane-mcp-session-header

## Why

车道 `/api/lines/<line>/proxy/*` 今天**不能真正承载 MCP 会话**，而这不是配置问题，是转发面漏了两个协议头：

- **请求方向**只钉 `content-type` / `accept` / `authorization`（`gateway/line-proxy.js` 里那三个），
  客户从第二个请求起带的 `mcp-session-id` 从来没到过上游；
- **响应方向**只回抄 `x-fd-line` 与 `content-type`，上游 `initialize` 时发的 `mcp-session-id`
  也从来没回到客户手里。

两段合起来的效果，2026-11-15 在 `fd-prod` 现测（平台 pod 内，钥匙不打印）：

| 步骤 | 直连 `wire` ClusterIP | 经车道 |
|---|---|---|
| `initialize` | 200，**`mcp-session-id` PRESENT** | 200，**ABSENT** |
| `tools/call` | 正常返回 | **400 `{"code":-32600,"message":"Bad Request: Missing session ID"}`** |

所以只要走车道，任何会话式 MCP 客户端只能停在握手，`tools/list` / `tools/call` 一律 400。
这条缺陷**不报错**：车道照样给 `200 + x-fd-line + 完整 initialize 结果`，`check_line_key_reach.py`
的四档也照样是 `④=2`——「读起来全通」而实际一个工具也调不动。同族于
`green-but-hollow-empty-payloads`：绿得比绿还真。

## What Changes

- `gateway/line-proxy.js` 增加**协议头白名单**（不是整体透传），两个方向各一条：
  - 请求 → 上游：`mcp-session-id`、`mcp-protocol-version`、`last-event-id`（SSE 断点续传要用）
  - 上游 → 客户：`mcp-session-id`、`mcp-protocol-version`
- 白名单保持「只放协议头」这条纪律：`Cookie`、`x-forwarded-*`、网关身份头**一律不转发**，
  理由与既有那行注释一致（整体透传会把调用方身份与网关身份一起带到上游）。
- 顺带：SSE 分支原先在 `res.end()` 前不记 `outcome:"ok"`，补一条——否则「流式请求成功」
  与「请求根本没进来」在日志里分不出来。
- **判据固化**：新增 `scripts/verify-lane-session.mjs`——用一把客户 `sk-` 打真实入口，走
  「`initialize` → 记下会话 id → `tools/call` 一个会碰上游的工具」，只有第三步返回真数据才算通车
  （`initialize` 200 说明不了任何事：线侧 `/mcp` 门是 presence-only，垃圾 bearer 也 200）。
  `--self-test` 四条自证：健康必须判通／会话头回不来／会话头没被转发／连不上判不出。
  这条配方此前只活在手工 shell 里，换个人、隔一周就跑不起来。

## Capabilities

### New Capabilities

- `line-proxy-lane`：车道转发面必须让 MCP 会话头双向通过，且只放行协议头白名单。

### Modified Capabilities

（无——换票、身份判定、`503 upstream_unresolved` 这些既有承诺都不动）

## Impact

- 代码：`gateway/line-proxy.js`（请求头构造 + 响应头回抄 + SSE 日志）、`scripts/verify-lane-session.mjs`
  （判据固化）、单测。
- 不改清单、不改 Secret、不改 `LINE_EXCHANGE_LINES`：**已开通的 lex / wire 自动受益**，
  因为它们本来就发 `mcp-session-id`（wire 实测 `mcp-session-id` 在直连响应头里）。
- 上产：需要一次平台滚片（`platform` 镜像）。回滚＝把那一笔 revert 后重出片，无数据面影响。
- 风险面评估：多转发三个请求头都是协议自描述的短字符串（session id / 版本 / 事件 id），
  不含凭据；上游要的是它们、别家服务忽略它们。
