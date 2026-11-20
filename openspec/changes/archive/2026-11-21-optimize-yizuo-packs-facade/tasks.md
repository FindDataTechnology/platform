# Tasks

## 1. 规格落定（本仓，无生产变更）

- [x] 1.1 `registry-product-home` 四条需求收敛为两条：三条删除（落地页 ×2、公开摘要端点），一条改品牌串，一条新增（匿名根路径 302）。验证：`openspec validate optimize-yizuo-packs-facade --strict` 绿，且 delta 的 REMOVED/MODIFIED 标题与主 spec 逐字匹配（validate 会报「Archive would refuse」时即不匹配）。
- [x] 1.2 `native-lexicon` 的品牌串需求改为「registry 客户可达面由 registry-product-home 承载」，删掉「登记为后续项」那句。验证：同上，且 delta 正文与主 spec 只差这一句（`diff` 可复核）。

## 2. 品牌串落地（registry fork 仓 `~/code/mcp-gateway-registry`）

- [x] 2.1 `registry/static/index.html` 的 `<title>` 与 `<meta name="description">` 改为素材广场品牌串。验证：构建后抓 `GET /login` 的 HTML，`grep -c "AI Gateway & Registry"` 为 0 且标题含品牌串。（改在**出片线** `FindDataTechnology/fd-mcp-registry` 的 `fd-brand-v5` 分支；重建产物 title 已是「壹座·智能体素材广场 — Yizuo Agent Materials Plaza」。原先改在 `~/code/mcp-gateway-registry` 是错的——那是上游谱系的工作副本，不是出片源，见 ledger §17）
- [x] 2.2 五语 i18n 里客户可达面的品牌键改为对应译名（zh 主轨 + en/es/fr/ja 副轨）。验证：`grep -rn "壹座·Packs"` 在客户可达面文案文件中命中 0（历史文档除外）。（该树只有 zh 副轨 `shell.zh.json`（原译「AI 网关与注册处」）与 en 源串；二者已改。源码全树 `AI Gateway & Registry` 命中 0。另改 `effective_ui_title` 的两档默认值、前端两处兜底、SPA 外壳，共 8 处源码 + 6 条测试断言）
- [x] 2.3 走 registry 自己的出片线滚镜像，现网复核。验证：`curl -s https://mcp.finddatatech.cloud/login | grep -o "<title>[^<]*</title>"` 显示素材广场品牌串；`curl -sI https://mcp.finddatatech.cloud/` 仍是 302 到 `agent.finddatatech.cloud/?species=mcp`**且**该 302 在本变更前后行为逐字节一致。
  **2026-11-20 已上线**：先合流（main ab9b55e→1a78ace，那 8 笔功能修复本就在生产跑），再叠品牌改动 → `5a668e2`，镜像 `mcp-registry:sha-5a668e2` 滚上生产。验收：`/login` 标题 = 壹座·智能体素材广场 — Yizuo Agent Materials Plaza，上游串命中 0；`/api/version` 的 ui_title 亦是新品牌（这个值来自 out-of-band Secret `mcp-registry-env` 的 `UI_TITLE`，已 patch，见 ledger §17.6）。

## 3. 门面行为回归（防改标题时碰坏分流）

- [x] 3.1 三个态各验一次：匿名根 `302`；带 `mcp_gateway_session` cookie 的根 `200` 控制台；协议端点 `/<server>/mcp` 的鉴权结论与改前一致。验证：三条 `curl` 的状态码逐一记录，与前一日基线相同。（实测与基线逐字一致：匿名根 302→agent/?species=mcp、带 mcp_gateway_session 200、/law-bench/mcp 401、health 200）
- [x] 3.2 确认 WAF 的 `sl-session` cookie 不参与判定：带 `sl-session` 但不带 registry 会话仍 302。验证：`curl -H 'Cookie: sl-session=x' -o /dev/null -w '%{http_code}'` = 302。（实测 302）

## Workflow follow-up

- registry pod 的 exitCode 137 重启、`registry-credential-renewal` 连错，与本 change 无关，
  落在工作区根的 `optimize-yizuo-packs` 之外另立。
- 广场数据新鲜度与告警出口修复在 `optimize-yizuo-packs`（工作区根）——本 change 只接管
  「访客从哪进来、客户面叫什么」。
