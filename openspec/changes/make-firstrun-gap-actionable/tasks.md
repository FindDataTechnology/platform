# Tasks

## 1. 确认可跳转坐标

- [ ] 1.1 确认 `failingSeats`/`gap.evidence` 是否能拿到 `fleetId`（`server/steward-first-run.js`）；不能则由 memberId 反查到 fleet，或直接补 `fleetId` 到 `gap`（`{kind, memberId, fleetId, text}`）。
- [ ] 1.2 确认 `/fleets` 支持按 `memberId` 定位到岗位（现有深链参数；无则用 fleet 深链 + 岗位锚点）。

## 2. 首启卡点按钮

- [ ] 2.1 `web/src/components/FirstRunCard.tsx:134-139`：`data.gap?.text` 旁按 `gap.kind` 渲染动作：
  - `failing-seat` → 「去处置」按钮，navigate 到该岗（fleet/member 深链）；
  - `profile-missing` → 「补业务画像」按钮，打开画像入口；
  - 其它/未知 → 无按钮（仅文字）。
- [ ] 2.2 按钮点击不破坏首启阶段状态；KPI：卡点仍在但按钮仅在坐标可得时出现。
- [ ] 2.3 新增 locale 键（`chat.welcome.firstRun.gapAction.failingSeat` / `.profileMissing`）全 5 语种。

## 3. 降级诚实

- [ ] 3.1 坐标缺失（无 fleetId/memberId）时**不出按钮**，卡点文字照常显示——不静默吞掉问题，也不渲染死按钮。
- [ ] 3.2 单测：三种 kind + 坐标缺失四种形态的渲染断言。

## 4. 验收

- [ ] 4.1 真机 ego：`/chat` 欢迎态「卡点」旁出现「去处置」，点击落到失败岗位的处置面（截图点击前后 + 落地页）。
- [ ] 4.2 负例：构造坐标缺失 payload，断言无按钮、文字仍在。
- [ ] 4.3 其它两门（起一队/造专家/直接聊）行为不变。