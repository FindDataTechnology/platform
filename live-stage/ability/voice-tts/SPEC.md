# voice-tts（语音合成与缓存校验）— 能力契约 v1.0.0

## 输入 / 输出

- `cacheKey(text, voice)` → `md5(voice|text).mp3`
- `plausible(text, size)` → 24kHz 48kbps mono mp3 ≈ 6KB/s，字数/秒数落在 2.4–8.0 才判完整
- `synth(text, voice, dir, tries)` → `{ audioFilePath, size, tries, split? }`，整句反复失败时按句合成再拼回

## 边界

- 不含业务口径，不做语音内容决策。
- 播放设备由频道 adapter 负责：`brain.mjs` 走 `play.ps1`（MCI / 桌面音频），`meet.mjs` 走 WebAudio `MediaStreamAudioDestinationNode` 虚拟麦。

## 消费方

`brain.mjs`（直播）、`meet.mjs`（智语参会）、`pregen.mjs`（离线预制缓存）。
