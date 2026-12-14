# Design

## Context

动机见 proposal.md「Why」；C1 已让 facet 具备直供门厅与机器面的能力。本变更第二步全部落在**边缘与域名**：

- 四域今天都经雷池 WAF（site 31，18-SAN 证书）→ 各主机 Caddy 块。
- `agent.`/`skills.` 上行是某台主机的 `127.0.0.1:8080`（`file_server` 静态目录）；
  `mcp.` 上行是 registry（cheap-6，hostNetwork :18080 经 auth-server hop）。
- `facet.` 上行是 cheap-3 的 loopback :3200（hostNetwork），已有 Caddy 块。
- 已知不一致：`edge-probe.yaml` 对 `agent.` 标 `expect_edge: false`（无 `Via` 头），与
  `deploy-plaza.sh` 里写的雷池链路不符。**切换前必须实读那台的 `Caddyfile` 与雷池站点配置**，以实读为准。

## Goals / Non-Goals

**Goals:**

- 一个产品地址（`facet.`），其余三个域是明确的兼容/执行语义。
- 机器面与素材深链在 `agent.` 上**零跳转**直出。
- SAN 只增不减；单域可独立回滚。

**Non-Goals:**

- 不改协议端点、不改 API、不改 `#/packs/<id>` 形状。
- 不在本变更退役 `agent.`（保留期间按季度评估；退役是后续独立变更）。
- 不动壹座/萬星/柏讯任何域名。

## Decisions

### D1 正门 = `facet.`，`agent.` 降为兼容门

**决定**：品牌与域名统一到谦面。`agent.` 保留但语义降级：HTML 301，机器面与 `/materials/*` 200 直出。

**被否**：
- 保持 `agent.` 为正门（原 roadmap D4）：品牌与域名永久错位，且违背本轮用户裁定的产品身份。
- `agent.` 全量 301（含机器面）：每个 AI 爬取多一跳，`llms.txt` 这类「稳定机器地址」变得稳定不了；
  且 1067 个已发布素材页的 canonical 会被改写两次。

### D2 兼容门的实现放在边缘，不放应用

**决定**：跳转规则写在雷池/Caddy 层（按 path 匹配），应用不知道兼容门存在。理由：应用侧多一条
host 分支就多一条要测的分支；边缘规则可单域回滚且不改镜像。

**被否**：在 facet 进程里按 `Host` 头分流（需要应用感知四个域名，镜像与 DNS 耦合）。

### D3 机器面与 `/materials/*` 走「同 host 直供」，不代理

**决定**：`agent.` 的这两类路径直连 facet 的同一上游（同一份落地目录），返回 200。等价于「同一个
后端两个 Host 名」，而不是「A 代理 B」。

**为什么**：代理会引入第二跳与第二处缓存语义；同上游直供时，两域内容必然逐字节一致。

### D4 `mcp.` 只留执行面，控制台不再对外宣传

**决定**：匿名根 302 → 正门；控制台仍可达（操作员），但产品面不再链接它。C1 已把控制台降为操作员面，
本变更只改根的落点与文档口径。

### D5 证书与雷池按既有家法执行，逐域读回

**决定**：沿用 `paas/docs/registry-maintenance.md` §9 的并域配方：GET 活体 → 全字段 PUT →
**读回核验**（防读旧写回竞态）→ acme SAN 重签（只增不减）→ push-cert → 逐域 https 断言。

**被否**：分批重签（每次都增加一次断链风险，且 SAN 集合中间态更复杂）。

## Risks / Trade-offs

- **[`agent.` 的真实链路与文档不符]** → 切换前实读那台的 `Caddyfile` 与雷池站点 JSON；若 `expect_edge:false`
  是真的（静态站不经雷池），则跳转规则写在 Caddy，不动雷池该域。
- **[Caddy reload 在这个 unit 上不可用]**（`systemctl reload` 会拒，见 `optimize-yizuo-packs-facade` 记录）
  → 用 `caddy reload --config`；改配置后必须 restart，否则未匹配 host 静默回 200。
- **[证书重签窗口]** → 先装新证再自清旧证，期间双证并存；若装证失败，旧证继续服务（不清旧证）。
- **[`/materials/*` 在 `agent.` 直供依赖落地目录路径不变]** → 落地目录由 C1 提供；本变更只改上游，不改路径。
- **[外部文档仍写 `agent.`]** → 本变更同步 `fd-official-web` academy 的 `pack_url`、`fleet-packs` 默认 base、
  CLI 帮助文本；未覆盖到的按 next-export 自然替换（`pack_url` 是生成物）。

## Migration Plan

1. 实读边缘现状（Caddyfile + 雷池站点 JSON + 证书 SAN），比对 `edge-probe` 与文档，把差异具名记录。
2. 逐域切上行：先 `skills.`（最简单，纯跳转）→ 再 `agent.`（HTML 301 + 机器面直出）→ 再 `mcp.` 根落点。
3. 每域切完立刻跑三态验证（匿名 / 带会话 / 协议端点）并贴状态码。
4. 全部通过后再重签 SAN（只增）并按家法装证。
5. 同步消费方清单（官网、fleet-packs、CLI、edge-probe 的 `live_hosts`/`expect_edge`）。

**回滚**：任一域把上行改回原值 + `caddy reload`；证书不回滚（SAN 未减，不影响任何既有域）。

## Open Questions

- `skills.` 的兼容窗口具体多久（90 天起，按回归情况定）——不影响本变更的规格与任务，可在归档前定。
