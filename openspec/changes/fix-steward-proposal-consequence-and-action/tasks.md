# Tasks

## 1. 服务端：未知类型不得发可点按钮

- [ ] 1.1 `server/owner-inbox.js` `consequenceFor` 的 unknown 默认分支返回 `unknownType: true` 时，`fleetItem()` 判定 `consequence.unknownType` → `actions` 置空、`options` 置空（或保留 options 供展示但不出 approve/select）。判据：`/api/inbox` 中任何 `consequence.unknownType===true` 的条目 `actions.length===0`。
- [ ] 1.2 前端 `InboxPage`：`approve` 按钮仅在 `it.actions` 含对应 op 时渲染（现状已按 `it.actions.some(...)` 选择框，但 approve 用 `approve ?` 派生自 actions；确认 unknown 条目不再渲染「批准所选」）。自证：截图无按钮。

## 2. consequence 文案实现对齐

- [ ] 2.1 新增 `case "steward-proposal"`：按 `detail.kind` 分派文案：
  - `market` → 「批准后：把「<packId>」安装到本运行时（技能/MCP/角色即刻可用）；安装失败会回执原因，不会静默。」
  - 其它 → 「此提议仅供知悉，批准不会自动改变现状；落地请前往 <目标面>。」并 `unknownType`-式压制 approve。
- [ ] 2.2 订正 `config-change` 分支：以 `fleets.js` 迭代回调实现为准，删「现役集群导出为模板」这句与实现不符的措辞，改为「批准后：为当前部署铸成新版本并写入轴迭代行（失败会在后台留审计，不翻盘）」。`boundFields` 同步核对。

## 3. 可落地类型的真实 approval 回调

- [ ] 3.1 `server/routes/fleets.js` approve 分支：命中 `itemType==="steward-proposal" && detail.kind==="market"` 时，调用 `installPack({ packId, version, manifest, user, source:"market" })`（复用 `blueprint-trial.js:334` 的调用形态），把 `{ok, error}` 作为回执写回该 decision 的 `rulingEvidence`/审计；安装失败则回滚状态为 open（或标 failed-with-reason），**不得**在未安装时标记 delivered。
- [ ] 3.2 其余 `steward-proposal`（非 market）与所有「不可直接批准」类型：端点返回 400 `此条目不可直接批准，请前往 <面>`，不做状态迁移。
- [ ] 3.3 回归：真 `decision`（`itemType` 缺省）批准仍送达下一回合（现有行为逐字节不变）。

## 4. 存量 29 条 open steward-proposal 的处置

- [ ] 4.1 上线前查线上 cell 库 `decision_items where item_type='steward-proposal' and state='open'`，按 `detail.kind` 分类。
- [ ] 4.2 给出一次性迁移：market 类转成可批准（补 options/回调就绪），其余转「建议」状态或批量关闭并在 UI 提示「历史建议已归档，可重新扫描」。迁移脚本幂等、可回滚，产出计数报告。

## 5. 验收

- [ ] 5.1 `node --test`：`consequenceFor` 覆盖 steward-proposal(market/其他)、unknown、config-change 四类，断言文案与 `actions`/`options` 形状。
- [ ] 5.2 真机 ego：`/inbox` 中所有 `steward-proposal` 条目要么有可点击「安装」且点击后 pack 真出现于运行时（`/api/ready`/技能列表），要么明确标注「仅供知悉」且无批准按钮。记录前后截图。
- [ ] 5.3 负例：构造 unknown 类型 + options 非空，确认无「批准所选」。