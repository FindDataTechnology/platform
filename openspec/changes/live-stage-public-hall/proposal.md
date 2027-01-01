# 扫码会场公网可达与留资读面

## 为什么
hall.mjs 的二维码仍指向 tailnet 内网 100.64.0.10:8790，真实观众手机扫不开；留资只落本地 hall-leads.jsonl，无查询/去重读面。

## 做什么
- T1.1: 用 cloudflared 隧道把 Windows 127.0.0.1:8790 暴露为公网 HTTPS，hall.mjs 的二维码基址由 HALL_PUBLIC_BASE / hall-config.json 驱动（不写死内网 IP），配置与启动脚本落 D:\live-stage\，证据写回 abilities/live-stage/evidence/public-hall.json
- T1.2: hall.mjs 增加 GET /api/leads（会话内作用域令牌或受控路径），留资字段校验 + 同一会话去重，数据仍落 hall-leads.jsonl

## 边界
不触碰 OBS 直播节目场景的现有配置；不接外部 CRM/腾讯会议 GUI（范围外，在 next.md 说明）；保留 stage-present / intro-corpus / voice-tts 三能力契约不变。
