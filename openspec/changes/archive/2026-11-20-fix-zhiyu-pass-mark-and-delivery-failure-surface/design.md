## Context

见 `proposal.md` 的 Why。本节只记实现所需的现状事实（均为 2026-11-18 生产实读，非推断）：

- 房间行有两个非对话类型：`kind="event"`（路由/熔断/邀请等，多数带 `meta.event`）与 `kind="system"`（
  IM 桥、团队订阅、未计费留痕、问候语）。`ZhiyuRoomPage` 的可见性白名单 `EVENT_LABEL_KEYS` 只作用于
  `kind === "event"`（`web/src/pages/ZhiyuRoomPage.tsx:632`），`kind === "system"` 直接进入渲染分支，
  走 `t(\`zhiyu.event.${key}\`)`。`ZhiyuEmbedPage` 的 `EVENT_LABEL` 同理只对 `kind !== "event"` 全放行。
- 19 条 `im_delivery_failed` 全是 `kind="system"`、`visibility="shared"`，`meta.reason` 里是
  `wecom send failed: 60020 ... from ip: 103.236.97.121 ...`（原样，含内部地址与厂商错误码）。
- pass 判定：`gateway/zhiyu/room-router.js:57` `PASS_MARK = "「过」"`；提示词（:144）向座席声明的形状
  是「以 「过」 开头的一行」；判定（:246）是 `trimmed.startsWith(PASS_MARK)`。生产里模型回的是裸 `过`。
  判 pass 后走 `store.messageAppend({kind:"event", meta:{event:"pass"}})`（:250-258），不走计费。
  但裸 `过` 走了回答分支：`messageAppend({kind:"agent", fromAgent:1, content:trimmed})`（:261）→
  `store.roomConsumeTurnBudget`（:274）→ `settleTurn`（:295）。计费由部署键解析，展示模式/无键
  另有分支。`answered += 1` 只在 `outcome === "answered"` 时自增（回合循环 :470），而裸 `过` 返回
  `"answered"`，因此它**挤占**上限。
- `scripts/test-zhiyu-router.mjs:97` 的替身回 `"「过」"`，因此 5.2 通过；`test-zhiyu-room-lifecycle.mjs`
  也直接写 `meta:{event:"pass"}`，从未覆盖「裸 `过`」路径。
- 词表门 `scripts/check-locales.js` 只做「非英文 locale 与 `en` 的键集一致 + 无空值」。它被
  `package.json` 的 `web:build` 前置调用。
- IM 失败重试状态在 `server/zhiyu-im-bridge.js` 的 `sendFailures` Map，键 `botId:seq`，进程重启即清零；
  `gateway/zhiyu/im-bridge.js` 的 `/delivery-failed` 路由有 10/min 的桶，但那是网关侧入口限流，
  不是「同因收敛」。

## Goals / Non-Goals

Goals（设计层边界）：
- 一条非对话行在读者面前的归宿只有两个：有人话文案，或不可见。两处前端各自维护的事件名清单合并成
  一份，且判定对 `event` 与 `system` 一视同仁。
- pass 判定从「字面量前缀」改成「语义归一化后的等价类」，且提示词与判据由同一常量派生；pass 的
  三个后果（零计费、不占上限、不落对话行）在同一条判定下同时成立。
- 送达失败的「如实」不因收敛而削弱：首条必落，同因折叠，异因另起。

Non-Goals：
- 不改 `zy_room_messages` 的 schema，不回填历史行的 `kind`（历史裸 `过` 行保持原样，只在读面
  按渲染规则处理不了的地方不追溯）。
- 不为 IM 桥引入持久化的失败台账（进程内收敛足够；进程重启后的「重新首条」是可接受的）。
- 不改第三方平台的错误码映射表（WeCom/飞书/Telegram 各自的 errcode 语义不在本 change 内）。
- 不在本 change 里做「自动修复白名单」这类需要平台凭据的运维动作。

## Decisions

**D1：可见性与文案合并成一份「非对话行目录」，`kind` 不再是主键。**
新增一个前端可 import 的纯数据模块（建议落 `web/src/lib/zhiyu-events.ts`，与既有 `@platform/core`
的房间类型同侧），导出 `{ [eventName]: { key: string } }` 与一个 `resolveNonChatRow(row, t)`：
先把 `row.kind === "system" || row.kind === "event"` 归一化为「非对话行」，再按 `meta.event` 查目录；
命中则给文案，未命中则返回 `null`（不呈现）。
- 为什么合并：两处前端各自维护清单，正是本次 `system` 行漏网的直接原因（`ZhiyuEmbedPage`
  已有 18 个键，`EVENT_LABEL_KEYS` 有 29 个，互不覆盖）。
- 为什么未命中默认「不呈现」而不是「呈现裸名」：现状的失败模式是把内部事件名暴露给访客；
  默认不可见是安全的退化。代价是新增事件若忘了登记就悄悄消失——用 build-time 检查（见 D6）
  在开发期暴露，而不是在生产期暴露给访客。
- 为什么不放在 `i18next` 的 `missingKeyHandler`：i18next 的回退是 en 值再回退 key 本身，
  改 `missingKeyHandler` 只影响「文案」不影响「该不该呈现」，两个决定必须在一处做。

**D2：`im_delivery_failed` 的人话摘要由服务端生成，不是前端拼接。**
`gateway/zhiyu/im-bridge.js` 落行时，`content` 直接写入人话（含平台名与下一步指引），`meta.reason`
保留**原始**细节（供运维面与日志），前端只渲染 `content`，不看 `reason`。
- 为什么服务端生成：`reason` 的形态随平台变化（WeCom 60020 / Telegram 403 / 飞书 token 失效），
  前端做文本解析必然落后；且 `content` 落库后对历史行也生效，不需要前端维护映射表。
- 代价：人话文案进库是「一次性固化的历史」。可接受——房间行本来就是历史记录，措辞变了不该
  改写历史。这也对应既有 `guest_greeting` 的用法（`content` 就是那句话）。

**D3：pass 判定 = 归一化后的等价类，提示词与判据同源。**
定义常量 `PASS_TOKEN = "过"` 与 `normalizeForPass(text)`：去首尾空白 → 去成对包裹的 `「」`
`『』`「（）」「()」「""''」 → 去内部空白 → 小写化。判据 `normalizeForPass(trimmed) === PASS_TOKEN`。
提示词里声明的形状由同一常量插值（`仅回复「${PASS_TOKEN}」`），不再要求括号。
- 为什么不是「接受所有以 `「过」` 开头」的宽松匹配：那会让「过一下这段」被误判成 pass（生产里
  已有座席回答以「过」开头的正文，例如「过去三个月的口径…」）。`===` 严格等价避免误伤。
- 为什么保留括号形式：历史数据与既有测试输出形如 `「过」`，等价类同时接受两式，不需要迁移。
- 归一化放在 `room-router.js` 内，不抽公共库：只有一个消费方，抽出去只会让下一个人以为还有第二处。

**D4：pass 的三个后果收敛到一次判定，且计费分支前置。**
回合循环里，`runTurn` 返回的 outcome 扩展为 `"answered" | "passed" | "failed"`（现状已有这三个值，
只是裸 `过` 走进了 `"answered"`）。上限计数改为只对 `"answered"` 自增（现状已如此，问题只在
判定错位）。`roomConsumeTurnBudget` 与 `settleTurn` 只对 `"answered"` 调用——**这是现状代码的
结构**，只需要把判定修对。无需新增分支，只修判据。
- 为什么强调「不需要新增分支」：写这篇文档时逐行读过 `room-router.js:240-300`，pass 分支已经
  完整（事件落库、overlay `agent_done outcome:"pass"`、`captureTurnOutcome(outcome:"passed")`），
  缺陷只在判定本身。新增分支会让「已经对的代码」再走一遍。

**D5：同因收敛在 cell 侧（`server/zhiyu-im-bridge.js`），不在网关侧。**
新增进程内 `failureRuns: Map<botId, { reason: string, count: number, firstSeq: number, lastNotifiedAt: number }>`：
- 失败原因改变 → 立即 POST 一条 `delivery-failed`（reason 是人话摘要），重置 run。
- 原因相同 → 只有在 `now - lastNotifiedAt >= COALESCE_WINDOW_MS`（建议 5 分钟）时才 POST，
  并且 POST 的 `reason` 前缀带「已连续 N 条」。网关侧 `/delivery-failed` 的 10/min 桶不动。
- 为什么不在网关侧做：网关看不到「这个 bot 之前的失败原因是什么」，它只有单条 POST；
  要让它做收敛就得为它建持久状态，而 cell 侧的 `sendFailures` 已经在维护逐条重试状态。
- 为什么用时间窗而不是固定计数：无人值守时房间不应该刷屏，有人来看时应该看到最新状态。
  5 分钟是经验值，做成环境变量可调（`ZHIYU_IM_FAIL_COALESCE_MS`）。
- 网关侧额外保险：`im-bridge.js` 的 `/delivery-failed` 路由对「同 `chatKey` + 同 `reason` 指纹
  在 60 秒内已落过行」直接 200 但不落行（幂等），避免 cell 进程重启后立即重放。

**D6：词表覆盖门作为一个独立脚本，加进 `web:build` 的串行链。**
`scripts/check-locale-coverage.mjs`：用 `tsc` 的 AST 扫 `web/src/**/*.{ts,tsx}` 找 `t(...)` 调用，
提取字面量键；模板字面量如果所有 `${}` 片段都是同文件内可枚举的字面量则展开为多条键，否则跳过。
对每个提取到的键断言存在于 `en/common.json`（提取为嵌套对象后查路径）。失败输出「键 / 文件:行」。
- 为什么不和 `check-locales.js` 合并：两者的失败语义不同（一个是 locale 间漂移，一个是代码与
  词表漂移），合并后错误信息难归因；且 `check-locales.js` 被 `web:build` 前置调用，多一个脚本
  不会让构建多那么多开销。
- 为什么用 `tsc` 的 AST 而不是正则：正则扫模板字面量必然误报或漏报，而这个门要能长期零噪音
  才能被信任。
- 用不用 `typescript` 的编译 API 是现成依赖吗：`web/node_modules/typescript` 已有（Vite + TS 栈），
  不新增依赖。

**D7：「运维细节不进共享流」的判定点放在服务端写行处，不是前端脱敏。**
`im_delivery_failed` 行的 `content` 是人话（D2），`meta.reason` 保留原串但**只在运维面渲染**。
本次不新增运维面（现有 pod 日志足够），只需保证前端不渲染 `meta.reason`。
- 为什么不前端脱敏：脱敏规则与服务端日志不一致时会出现「日志里有、界面上没有」的错位
  （与本仓库既有 `registry-maintenance.md` 里记的“日志/界面口径不一致”同类坑）。写行处一次性
  决定读者看到什么。

## Risks / Trade-offs

- **[未登记的事件悄悄消失]** → 用 `check-locale-coverage.mjs` 在开发期暴露；新增事件类型时
  scenarios（如 `zhiyu-room` 的「系统行不显示裸 key」）会先红。长期看需要一份「事件目录变更
  须知」——本次不在范围。
- **[归一化误伤]** → 例：座席答「过」作为正文（「过去三个月的口径…」）。`normalizeForPass`
  只接受**归一化后严格等于** `"过"`，任何带后续文字的都不匹配。测试覆盖：`过一下这个` 必须不是
  pass。
- **[历史 19 条系统行仍是裸 key]** → 本次修的是渲染与新增行。历史行因为 `kind="system"`、
  `meta.event=im_delivery_failed`，在 D1 的目录里登记后立即变成人话。历史行的 `content` 是空串，
  前端会回退到 `t(...)` 目录；`reason` 字段不被渲染，因此历史行里的内部地址不会暴露。
- **[cell 侧进程重启后收敛状态清零]** → 网关侧的 60 秒幂等（D5）兜底。代价是进程重启后首条可能
  重复落一行，可接受。
- **[pass 判定改动影响历史测试]** → `test-zhiyu-router.mjs` 5.2 目前用 `"「过」"` 作替身，改动后
  仍然通过；补一条裸 `过` 的测试。红证：把 `normalizeForPass` 换成恒等函数，新测试必须红。
- **[聚合计数在收敛窗口内不更新]** → 有人盯着房间 5 分钟不动时，归并行上的计数不变。文档已明确
  这是有意的：无人值守不刷屏 > 实时计数。若用户明确要求「每次都看到计数」，把窗口降到 30 秒
  或做「输出到运维面」是后续话题。

## Migration Plan

1. **代码先上，词条与目录后补**：先落 `resolveNonChatRow` 与 `zhiyu-events.ts` 的目录骨架
   （含 `im_delivery_failed`），前端编译即不再有裸 key；再补 pass 判据与同因收敛。
2. **生产验收顺序**：①在房间内发一条消息触发座席 pass（不 @ 任何座席），断言房间内不出现
   「产品顾问：过」气泡；②构造一条 IM 失败（目前 WeCom 白名单未加，天然可复现），断言房间只出现
   一条人话失败行，后续 5 分钟内不再追加；③历史 19 条裸 key 不再出现。
3. **回滚**：本 change 全是读面/文案/判据，无 schema 变更。回滚 = 回滚镜像 tag。历史行仍在，
   回滚后再出现裸 key（已发生的事），这本身是可接受的回滚态。
4. **数据处置（手工）**：WeCom 企业可信 IP 加 `103.236.97.121`（cheap 机房 NAT）；之后若调度到
   别的节点/NAT，需要重新加。把这个事实写进 `docs/wecom-kf-activate.md` 的同位置。

## Open Questions

- 历史行不回填，那「回填归档」的运维动作是否需要？——**当前判断：不需要**。历史 19 行都在一个
  房间，且 `meta.reason` 保留原串，运维复盘可以读日志；回填会修改历史事实，与「空间历史是
  事实记录」的既有口径冲突。
- 词表覆盖门是否要扩展到移动端/小程序侧（`miniapp/`）？——**本次不做**。小程序侧如果复用了
  `web/src` 的词表则自动覆盖；如果另有一份，另开 change。
- 「运维面」是否要新增一个 `/api/zhiyu/rooms/:id/diagnostics`？——**不做**。现有 pod 日志足够，
  且新增对外面会增加攻击面，与本 change 的「减噪音」方向相反。
