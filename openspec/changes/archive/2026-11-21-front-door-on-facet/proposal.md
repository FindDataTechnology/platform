# Proposal

## Why

供给域对外有四扇门、两套品牌，而四个门后是同一个库存：

- `agent.finddatatech.cloud`、`skills.finddatatech.cloud` 是同一份静态站（一个全量、一个预选技能），
  品牌串是「壹座·智能体素材广场」；
- `mcp.finddatatech.cloud` 匿名根 302 到 `agent./?species=mcp`，其余路径进 registry 控制台；
- `facet.finddatatech.cloud` 是谦面自己的外壳，标题是「谦面 Facet — 智能体市场」。

同一个产品在四个宿主名下用了两个名字，且说出这个名字的域名（`agent.`）属于**另一条产品线**。今天
用户已经指出这处不对：「packs 那个网址更应该放到谦面里」。C1 让谦面具备了直供门厅与机器面的能力，
本变更把**门**收回到谦面名下。

## What Changes

- **`facet.finddatatech.cloud` 成为唯一正门**：门厅、橱窗、素材目录、文档、工作台、控制台、机器面全部在
  这一个域下；品牌串归一为谦面。
- **`agent.` 转为兼容门**：HTML 请求 301 到正门；**机器面（`/llms.txt`、`/llms-full.txt`、`/catalog.json`、
  `/robots.txt`）与每素材页（`/materials/*`）原样 200 直出，不跳转**——因为 1067 个已存在的深链与 AI 爬虫
  都指着它，跳转会让每个爬取多一跳、并且让「机器面地址」变成不稳定契约。
- **`skills.` 转为 301** 到正门并预选技能物种（保留 90 天，之后视回归情况退役）。
- **`mcp.` 收窄为纯执行面**：协议端点 `/＜server＞/mcp`、`/api/*`、`/health` 原样；匿名根改为指向正门门厅；
  控制台不再作为产品入口（C1 已把它降为操作员面）。
- **证书与边缘**：SAN 集合不减少（只增不减），上行指向按域逐个切换并读回核验；雷池并域按既有家法执行。
- **消费方清单同步**：官网 academy 深链、`fleet-packs` 的 `pack_url`、CLI 文档、`edge-probe` 的
  `live_hosts` 与 `expect_edge`、`plaza-export` 的 `siteBase` 默认值，一次性对齐。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-materials-plaza`: 「三域一库存」的门表改写为「一扇正门 + 兼容门」——`facet.` 是正门，
  `agent.` 只对 HTML 跳转、机器面与素材页原样直出，`skills.` 为预选跳转，`mcp.` 的匿名根指向正门；
  证书 SAN 只增不减的约束保留。
- `facet-platform`: 正门与品牌归一——谦面服务的公网地址是唯一产品地址，注册为独立部署契约的一部分；
  壹座的反代入口不变。

## Impact

- **部署**：雷池 site 31 的上行映射（`agent.`/`skills.` 从 `127.0.0.1:8080` 改为谦面 mesh 地址）、
  Caddy 块、acme SAN 重签与装证；`fd-infra-deploy/all-services/prod/edge-probe.yaml` 的目标与期望边。
- **旁挂资产**：`paas/site-plaza/deploy/README.md`（部署配方）、`paas/scripts/deploy-plaza.sh`
  （打印的 Caddy 块与验证清单）。
- **消费方**：`fd-official-web` academy 页的 `pack_url`、`fleet-packs` 的脚本默认 base、CLI 帮助文本。
- **不受影响**：协议端点、API、`#/packs/<id>` 深链形状、壹座本体、萬星、柏讯。
- **风险**：证书与边缘是唯一「错一次全站不可达」的步骤，必须逐域读回核验，且保留旧静态站的盘上副本作为
  秒级回滚物证。

## Rollback

任一域切错：把雷池该域的 upline 改回原值并重载 Caddy（不重签证书，SAN 未变）。正门本身不回退——它是
C1 的产物；回退粒度是「单域上行」，不是整站。
