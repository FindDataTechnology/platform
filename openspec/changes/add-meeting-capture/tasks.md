## 1. 网关：会议实体与参会（房间库）

- [ ] 1.1 `gateway/zhiyu/store.js` 新增两张表自迁移：`zy_meetings`（id / room_id / title / owner_email / status / created_at / ended_at）与 `zy_meeting_participants`（meeting_id / member_id / member_ref / capture_id / state / joined_at / finished_at），主键与唯一键按 `(meeting_id, member_ref)` 设计。验证=对空库与既有库各跑一次 ensure，`PRAGMA table_info` 两表齐全且旧表零变化（`scripts/test-zhiyu-meeting-store.mjs` 断言建表幂等 + 重复 ensure 不抛）
- [ ] 1.2 加入语义落地：`memberJoinMeeting` 返回既有那一路（幂等），未加入则建一行并把「这一路是谁」写死为**房间成员**（不接受客户端自称的身份）。验证=同一成员连加两次只有一行、`state` 不变（同测试文件：重复加入返回同 captureId）
- [ ] 1.3 会议状态机：`meetingEnd` 置 `ended` 并拒绝后续加入；`meetingGet` 读面给出「已加入成员 / 各路的 state（joined|finished|abandoned）/ 已入房条数 / 待确认条数」。验证=结束后加入返回具名错误、读面四个字段齐全（同测试文件）

## 2. 平台：采集记住它属于哪场会议

- [ ] 2.1 `server/voice-capture.js` 的 `voice_captures` 自迁移加 `meeting_id TEXT`（可空），`deserializeCapture` 暴露 `meetingId`。验证=`scripts/test-voice-capture-meeting.mjs`：旧库升级后列在、旧行 `meetingId === null`；新建不带 meeting 的采集行为与改造前逐字相同
- [ ] 2.2 `POST /api/voice/captures` 接受可选 `meetingId` 并在创建时写入。验证=同测试文件：带 meetingId 创建后 `meetingId` 一致；不带仍是 null
- [ ] 2.3 `server/capture-room-messages.js` 的 `streamId` 改为 `<meetingId>#<成员>`（会议采集），散装采集仍用 `<captureId>#<...>`。验证=`scripts/test-speaker-attribution-e2e.mjs` 增补两例：会议采集的 `meta.capture.streamId` 以 `<meetingId>#` 开头；非会议采集与既有断言逐字一致（旧例全绿）

## 3. 跨进程入房：会议标识与实体校验

- [ ] 3.1 `gateway/zhiyu/capture-ingest.js` 接受可选 `meetingId`；带它时校验「该会议属于本房间且为 `open`」「`seatOwnerMemberId` 是该房间成员且加入了这场会议」，任一不成立整批拒绝（`meeting_not_open` / `meeting_member_not_joined`）。验证=`scripts/test-meeting-capture-ingest.mjs`：四种拒绝各一例（不存在 / 已结束 / 非成员 / 未加入），且被拒时房间零新增行
- [ ] 3.2 不带 `meetingId` 时行为逐字不变（这条是已上产路径，不能动）。验证=既有 `scripts/test-speaker-attribution-e2e.mjs` 7 例全绿，且新增断言：不带 meetingId 时 ingest 不读会议表（注入一个会抛的会议查询证明没被调用）
- [ ] 3.3 平台 `POST /api/voice/captures/:id/zhiyu-room` 投递时带上 `capture.meetingId`（若存在）。验证=同 e2e：会议采集的投递 body 含 meetingId，散装采集的 body 与今天一致

## 4. 路由与派发（应零改动，但要证明）

- [ ] 4.1 证明会议采集仍走既有 `voiceRoute`：一路一人 ⇒ `basis: "attribution"`、只叫醒本人席位、计费 1 次。验证=`scripts/test-speaker-attribution-e2e.mjs` 增补「两人各加入同一会议 → 各派各的」一例，断言两个 `delivered[].decision.basis` 均为 attribution 且 `woken` 恰为两条席位
- [ ] 4.2 证明「没有加入的那一路」不被连带归属：同一场会议里一路有归属、另一路 mixed ⇒ 后者 `needs_confirmation` 且 `recipients: []`。验证=同文件增补一例
- [ ] 4.3 证明 `gateway/zhiyu/voice-route.js` 与 `voice-router.js` 零改动：`git diff --stat` 对这两个文件为空。验证=该断言写进 `scripts/test-meeting-capture-ingest.mjs`（读文件内容比对基线 sha 或直接断言文件未出现在 `git diff --name-only` 里，取后者并在注里说明前提）

## 5. 三端入口与文案

- [ ] 5.1 web：房间页加「发起会议 / 加入 / 结束」与会议视图（成员、各路状态、到达顺序标注）。验证=`web/src/components/zhiyu/MeetingPanel.tsx` 存在且 e2e 冒烟能开合；`npx biome check` 绿
- [ ] 5.2 五个 locale 文件补齐 `meeting.*` 命名空间（加入/结束/已结束/到达顺序/待确认/某路已放弃）。验证=`node scripts/check-locales.js` EXIT=0，且五语种该命名空间 key 齐全、非空、无中文残留（en/es/fr）
- [ ] 5.3 小程序与移动端共用同一状态机与文案，各加一个会议入口。验证=两端的页面文件存在并通过各自构建（miniapp-ci / mobile 构建）；真机交互留 6.2

## 6. 验收

- [ ] 6.1 一条端到端用例：两人加入同一会议 → 各自结束一路 → 房间收到两条消息、各派各的 → 第三人未加入的那一路落待确认。验证=`scripts/test-meeting-capture-e2e.mjs` 全绿（真两服务 + 真 HTTP 两跳，沿用 `test-speaker-attribution-e2e.mjs` 的 boot 方式）
- [ ] 6.2 真机：两部手机各加入同一场会议、各录一段、各自结束，验证=线上房间收到两条消息且各自派给本人团队；留两份录屏与一行结论（**人工**，CI 顶不了）
- [ ] 6.3 零回归：全量 `scripts/test-*.mjs` 在 `--test-concurrency=1` 下与上一次基线比失败集合，差集为空。验证=记录两次失败清单
- [ ] 6.4 上产：出片 → 四份清单同片 → Argo 对齐 → pod 内逐符号（`meetingGet` / `memberJoinMeeting` / ingest 的 meetingId 分支各 1）。验证=发布记录写源 sha、镜像 tag 与 ccr digest
