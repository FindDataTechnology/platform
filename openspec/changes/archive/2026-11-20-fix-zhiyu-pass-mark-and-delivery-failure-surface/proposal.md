> **2026-11-20 裁决：放弃。** 理由：WeCom 可信 IP 白名单需控制台手工加，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

11-18 生产一次真实使用暴露三件事：房间 `zy_0abf5f80d114d07a42` 里 19 条 `im_delivery_failed`
被前端原样渲染成裸 i18n key（`zhiyu.event.im_delivery_failed`），两个座席 20 次回答里 14 次只回了
一个裸 `过` 却被记成真回答，而这一切的触发点只是「WeCom 出口 IP 不在企业可信IP」。

逐条定性：

**① 裸 key 上屏。** `gateway/zhiyu/im-bridge.js` 写入 `kind=system` + `meta.event=im_delivery_failed`，
而 `ZhiyuRoomPage` 的可见性白名单只拦 `kind==="event"`，`kind==="system"` 直接穿过；`t()` 在五语
`common.json` 里都找不到该键，i18next 就把 key 本身吐到屏幕上。访客面 `ZhiyuEmbedPage` 同一个洞。
`scripts/check-locales.js` 只比「五语键集两两一致」，不比「代码里 `t()` 用到的键是否存在」——所以
门一直是绿的。这是可读性缺陷，也是「读的人无法判断发生了什么」的缺陷。

**② `过` 的判定与提示词同源但字面量太脆。** `PASS_MARK = "「过」"`（带角括号），提示词要求座席
「回复仅以 「过」 开头的一行」，判据是 `trimmed.startsWith(PASS_MARK)`。模型实际回的是裸 `过`：
本房间 产品顾问 12 答中 7 次、项目评估师 10 答中 7 次。全库 `event=pass` 零行。后果按规格逐条错位：
裸 `过` 落成 agent 聊天气泡（读者看到「产品顾问：过」）；`roomConsumeTurnBudget` 照常扣日预算
（规格要求显式过零计费）；`answered >= cap` 把它计入应答上限，把后面的座次挤掉。而
`test-zhiyu-router.mjs` 5.2 的假座席回的是带括号的 `"「过」"`——替身比模型更听话，红证永远是绿的。

**③ 一次全局配置错误被逐条播报。** 重试计数是 `botId:seq` 粒度、进程重启即清零，没有「同一 bot
连续 N 条都挂在同一因」的熔断。于是 IP 一旦不在白名单，每个回答都重演 3 次投递、每次都往共享流
再写一行失败事件，访客面也读得到。

## What Changes

- **裸 key 不再可能上屏**：房间与访客面的事件行可见性口径 SHALL 覆盖 `kind=system`；`im_delivery_failed`
  SHALL 有五语词条与读者能懂的措辞（含平台与失败原因的人话摘要，不含内部地址等运维细节）。
- **词表覆盖门**：新增构建期检查——`web/src` 里 `t()`/`t(\`...\`)` 用到的每个静态键 SHALL 存在于
  `en/common.json`，缺失即失败。（现有的五语一致性检查保留不动。）
- **pass 判定不再依赖单一字面量**：判定 SHALL 归一化后与 pass 语义匹配（去空白/去括号/去标点后
  等价于「过」即视为 pass），提示词与判据 SHALL 由同一个常量派生，MUST NOT 出现「提示词要求的形状」
  与「判据接受的形状」不一致。补一条**能红**的测试：座席回裸 `过` 时必须落 pass 事件而不是气泡。
- **pass 零计费与不占应答上限**：判定为 pass 的回合 SHALL NOT 计入日预算与应答上限（对齐既有
  规格「广播征询中显式过的智能体 SHALL 零计费」）。
- **送达失败不再逐条播报**：同一 bot 连续多条失败于同一因时，SHALL 收敛（首条如实落事件 +
  后续按窗口聚合计数），并 SHALL 在原因未变期间停止重复重试同一因；失败事件 MUST NOT 携带
  内部地址等仅供运维的细节进入共享流。
- **运维事实入 runbook**：WeCom「企业可信IP」要写当前出口地址（103.236.97.121，cheap 机房 NAT）
  且注明「换节点/换 NAT 即失效」；这是配置动作，无代码变更。

非目标：不改 IM 桥的消息路由与回写语义；不改计费结算通道（只改什么算作「发言」）；不改房间实时性；
不引入 messages 表的 schema 变更。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `zhiyu-room`: 「回合协议与熔断」——显式过的判定口径（归一化语义匹配）与「过不计入应答上限」；
  「计费与配额挂钩」——pass 零计费的可执行约束；「站内空间界面」——系统行/事件行的可见性与
  渲染 MUST NOT 出现裸 i18n key。
- `zhiyu-im-bridge`: 「IM 侧切段与送达如实」——送达失败事件读者可懂、同因连续失败收敛不刷屏、
  共享流不携带运维内部细节。
- `zhiyu-widget`: 访客面（站内嵌入）对系统行/事件行的渲染与房间面同口径，MUST NOT 出现裸 key。
- `internationalization`: 新增「代码用到的键必须存在于源语言词表」的构建期门（现有「五语键集一致」
  与「缺键回退 en」保留）。

## Impact

- `gateway/zhiyu/room-router.js` — pass 判定与计数口径（`PASS_MARK` / `runTurn` / 回合循环）
- `gateway/zhiyu/im-bridge.js` — `delivery-failed` 落行内容与聚合
- `server/zhiyu-im-bridge.js` — 同因连续失败的退避/熔断与事件载荷
- `web/src/pages/ZhiyuRoomPage.tsx`、`web/src/pages/ZhiyuEmbedPage.tsx` — 可见性口径与渲染兜底
- `web/src/locales/*/common.json` — 五语词条
- `scripts/check-locales.js`（或新增同族脚本）+ `package.json` 的 build 前置
- `scripts/test-zhiyu-router.mjs`（补裸 `过` 红证）、`scripts/test-zhiyu-im-bridge.mjs`（聚合与载荷）
- `docs/wecom-kf-activate.md` / 智语 runbook — 可信 IP 实址与失效条件
