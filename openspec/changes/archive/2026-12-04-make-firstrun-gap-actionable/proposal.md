# Proposal

## Why

首启欢迎态告诉用户「你有一个严重卡点」，却不给任何处置入口——它是纯文本 `<p>`，点不动。

真机取证（2026-12-04，ego-browser，aloadtree 身份，`/chat` 欢迎态）：

- 渲染出 `卡点：岗位「设计岗」本周连续失败（10/10，失败率 100%）`。
- DOM 判定：该元素 `tagName=P`、`closest('button,a')===null`、无 `role`/`onClick`——**不可点**。
- 服务端**已经**把可处置的坐标放在了这个 `gap` 对象里：`server/steward-first-run.js:81-88`
  ```js
  gap = { kind: "failing-seat", memberId: f.memberId,
          text: "岗位「…」本周连续失败（…）",
          evidence: { memberId, failed, turns } }
  ```
  其它 `kind`：`start`（无信号，建议起一队）、`profile-missing`（画像缺失）。也就是说**后端知道「这是哪个岗、该怎么去处置」，前端把它降级成了一句死文字**。

后果：用户的唯一「严重问题」横幅是信息性死路——知道有问题、点不进去、也不知道下一步。这与产品「每条都说后果再给动作」的取向相悖（待办面已按此设计，首启卡点没跟上）。

## What Changes

把 `gap` 从「一句话」升级为「一句话 + 一个按 kind 分派的动作」：

- `kind: "failing-seat"` → 动作「去处置」跳到该岗位所在舰队的团队/岗位视图（用现有 `/fleets` 与 member 深链；`memberId` 已在 payload 里，舰队视图可按 member 定位到该岗）。文案保留连续失败事实。
- `kind: "profile-missing"` → 动作「补业务画像」打开画像/引导面（复用现有 onboarding/profile 入口）。
- `kind: "start"` / 无 gap → 保持现状（已与「起一队」门并列，无需重复动作）。
- 不改变 `observations` 的渲染；只在 `gap` 旁增加一个按钮，且**按钮缺席时不得让卡点消失**（降级：无可用跳转目标时仍显示文字，不渲染坏按钮）。

## Impact

- 能力：`first-run-steward` / `chat-welcome-state`（首启卡点）、舰队深链。
- 文件：`web/src/components/FirstRunCard.tsx:134-139`（`firstrun-gap` 旁加按 `data.gap.kind` 分派的动作）、`server/steward-first-run.js`（若需补舰队 id 便于深链——目前只有 `memberId`，跳转需能由 memberId 找到 fleet；确认现有 `/fleets` 是否支持按 member 定位，否则补 `fleetId` 到 gap/evidence）。
- 风险：低——纯前端导航增强 + 可能一个字段透传。要回归：三种 kind 各自的按钮正确；无跳转目标时不出现坏按钮且卡点文字仍在；不影响 `firstrun-start-team/expert/just-chat` 三门。
- 负例自证：构造一个 `gap.kind="failing-seat"` 但 `fleetId` 解析不到的 payload → 断言不出坏按钮、卡点文字仍在（不静默吞掉问题）。
