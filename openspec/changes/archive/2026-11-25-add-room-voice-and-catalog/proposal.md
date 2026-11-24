# Proposal

## Why

语音车道今天只服务两处：1:1 会话的「朗读」与采集转写。房间（`zy_room`）里智能体的回复是纯文本 —— 一场多人会议里，人得一直盯着屏幕读。而「音色」在整条链上只有一个部署级的自由文本框（`voice` 配置块的 `ttsVoice`），填错了上游会静默回落到默认音并照样 200，界面上却显示「已保存」。结果是：**能配，但配了不可信，也只有一个声音。**

## What Changes

- 新增**音色目录**（`voice-catalog.json`，随镜像发布、可整目录挂载覆盖，沿用 `im-lanes.json` 既有纪律）：条目按 `protocol` 分组（`tencent` 整数 VoiceType / `doubao` 字符串音色），`{model, voice}` 成对出现，二者不可拆。
- `voice` 配置块的 `ttsModel`/`ttsVoice` 两个自由文本改为**引用目录条目**；不在目录里的值在校验时拒绝，而不是转发后交给上游静默回落。**BREAKING**：既有只填单边字段的部署在保存时会被拒，需按成对条目重填；读取侧对旧值仍按「未指定 = 上游默认」处理，不造成运行中断。
- 音色**三层回落**：座席（本场房间临时指定） > 岗位（`fleet_members.voice`） > 部署默认。三层同源于一份目录。
- **试听**：目录每个条目可当场合成一句固定样例并播放，用来识破「录了一个已下线的音色」。
- 房间侧**出声**：gateway 增 TTS 转发方向（现只有 `transcribe`），房间消息旁一个 ▶ 点播；「开语音」后对会话启用自动朗读，可打断。合成结果按 `hash(text+model+voice+format)` 缓存，并以房间日字符额度封顶，触顶回落为纯点播。
- 岗位音色落到房间座席：`fleet_members` 增 `voice` 列（照 `input_policy` 的既有模式，四处齐改），`/api/fleets/overview` 成员投影带上它，一键召唤时写进座席。

非目标：视频、音色克隆、`speed` 参数（上游不生效，写了就是假的）、由说话人学习音色。

## Capabilities

### New Capabilities

- `voice-catalog`: 音色目录本身 —— 目录数据形状、挂载覆盖、条目校验、以及「配置值必须命中目录」这条准入规则。

### Modified Capabilities

- `voice-lane`: `voice` 配置块的形状由自由文本改为目录条目引用；`/api/voice/speech` 接受逐次（座席/岗位）音色覆盖；新增试听端点。
- `zhiyu-room`: 房间消息的语音播报（点播 + 会话级自动朗读 + 打断 + 缓存 + 字符额度 + 座席音色）。
- `agent-fleet-core`: 岗位可声明自己的音色（`voice`），并随召唤流入房间座席。
- `fleet-room-bridge`: 一键召唤时把岗位音色带进座席（只增一个字段的传递，不改召唤语义）。

## Impact

- 代码：`paas/server/voice-catalog.{json,js}`（新）、`server/routes/voice.js`、`server/routes/fleets{,-db}.js`、`gateway/zhiyu/voice-forward.js`、`gateway/zhiyu/index.js`、`gateway/fleet-room-bridge.js`、`web/src/lib/voice.ts`、`web/src/pages/ZhiyuRoomPage.tsx`、`web/src/components/llm/VoiceCard.tsx`、`web/src/components/fleet/InspectorDrawer.tsx`。
- 数据：`fleet_members` 一列迁移；无新表。
- 外部依赖：词元 `/v1/audio/speech` 与语音账号绑组。`docs/handoff/ciyuan-audio-lane-wiring.md`（2026-10-27）记两者未绑分组、全 403，**本变更的「出声」侧成败取决于这条车道是否已修通**；不通时按既有纪律诚实 502，不降级成假成功。
- 运维：`voice-catalog.json` 可挂载覆盖（改音色不出片、不重启）；`voice` 配置块的既有存值需要一次重填。
