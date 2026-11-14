## 1. 网关：房间级「当前开放会议」面

- [x] 1.1 `gateway/zhiyu/index.js` 增 `GET /api/zhiyu/rooms/:id/meetings/open`：`authorize()` 过房间成员门；用 `store.meetingsOf(roomId)` 过滤 `status === 'open'`，多场并存时取 `createdAt` 最大的一场（同刻按 id 兜底，保证确定性）；用 `store.meetingOpenForMember({roomId, memberRef})` 给出「我在不在里面」。验证=`scripts/test-zhiyu-meeting-store.mjs` 增三例：无开放会议返回 null、开一场后成员能读到、非成员 404
- [x] 1.2 多场并存时的确定性：连开两场，读面必须返回后开的那场；结束第二场后必须回落到第一场（仍 open 的那场）。验证=同测试文件增一例

## 2. 三端：页面打开时先读这场会议

- [x] 2.1 `web/src/components/zhiyu/MeetingPanel.tsx` 挂载时读该面：有开放会议即进入会议视图（即使发起人不是我）；我已加入则显示「已加入」并隐藏「加入」；无开放会议才显示「发起」。验证=既有 live 用例 + 新增双上下文用例
- [x] 2.2 `miniapp/src/lib/zhiyu-api.ts` 与 `app/src/lib/zhiyu-api.ts` 增同形状取数，两端房间页在加载时读一次（失败不阻塞页面，只记错误）。验证=`tsc --noEmit` 两端对改动文件零错、`biome check` 零诊断
- [x] 2.3 五语种补齐新文案（进行中 / 已加入 / 加入这场会议）。验证=`node scripts/check-locales.js` EXIT=0，五个 locale 该命名空间 key 齐全非空

## 3. 验收

- [x] 3.1 生产 live 冒烟增一条**双上下文**用例：上下文 A 建房并开会；上下文 B（另一浏览器上下文）进同一房间 → 必须看到这场会议 → 点加入成功。验证=`e2e/live-meeting-capture.spec.js` 3/3 全绿（2026-11-14 对 `sha-8a886c4` 实跑，1.4m/3.4m）。**本条原写的「A 的读面随之出现两条参会记录」是错的**：加入以人为键（`zy_meeting_participants` 主键 `(meeting_id, member_ref)`），同账号第二个上下文是**同一个人**，加入幂等=仍一条——这正是 D3「一人一路」。故实跑断言改为三条真值：B 走「新人」分支（`participant:null` → 出现加入按钮、且无「已加入」）／点击后 B 自己那一路出现在读面（1 条）／A 再从自己页面加入 `created:false` 且行数仍为 1。**两个不同账号**的那一半在 `scripts/test-zhiyu-meeting-store.mjs`「1.1 the open-meeting face is truthful」里用两个不同成员断言（b@x 看到会议、participant null、加入后非 null）——第二个生产账号属运维前置，不是代码缺口。
- [x] 3.2 零回归：`scripts/test-zhiyu-meeting-store.mjs`、`scripts/test-meeting-capture-ingest.mjs`、`scripts/test-meeting-capture-e2e.mjs`、`scripts/test-voice-capture-meeting.mjs` 全绿；`openspec validate add-meeting-discovery --strict` 通过
