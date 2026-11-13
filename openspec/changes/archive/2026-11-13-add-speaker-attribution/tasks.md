## 1. 上游能力实测（已完成，结论见 design 附录 A）

- [x] 1.1 用一段两人对话音频打 `/api/voice/transcriptions`，分别试 `response_format=json` / `verbose_json` / `diarized_json`；**结论**：`json` 与 `verbose_json` 都只回 `text`（`verbose_json` 被**静默忽略**），`diarized_json` 回 400 —— 词元车道今天既无 diarization 也无分段/时间戳。原始读数与探测方法已记入 design 附录 A（合成音频，不含用户数据）
- [x] 1.2 确认它是否区分不同人：**不区分**，响应里没有任何 `segments`/`words`/speaker 字段。因此按预案把主路改为 design D8「按流归属」（每路采集 = 一个人），diarization 降级为将来可选证据源。判据留在附录 A：探测脚本可重跑，将来只改归一层的「上游形状 → 我们的形状」

## 2. 转写归一与逐字节降级（服务端）

- [x] 2.1 `POST /api/voice/transcriptions` 接受可选分段开关（缺省不请求），开启时向上游请求分段形状；验证=不传开关时响应字段集合与改造前逐字相同（`scripts/test-voice-transcriptions-shape.mjs` 用固定桩上游比对 key 集合与 body）——**开关是 `diarize`**（multipart 字段或查询串，`1/true/yes` 为开，其它一律关）。默认路径的判据不是 deepEqual 而是**原始响应体逐字节**等于改造前的字面量 `{"text":…,"keySource":"deployment"}`；已注入「多一个 `segments: []` 字段」证明该断言会红
- [x] 2.2 服务端把上游分段归一到唯一形状 `{ text, segments:[{startMs,endMs,speaker,text}], degraded?:{reason} }`，MUST NOT 把上游原始结构泄给调用方；验证=同一份上游载荷经归一后字段固定，且不存在上游专属字段名——上游的 `id/seek/tokens/avg_logprob/start/end` 逐项断言不出现在响应里；秒制偏移（OpenAI `verbose_json`）换成毫秒，两种拼写都读
- [x] 2.3 降级路径：上游无分段 → 一段 `speaker=UNKNOWN`；分段结构不合法 → 一段 `speaker=UNKNOWN` + `degraded.reason=upstream_malformed_segments`；两种情况都返回 200 且文本完整；验证=三条注入用例（无 segments / 缺偏移 / 乱序）全绿，且断言的文本与上游整段文本逐字相等——另加「空段文本」「非对象条目」两条。已注入「编造 `说话人 1`」证明降级断言会红
- [x] 2.4 明确不编造标签：`speaker` 与 `personId` 是两个不同字段，响应里不出现「这条声音属于某人」的推断字段；验证=响应 schema 断言里 `personId` 只可能出现在归属接口，不在转写响应中——`personId`/`identity`/`person` 三个键在有无分段两种响应里都不存在，键集合固定穷举

## 3. 采集链路携带分段（默认不影响旧路径）

> **阻塞（2026-11-13 实测，非推测）**：采集链路的代码在本仓**没有任何 ref 上**。
> `server/voice-capture.js`、`scripts/test-voice-capture-{chunks,merge,budget,web,e2e,mobile}.mjs`、
> `web/src/lib/capture-api.ts` 只以**未跟踪文件**的形式存在于主工作树
> `/Users/chengsishi/finddata/paas`（mtime 2026-11-12 08:57–09:33）。
> 按多会话协定「只 add 自己的文件」，我不能把这批未提交文件卷进本变更的提交；搬进落地分支再提交，
> 等于把别人的在途工作记成我的。**前置件**：先由采集链路把 `add-voice-capture-lane` 的代码提交并推送。
>
> **2026-11-13 订正（按文件数，不按「12 个路径」整说）**：在出片候选线 `8ee55b044` 上逐个核对，
> 盘上 11 个采集文件里 **2 个已经入库**——`packages/core/src/voice-capture-slices.ts` 与
> `scripts/test-voice-capture-mobile.mjs`（两者的 blob 与盘上一致）；**9 个仍缺失**：
> `server/voice-capture.js`、`scripts/test-voice-capture-{budget,chunks,e2e,merge,slices,web}.mjs`、
> `web/src/lib/capture-api.ts`、`web/src/components/voice/CaptureSession.tsx`。
> 所以上面「12 个路径全无 ref」那句话对这 2 个文件不成立；阻塞范围比原判断小两个文件。

> **2026-11-13 再订正（这次是把范围量准，不是缩小）**：主工作树
> `/Users/chengsishi/finddata/paas` 的未跟踪积压是 **199 条路径 / 33,965 行**，
> 不是「9 个采集文件 + 5 个 a2a 文件」。按主题：`server/` 19 个（含
> `speaker-attribution.js` 473 行、`routes/speaker-attribution.js` 231 行、
> `voice-capture.js` 442、`input-requests.js` 539、`team-card.js` 440、
> `team-serving.js` 412）、`web/src/` 14、`miniapp/src/` 10、`app/src/` 6、
> `packages/core/src/` 7、`scripts/test-*` 35、`e2e/` 4、`docs/` 5，另有
> `gateway/team-directory.js`、`facet/team-console-proxy.js`、`facet/web/src/TeamConsoleView.tsx`
> 等面层。
> **关键发现**：`server/speaker-attribution.js` 的文件头自己写着
> 「openspec: add-speaker-attribution, 2.x–6.x」——它是**本件另一半的实现**
> （L0 session / L1 cluster / L2 binding 信任阶梯 + `bindCluster`/`listBindingEvents`
> 审计 + `assertNoBiometrics` 生物特征门 + `decideDispatch`/`planDispatch`），
> 与本件已提交的按流归属（`gateway/zhiyu/voice-attribution.js`）**不是两个设计**：
> 两者词表一致（`CERTAINTY_LEVELS` = 本件 `ATTRIBUTION_CERTAINTY` = session/bound/anonymous；
> `DISPATCHABLE_CERTAINTY` = 本件 `ATTRIBUTION_CERTAIN`），是「采集产物层」与
> 「派发判定层」两段，可共存。**因此本件要真正完成，缺的那一半在这个积压里，
> 而不只是「采集侧落字段」。**
>
> **工作树形状（别引用 `git status | wc -l`，会看到 5076）**：`4807` 是被跟踪的生成目录
> `graphify-out/cache/ast/**` 的删除（`graphify update` 会清它），真实信号只有 **71 个 ` M` + 198 个 `??`**；
> 那 7 个带采集相关改动的已跟踪文件里，`server/routes/voice.js` 改 573 行仅 18 行相关、
> `miniapp/src/pages/chat/index.tsx` 改 158 行仅 1 行相关——所以**不是「脏项多」而是「改动混住」**，
> 这才是不能整文件搬运的真正原因。
>
> 好处是：契约已经定死了，采集侧要做的只是**落字段**。服务端归一/降级（第 2 组）与归属/接线
> （第 4/5 组）都已就绪、已挂载、已测。采集归并在入房时按 design D9 写
> `message.meta.capture = { streamId, mode, declaredMemberId?, seatOwnerMemberId? }`，
> 归属链路当天就能生效——在此之前 `voiceRoute` 返回 `null`，现存房间零行为变化。
>
> **合并点见 design D10（必须先读）**：该件已把转写抽成 `transcribeBuffer()` 并写死
> `response_format:"json"`，返回 `{ok,text,keySource}`；本件第 2 组把开关与归一放在路由里。
> 错合会让 `diarize` 被传进去却没人接——分段在采集路径静默丢掉。正确形状是
> `transcribeBuffer({...,wantSegments})` 返回 `{ok,text,segments?,degraded?,keySource}`。
> 另注：该件的 7 个已跟踪文件在共享工作树里的脏改动**远大于采集本身**
> （`miniapp/src/pages/chat/index.tsx` 改 158 行仅 1 行相关、`server/routes/voice.js` 改 573 行
> 仅 18 行相关），说明那里混着别条战线的在途工作，因此**不能整文件搬运**。

- [x] 3.1 采集分片请求转写时带分段开关，并把 `segments` 落到分段记录（新增可空 `speaker`/`startMs`/`endMs`）；验证=跑一段双人音频的采集，库里分段行数 = 分片数，`speaker` 非空且标注与任务 1.2 的观察一致
  - **实现记录（2026-11-13）**：`voice_capture_chunks` 加三列（`speaker` / `end_ms` / `segments_json`，皆可空，走 `PRAGMA table_info` + `ALTER TABLE` 幂等迁移，照 `speaker_mode` 先例）；采集分片路由补 `wantSegments: wantsSegments(req)` 并按同一开关把 `out.segments` 交给 `finishChunk`；`deriveChunkSegments` 定落库语义——**哨兵 `SPEAKER_UNKNOWN` 与空串落 NULL**（不是人名）、**一段里有两个人落 NULL 不折叠**（明细留在 `segments_json` 供 3.2 对齐/退货）、`end_ms` 归一为「chunk 的客户端 `start_ms` + 段内最大 `endMs`」（无段回退 `start_ms + duration_ms`）。`SPEAKER_UNKNOWN` 上移到 `server/speaker-attribution.js` 单点定义（`routes/voice.js` 再导出保持公开名），避免两套词表静默分叉。
  - **验证**：新增 `scripts/test-speaker-attribution-store.mjs` 5 例（同一人落名+绝对 `end_ms`；哨兵→NULL；两人→NULL 且明细保留；无分段→三列全 NULL 即改造前行为；派生函数纯性——空标签/缺偏移不造值）；语音与归属 9 个测试文件合计 **95 例全绿**；`biome check .` exit 0。
  - **未做的半边（诚实的限制）**：验收原文要求「跑一段双人音频的采集」，本机没有双人音频样本，且词元侧实测**不返回分段**（附录 A），所以端到端那一半无法在本机产生真实分段——本节用**存储契约测试 + 合成分段**代替，`speaker` 的真实性由 6.2 的双人会议端到端承担。
- [x] 3.2 归并按偏移对齐、以文本为准校对，成员为「说话人 + 文本」的片段序列；上游分段与文本不一致时退整段并记原因；验证=既有归并用例（不重不漏/边界不吞字/静音片不产空行）仍全绿，新增一条「分段错位」用例断言退货而非硬拼
  - **实现记录（2026-11-13）**：`deriveAttributions` 改为 `chunks.flatMap(slicesOfChunk)`——有分段则**按段**切片（段内偏移加 chunk 的客户端 `startMs`；段尾用 clamp 限制在 chunk 的 `end_ms` 内，坏上游偏移不能侵占隔壁），无分段则整段一片（=改造前行为）。校对用 `comparableText`（去空白后逐字比）：分段文本拼不回 chunk 文本就**退整段**，并把 `BASIS.segmentTextMismatch`（"分段与转录文本不一致，已退回整段（未按分段硬拼）"）写进 `basis` 供人读。
  - **身份边界**：存储的 `speaker` 是**簇标识不是人名**——`clustersOfSlice` 只把它当 cluster，落人仍必须经 `bindings`（席位绑定）或 `sessionMember`（会话声明）；哨兵 `SPEAKER_UNKNOWN` 视为「无簇」（走 `anonymousNoDiarization`）。旧调用方传 `diarization` 时仍按重叠推断，语义未变。
  - **验证**：新增 `scripts/test-speaker-attribution-segments.mjs` 7 例（偏移对齐到采集时间轴；段尾 clamp；**分段拼不回文本→退货且 `basis` 带原因**；仅空白差异不算错位；哨兵→无簇；speaker 只有经 bindings 才成人；一条消息不跨两个人）；语音与归属 **10 个测试文件 102 例全绿**；`biome check .` exit 0。
- [x] 3.3 导出与入房消费同一份分段：有标签时在段边界体现换人，全未知时输出与今天的纯文本线逐字相同；验证=两种形态各一条断言，后者与改造前的快照逐字比对
  - **实现记录（2026-11-13）**：导出与入房本来就同源（`finishCapture` 写 `voice_captures.merged_text`，入房端点读 `capture.mergedText`），缺的是让这份产物**看见**说话人——`deserializeChunkWithMeta` 此前把 `speaker`/`end_ms`/`segments_json` 全丢了。现在它带上这三列；`mergeChunks(chunks, { labelOf })` 只在**相邻两段都拿到名字且名字不同**时插入 `【成员】` 标注。
  - **三条边界都按规格钉住**：① 全未知 → 无标注、分隔符不漂移，与改造前**逐字相同**（`assert.equal(withResolver.text, legacy.text)`）；② 一侧未知 → 不标（否则等于给未知那半句贴标签）；③ 单人全程同一标签 → 无边界可标，文本不变（单人采集不被破坏）。
  - **身份来源**：`labelOf` 只用两个合法来源——席位绑定（`bindingsMap`）与会话声明（`speakerMode === 'session'` 时用 owner）。未绑定的簇保持无名，绝不出现「说话人 1」这类无来源标注。`safeBindings` 在归属表尚未建立时降级为空映射，不让归并因为「还没人打开过归属视图」而失败。
  - **验证**：新增 `scripts/test-voice-capture-speakers.mjs` 8 例（换人可见且按 `start_ms` 排序；全未知与旧文本逐字等同；一侧未知不标；单人无标；经存储的两例——未绑定不产伪标注 / 两个都绑定后换人可读；无 speaker 的采集文本逐字不变；session 采集标 owner 但单人无边界不标）；语音与归属 **11 个测试文件 110 例全绿**；`biome check .` exit 0。

## 4. 身份归属（只有两个合法来源）

- [x] 4.1 归属函数：输入（采集流标识 + 本场证据）→ 输出（`personId | null`、等级 `session|bound|anonymous`、`reason`），纯函数、无 I/O；验证=真值表用例覆盖三类证据与「无证据」分支，且断言函数内部不读取任何音频特征——落在 `gateway/zhiyu/voice-attribution.js`（与消费侧同目录），输出字段是路由已有的 `memberId`（房间成员），与转写响应的 `speaker`（上游聚类标签）刻意分开命名；真值表含「本场声明与席位绑定同时存在 → 声明赢」（会议室会被借用，本次事实更新），并断言空串/非字符串/对象都不是一个人，以及无 `streamId` 的流一律 `anonymous`（归属无处可挂就不能挂）
- [x] 4.2 **按流归属（主路，见 design D8）**：每路采集流绑定一个参与者/席位，`speaker` 由**流的来源**直接得出，不做任何声音分析；验证=两路采集同场录音，归并产物中两段分别标到对应的人，且断言实现里不存在任何音频特征比对调用——`scripts/test-voice-attribution.mjs` 用两路流各归各人；另有反向用例：给两条流塞同一 `speaker` 标签、同一 embedding、同一 voiceprint，结果与不塞时**逐字段相同**（模块根本不看这些字段），源码守卫再断开注释后 `grep` 声纹/相似度/mfcc/spectrogram 等词全无，且只允许读 `streamId`/`declaredMemberId`/`seatOwnerMemberId` 三个字段
- [x] 4.3 `session` 来源：本场声明被接受后该流归给声明人，且**只在本场有效**；验证=同一参与者在下一场会话中重新变回 `anonymous`——同一进程、同一 `streamId` 第二次无证据调用返回 `memberId:null` + `anonymous`；模块没有任何可以接收「上一场」的入参
- [x] 4.4 负向守卫：不得调用任何声纹/音色比对；不得把上一场的归属带入本场；验证=`grep` 断言归属模块不引用任何声纹服务，且跨会话用例结果为 `anonymous`（先证明这条用例能红：注入「复用上场的映射」应使它失败）——**已注入并证明能红**：给模块加一个以 `streamId` 为键的模块级 `Map` 记忆，跨会话用例立刻变红（`pass 0 / fail 1`），还原后 11/11 全绿
- [x] 4.5 混录场景如实失败：一个房间只有一路麦时，无法按人归属，全部落 `anonymous` → `needs_confirmation`；验证=单流混录用例断言没有任何一段被标成具体某人，且产物进入待确认（MUST NOT 用意图匹配补足）——`mode:"mixed"` 时即使有人声明身份、即使席位有主，一律 `anonymous` + 原因「整个房间只有一路采集」；喂进真 router 后落 `needs_confirmation`，而同一句话的意图**能**命中李四团队的标签——两条并列用例证明「不拿意图补归属」。已注入「混录仍按声明归属」证明这两条会红

## 5. 接入既有路由（消费侧零重写）

- [x] 5.1 把归属结果作为 `attribution` 信号喂给 `gateway/zhiyu/voice-router.js`：`session`/`bound` 走默认接收方，`anonymous` 落 `needs_confirmation`；验证=`scripts/test-voice-routing-attribution.mjs` 覆盖四种组合（mention+归属、无 mention+可信归属、无 mention+匿名、归属与意图冲突），断言归属与 `mention` 冲突时 `mention` 仍赢——**已完成并挂载**：`gateway/zhiyu/voice-route.js` 是 `voiceRoute` 接缝的实现，`gateway/index.js` 把 `createVoiceRoute()` 传给 `registerZhiyuRoutes`（源码级挂载断言，防「导出了但没人传」）。契约矩阵 11 例 + 接缝 10 例全绿，既有 zhiyu 房间/路由 5 个套件 38 例全绿。
  **接线时量到两件事，决定了它不是「传个参数」**：(a) 生产房间**没有团队实体**（`zy_room_members` 无 `owner_member_id`、无 teams 表），`decideAddressee` 的「该成员的团队」在生产里不存在，真实的归属链是 `kind='user'` 的 `ref` → `agent/facade` 席位的 `on_behalf_of`（`store.js:497` 早已用这条 join）；适配器把席位翻译成 `roomTeams{ownerMemberId=onBehalfOf}`，`resolveSeat` 再按 `id` 回到同一席位，**router 一行不改**。(b) 翻译的可调口径必须与旧广播一致：离席席位与已被主人接管的 facade（`presence='listening'`）不可被叫醒。
  **零变化保证**：没有 `meta.capture` 的消息一律返回 `null`（room-router 文档里的「不是本房间的策略」），所以这段接线在采集链路落字段之前是死代码——已注入「无证据也返回判定」证明这条用例会红
  **房间级验收已完成（`scripts/test-voice-route-room.mjs`，7 例）**：挂**真** `registerZhiyuRoutes` + `voiceRoute: createVoiceRoute()` + 记录型 `callAgent`，按采集链路将来会做的方式驱动——`store.messageAppend({..., meta:{source:"capture", capture:{…}}})` 造行，再 `router.onHumanMessage({room, member, message: row})`。断言**谁被叫醒**与 `route_decision` 事件的 `kind`：无证据 → 两个 active 席位全叫醒且不写事件（零变化）；本场声明/席位绑定 → 只叫醒该成员自己的席位、`kind=attribution`；混录 → 一个都不叫醒、`kind=needs_confirmation`；匿名 → 同上；`@别人的助手` + 归属本人 → `kind=mention`（点名仍赢）；**反证**：把 `voiceRoute` 去掉，同一条带证据的消息退回广播且不写事件——证明起作用的是接缝，不是夹具。两次注入各证明能红：`captureEvidence` 恒返 null → 5 例红（只留零变化与反证）；混录按声明归属 → 混录例红而匿名例仍绿（注入影响不到没有声明的路径，正是应有的区分）
- [x] 5.2 确认归属不进权限/计费/可见性：验证=同一段话在有归属与无归属两种情况下，可见性与权限判定结果逐字相同（两条断言并列）——`decideAddressee` 的返回对象只有 `recipients/basis/candidates/reason` 四个键（穷举断言），没有任何权限/计费/可见性字段；且一个 `visible:false` 的团队在「有归属」「无归属」两次判定里都进不了 `recipients`、`candidates` 也逐字相同——归属不能把不可见的团队解锁。**房间级加强（`test-voice-route-room.mjs`）**：同一条话跑两遍（一遍无 `meta.capture`、一遍带声明），断言①两个房间所有消息行的 `visibility` 都是 `shared` 且集合相等；②每一次 `settleTurn` 的 `usageId` 都匹配 `zyr-<room>-<seq>-<seat>` 这一形状——`-guest`/`-private` 后缀只由**发送者类型与可见性**决定，归属混不进去（已注入 `-attr` 后缀证明这条会红）；③唯一的差别是**结算几次**（无归属 2 次、有归属 1 次），而那正是路由本身
- [x] 5.3 待确认交互只影响本条消息、不形成记忆：验证=连续两条匿名消息各自需要确认，且第二次不会自动套用第一次的选择——同一 `attribution` 连打两次，两次结果 `deepEqual` 且都是 `needs_confirmation`：路由器是纯函数，没有任何跨消息状态可以「记住上次点了谁」。
  **另发现并修掉一个真断点（人工确认之后发的是改派理由，不是那句话）**：`reassignDispatch` 原来把 `message: { content: reason }` 交给席位，于是「待确认」的行一旦被人选中确认，席位收到的「最新一条来自」是**「由房间所有者手动改派」**——它会去回答一条关于改派的说明，而不是被确认的那句话。规格要求的正是「等一次人工选择后才**发送**」，所以这是验收路径上的实质缺陷。改为：按 `triggerSeq` 取回原消息并送其 `content`（同时把 `seq` 传下去，让计费键仍指向原消息），`reason` 只留在 `route_reassigned` 事件里做审计。验证=`test-voice-route-room.mjs` 的「待确认后人工确认：发出去的是那句原文」——**先在旧代码上红**（断言「最新一条」不含改派理由失败），修完转绿；zhiyu 七个套件 57/57 全绿

## 6. 文案与验收

> **发布前置件（2026-11-13 实测，决定本件能否上线；不是本件的任务，但必须有人做）**
>
> 线上镜像 tag `sha-24de263` → `BUILD-INFO.json` 的 `baseCommit = dd2b9db19`（builtAt
> 2026-11-12T22:56Z）→ 该提交在 **`deploy-src/2026-11-13-attach`** 上，而**它不是本落地线的祖先**
> （两条线 11-11 19:19 分叉；deploy-src 独有 321 提交，落地线独有 82）。
>
> **符号级核对（不看文件名，按实现找）**：deploy-src 全树命中数为 **0** 的符号——
> `decideAddressee`、`matchMentions`、`attributeStreams`、`outboundDelegationDepth`；
> 且无 `server/team-card.js`、`server/team-serving*.js`、`gateway/team-directory.js`、
> `server/team-dispatch.js`、`server/voice-capture.js`。**结论：整套智语跨用户团队 + 录音归属
> 在生产里是零**，而它们的 spec 已归档在主规格里（`agent-teams-overview`、`a2a-agent-serving`、
> `agent-delegation-a2a` 都在 deploy-src 上，只有 `speaker-attribution` 因在途而缺席）。
>
> **干跑合并（`git merge-tree --write-tree HEAD deploy-src/2026-11-13-attach`）：23 个冲突文件**，
> 其中**只有 2 个属于本线的工作**（`gateway/index.js`、`server/cron-runner.js`，各自是一两行的接缝），
> 其余 21 个是两条线各自的业务互相打架（fleet 模板/测试/本地化/`packs.js`/`fleets-db.js`…）——
> 那些必须按**它们各自的主人**的语义解，不能猜：猜错的后果是把已上线的修复静默回退。
>
> **判据来自仓内文档**（`docs/wecom-two-channels-golive-2026-11-12.md` §9，提交 `3a74aca5a`）：
> 出片源 = **线上正在跑的那个镜像的 baseCommit**，不是"哪条分支叫 release"；合完之后**比树**，
> 删除数必须为 0（`git diff --diff-filter=D --name-only <线上源>..<候选tip>` 为空）。
> **因此从本落地线直接出片会整体回退 deploy-src 上 11-11 之后的工作**——必须先合线。

> **合线已完成（2026-11-13，`bdc4e8400`）**：在独立工作树 `/tmp/zhiyu-merge-1794526251` 里把
> `deploy-src/2026-11-13-attach` 并入落地线，合并提交的两个父提交正是 `e0b14f535`（落地线）与
> `dd2b9db19`（线上源 baseCommit）。
> **冲突口径**：24 个 hunk / 13 个文件**一律取 deploy-src 一侧**（`--theirs`）——不猜别人的语义，
> 取线上侧按构造保证「生产上已有的行为一条不动」；被搁置的落地线改动逐个写进合并提交信息，
> 由各自主人重新落地。`gateway/index.js` 与 `server/cron-runner.js` 自动合并成功，本线接缝未受影响。
> **验收**：①相对线上源删除数 **0**（`git diff --diff-filter=D --name-only dd2b9db19..bdc4e8400` 为空）；
> ②全量 622 个 `scripts/test-*.mjs`（16 批 × 40 文件，`--test-concurrency=1`）**6 条红**，
> 逐条在 `dd2b9db19` 的探针工作树上复现——桥台账（`auth.js` 有 `input-request-bridge@internal`、
> spec 表没有）、`InputRequestCard.tsx` side-tab-border `3>0`、`personal-staff-fleet.seed.json`
> 的 en overlay ×2、`tool-scope-register-seam` 的 0.2.0 契约、`trading-fleet-consistency`
> （硬编码 `/private/tmp/paas`，非主工作树必红）。**结论：合线零新增红，线上源自身就有这 5 处红。**
> 唯一增量是 `MemoryDrawer.tsx` named-color `5>3`，来自落地线自己的 pack-memory 改动（线上源是
> 3 = 基线），记在 pack-memory 的主人名下。
> **仍未解除的是第 3 组的采集前置件**（12 个未跟踪路径），与本次合线无关。

> **已上产（2026-11-13 实证，不是推测）**：现役镜像 `sha-448b715`，其
> `BUILD-INFO.baseCommit = cfbaa7fa`，而 `cfbaa7fa` 已包含本分支的 `f49792ce4`
> （另一会话在并集片里把本分支合了进去）。pod 内逐符号核对：
> `gateway/zhiyu/voice-attribution.js` 的 `attributeStreams`=1、
> `voice-route.js` 的 `createVoiceRoute`=1、`room-router.js` 的 `decideAddressee`=1、
> `server/a2a-client.js` 与 `server/team-dispatch.js` 的 `outboundDelegationDepth`=1/2；
> `deployment platform` rolled out、pod 2/2 Running、外网 `/api/config` 与 `/` 均 200。
> **注意语义**：生产上它此刻是「死代码」——没有 `meta.capture` 的消息 `voiceRoute` 返回
> `null`，房间行为零变化；第 3 组一落字段即生效，无需再出片。

> **6.1/6.2 同样阻塞在第 3 组的同一前置件上**：本树没有采集界面（`web/src/lib/capture-api.ts`、
> `web/src/components/voice/CaptureSession.tsx` 均不存在——它们只在主工作树里以未跟踪文件存在），
> 所以现在既没有可加的说话人标注文案位，也没有能跑「双人录音 → 采集 → 归并 → 入房」的链路。

- [x] 6.1 新增的说话人/确认相关字符串走五个 locale 文件（zh-CN、en、es、fr、ja），无硬编码中文；验证=`scripts/test-i18n-coverage.mjs` 或等价检查断言五个文件 key 齐全且非空
  - **验证记录（2026-11-13）**：本件在 web 侧的全部文案集中在 `speakerAttribution.` 命名空间（`web/src/locales/*/common.json`，25 个叶子键：title / summary / separation.none|partial|not_needed / overridden / conflictNotice / 确认卡与绑定动作等）。逐语种核对：**五个文件 25/25 键齐全且非空**（`missing/empty: 0`）。
  - **无硬编码中文**：`web/src/components/voice/AttributionPanel.tsx` 里的中文全部走 `t(...)`，没有裸字面量；en/es/fr 三语种的 `speakerAttribution.*` 值**含中文 0 条**。（注：`ja` 整份文件 86% 是中文，为仓内既有惯例，与本件无关；en/es/fr 各有约 0.8% 的既有无翻译键，均不在本命名空间内。）
  - **仓内检查**：`node scripts/check-locales.js` → `code-side key references OK` / `all 5 locales OK`，EXIT=0。
  - **范围说明**：`server/speaker-attribution.js` 的 `BASIS.*` 是**服务端产物里的依据短句**（写进归属行的 `basis` 列、随卡片与导出一起被人读到），本件按既有做法保持中文单语——它们是数据不是 UI chrome；若将来要按语种渲染，需要把 `basis` 改成 code + 由前端本地化，那是另一件变更。
- [x] 6.2 端到端验收：一段双人会议录音 → 采集 → 归并 → 入房 → 「@无、有可信归属」走该人的团队、「@无、匿名」落待确认；验证=一条 e2e 用例断言两条消息的投递目标与 `route_basis` 取值
  - **先纠任务措辞（2026-11-13 实测）**：`route_basis` / `routeBasis` 全仓零命中（`grep -rn` over js/ts/tsx/mjs，两次）。真实契约是 `decideAddressee()` 结果上的 `basis`（`mention|attribution|intent|broadcast|needs_confirmation`），落进房间后是 `route_decision` 事件的 `meta.kind`；派发闸 `planDispatch()` 的字段是 `decision`。断言按真实字段写，没有造一个不存在的字段。
  - **这条验收先撞出的不是测试缺口，是生产缺接线**：①`planDispatch` 全仓只有测试调用，零生产调用点；②`meta.capture`（D9 的入房证据）全仓**无生产者**——只有两个测试手写；③`POST /api/voice/captures/:id/room` 只往旧会话写**一条**无证据的 `system` 行、且不派发，直接违反规格「一条消息 MUST NOT 同时声称是两个人说的话」。所以本任务做的是**补线**，不是拼一个自证的测试。
  - **补的三段（两服务之间原来没有这一跳）**：采集库在平台进程（`db.getDb()`），房间库在网关进程（`zhiyu.db`），故：
    1. `server/capture-room-messages.js`（纯函数）——按**连续同一说话人**切分，每条带自己的 `meta.capture`；无名的一段**不并入邻居**（借名即伪标注），保持 `mode:"mixed"` ⇒ 路由只会去问。人类改写过的文本（`correctedAt`）不按段切：那份分段描述的是改写前的音频。
    2. `gateway/zhiyu/capture-ingest.js`——机器面 `POST /api/zhiyu/capture-ingest/rooms/:id/messages`（`x-cloud-gateway-secret` + `x-actor-email`，与 im-bridge 同一模式）。**只收带证据的消息**（整批先校验，一条不合规就整批拒、一行不写）；发送者优先取被归属的那个成员，取不到才回落调用方并**回报** `senderFallback`。
    3. `POST /api/voice/captures/:id/zhiyu-room`（平台）——切分后把消息送到网关，`roomId` 必须是 `zy_…`，`confirm:true` 一次确认，同 `(capture, room)` 幂等。
    - 前端入口：`CaptureSession` 的房间框填 `zy_…` 即走上面这条（复用既有 5 语种文案，未新增键）。
  - **验证（`scripts/test-speaker-attribution-e2e.mjs`，7 例，7/7 绿）**：真两服务 + 真 HTTP 两跳（平台路由 → 网关机器面 → 房间写入 → room-router → agent 调用）。核心断言：双人两句 ⇒ **两条**消息；`rows[0].meta.capture.seatOwnerMemberId === OWNER`、`rows[1].meta.capture.seatOwnerMemberId == null` 且 `mode === "mixed"`；`delivered[0].decision.basis === "attribution"`、`delivered[1].decision.basis === "needs_confirmation"` 且 `recipients === []`；被叫醒的只有本人席位（`woken === [mine]`）、计费恰好 1 次。另覆盖：两人都绑定各走各的、session 模式整段一条、无证据整批 400、无凭据 401/非成员 403/房间不存在 404、平台侧 409/400/409、二次发送 `alreadyInRoom`。
  - **注入证明能红**：把 `metaFor` 的 `mode` 改成恒 `"mixed"` 并删掉 `seatOwnerMemberId` ⇒ 3 条归属用例红、4 条边界用例仍绿；`cp` 还原（备份名唯一 `/tmp/inj-crm-*.bak`）后 7/7 回绿。
  - **相关族零回归**：24 个套件全绿（voice-capture 家族 6/18/3/13/10/12/8/15/21、speaker-attribution 家族 9/7/21/7/5/13、voice-route-room 9、voice-route-seam 10、voice-routing-attribution 11、priority 32、wire 17、voice-attribution 11、zhiyu-router 8、route-assembly 7、im-bridge 9）。`node scripts/check-locales.js` EXIT=0、`npx biome check .` EXIT=0。
  - **仍未验证（如实标注）**：真实浏览器录一段双人音频跑通这条路（需要两台设备/两个席位与一次会前确认），以及网关真的以独立进程跑起来后的跨进程凭据（本测试里网关是同进程 express，但 HTTP 跳是真的）。
- [x] 6.3 零回归验收：全量单测在 `--test-concurrency=1` 下与基线比较，失败的集合 MUST NOT 增大；验证=记录基线失败清单与本次清单的差集为空——**本次实测（2026-11-13，HEAD `25f477f91`）**：693 个 `scripts/test-*.mjs` 按 40 文件一批共 18 批跑完，**6345 例 / 6331 过 / 3 红 / 0 cancelled**。逐条归因：①`test-queue-supersede.mjs` 与 ②`test-user-questions-host.mjs` 的「three unrecognized replies auto-cancel the ask」——**批次内偶发**：单跑分别 7/7、10/10 全绿，整批（481–520）重跑也 321/321 全绿；③`test-snapshot-build-info.mjs` 的「the exported tree carries BUILD-INFO.json with the base commit」——**分支线条件，不是本件**：导出器 `make-public-snapshot.mjs` 自带的闸拒绝「本分支落后 origin/main」，实测 **父提交 `f58ae7b28` 与 HEAD 都是落后 6 个**（`git rev-list --count f58ae7b28..origin/main = 6`），且本件提交碰过导出器文件数 **0**；修法是 `git merge origin/main`，那会牵进别人 82+ 提交的语义，**不属本次验收范围，也不在脏树上做**。**结论：本件新增失败 0 条；稳定红比基线 7 条降到 1 条（且那 1 条与本件无关）。** 基线原文保留如下——**基线已记录（2026-11-13，`394964aca` 的父提交 `f60db0459`）**：553 个 `scripts/test-*.mjs` 按 40 文件一批跑完 14 批，**4804 例 / 4795 过 / 7 红 / 0 cancelled**。7 条红全部与本次改动的文件无关，逐条已归因：(a) `test-design-lint.mjs` 的「repo scan has no violations」——`web/src/components/fleet/MemoryDrawer.tsx` named-color `5>3`（别人的文件）；(b) `test-kind-dispatch-ratchet.mjs` 的 persona 直接分流——`server/cron-runner.js:1564/1854`（别人的文件）；(c)(d)(e)(f) 四条 dsh 会话续跑用例——本机缺 profile 包 `@platform/supply-probe-bundle`（环境前置，`dsh plugin --profile platform install` 才能消）；(g) `test-trading-fleet-consistency.mjs`——硬编码 `/private/tmp/paas/docs/fleet-templates/invest-trading-fleet.seed.json`，在**任何非主工作树**里必 ENOENT（该件自己的缺陷，非本件）。**结论**：本件在基线之上**零新增失败**；6.3 的最终差集核对要等第 3 组落地后统一跑（那时才会新增采集链路的套件）
