# Tasks

## 1. 确认可跳转坐标

- [x] 1.1 `server/steward-first-run.js` 的 `failingSeats`/gap 补 `fleetId`（来自 members 的 `fleetId`）；缺失时为 `null`。
- [x] 1.2 现有深链无按 memberId 定位能力，采用舰队驾驶舱深链 `/fleets/:fleetId`（岗位在该队驾驶舱内可见）；未编造 member 锚点。

## 2. 首启卡点按钮

- [x] 2.1 `FirstRunCard` 在 `gap.text` 旁按 kind 渲染动作：
  - `failing-seat` 且有 `fleetId` → 「去处置」`navigate('/fleets/<fleetId>')`；
  - `profile-missing` → 「补业务画像」→ `onPrefill(画像提示词)`（复用对话内画像采集路径）；
  - 其它/未知 → 无按钮。
- [x] 2.2 点击不破坏首启阶段状态（按钮独立于 `dismissed`/fork 门）。
- [x] 2.3 新增 `chat.welcome.firstRun.gapAction.{failingSeat,profileMissing,profilePrompt}` 全 5 语种。

## 3. 降级诚实

- [x] 3.1 坐标缺失（无 fleetId）→ 不出按钮，卡点文字照常显示。
- [x] 3.2 `scripts/test-steward-first-run.mjs`：failing-seat 携 fleetId / 无 fleetId 时 `fleetId:null` 且文字仍在；profile-missing/未知 kind 形态。

## 4. 验收

- [ ] 4.1 真机 ego（after）：`/chat` 欢迎态卡点旁出现「去处置」并落到失败岗位所在舰队——待镜像上线。
- [x] 4.2 负例：无 fleetId 的 failing-seat → 无按钮、文字仍在（单测）。
- [x] 4.3 其它两门（起一队/造专家/直接聊）代码未触碰，行为不变。

### 红绿证据（2026-12-04，worktree 自 gitee/main 7811e357e）
- 红：`server/steward-first-run.js` 回退至 858e55b30^（f7c19f9a3）→ `node --test scripts/test-steward-first-run.mjs` = 2 fail / 4 pass（`gap.fleetId` undefined）。
- 绿：恢复 gitee/main 7811e357e → 6 pass / 0 fail。
- 实现 sha：858e55b30（a8f474ecd 同内容），基线 gitee/main 7811e357e。

### before 证据（真机）
- `/api/steward/first-run` gap = `{kind:"failing-seat", memberId:"m_…", text:"岗位「设计岗」本周连续失败（10/10…）", evidence:{…}}`，**无 fleetId**（无法深链，旧前端只能渲染死文字 `<p>`）。
