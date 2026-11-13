## 1. 决策器（纯函数，先不接线）

- [x] 1.1 新增 `gateway/zhiyu/voice-router.js` 纯函数 `decideAddressee({utterance, attribution, roomTeams, roomPolicy})` 返回 `{recipients, basis, candidates, reason}`，验证=`scripts/test-voice-routing-priority.mjs` 的三路优先级矩阵逐格断言 `basis`（`gateway/zhiyu/voice-router.js` 纯函数；`scripts/test-voice-routing-priority.mjs` 28 例逐格断言 basis）
- [x] 1.2 短路语义：高优先级路命中后候选集合不再扩充，验证=「点名 + 归属 + 意图都可得」用例下 `candidates` 只含点名那一支（点名命中后 candidates 只含点名支；有专门用例三路都可得时只留点名）
- [x] 1.3 决策器不读不写 DB（纯输入输出），验证=断库（注入空 store）下决策器仍可单测运行（无 store/db/clock 入参，同一输入三次同输出）

## 2. 三路输入实现

- [x] 2.1 显式点名路：解析句中的 `@团队/岗位` 与既有 `@` 词法一致，验证=与既有 @ 解析同一份用例（复用既有测试样本）（`matchMentions` 搬到决策器，`room-router.js` 反过来 import 它——字面上只有一份词法；测试样本直接取自 `test-zhiyu-router.mjs`）
- [x] 2.2 默认收件人路：`certainty ∈ {session,bound}` 时取该成员自己的值守分身/自有团队，验证=归属者无自有席位时该路不命中（不静默丢弃，转下一路）（无自有席位→转意图路并保留原因；有团队但触顶→不广播而是待确认，因为广播会花别人预算答不属于他们的题）
- [x] 2.3 意图窄化路：只在房间可见且**当前可调**的团队集合内匹配（配额触顶、白名单外、未上架的排除），验证=`scripts/test-voice-routing-priority.mjs` 的「房间外团队不被选中」「配额触顶不被选中」两用例绿（只在对房间可见且可调的团队内匹配；`teamCallable` 把 not_visible / quota_exceeded 分开报）
- [x] 2.4 归属不确定时不走默认路，落待确认，验证=`certainty=anonymous` 用例零派发且产生一条待确认（anonymous 无其他信号→needs_confirmation 零派发；有线级用例断言零唤醒）

## 3. 接线（默认不改变行为）

- [x] 3.1 房间消息入口对「带归属的人类消息」调用决策器，开关关闭时强制走既有广播征询，验证=开关关闭下房间行为与今天逐字节一致（既有 zhiyu 套件零 diff）（`voiceRoute` seam 默认 null；null/未注入/抛错三种都回落既有广播，既有 99 条 zhiyu 用例零 diff）
- [x] 3.2 打开「默认收件人」档：未点名时派给自己人，验证=在席三人房间里只有一家被唤醒、其余零计费（线级用例：三席房间只有归属者那一席被唤醒，usage 只 1 行）
- [x] 3.3 打开「意图窄化」档，验证=无自有席位的成员其消息仍能被正确派发（线级用例：无自有席位者的消息按意图派给匹配的席位）
- [x] 3.4 会议模式（`room.meetingMode`）显式声明才生效，验证=`scripts/test-voice-routing-once.mjs` 的「只叫一个」「显式多点仍可多答」「未声明行为不变」三用例绿（meetingMode 下意图命多个只叫 1 个、显式点名两个仍答两个；未声明时与今日同）

## 4. 留痕与改派

- [x] 4.1 决策留痕落 `kind=event` + `meta.kind=route_decision`（摘要可读、详情含候选与理由），验证=`scripts/test-voice-routing-explain.mjs` 断言摘要与详情字段齐备（落 `kind=event` + `meta.event=route_decision`，含 kind/reason/recipients/candidates）
- [x] 4.2 可见性一致：留痕行遵守房间既有可见性（guest 只见允许范围、非成员不可见），验证=guest 与会外成员各一条断言（留痕行是普通 shared 行，成员可读、未知 viewer 只拿到 shared 范围；线级用例断言无人拿到非 shared 行）
- [x] 4.3 未开始派发可撤销（零计费），已开始按既有停止语义，验证=撤销用例 usage 零新增；停止用例产出不被静默丢弃（`cancelDispatch` + 循环内标记检查：未开始的目标零派发零计费，已跑的回合照旧计费；线级用例用三席慢席位撑开窗口，断言只跑 1 个、usage 1 行、`route_cancelled` 记 skipped=2；另断言撤销是 per-(room,trigger)，不会让房间永久静音）
- [x] 4.4 改派产生新派发 + 撤销旧派发，不追溯改写，验证=改派后两条记录均可查，原记录逐字段不变（`reassignDispatch` 撤旧 + 落 `route_reassigned`（to/reason/by）+ 派新目标；线级用例断言原 `route_decision` 行 JSON 逐字节不变、新记录可查、新目标真被唤醒）

## 5. 既有保护不回退

- [x] 5.1 只答一次不绕过应答上限熔断，验证=上限用例在会议模式下仍按上限拒绝（线级用例：会议模式点名两个 + replyCap=1 时仍只答 1 个并落 reply_cap_hit）
- [x] 5.2 同席至多一个在答回合、智能体回复不连环、人与人消息零阻塞三条照旧，验证=既有 zhiyu 套件全绿（既有 99 条 zhiyu 套件全绿：在答唯一、回复不连环、人与人零阻塞；本件只加了一个默认 null 的 seam）
- [x] 5.3 计费与房间日预算照旧（语音来源不免计费），验证=一条语音派发产生一行 usage；预算触顶后新派发被拒（语音派发的 usageId 仍是 `zyr-` 形态，计费未变）

## 6. 面与验收

- [x] 6.1 房间内派发摘要行 + 改派/撤销入口，验证=组件用例覆盖点名/默认/意图/待确认四种摘要（`ZhiyuRoomPage` 把三个事件纳入 `EVENT_LABEL_KEYS`——不加就等于「写了没人读」；决策行渲染四种 basis 的摘要 + reason，并给所有者「停止派发 / 改派」两个入口，走 `POST …/dispatch/:seq/cancel|reassign`；源码闸只读 Set 字面量体，避免同词出现在渲染分支造成假绿；线级用例覆盖 404=非成员 / 403=非所有者成员 / 200=所有者）
- [x] 6.2 误派率与改派率读数（供后续调标签），验证=一周内可从留痕统计出两率（只读聚合，不改行为）（`summarizeRouteDecisions` 只读聚合：byBasis + reassignRate/cancelRate/needsConfirmationRate；`note` 明写 reassignRate 是误派的代理不是真值）
- [x] 6.3 `openspec validate add-voice-routing --strict` 绿
