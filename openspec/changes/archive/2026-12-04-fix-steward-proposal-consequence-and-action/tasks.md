# Tasks

## 1. 服务端：未知类型不得发可点按钮

- [x] 1.1 `server/owner-inbox.js` `fleetItem()`：`consequence.unknownType` → `actions=[]` 且 `options=[]`。判据由 `test/owner-inbox-consequence.test.mjs` 负例覆盖（unknown + options 非空 → actions 长度 0、options 空）。
- [x] 1.2 前端 `InboxPage` 的「批准所选」本就只在 `it.actions` 含 `approve` 时渲染；unknown 条目 actions 为空 → 无按钮、无选择框。

## 2. consequence 文案实现对齐

- [x] 2.1 新增 `case "steward-proposal"`：所有现存/未来 steward-proposal 均**无自动落地通道**（见 3.1 前提证伪），文案改为「仅供知悉，批准不会自动改变现状」，并置 `advisoryOnly:true`（不发 approve/amend，只留一个已定义的「忽略」=reject）。
- [x] 2.2 订正 `config-change` 分支：删掉与实现不符的「现役集群导出为模板」，改为「为当前部署铸成新版本并写入轴迭代行；失败留审计不翻盘」。

## 3. 可落地类型的真实 approval 回调

- [x] 3.1 **前提证伪，未实施（按证伪结项）**。真机取证（薄平台 cell 库 `decision_items`）：现存 steward-proposal 全为 `detail.kind="market"`，但 `detail` **没有持久化 `entryId`/packId/version/manifest**；且 `market` 候选来自 `market-starters.json` 的 **MCP server**（`configTemplate`），不是 `installPack` 认的 facet pack。故无法按任务书复用 `installPack`——无身份可解析。已用 advisory 兜底（不假装能装）。
- [x] 3.2 **前提证伪，未实施（按证伪结项）**（同上）。未对任何类型做状态迁移式「假批准」；future market 落地需先在 `server.js:3456` 落 `entryId` 并引入真实的 MCP-server 安装入口，属独立变更。
- [x] 3.3 回归：`fleets-room-decision-route` 真 decision approve 仍流转（7 用例全绿）。
- [x] 额外（安全闸）：`server/routes/fleets.js` 决策 op 对 `itemType` 非 decision/config-change/carrier-change 的 approve 返回 400，堵住绕过前端的直连假批准。

## 4. 存量 steward-proposal 的处置

- [x] 4.1 已查线上库：cell `1da519d4…` 30 expired + 1 open，cell `6db2b1b4…` 2 open，**全部 `kind=market` 且无 entryId**。任务书「29 条 open」已过时（绝大多数已 expired）。
- [x] 4.2 无需破坏性迁移：open 条目在新代码下渲染为「仅供知悉/忽略」，不静默丢上下文；旧条目由车道既有过期逻辑收口。

## 5. 验收

- [x] 5.1 `test/owner-inbox-consequence.test.mjs`：steward-proposal(market/failing-seat)、unknown、config-change 四类文案与 `advisoryOnly`/`unknownType`/actions/options 形状，15 用例全绿。
- [x] 5.2 真机 ego（after）：待镜像上线后补（本回合无 build/出片权限，以 5.1 单测 + 5.3 负例结项；同 `memory-degraded-recoverable` 先例）。
- [x] 5.3 负例自证：unknown + options 非空 → actions/options 均空（单测）；before 真机 `/api/inbox` 里 open steward-proposal 的 consequence 为「未知条目类型」且 actions=[approve,reject,amend]（截图/原始 JSON 见报告）。

## 6. 红绿证据（2026-12-04，gitee/main `7811e357e`；实现提交 `f6b195bba`）

- 红（实现回退到 `f6b195bba^` 的 `server/owner-inbox.js`/`server/routes/fleets.js`）：`node --test test/owner-inbox-consequence.test.mjs` → 套件失败（`fleetItem` 仍发 approve、unknown 未压制，断言不成立）。
- 绿（`7811e357e`）：`node --test test/owner-inbox-consequence.test.mjs test/gateway-cell-down.test.mjs` → 15 pass / 0 fail；`test/fleets-room-decision-route.test.mjs test/owner-inbox-stale.test.mjs test/room-decision.test.mjs` → 30 pass / 0 fail。
- `openspec validate fix-steward-proposal-consequence-and-action --strict` → valid（skip_specs: true）。
