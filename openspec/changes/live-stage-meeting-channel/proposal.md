# 智语会议频道并轨、可配置上屏与 STT

## 为什么
meet.mjs 是独立进程单房间，未并进 brain 多频道配置；上屏画布 slogan/chips 写死；「听」只读会议聊天文字，听不到口头提问。

## 做什么
- T3.1: 把 meet.mjs 正式登记为 channels.json 的 meeting 频道 adapter（保留独立启动脚本，补 runtime 配置字段），上屏画布文案从 profiles.json/board-config.json 派生而非写死
- T3.2: 给 meeting 频道加可插拔 STT adapter（ability/meeting-stt/）：可用时把会议口头提问转写后送入与聊天同一 answer() 队列；不可用时明确降级为只读聊天文字并写状态，不伪造听懂

## 边界
不触碰 OBS 直播节目场景的现有配置；不接外部 CRM/腾讯会议 GUI（范围外，在 next.md 说明）；保留 stage-present / intro-corpus / voice-tts 三能力契约不变。
