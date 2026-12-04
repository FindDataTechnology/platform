# Tasks

## 1. 车道集合单一真源

- [ ] 1.1 在 `packages/core/src/inbox.ts` 导出 `INBOX_LANES`（值为 `server/owner-inbox.js` 的 `LANE_IDS` 全量 9 条；两侧用同一字符串列表，注释指明「以 server 的 LANE_IDS 为准，改这里必须同步」）。
- [ ] 1.2 `Sidebar.tsx:665` 的 `fetch("/api/inbox?lanes=input-request,skill-candidate,persona-candidate,guidance-patch,fleet-decision")` 改为 `fetchInbox({ lanes: INBOX_LANES })` 或等价的 `?lanes=${INBOX_LANES.join(",")}`。
- [ ] 1.3 `InboxPage` 的 `fetchInbox()` 改为 `fetchInbox({ lanes: INBOX_LANES })`（显式传全量，与角标同源，避免将来 server 加车道时又分叉）。
- [ ] 1.4 自证：`grep -rn "api/inbox?lanes=" web/src` 只剩 1 处（或 0 处，全走 `fetchInbox`），且与 `LANE_IDS` 同集合。

## 2. 面板「等我」去重

- [ ] 2.1 `InboxPage.tsx:191` `nowWaiting` 改为 `counts.waiting`，删除 `+ (fleetsNow?.open ?? 0)`。
- [ ] 2.2 若产品仍需「舰队侧拍板」单列，则从 `payload` 里 `lane.id === "fleet-decision"` 的 waiting 数派生并单独展示为「其中舰队拍板 N」，**不**再打 `/api/fleets`。
- [ ] 2.3 移除因此空转的 `fleetsNow` 加载（若不再用于「等我」以外的用途；`现在 blocked` 等如需保留则保留并注明用途）。若删除，连带清 `FleetsNow`/`NOW_TTL_MS`/`decision_revoked` 监听中的死代码，避免留半截。

## 3. asOf 插值

- [ ] 3.1 `web/src/locales/*/common.json` 的 `inbox.now.asOf` 由 `"截至 {time}"` / `"as of {time}"` 改为 `"截至 {{time}}"` / `"as of {{time}}"`（全 5 语种：zh-CN/en/es/fr + 其余实际存在的语种）。
- [ ] 3.2 自证：`grep -rn "inbox.now.asOf" web/src/locales` 显示全部为 `{{time}}`；真机 `/inbox` 面板底部显示真实时:分（如「截至 16:24」），不再出现字面 `{time}`。

## 4. 验收

- [ ] 4.1 `node --test` 或 web 单测：给定一份构造的 inbox 信封（含额外车道 waiting + 舰队 deputy openDecision），断言 侧栏数 === 页签「等你」=== 面板「等我」，且面板不再叠加 fleet 聚合。
- [ ] 4.2 真机 ego 验收：`/inbox` 单帧快照三处数字相等；面板底部 asOf 为真实时间；刷新后稳定。
- [ ] 4.3 记录前后对比截图与 `/api/inbox` 原始 `counts` 作为证据。