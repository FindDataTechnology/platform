# 跨机器派发到本机团队（facet → 本机 a2a 门）

> 场景：团队跑在**本机**（壹座平台 + 本机的 persona 岗位），调用方是**另一台机器**上的 facet。
> 一句话：facet 用 `--endpoint` 打本机团队门，门用本机运行时跑那一轮，把文本回给 facet。

## 本机要准备的三件事

1. **监听全卡**：`HOST=0.0.0.0`（默认 `localhost`，只监听回环，别台机器连不上，实测 `http=000`）。

2. **团队密钥**：`TEAM_A2A_TOKEN=<长的随机串>`。门的调用方身份只认两样：真会话 Bearer，
   或这个共享密钥（认成团队主人 `cellUserEmail || owner@local`）。两类都没有就 `401`——
   `server/caller-identity.js` 明令禁止回落到主人或匿名，不要指望它「默认放行」。

3. **团队卡发布时声明接收岗**：`POST /api/teams/cards/<handle>` 带 `fleetId` + `reception=<本队岗位 id>`。
   接收岗可以是 `a2a` 远端岗，也可以是 `persona` 岗位（本机跑）。不声明 → 调用时 `409 no_reception`。

## 调用方（facet，另一台机器）

```bash
facet run --pack <包引用> --role steward \
  --task "一句话汇报队况" \
  --endpoint http://<本机局域网IP>:<port>/api/teams/<handle>/a2a \
  --a2a-token "$TEAM_A2A_TOKEN"
```

- 走 a2a 的条件是**两件**：岗位声明了 `serving.protocol=a2a`，且给了端点。缺任一条走本地会话。
- A2A 失败会如实报失败，不会静默改跑本地。
- 原始 JSON-RPC 调试：
  `curl -X POST http://<IP>:<port>/api/teams/<handle>/a2a -H 'Authorization: Bearer <token>' -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":"1","method":"message/send","params":{"message":{"role":"user","messageId":"m1","parts":[{"kind":"text","text":"你好"}]}}}'`

## 会看到的错，以及它们各自的意思

| 现象 | 意思 | 怎么办 |
|---|---|---|
| 连接被拒 / `http=000` | 平台只监听回环，或端口没开 | `HOST=0.0.0.0`，确认防火墙 |
| `401 Caller identity could not be resolved` | 没带凭据，或 `TEAM_A2A_TOKEN` 没配/不匹配 | 配同一个密钥，或带真会话 Bearer |
| `409 no_reception` | 团队卡没声明接收岗，或接收岗不在本队 | 发布时带 `reception` |
| `500` + `turn_failed: no API key ...` | 门的链路是通的，模型线路没配 | 给启动环境补模型凭据（不是门的 bug） |

## 已知边界

- persona 接收岗跑的是一轮**独立会话**：persona 组合在新会话上，不动主人当前会话；不流式（流式调用只会收到一份最终文本）。
- 跨机器调用目前**不做**委托深度累加：persona 接收是链路终点，`depth` 记 0。
- 团队门一次拒绝只回一个 JSON-RPC 错误，不会带走进程（2026-12-21 修：`message/send` 的 `Promise.race` 已在 try 里）。

## 托管网关（多 cell 拓扑）上的调用面

自托管单机只有一个面（`/api/teams/<handle>/a2a`）；托管部署是多 cell 拓扑，外部
调用只有网关那一个面，多一段 `cellId`：

```bash
curl -sS -H "Authorization: Bearer $TEAM_A2A_TOKEN" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"role":"user","parts":[{"kind":"text","text":"在吗"}]}}}' \
  https://<host>/api/teams/<cellId>/<handle>/a2a
```

- `cellId` 是目录卡上那个 `cellId`（`cellIdFor(主人邮箱)` 的哈希），不是邮箱。
- 网关机器门：`machineTokenMatches` 常量时间比对 `TEAM_A2A_TOKEN`；未配令牌整门
  不开。命中后以目标 cell 的主人身份转发，`Authorization` 原样带到 cell，团队门
  自己再判一次（两道门都在）。
- cell 被空闲回收时，网关按 `cellId` 找到主人、走同一 spawner 唤醒再转发，所以
  远程调用不必先「热一下」。
- 失败形状：无令牌/错令牌 `401 {"error":"Authentication required"}`；`cellId` 不
  存在或该 cell 没有这张卡 `404 {"error":"not found"}`；cell 起来失败
  `502 {"error":{"code":"internal_error",…}}`。
