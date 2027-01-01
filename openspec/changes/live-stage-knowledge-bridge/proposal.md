# 真知库/永忆检索 adapter 与待补回流

## 为什么
讲解语料与会议回答仍只读本地 JSON，未接真知库/永忆；followups.jsonl 只落盘无补完回流。

## 做什么
- T2.1: 给 intro-corpus 增加可插拔知识检索 adapter（ability/intro-corpus/knowledge.mjs）：经本机 MCP HTTP 查永忆/知库，固定语料仍为权威，未命中固定语料时才以知识摘要兜底并标来源；KNOWLEDGE_ENABLED=0 默认关闭，端点不可达则降级为原 followup 流程，不瞎编、不承诺
- T2.2: 补待补回流脚本 promote-followup.mjs：补一条 → lint → pregen → active.json minor+1，旧版本文件保留、回滚只改一行

## 边界
不触碰 OBS 直播节目场景的现有配置；不接外部 CRM/腾讯会议 GUI（范围外，在 next.md 说明）；保留 stage-present / intro-corpus / voice-tts 三能力契约不变。
