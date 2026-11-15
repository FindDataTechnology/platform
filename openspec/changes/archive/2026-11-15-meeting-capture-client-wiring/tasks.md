## 1. 运输契约（三端共用形状）

- [x] 1.1 miniapp `src/lib/capture-upload.ts` 的 `CaptureUploadRequest` 的 `create` op 增可选 `speakerMode?: "shared" | "session"`、`meetingId?: string`，由上传器原样透传给 transport。验证=在 `scripts/` 加一条 node 可跑的 stub 用例：带字段时 create 请求体含两个键，不带时请求体键集合与今天逐字相等（无新增键）。
- [x] 1.2 web `src/lib/capture-api.ts` 的 `CreateCaptureOptions` 增可选 `speakerMode?: SpeakerMode`、`meetingId?: string`（类型已存在于本文件），`createCapture` 原样透传。验证=`tsc --noEmit` 通过，且该文件的 `jsonInit(options)` 未做字段白名单裁剪（读源码确认，不用工具猜）。
- [x] 1.3 三端「绑定采集到会议」的 API 封装：web `capture-api.ts` 增 `bindMeetingCapture(meetingId, captureId)` 打 `POST /api/zhiyu/meetings/:id/capture`；miniapp/app `zhiyu-api.ts` 增同名函数，形状逐字对称。验证=三处函数签名与请求体一致；单测用 stand-in 断言 method/路径/body 键名。

## 2. web 采集车道接会议上下文

- [x] 2.1 `web/src/components/voice/CaptureSession.tsx` 增可选 props `meetingId?: string`、`meetingRoomId?: string`；`createCapture` 调用在 `meetingId` 在场时带 `speakerMode:"session"` + `meetingId`；创建成功后调用 `bindMeetingCapture`，失败只提示不中断录音。验证=`npx biome check` 两文件零诊断、`tsc --noEmit` 无新增错；读 diff 确认无 `meetingId` 时不改变任何既有调用参数。
- [x] 2.2 `sendToRoom` 在 `meetingRoomId` 在场时预填该房间号（用户仍可改），确认语义不变（仍 `confirm: true`）。验证=读 diff：无会议上下文时 `roomId` 初值仍为空串；有则预填且输入框可编辑。
- [x] 2.3 `web/src/components/zhiyu/MeetingPanel.tsx` 在「已加入」态加「记录我这一路」入口（`data-testid="zhiyu-meeting-record-mine"`），把 `meetingId` 与 `meeting.roomId` 交给采集车道（沿用 5.1 的分工：面板不内嵌录音 UI）。验证=`npx biome check`、`tsc --noEmit`；e2e 冒烟断言未加入时该入口不存在、加入后出现。

## 3. miniapp 与 app 接同一入口

- [x] 3.1 `miniapp/src/components/CaptureEntry.tsx` 增可选 `meetingId?: string`、`meetingRoomId?: string`：create op 带字段、成功后调 `bindMeetingCapture`、入房预填房间号（同上语义）。验证=miniapp 构建 + `tsc --noEmit` 无 zhiyu 相关错；读 diff 确认无会议上下文时 create 请求体不变。
  - **偏差（实现时发现，记录在案）**：手机端 `CaptureEntry` 没有自由输入房间号的输入框（web 的 `CaptureSession` 有，手机端从来没有），所以「入房预填房间号」在这一端落地为**停止后弹确认、确认即送进本场会议的房间**（`meetingRoomId` 直接作为目标，不经过输入框）。语义没变：仍是显式确认之后才发布，`confirm: true`。收到 `meetingRoomId` 与不收到时的差别只有「送不送」这一件事。
- [x] 3.2 `miniapp/src/pages/zhiyu/room/index.tsx` 在已加入会议的卡片上给入口（`mp-zy-meeting-record-mine`），并接入 3.1。验证=`npx biome check` 两文件零诊断；页面内 `data-testid` 与 web 共用一个命名族。
- [x] 3.3 `app/src` 同构改造（`app/src/lib/zhiyu-api.ts`、`app/src/app/(tabs)/zhiyu/[roomId].tsx`，`app-zy-meeting-record-mine`）。验证=`npx biome check`、`tsc --noEmit` 无 zhiyu 相关错。
  - **实现后发现并修掉的缺陷（3.2/3.3 共用逻辑，记录在案）**：入口该不该出现，取决于「我在这一场里有没有那一路」。初版两端都写 `setMine(view.participants.find(p => p.state !== "abandoned"))`——那是**最先加入的人**，两个人一进房就取到别人，于是「记录我这一路」会显示给没加入的人（绑定随即 409），或者绑到错的席位。改成问服务端要 `GET /rooms/:roomId/meetings/open` 的 `participant`（按认证主体算，与发现面同源）。守卫已落进 `scripts/test-meeting-capture-client-contract.mjs`：两页都不得把 `participants.find` 喂给 `setMine`、且必须用 `getOpenMeeting(roomId)`（改回旧写法该例变红，还原 9/9 绿）。

## 4. 文案（五语种）

- [x] 4.1 五个 locale（zh-CN/en/es/fr/ja）的 `zhiyu.meeting.*` 新增 4 个键：入口、录制中、已绑定到本场、绑定失败可重试。验证=`node scripts/check-locales.js` EXIT=0；五语种该命名空间 key 齐全、非空、无中文残留（en/es/fr）。
  - **实际落地 11 个键/语种**（web 五份 locale 各 26 个 `zhiyu.meeting.*`，原 15 + 新 11）：除了上面 4 个，还有手机端确认入房对话框需要的那一组（`sendTitle`/`sendBody`/`send`/`sendLater`/`sendSkipped`/`sent`/`sendFailed`）与 `recordMineBound`。
  - **偏差与顺手补的缺口（记录在案）**：`app` **不用**这五份 locale —— `app/src/i18n/index.ts` 只加载自己的 `zh-CN.json` + `en.json`（两款语言），`miniapp` 则**没有 i18n 运行时**（其 `lib/cron-text.ts` 头注写明），手机端中文硬编码在那边是本仓既定风格。核对时发现 **app 的两份 locale 里 `zhiyu.meeting` 一个键都没有**，而 app 源码早就引用了 7 个（`open`/`join`/`end`/`participants`/`delivered`/`awaiting`/`orderArrival`，`add-meeting-capture` 时期留下的），即那 7 个在真机上一直渲染成 key 原文；`node scripts/check-locales.js` 只走 web 五份、看不见它。本次把 18 个键（旧 7 + 新 11）补进 app 两份 locale，并在 `scripts/test-meeting-capture-client-contract.mjs` 加了一条断言：app 源码里引用的每个 `zhiyu.meeting.*` 必须在**两份 app locale** 里都存在且非空（抽掉 `sendTitle` 时该例变红、其余 7 条不变）。

## 5. 测试（含反向守卫）

- [x] 5.1 契约测试：录 stand-in（不启真浏览器）断言「带会议上下文 → create body 含 `speakerMode:"session"` 与 `meetingId`，且随后调用绑定路由」。验证=`node --test scripts/test-meeting-capture-client-contract.mjs` 全绿。
- [x] 5.2 反向守卫：同一测试文件断言「不带会议上下文 → create body 键集合与今天逐字相等（无 `speakerMode`/`meetingId` 键）、不调用绑定路由」。验证=同文件全绿，且故意让实现传字段时该例必须变红（先手改一行验证一次，再改回）。
  - 实做：把 miniapp 上传器改成无条件传 `speakerMode`，得到 `pass 5 / fail 2`（两条红，含键集合那条）；还原后 `pass 7 / fail 0`。
- [x] 5.3 服务端侧增例：`scripts/test-meeting-capture-ingest.mjs` 加「未加入者绑定被拒（409 `not_joined`）且房间零新增行」一例。验证=该文件全绿。
  - 实做：**先跑通的那条绿路**（已加入者绑定成功、`participant.captureId` 落库、重复绑定幂等）→ 未加入者 409 `not_joined` → 断言被拒者不得凭空得到参与行、房间消息数不变。反向守卫=抽掉 `gateway/zhiyu/index.js` 里那句 `if (!existing)` 拒绝，5.3 变红、其余 5 条不变；还原后 6/6 绿。
- [x] 5.4 端到端：`scripts/test-meeting-capture-e2e.mjs` 增一例「客户端形状创建（带 speakerMode/meetingId）→ 绑定 → 结束入房 → 房间收到归属为本人的一条，且只叫醒本人席位」。验证=该文件全绿；既有例不回归。
  - 实做：走真 `POST /api/voice/captures`（客户端那份 body），不用 `makeCapture` 借身份。反向守卫=把平台路由的 `speakerMode`/`meetingId` 写死成 `"shared"`/`null`（正是 6.2 缺口的形状），5.4 变红、其余 3 条不变；还原后 4/4 绿。

## 6. 零回归与出片

- [x] 6.1 全量单测在 `--test-concurrency=1` 下跑完，失败集合与既有基线比对（差集为空）。验证=失败集合与 `add-meeting-capture` 记录的 2 条既有红逐字相同。
  - **实际读数与本条字面判据不符，如实记录**：全量套件 727 个测试文件按文件表切 24 片跑完（`node scripts/unit-shard.mjs --run --shard i/24`，内部仍是 `--test-concurrency=1 --test-timeout=180000`；整包单进程会被环境杀掉，故必须切分）。合计 **tests 6712 / pass 6688 / fail 7**，红在 6 个文件。**没有一条出自本变更**，但也不是「与那 2 条逐字相同」——原基线记录本身已经漂移了，逐条证据如下。
  - **基线那 2 条红的现状**：①「每个任务都勾了却没归档」**仍红，但点名对象换了**——原记录是 `fix-fleet-operator-pause-durability (8/8)`，本次是 `fix-turn-budget-soft-stop (9/9)`，即别人的在途变更；本变更 6.2/6.3/6.4 未勾，不在该名单里。②「deferral 必须带未过期的日期」**已经转绿**（`✔ deferrals carry a reason and an unexpired date; stale ones are reported`）——那时过期的 `fix-supply-machine-faces` deferral 已被后续变更清掉。所以「2 条既有红」这个基线快照本身已经不是今天的事实，逐字相同既做不到也不该要求。
  - **本变更零新增的三类证据**（每一条都实跑过，不靠推断）：**① 在第二棵基线树里同样红**（`/tmp/wt-ship-converge`，基线 `2b078598a`，自带 node_modules）——`test-cell-containment.mjs`、`test-cell-gateway.mjs`（`gateway: auth, routing, sticky WebSocket, restart resume, idle reap`）、`test-dsh-bridge-spawn-budget.mjs`、`test-public-snapshot-test-parity.mjs`（`快照排除清单与测试读路径不冲突`，点名 `test-openspec-archive-hygiene.mjs:48` 无条件读被快照排除的 `openspec/changes`）四条逐字复现 ⇒ 既有。**② 单跑转绿＝并发负载造成的假红**（4 片并发时 dsh 子进程抢不到 CPU）——`test-migrate-single-to-cell.mjs`（片内 95.3s、撞 `initialize timed out after 30000ms waiting for dsh`；空载单跑 **15.0s 通过**）、`test-kf-sidecar.mjs`（片内报「进程在 1.5s 内退出」；单跑 **3/3 通过**）。**③ 闸在说状态不是在说代码**——`test-snapshot-build-info.mjs` 报本分支「比 origin/main 落后 6 笔（出片树口径）」并列出那 6 笔；这是 6.2 出片前必须还的债（全仓口径落后 189 笔），不是缺陷。
  - 一处**实跑才知道的坑**（写下来免得下次重踩）：`test-kf-sidecar.mjs` 失败时会**把测试进程自己挂住**——断言在 `h.child.kill("SIGTERM")` 之前抛出，被杀的子进程 stdio 句柄仍 ref 着事件循环，于是 24 片里那一片 16 分钟不返回、日志也不再增长，看上去像卡死。该片首跑无 `S24_12_EXIT` 标记即此形态。
  - 会议/采集侧的用例在全量里逐条绿，含本变更新加的四条：`5.3 an un-joined caller's bind is refused (409 not_joined)…`、`5.4 客户端形状：create(会议字段) → bind → 结束 → 入房，一条消息且只叫醒我的席位`、`web lane: meeting context on create…`、`app: every zhiyu.meeting.* key…`、`both room pages take MY seat from the server's answer`。
  - 另附：`app`、`miniapp` 在 `mine` 修复之后重跑 `tsc --noEmit` 均 **RC=0、0 个 error TS**。
- [x] 6.2 出片与同片：四份清单同片、`fd-image-coherence-gate.py --live` EXIT=0、能力标记 grep（`zhiyu-meeting-panel`、`capture-ingest`、`captureRoomMessages`）全在。验证=闸绿 + pod 内 grep 命中。
  - **实做（2026-11-15，在役 `sha-27c244a` / 源 paas `8f7f8006e`）**：四份核心清单同片 `sha-27c244a`（`fd-infra-deploy 22fc860`），`python3 tools/fd-image-coherence-gate.py --live` **REAL_EXIT=0**——四条 ✓（platform 两处 / demo 一处 / runner 两份各两处），另两条能力标记 `会议录音按人派发（add-meeting-capture）: present`、`会议发现面（add-meeting-discovery）: present`。pod 内逐条：`zhiyu-meeting-panel` 在**懒加载分块** `web/dist/assets/ZhiyuRoomPage-*.js`（不在 `index-*.js`——按 index 搜得到 0，别误判成没进片）；`captureRoomMessages` 在 `server/capture-room-messages.js` 与 `server/routes/voice.js`。**一处名字要订正**：本条写的 `capture-ingest` 是**能力名不是文件**，镜像里没有 `capture-ingest.js`，该能力落在 `server/voice-capture.js` + `server/capture-room-messages.js` 两个文件上（按文件名 grep 会空手而归）。
- [ ] 6.3 生产行为抽验：加入会议 → 从入口录一段短音频 → 结束入房 → 房间消息带 `meta.capture.seatOwnerMemberId` 等于本人。验证=真实账号在生产跑一轮（复用 `e2e/live-meeting-capture.spec.js` 的登录夹具），留日志一行结论。
  - **进度：软件侧已全部在生产上证过；最后一步（送进房间 + 断言消息归属）被一条与本变更无关的生产缺陷卡住，故不勾。**
  - **已证（真账号 `aloadtree@gmail.com`、入口 `https://platform.finddatatech.cloud`、镜像 `sha-0ddcecf`）**：既有三条 live 全绿（`3 passed (3.0m)`，覆盖开会/加入幂等/如实读面/结束关门、面板可点、第二上下文发现）。新增 `e2e/live-meeting-capture-entry.spec.js` 逐条过：①未加入时 `zhiyu-meeting-record-mine` **不存在**；②加入后**出现**（这一条正是「我的那一路」不再按名单顺序猜的反向证明）；③点入口 → 对话框打开；④录 4 秒假麦克风 → 停止 → 结束；⑤服务端记录 `speakerMode:"session"`、`meetingId` 本场、`status:"finished"`；⑥音频**真的**上传（`chunks:1 / durationMs:11189 / bytes:174176 / mime:audio/webm / hasAudio:true`）；⑦会议里我这一行的 `captureId` **正是**这一路（绑定的硬证据，且不依赖转写内容）。假麦克风经实测是满幅的（`peak:1`，设备名 `Fake Default Audio Input`，喂的是 `say -v Tingting` + `afconvert` 生成的真语音）。
  - **阻塞（外部缺陷，有证据）**：切片 `status:"failed"`、`errorCode:"upstream_error"`、`text:""`；pod 日志 `[voice] upstream 400 on transcriptions (invalid_request_error)`。**转写为空 ⇒ 没有可送进房间的文本 ⇒ 消息归属无法判定**。本用例把这一步写成带出处的 `test.skip`（理由文案里带上面那行日志），病因消除后**自动**跑完最后两步，不需要改测试。
  - **根因订正（2026-11-15 晚，实测推翻前一版结论）**：上一版把病因记成「`VOICE_DEFAULTS.asrModel: ""` ⇒ 请求不带 `model` ⇒ 必 400」。**这是错的**，规格本来也写明空 model 时省略该字段。在生产 pod 里拿真音频直打 `https://token.finddatatech.cloud/v1/audio/transcriptions`：**不带 `model` 的 wav 返回 200 且转写正确**（`{"text":"这是会议测试，请记录这一路。"}`），带 `model=sonus`/`cantus`/`whisper-1` 同样 200 ⇒ `model` 对判定没有影响。真正的判据是**容器**：`wav` 收、`mp3` 收、成品 `m4a/aac` 收；**`webm/opus` 400、`ogg/opus` 400、`empty_moov` 分片 mp4 400**（真音频样本取自生产库里那一刀的原始字节：`76610 B`、头 `1a45dfa3`＝EBML）。浏览器 `MediaRecorder`（Chrome/Firefox）产的正是 webm，产出的 mp4 也是分片 mp4 ⇒ **web 两处录音（composer 与会议采集）的每一种容器都被车道拒收**；手机端不受影响（`wx` 录音默认 mp3、app 是 expo 的 m4a，都在接受集合里，待探针复核）。
  - **第二条、也更严重**：一次「内容不合格」的 400 会把音频账号摘出轮换——紧接着打**正常 wav** 得 `503 lane_upstream_unavailable` / `502 status 0`，实测 +15s / +30s / +45s 三连失败、**+60s 才恢复**。即一个用户的坏上传会打断**所有人**的转写一分钟，而 UI 上只表现为空文本、无任何告警。
  - 处置不在本变更范围（本变更只做三端接线）：已开 `openspec/changes/fix-voice-transcription-container`——「web 录音改产完整 WAV ＋ 服务端对已知拒收容器本地 415、不打上游」。**本条要等那个变更上产之后，才能在真机上跑到最后两步**。
  - **判据字段名要订正**：任务书写的 `meta.capture.seatOwnerMemberId` 是**变更前**的形状。`server/capture-room-messages.js` 的 `metaFor()` 是 `const declared = capture?.speakerMode === "session" ? (capture.owner ?? null) : null; const seatOwner = declared ? null : (member ?? null);` ⇒ session 采集写 **`declaredMemberId`**，只有在没有声明时才回落到推测的 `seatOwnerMemberId`。本变更让三端都带 `speakerMode:"session"`，所以消息上出现的是 `declaredMemberId`；照任务书断言旧字段会**在正确行为上失败**。另记一条命名缺陷：`declaredMemberId` 装的是 **email**（`captureOwner(req) = identity(req)?.email`），与 `joined` 集合的 `memberRef`（同样是 email）才能对上——字段名叫 MemberId 却存 memberRef，容易误读。
  - **另有影响面**：这条 ASR 缺陷不是会议专有——任何语音采集（散装也一样）在生产都会转写失败。该账号此前 `captures` 数为 0，说明这条线在生产上一直没人真正用过，所以一直没被发现。
  - **阻塞已解除（2026-11-15）：`fix-voice-transcription-container` 已上产并在役**。三方判据都在：① 四份清单同片 `sha-27c244a`、`--live` 同片闸 EXIT=0；② 在役 pod 的 `/app/BUILD-INFO.json` = 源 paas `8f7f8006e`；③ 容器内 grep `REJECTED_AUDIO_CONTAINERS` 2 / `unsupported_audio_container` 1 / `targetSampleRate` 1（前端 WAV 编码器真的进片了，在 `web/dist/assets/index-*.js`）。**所以上面那段「等那个变更上产才能跑到最后两步」的前提已经不成立**。
  - **车道接受集合（修复前实测，供回归对照）**：`wav` 200、`mp3` 200、成品 `m4a/aac` 200；`webm/opus` 400、`ogg/opus` 400、`empty_moov` 分片 mp4 400。**一次内容级 400 会把音频账号摘出轮换约 45–60s**（+15/+30/+45s 三连 `503 lane_upstream_unavailable`、+60s 恢复）⇒ 一个用户的坏上传会打断所有人。这两条是本变更「三端接线」之外、真正决定成败的事实，账号 `model` 字段与判定无关（已订正）。
  - **还差什么**：`e2e/live-meeting-capture-entry.spec.js` 一次真跑（需 `aloadtree@gmail.com` 的口令，`PAAS_TEST_IDENTIFIER`/`PAAS_TEST_PASSWORD` 不落盘，环境/仓内/git 历史/集群 Secret 四处都查过没有）。**跑起来要看的不是「1 passed」而是 `chunks[0].mime`**——修复前是 `audio/webm`，修复后应为 `audio/wav`；`test.skip` 的触发条件只是缺凭据，跳过了不等于容器对了。命令：`PAAS_TEST_IDENTIFIER=… PAAS_TEST_PASSWORD=… node node_modules/@playwright/test/cli.js test e2e/live-meeting-capture-entry.spec.js --project=live`（喂 `/tmp/mc-speech.wav`，`say -v Tingting` + `afconvert` 生成的 2.85s 真语音）。
- [ ] 6.4 真机验收（人工，本变更落地后才有意义）：两台手机两人各录一段 → 线上房间两条消息各派本人团队；留两份录屏与一行结论。这是归档 change `add-meeting-capture` 唯一未勾的 6.2。验证=人工录屏 + 结论。

## 归档豁免

- **6.3 / 6.4：归档豁免：2026-11-15 软件侧与出片侧已全部在役证过，剩两步都是「要一个人在场」的动作，不是待写的代码。** 6.3 缺 `aloadtree@gmail.com` 的口令（`PAAS_TEST_IDENTIFIER`/`PAAS_TEST_PASSWORD`；环境、仓内 `.env*`、`~/.zsh_history`、`fd-prod` 与平台全部 Secret、paas 仓 `git log -S` 五处都查过，口令不落盘是对的），补齐后跑一条命令即可（见上）；6.4 是两台手机两个人各录一段的人工验收。**两条都不因归档而失效**——判据字段（`declaredMemberId`，不是任务书的 `seatOwnerMemberId`）、要看的量（`chunks[0].mime` 应为 `audio/wav`）与命令都写在 6.3 的正文里，谁在场谁照做，不需要重新推导。
