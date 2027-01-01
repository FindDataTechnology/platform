# 运维入口是一次会话，不是一个网页

> 2026-01 起生效。旧的运维面板（独立域名）已退役，公网回 410。

## 为什么拆

那个面板把基础设施信息（机器、服务、端口、运行态）暴露在公网，且与 Tide 运维岗的账本
形成**两套事实源**：看板上看到的和账本里记的不是一回事时，人无法判断该信哪个。
运维信息越真实，越不该挂在一个网页上。

## 现在怎么读运维

入口是**会话**，读面是能力 op（`tide-ops-capability`），不是页面：

```bash
# 机器现状（心跳 + 最近事件 + evidenceGap）
node scripts/ops-cli.mjs nodes
# 总体裁决：ok / degraded / incident / unknown（账本不可读判 unknown，不画成 ok）
node scripts/ops-cli.mjs verdict
# 某台机器最近发生了什么（kinds 可选：heartbeat/service.state/disk.pressure/action.request…）
node scripts/ops-cli.mjs events --node bruces-mac --since 6h
# 受控动作：下发与回执
node scripts/ops-cli.mjs actions
node scripts/ops-cli.mjs requests
```

同一批数据也走平台能力 op 面，供别的 harness 读：

```
GET /api/ability-ops/tide-ops-capability/ops.{nodes|nodeEvents|identities|verdict|actions|actionRequests}
```

两者读的都是同一个账本（`lib/ops-service.js` → `work_nodes` / `node_events` /
`ops_action_requests`），所以"会话里说的"和"账本里记的"不会分叉。

## 边界

- **只听机器自己说**：机器上装代理（`scripts/ops-agent.mjs`，出站、不监听端口、24h 轮换凭据），
  平台不主动连机器、不存 SSH 凭据。采集面按 osquery 语义，明确不采环境变量、凭据、用户文档。
- **动作走白名单**：`OPS_ACTIONS` 只登记只读 `runDiagnostic`；白名单外一律 403 且不留痕。
  安装组件、重启服务要过审批门（5.2，未开）。
- **没有网页**：仓内与部署仓均无运维读面公网路由；域名解析后只拿到一句 410 退役说明。

## 回滚

面板退役是两步可逆：revert 部署仓里的退役提交 + 把控制台 Deployment 扩回 1 副本，
再在入口网关把旧面板站点改回反向代理。
不建议回滚——回滚等于把基础设施信息重新挂回公网。
