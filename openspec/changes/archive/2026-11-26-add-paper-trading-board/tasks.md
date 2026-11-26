# Tasks

> 本 change 依赖 A（公网入口）才好做真数据验收；适配器与测试本身可在 A 之前写完。

## 1. 端点核对（写代码前）

- [x] 1.1（已核：/api/v1/accounts、/{id}、/positions、/daily-pnl、/orders、/strategy-runs）在 `fd-paper-trading/src/fd_paper_trading/api/routes/` 里逐个确认四块要用的真实端点与字段：
      账户列表 / 账户摘要 / 持仓 / 订单（含 limit 与 status 过滤）/ 策略列表 / 某策略的 runs /
      日盈亏。把确切路径与响应字段抄进本 change 的 `design.md` 附录（不改 design 结构）。
      验证：每个端点用真 token 在 pod 内 `curl` 一次均为 200，输出留 `reports/`。

## 2. 适配器

- [x] 2.1（已做）`lib/board-adapters.js` 新增 `PaperTradingBoardAdapter extends BoardAdapter`：
      `fetchBlocks(ctx)` 按 D1 四块取数；`unconnected(reason)` 复用同一形状
      （`connectPath: connectPathForRef(PAPER_TRADING_CREDENTIAL_REF)`）。
      验证：`node --test scripts/test-paper-trading-board.mjs`。
- [x] 2.2（已做，测试覆盖三路径）凭据：`deps.liveToken(email, "paper-trading")`；任一请求 401 ⇒
      `deps.markInvalid(email,"paper-trading")` 后整页 `unconnected("expired")`；非 401 失败 ⇒ 只该块
      `error`。验证：测试覆盖三种路径（无 token / 401 / 单块 500）。
- [x] 2.3（已做）只读：四块都不带 `actions`。验证：测试对每个块断言 `actions === undefined`。
- [x] 2.4（已做 + BOARD_LINES）注册：`ADAPTERS` 增 `["paper-trading", new PaperTradingBoardAdapter()]`。
      验证：`listBoardLines()` 含 `paper-trading`；`scripts/test-board-tabs-agreement.mjs` 不回归。

## 3. 卡片与入口

- [x] 3.1 `web/src/lib/appCatalog.ts`：`BOARD_CREDENTIAL` 增 `"paper-trading": "paper-trading"`；
      新增一张「模拟交易」卡（品牌归柏讯线、凭据 `paper-trading`、url = 服务公网入口）。
      卡片本体在 `agents.json`（`id: paper-trading`、`line: wire`）；顺带修了 serialize 白名单
      从不转发 `line` 的暗病（crm-desk/fleet-templates 的归属声明死在服务端，卡片一直
      静默排最后）——`scripts/test-catalog-app-line-attribution.mjs` 钉住。
      验证：`scripts/test-app-center.mjs` 22/22 绿；`node --test scripts/test-catalog-app-line-attribution.mjs` 绿；
      `npx tsc --noEmit -p web/tsconfig.json` 零错；e2e GRID_ORDER 已随真实顺序更新。
- [x] 3.2 文案（五语）：卡片名、副标题、看板空态与未连接提示。卡片名/副标题由目录条目自带
      （与既有产品卡同模式，单一语言）；看板页签 `positions/orders/runs` 五语补齐；
      空态与未连接提示走既有泛化文案（`board.unconnected.*`、`board.empty`），无需逐线新增。
      验证：五 locale JSON 可解析且键齐全；`npx tsc --noEmit` 零错（全量 `npm run build` 交 CI——8GB 本机纪律）。
- [x] 3.3 未连接时卡片不给「看板」主按钮（`boardAvailable` 既有判据即覆盖）。
      验证：`scripts/test-app-center.mjs`「paper-trading card: own badge, board gated on its own
      fdt_ credential (3.3)」断言四态（disconnected/stale → 无看板；connected → 提供；null 投影 → 无）。

## 4. 测试与闸

- [x] 4.1（已做，5/5）`scripts/test-paper-trading-board.mjs`（假上游 HTTP）：四块渲染真实形状、401 清凭据、
      单块失败不传染、每块带深链、无 actions、无模型回合（断言适配器路径不 import 任何
      copilot/agent 模块）。验证：`node --test` 全绿。
- [x] 4.2 把该测试纳入既有 board 测试集合的入口（`package.json` 无 `test:boards` 脚本，仓库惯例是
      每个测试文件头注释自带 `node --test scripts/test-<name>.mjs`；本测试已按此并列）。
      验证：一条命令全绿——`node --test scripts/test-facet-line-board.mjs scripts/test-wire-line-board.mjs
      scripts/test-paper-trading-board.mjs scripts/test-board-tabs-agreement.mjs scripts/test-ops-console-board.mjs`。

## 5. 验收

- [x] 5.1 出片（公开仓 CI → hkccr → ccr → 滚 `all-services-prod` 的 platform tag）。
      验证：三片 0db7448 / 14af991 / 8c35f0c，image run 全绿，relay OK + skopeo ccr 实证，
      platform-core 四份同片 rollout 全绿。证据见 `reports/2026-11-26-live-acceptance.md`。
- [x] 5.2 真账号（ego 复用 `aloadtree@gmail.com` 登录态）：铸真 `fdt_`（paper 站注册即得账户）
      → 连接 → `/boards/paper-trading` 四块真数据（真限价单 + 真成交持仓）→ 断开回未连接卡，
      直接敲 URL 显示「尚未连接」。验证：报告 §5.2；走查撞到的四个夹具≠真形状缺陷已修
      （b69a7cfbf + 60795204b）。
- [x] 5.3 反向：看板打开期间会话无新增模型回合。验证：`/api/trace/turns` 前后均 200 条，delta=0。
- [ ] 5.4 `openspec validate add-paper-trading-board --strict` 通过；`line-boards` delta sync 进主 spec。
