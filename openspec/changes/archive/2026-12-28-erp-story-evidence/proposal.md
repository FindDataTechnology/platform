---
stories:
  - us-erp-ledger-balance
---

# erp 故事证据：演示租户的科目余额可查，借贷自洽

## Stories

- us-erp-ledger-balance

## Why

erp 蓝图里 `us-erp-ledger-balance` 已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

账本内核本体不在本仓（产品在 erp.finddatatech.cloud / fd-erp-ledger-mcp，本仓只登记领域与目录入口），但本仓已登记真实实测回执与产品契约：

- `web/public/domains.json` erp.demo.expected：2026-11-29 fd-erp-ledger-mcp `query_balance` 对 acme 演示租户的真实回执（1300/4000 借/贷 50.00/50.00 余额 0.00 各 2 笔；memo.invest_decision 借/贷 1.00/1.00 余额 0.00 2 笔）；
- `market-catalog.json` fd-erp-ledger-mcp：复式账本内核契约（写路径只出 proposal、确认门唯一落账；借贷必平由数据库约束强制；已落账分录 append-only）；
- `lib/wire-tool-risk.js`：ERP 工具面风险快照（`query_balance`=read、`submit_proposal`=write、`confirm_proposal`=destructive，无绕过确认门的直接记账写工具）。

## What Changes

1. `scripts/test-erp-stories.mjs`：`us-erp-ledger-balance` 的 2 条场景判据（真实实测回执 + 合约/工具面锚；负例构造不平衡分录证明复式恒等式判不平衡）。
2. `acceptance.yaml`：2 条 dotted 场景声明（`us-erp-ledger-balance.acc-erp-1` / `us-erp-ledger-balance.acc-erp-2`）。
3. 蓝图 `product-blueprints/erp.yaml` 的 ready 故事 `us-erp-ledger-balance` 双侧登记（`links.changes` 挂本 change，版本 3→4；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-erp-1`：读取 domains.json erp 实测回执（source 指向 fd-erp-ledger-mcp、as_of 2026-11-29、tenant=acme）：1300/4000 科目 debit=credit=50.00、balance=0.00、entries=2；memo.invest_decision 借/贷同值、balance=0.00、entries=2；gateway_mcp face 与 market-catalog 登记 URL 一致；solves[0] 实测证据串含 1300/4000/memo.invest_decision 锚。
- `acc-erp-2`：对回执全部科目逐科目验 余额=借−贷、全部科目借方合计=贷方合计（101.00=101.00）；负例构造不平衡分录（100.00/90.00）证明复式恒等式判不平衡；并锚定内核契约「借贷必平由数据库约束强制 / 写路径只出 proposal，确认门唯一落账」与工具面风险快照（无绕过确认门的直接记账写工具）。

## 非目标

- 不在本仓重实现 ERP 账本内核、不伪造数据库触发器运行；本仓只补故事证据载体与可复跑判据。
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。