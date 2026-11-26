# 真账号端到端验收（2026-11-26，生产 platform.finddatatech.cloud）

身份：ego-browser 复用真登录态 `aloadtree@gmail.com`（管理员）。

## 5.1 出片

| 环节 | 证据 |
|---|---|
| 快照 1 | `paas faf61ebf6` → `FindDataTechnology/platform@0db7448`，`image` run success |
| 快照 2 | `paas b69a7cfbf` → `@14af991`，`image` run success |
| 快照 3 | `paas 60795204b` → `@8c35f0c`，`image` run success（终片） |
| relay | `19:26:38 OK …sha-0db7448 (5s)`；`20:36:47 OK …sha-14af991 (3s)`；`21:01:52 OK …sha-8c35f0c (5s)` |
| ccr 实证 | skopeo inspect 三 tag 均回 Created（19:27 / 20:37 / 21:02） |
| GitOps | `8d8cec5e` → `65515c5b` → `03a19f31`，platform-core 四份同片，ArgoCD 对齐后 rollout 全绿 |

## 5.2 真账号走查

1. **卡片上牌**：应用中心出现「柏讯·模拟交易」，在**柏讯组内**（与柏讯卡并列），
   副标题"…实盘无涉"。未连接时徽标「未连接」+ 去连接，**无看板按钮**。
2. **line 归属修复**：客服台 / 舰队模板回到壹座组（此前静默排最后）。
3. **铸令牌**：paper.finddatatech.cloud 注册真账号 → 自动建账户
   `default (PAPER-BC5242F1D4FF)` 10 万现金 → `设置 → API tokens` 铸 `fdt_irXWL_…`。
   直连验证：`GET /api/v1/accounts` 200 返回真实账户。
4. **连接**：壹座 设置→连接→柏讯·模拟交易 粘贴 → 面板「已连接 · 更新于 20:02」，
   卡片徽标转 `connected`，**看板按钮出现**。
5. **看板四块真数据**（真下单/真持仓造出）：
   - 概览：账户 default、cash 99422.8558、equity 99998.8558
   - 持仓：`000600 · 100 @ 5.77`（市价单真实成交）
   - 未结订单：`BUY 100 000600 · LIMIT·OPEN · 限价 5`（限价单真实挂单）
   - 策略运行：空（该账户确无运行）
6. **断开降级**：断开后卡片回「未连接」，直接敲 `/boards/paper-trading` 显示
   「尚未连接 / 连接 模拟交易 后…/ 去连接」——不渲染破损指标格。

## 走查撞到的三个真缺陷（已修，b69a7cfbf）

夹具与真形状不一致，测试全绿但线上错：

1. `daily-pnl` 真端点是 `{daily_pnl, realized_today, unrealized, gaps, …}`，适配器读 `total`
   → 200 之下整块报「部分缺失：当日盈亏」。修：读 `daily_pnl`，夹具换 `REAL_PNL()`。
2. 服务用 Decimal(8)，看板直接显示 `BUY 100.00000000 000600`。修：`trimZeros()`。
3. `board.metric.{account,cash,equity,daily_pnl,live_runs}` 五语缺失，页面回退显示原始键。
   修：五语补齐。
4. 概览里的 metrics 值（cash/equity/daily_pnl）同样带 Decimal(8) 尾零——修 daily_pnl 后
   equity 仍显示 `99998.8558000000`。修：metrics 与列表同口径裁零（60795204b）。

四条都补了断言（字段名 / 列表与指标两处裁零 / 无 error），否则会再次静默通过。

## 已知限制 / 未取证

- **持仓块不显示未实现盈亏**：真 `/positions` 只回 `realized_pnl`，无 `unrealized_pnl`
  （适配器该徽标本就是条件渲染，降级为只显示数量/均价）——是服务字段缺口，不是看板缺陷。
- **5.3 反向（看板打开无新增模型回合）**：**已取证**。`GET /api/trace/turns?limit=500`
  在打开 `/boards/paper-trading` 之前 200 条、等待 8s 之后再读仍是 200 条，delta = 0。
- 走查期间 cheap-4 出现 ephemeral-storage 逐出，模拟交易 pod 两次重建（服务本身
  与我改的 platform 无关）；恢复后 `/health` 200，看板数据正常。

## 终片 UI 取证（8c35f0c）

- 应用中心：柏讯组内「柏讯·模拟交易」卡，徽标「已连接」，主按钮「看板」。
- 看板概览：账户 default · 现金 99422.8558 · 权益 99998.8558 · 当日盈亏 -4 ·
  在跑策略 0，五个指标全中文标签、尾零已裁、无「部分缺失」提示。
- 四页签（概览/持仓/未结订单/策略运行）从适配器块派生，与其它线看板一致。
