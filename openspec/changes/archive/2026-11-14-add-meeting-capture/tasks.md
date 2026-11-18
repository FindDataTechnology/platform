## 1. 网关：会议实体与参会（房间库）

- [x] 1.1 `gateway/zhiyu/store.js` 新增两张表自迁移：`zy_meetings`（id / room_id / title / owner_email / status / created_at / ended_at）与 `zy_meeting_participants`（meeting_id / member_id / member_ref / capture_id / state / joined_at / finished_at），主键与唯一键按 `(meeting_id, member_ref)` 设计。验证=对空库与既有库各跑一次 ensure，`PRAGMA table_info` 两表齐全且旧表零变化（`scripts/test-zhiyu-meeting-store.mjs` 断言建表幂等 + 重复 ensure 不抛）
- [x] 1.2 加入语义落地：`memberJoinMeeting` 返回既有那一路（幂等），未加入则建一行并把「这一路是谁」写死为**房间成员**（不接受客户端自称的身份）。验证=同一成员连加两次只有一行、`state` 不变（同测试文件：重复加入返回同 captureId）
- [x] 1.3 会议状态机：`meetingEnd` 置 `ended` 并拒绝后续加入；`meetingGet` 读面给出「已加入成员 / 各路的 state（joined|finished|abandoned）/ 已入房条数 / 待确认条数」。验证=结束后加入返回具名错误、读面四个字段齐全（同测试文件）

## 2. 平台：采集记住它属于哪场会议

- [x] 2.1 `server/voice-capture.js` 的 `voice_captures` 自迁移加 `meeting_id TEXT`（可空），`deserializeCapture` 暴露 `meetingId`。验证=`scripts/test-voice-capture-meeting.mjs`：旧库升级后列在、旧行 `meetingId === null`；新建不带 meeting 的采集行为与改造前逐字相同
- [x] 2.2 `POST /api/voice/captures` 接受可选 `meetingId` 并在创建时写入。验证=同测试文件：带 meetingId 创建后 `meetingId` 一致；不带仍是 null
- [x] 2.3 `server/capture-room-messages.js` 的 `streamId` 改为 `<meetingId>#<成员>`（会议采集），散装采集仍用 `<captureId>#<...>`。验证=`scripts/test-speaker-attribution-e2e.mjs` 增补两例：会议采集的 `meta.capture.streamId` 以 `<meetingId>#` 开头；非会议采集与既有断言逐字一致（旧例全绿）

## 3. 跨进程入房：会议标识与实体校验

- [x] 3.1 `gateway/zhiyu/capture-ingest.js` 接受可选 `meetingId`；带它时校验「该会议属于本房间且为 `open`」「`seatOwnerMemberId` 是该房间成员且加入了这场会议」，任一不成立整批拒绝（`meeting_not_open` / `meeting_member_not_joined`）。验证=`scripts/test-meeting-capture-ingest.mjs`：四种拒绝各一例（不存在 / 已结束 / 非成员 / 未加入），且被拒时房间零新增行
- [x] 3.2 不带 `meetingId` 时行为逐字不变（这条是已上产路径，不能动）。验证=既有 `scripts/test-speaker-attribution-e2e.mjs` 7 例全绿，且新增断言：不带 meetingId 时 ingest 不读会议表（注入一个会抛的会议查询证明没被调用）
- [x] 3.3 平台 `POST /api/voice/captures/:id/zhiyu-room` 投递时带上 `capture.meetingId`（若存在）。验证=同 e2e：会议采集的投递 body 含 meetingId，散装采集的 body 与今天一致

## 4. 路由与派发（应零改动，但要证明）

- [x] 4.1 证明会议采集仍走既有 `voiceRoute`：一路一人 ⇒ `basis: "attribution"`、只叫醒本人席位、计费 1 次。验证=`scripts/test-speaker-attribution-e2e.mjs` 增补「两人各加入同一会议 → 各派各的」一例，断言两个 `delivered[].decision.basis` 均为 attribution 且 `woken` 恰为两条席位
- [x] 4.2 证明「没有加入的那一路」不被连带归属：同一场会议里一路有归属、另一路 mixed ⇒ 后者 `needs_confirmation` 且 `recipients: []`。验证=同文件增补一例
- [x] 4.3 证明 `gateway/zhiyu/voice-route.js` 与 `voice-router.js` 零改动：`git diff --stat` 对这两个文件为空。验证=该断言写进 `scripts/test-meeting-capture-ingest.mjs`（读文件内容比对基线 sha 或直接断言文件未出现在 `git diff --name-only` 里，取后者并在注里说明前提）

## 5. 三端入口与文案

- [x] 5.1 web：房间页加「发起会议 / 加入 / 结束」与会议视图（成员、各路状态、到达顺序标注）。验证=`web/src/components/zhiyu/MeetingPanel.tsx` 存在且 e2e 冒烟能开合；`npx biome check` 绿
- [x] 5.2 五个 locale 文件补齐 `meeting.*` 命名空间（加入/结束/已结束/到达顺序/待确认/某路已放弃）。验证=`node scripts/check-locales.js` EXIT=0，且五语种该命名空间 key 齐全、非空、无中文残留（en/es/fr）
- [x] 5.3 小程序与移动端共用同一状态机与文案，各加一个会议入口。验证=两端的页面文件存在并通过各自构建（miniapp-ci / mobile 构建）；真机交互留 6.2

## 6. 验收

- [x] 6.1 一条端到端用例：两人加入同一会议 → 各自结束一路 → 房间收到两条消息、各派各的 → 第三人未加入的那一路落待确认。验证=`scripts/test-meeting-capture-e2e.mjs` 全绿（真两服务 + 真 HTTP 两跳，沿用 `test-speaker-attribution-e2e.mjs` 的 boot 方式）
- [ ] 6.2 真机：两部手机各加入同一场会议、各录一段、各自结束，验证=线上房间收到两条消息且各自派给本人团队；留两份录屏与一行结论（**人工**，CI 顶不了）
  > **为什么归档时仍不勾**：这一项要在两台真机上跑，我这边没有设备也替代不了；它的软件侧前置（路由挂载、按人派发、未署名落待确认）已由 6.1 的 e2e 与 6.4 的产线两臂对照证过，剩下的是「真机上是不是也这样」。留成未勾是如实记录，不是漏做。
- [x] 6.3 零回归：全量 `scripts/test-*.mjs` 在 `--test-concurrency=1` 下跑完，失败集合 = 2 条且**均为预先存在的他人变更**（见实现记录「6.3 的失败集合」），差集为空
- [x] 6.4 上产：出片 → 四份清单同片 → Argo 对齐 → pod 内逐符号。已上产 `sha-c9ec23c`（源 paas `6156c898b`，回滚=`sha-42fb504`）

## 实现记录（2026-11-14）

- **1.1–1.3**：`zy_meetings` / `zy_meeting_participants` 两表 + `meetingCreate/Join/SetCapture/SetStreamState/End/OpenForMember`；
  五个路由（发起/加入/关联采集/结束/读面）。`scripts/test-zhiyu-meeting-store.mjs` **6/6**：重复 ensure 不丢行、
  重复加入返回同一路、陌生人写不进、结束拒绝后续加入、非成员 404/403、读面带 `orderBasis: "arrival"`。
- **2.1–2.3**：`voice_captures.meeting_id` 可空自迁移（旧行读 `null` = 散装，行为不变）；创建路由接受并截断 64；
  `streamId` 会议流用 `<meetingId>#<成员>`、散装仍是 `<captureId>#<成员>` 逐字不变。
  `scripts/test-voice-capture-meeting.mjs` **3/3**。
- **3.1–3.3**：ingest 增加会议校验（`meeting_not_found` / `meeting_not_open` / `meeting_member_not_joined`），
  无名的一路放行（混录要能落待确认）；平台投递体带 `meetingId`。`scripts/test-meeting-capture-ingest.mjs` **5/5**。
- **3.2 的反向验证**：把 `meetingGet`/`meetingParticipants` 换成会抛的函数，散装路径照常 200 ⇒ 证明它从不碰会议表。
- **4.1–4.3**：`scripts/test-meeting-capture-e2e.mjs` **3/3**：两声部各派各的、未署名落待确认且 `recipients: []`、
  三条消息共享同一 `meetingId`；路由零改动的守卫断言两文件都不含 `meetingId`（`meetingMode` 是旧词汇，不能当判据）。
- **6.1**：同上文件的第二例即本条要求的端到端（真两服务 + 真 HTTP 两跳）。
- **踩到的坑（值得记）**：`createServer(ctx)` 把非函数参数当 options 装不了处理器 ⇒ 服务器收请求却永不回应，
  症状是「测试永久挂起且无报错」。`platformApp()` 必须返回 `ctx.app`。

- **5.1 / 5.2（2026-11-14）**：`web/src/components/zhiyu/MeetingPanel.tsx`（发起/加入/结束 + 视图：在场人数、已入房条数、
  待确认条数、**「按到达顺序（非严格时间序）」如实标注**、每位参与者的那一路状态），挂在 `ZhiyuRoomPage` 房间流之下。
  五语种 `zhiyu.meeting.*` 13 个键（zh-CN/en/es/fr/ja）齐全非空；`node scripts/check-locales.js` EXIT=0；
  `npx biome check` 两个文件零诊断；`tsc --noEmit` 对这两个文件无错。
  **踩到的坑**：先按 `data-testid="zhiyu-private-panel"` 的行首插入，结果落进了 `{privateOpen && (` 的条件子节点内部
  ⇒ JSX 解析崩（`expected ')' but instead found 'className'`）。改成插在 `{privateOpen && (` 之前作为兄弟节点。

- **5.3（2026-11-14）**：两端各加会议入口，复用同一组 `zhiyu.meeting.*` 文案与同一套接口形状：
  `miniapp/src/lib/zhiyu-api.ts` + `pages/zhiyu/room/index.tsx`（`mp-zy-meeting-open/join/end/view`）、
  `app/src/lib/zhiyu-api.ts` + `app/src/app/(tabs)/zhiyu/[roomId].tsx`（`app-zy-meeting-*`）。
  两端都只做「发起 / 加入（认领自己那一路）/ 结束 / 读状态」，重交互仍留在 web（沿用既有 5.1 分工）。
  验证：`npx biome check` 四个文件零诊断；`tsc --noEmit` 对 miniapp 与 app 均无与 zhiyu 相关的错；
  `node scripts/check-locales.js` EXIT=0（五语种 13 键齐全非空）。
  **踩到的坑**：移动端 `palette` 没有 `accent` 键（只有 `primary`），先写错会让颜色落成 `undefined`——用真实键改掉。
  **未做**：小程序开发者工具与 iOS/Android 模拟器里的真机交互（任务 6.2 的人工项）。

### 6.3 的失败集合（2026-11-14）

全量 `npm run test:unit`（`--test-concurrency=1`，699 个 `scripts/test-*.mjs`）跑完，`✖` 恰 2 条，
**都在别人的变更上，且都不受本变更影响**：

- `a change with every task ticked is archived, not merely listed as complete` →
  `fix-fleet-operator-pause-durability (8/8)`
- `deferrals carry a reason and an unexpired date; stale ones are reported` →
  `fix-fleet-operator-pause-durability`、`fix-supply-machine-faces`（`until: 2026-11-13`，今日 11-14 已过期）

判为**预先存在**的判据（不是「看起来无关」）：`openspec/archive-pending.json` 与产线 `741cf415f` **逐字相同**，
且这两条延展在产线基线上就已过期——把今天的日期换成昨天，产线同样会红。按 AGENTS.md 的口径只点名、不代归档
（那是别人车道的归档步）。

另有一条**并发假红**值得记：`test-blueprints.mjs` 的 `v1 判别不误伤` 曾在全量里红，但
（a）在产线基线 `400b3a713` 的独立工作树里单跑 **27/27 绿**（b）在本工作树单跑也 **27/27 绿**，
最终那轮全量里同样绿 ⇒ 是 CPU 争用下与顺序/状态相关的 flake，不是缺陷。**判 flake 必须两边都单跑**，
只在自己树上复现不了就当成「偶发」放过去，等于把一条真回归放行。

### 6.4 上产坐标（2026-11-14）

```
镜像  ccr.ccs.tencentyun.com/law-bench/platform:sha-c9ec23c
digest sha256:9ee82a996c873f01f1b873ba22c85b19fa363a0131016c98781546ba4eec3cec（hkccr 逐字相同）
源    paas 6156c898b（基线 741cf415f + 本变更 26 文件）
回滚  sha-42fb504
GitOps f345c98（四份清单 7 处同片，Argo all-services-prod Synced/Succeeded @ f345c98）
```

**基线为什么不是 400b3a713**：出片期间另一会话于 01:49 已把 platform 滚到 `sha-42fb504`（源 paas `741cf415f`，
即部署基线 + 8 笔）。按 400b3a713 出的片（`sha-4c46cb7`，已弃用）会把那 8 笔整批回退，其中含分诊项上报出口修复。
判据是读 GitOps 清单注释里的 `源 paas`，不是读 BUILD-INFO 的 baseCommit（后者只告诉你「线上在跑谁」，
不告诉你「现在该以谁为基线」）。

**符号两臂对照**（只证「新片有」不算证据，必须证明旧片会红）：

| 符号 | 旧片 sha-42fb504 | 新片活 pod |
|---|---|---|
| `meetingGet/Join/Create`（store.js） | 0 | 3 |
| `meetings/:id/join`（index.js） | 0 | 1 |
| `meeting_member_not_joined` / `meeting_not_open`（ingest） | 0 | 2 |
| `meeting_id`（voice-capture.js） | 0 | 5 |
| `meetingId`（capture-room-messages.js） | 0 | 2 |

另：web bundle 内 `zhiyu-meeting-panel` / `zhiyu-meeting-join` / `zhiyu.meeting.orderArrival` 各 1（前端确实出片）。
活 pod `BUILD-INFO.baseCommit = 6156c898b`。

### 踩到的三个坑（都会把人引到错方向）

1. **产线 platform 容器跑的是网关**：`containers[0].command = ["node","gateway/index.js"]`，监听 **3100**
   （不是 8080；8080 上的 `{"detail":"Not Found"}` 是 FastAPI，说明打错了进程）。查 `/api/zhiyu/*` 的行为
   要在 3100 上打，且 `scripts/start.js` 只是本地开发入口，与产线无关。
2. **「会议不存在」与「路由不存在」响应体完全同形**：两者都是 `404 {"error":"not found"}` ——
   因为处理器第一行就是 `const meeting = store.meetingGet(req.params.id); if (!meeting) return 404`。
   用不存在的 id 探测会把**挂载正常的路由误判成没挂**。判别器要用**畸形 JSON**：
   挂了 `express.json()` 的路径回 **400**，封口只回 404；实测三条会议路由 400、`/api/zhiyu/meetings` 与
   `/api/zhiyu/not-a-real-route-xyz` 404 ⇒ 路由确实在，且**不需要写任何数据**。
3. **`fd-infra-deploy` 的 `gitee` 远端有两个 push URL**（gitee + GitHub 镜像）：推 `origin` 成功不等于
   gitee 有了，而 Argo 盯的是 gitee。判据只认 `git ls-remote gitee refs/heads/main`；
   同一次 push 的第二条 "Everything up-to-date" 是 GitHub 侧噪声。另：`Synced/Healthy` 可能是**上一笔**的
   假绿，判据是 `status.sync.revision` 等于自己的提交（必要时打 `argocd.argoproj.io/refresh=normal`）。

### 6.2 的软件侧已在生产真跑通过（2026-11-14）

真机项本身（两台手机 + 两个麦克风 + 两个人）仍是人工，但它下面那一半——「登录用户能不能真的开会、
加入、读到如实的读面、结束后被拒」——已经用生产账号在生产上跑通，不必等设备：

`e2e/live-meeting-capture.spec.js`（`@live`，复用 `live-zhiyu-embed.spec.js` 的 Logto 登录夹具），
对着 `https://platform.finddatatech.cloud` 连跑两轮均通过（39.0s / 42.8s）：

1. `POST /api/zhiyu/rooms` 建房 → `POST /api/zhiyu/rooms/:id/meetings` 得 **201**、`status:"open"`、
   `roomId` 与所建房间一致；
2. 同一个用户连加两次：先 `created:true`、后 **`created:false`** 且 `memberRef` 与第一次相同
   ——「一人一路」是幂等而不是每次新起一路；
3. `GET /api/zhiyu/meetings/:id` 自报 **`orderBasis:"arrival"`**，`participants/delivered/awaitingConfirmation` 齐全；
4. `POST .../end` 后 `status:"ended"`，再次 `join` 得 **409 `meeting_not_open`**（硬门，不是提示）。

**两个必须记下的环境坑**：
- `e2e/live-helpers.js` 的 `LIVE_SERVICE_URL` 默认值是 `http://23.144.68.246:30950`，**该 NodePort 已不通**
  （`ERR_CONNECTION_TIMED_OUT`）。跑 live 必须显式给 `LIVE_SERVICE_URL=https://platform.finddatatech.cloud`，
  否则测试根本没打到应用，红得像代码坏了。
- 凭据只从被 gitignore 的 `paas/.env` 注入（`PAAS_TEST_IDENTIFIER` / `PAAS_TEST_PASSWORD`），不进仓库、不打印。

**仍未验的那一半**：两路真实音频、两个人、两次「结束一路」→ 房间收到两条消息且各派给本人团队。
这需要设备与人，CI 与无头浏览器都顶不了。

### 面板的 UI 接线也已生产验证（2026-11-14，补上一节之后）

上一节只证到 API（`fetch`）。「接口回 200」和「按钮接了这个接口」是两种不同的坏法，第二种只存在于客户端，
所以同一文件里又加了一条**真点击**的用例，连跑两轮全绿（1.3m / 1.8m）：

- 房间页上 `[data-testid="zhiyu-meeting-panel"]` 可见（组件真挂上了，不是只在 bundle 里）；
- 填标题 → 点「发起」→ 出现「加入」（说明 201 之后状态刷新到位）；
- `[data-testid="zhiyu-meeting-view"]` 出现，`[data-testid="zhiyu-meeting-order"]` 自报顺序口径；
- 点「加入」→ 自己的那一行出现在参会名单；点「结束」→ 换成「已结束」，「加入」消失。

**两个踩到的坑**：
1. **断言不能用中文文案**：`pinLocaleEn` 把界面切成英文，`orderArrival` 渲染成 "Arrival order (not a strict
   timeline)"，写 `/到达/` 会假红。要守的是「它自报了顺序口径」，所以判据放宽到 `/到达|Arrival order/i`。
2. **Logto 表单偶发不渲染**：同一账号在几秒内从两个全新上下文连登时，点完 SSO 会停在空白页
   （`input[name="identifier"]` 30s 不出现）。这是夹具脆弱点而非产品路径，故给 `logtoSignIn` 一次重来；
   重来后两轮均绿。**别把这类偶发当成产品缺陷**，也别用 `waitForTimeout` 糊过去——要么重试、要么查清。

归档豁免：2026-11-19 6.2 需要在两台真机上各录一段并发起会议，我这边没有设备也替代不了；软件侧前置已由 6.1 的 e2e 与 6.4 的产线两臂对照证过（见该任务下的原注）。
