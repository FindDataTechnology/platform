> **延后（2026-11-21 10:55）**：0/17 未开工，且**整条都是边缘配置改动**——实读 Caddyfile 与雷池站点
> JSON、逐域切上行（skills./agent. 重定向、agent. 机器面直出、mcp. 匿名根改指正门）、
> 改 Caddy 后须 restart 而非 reload（未匹配 host 会静默回 200）。
> 这类改动没有"改错了再看"的余地：一个 upline 写错，域名当场 502 或证书不匹配。
> 无人值守时段不做，需窗口 + 人在旁边逐条 curl 验。

# Tasks

## 1. 边缘现状实读（以实读为准，不信文档）

- [ ] 1.1 实读 `agent.`/`skills.` 落地那台的 `Caddyfile` 与雷池站点 JSON，记录每域的 upline、是否经雷池（`Via` 头）、TLS 终止点；验证：产出一张三域现状表（upline / edge / cert），并与 `edge-probe.yaml` 的 `expect_edge` 逐条对照，差异具名。
- [ ] 1.2 记录当前证书 SAN 全集；验证：`openssl s_client -connect <host>:443 -servername <host> | openssl x509 -noout -text | grep -A2 "Subject Alternative Name"` 输出存档，作为「只增不减」的基线。
- [ ] 1.3 复核旧静态站在盘上的副本仍在且完整（回滚物证）；验证：`ls` 目录存在且 `counts.json` 可读。

## 2. 逐域切上行

- [ ] 2.1 `skills.` → 正门并预选技能物种；验证：`curl -sI https://skills.finddatatech.cloud/` 为 30x 指向 `facet.finddatatech.cloud` 且带物种参数。
- [ ] 2.2 `agent.` 的 HTML 请求 301 → 正门；验证：`curl -sI https://agent.finddatatech.cloud/` 为 301 指向正门；`curl -s https://agent.finddatatech.cloud/ | grep -c '智能体素材广场'` = 0（不再是独立的品牌落地页）。
- [ ] 2.3 `agent.` 的机器面与 `/materials/*` 200 直出、不跳转；验证：四条根路径 `curl -sI` 均为 200 且 `content-type` 非 `text/html`；任意一个已发布 `/materials/<slug>` 为 200 且无 `Location`；并 `diff` 与 `facet.` 同名路径逐字节一致。
- [ ] 2.4 `mcp.` 匿名根改指正门；带会话仍进控制台；协议端点与 API 不变；验证：三态 curl 状态码逐条记录，`/<server>/mcp` 与 `/api/*` 与改动前基线一致。
- [ ] 2.5 Caddy 改配置后按既有坑位 restart（不用 reload）；验证：未匹配 host 不再静默回 200（用一个不存在的 Host 头请求一次，断言非 200）。

## 3. 证书

- [ ] 3.1 SAN 重签（只增不减）并 push-cert，先装新证；验证：新证 SAN ⊇ 基线 SAN，且四域 TLS 握手全部成功。
- [ ] 3.2 确认新证生效后自清旧证；验证：装证前后同一 `openssl s_client` 输出对比，旧 serial 不再被提供。

## 4. 消费方清单同步

- [ ] 4.1 `fd-official-web` academy 的 `pack_url` 与文中市场地址改为正门；验证：`grep -rn "agent.finddatatech.cloud\|facet.finddatatech.cloud" fd-official-web/src/content` 无产品叙事语境下的 `agent.`。
- [ ] 4.2 `fleet-packs` 脚本默认 base 与文档改正门；验证：`grep -rn "finddatatech.cloud" fleet-packs/{tooling,scripts,docs}` 只出现正门地址。
- [ ] 4.3 CLI 帮助文本与 `facet/web/src/cliFacts.ts` 的市场地址；验证：`grep -rn "agent.finddatatech" paas/facet paas/scripts` 为空（或仅剩兼容注释并具名理由）。
- [ ] 4.4 `edge-probe.yaml` 的目标与期望边同步（含 `live_hosts`）；验证：探针跑一轮，四域结论与 1.1 的现状表一致。

## 5. 集成验收

- [ ] 5.1 四域 × 三态矩阵一轮（匿名根 / 带会话根 / 协议端点）；验证：状态码与跳转目标逐条贴出，与规格场景一一对应。
- [ ] 5.2 品牌唯一性：四域任一响应里不出现第二个产品品牌串；验证：`for h in ...; do curl -s https://$h/ ; done | grep -c '<第二个品牌>'` = 0。
- [ ] 5.3 机器面地址稳定性：同一素材页在两个门上逐字节一致；验证：`diff <(curl -s https://agent./materials/x) <(curl -s https://facet./materials/x)` 为空。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`。
- `skills.` 的退役留给后续变更（兼容窗口评估后）。
