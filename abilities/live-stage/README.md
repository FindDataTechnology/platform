# 在场呈现与讲解能力族（live-stage abilities v1.0.0）

智语参会与直播解决方案的共性层。**一套能力、多个频道**：能力不含频道差异，频道只声明 adapter。

| 能力 | 契约 | 职责 | 禁止 |
|---|---|---|---|
| `stage-present` | `stage-present/{ability.json,SPEC.md,profiles.json,runtime.js}` | 画布、安全区、叠层、等比缩放 | 页面写死 padding/频道 |
| `intro-corpus` | `intro-corpus/{ability.json,SPEC.md,index.mjs}` | 场景语料 → 三段式回答 + 舞台意图 | 执行动作、合成语音、内联演示脚本 |
| `voice-tts` | `voice-tts/{ability.json,SPEC.md,index.mjs}` | 合成 + 缓存 + 完整性校验 + 切句兜底 | 业务口径、播放设备管理 |
| `meeting-presence` | `meeting-presence/{ability.json,SPEC.md,index.mjs}` | 会议「听觉在场」：截远端音轨 → VAD 分段 → WAV → STT → 交回同一 answer 队列 | 不经 `answer()` 自己回话、STT 不可用时假装听懂 |

频道差异见 `channels.json`：`live`（弹幕/OBS/MCI）、`meeting`（会议聊天/CDP/WebAudio 虚拟麦 + meeting-presence 听）、`livekit`（平台侧 meeting-agent-worker 入会）、`hall`（扫码对话/方案卡）。

## 接入新场合

1. `profiles.json` 加频道档案（画布 + 安全区预设；实测取值，不猜）。
2. `channels.json` 加频道 adapter 映射，声明 `consumes`。
3. 若需要新讲解口径：`content/corpora/<scene>.vN.json` → `lint.mjs` → `pregen.mjs` → `active.json` 切版本。代码零改动。

## 自检

```powershell
node ability/test-ability-contract.mjs
```

## 会议「听」的启动配置（Windows 真机）

`D:\live-stage\start-meet.ps1` → `D:\live-stage\out\run-meet.cmd` → `meet.mjs`。转写配置放本机 `D:\live-stage\config\stt.env`（每行 `KEY=VALUE`，不进仓库）：

```text
MEETING_STT_URL=https://router.finddatatech.cloud
MEETING_STT_TOKEN=<平台 voice 凭据 platform-secrets/LLM_API_KEY>
```

- 有它：启动日志打 `hear stt+chat via openai`，`meeting-state.json` 的 `hear` 显示 `stt+chat`；
- 没有它：自动回落 chat-only（`sttStatus → {enabled:false, mode:'chat-only', reason:'not_configured'}`），不假装听懂。
