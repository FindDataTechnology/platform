# intro-corpus（三段式对象化讲解）— 能力契约 v1.0.0

## 输入 / 输出

`answer(text, user, scene)` → `{ speech, bodyOnly, intent, id, cat, tier, recipe, kind, version, file, followupNo? }`

- `scene` 决定语料文件：`content/active.json` 中 `scene → 文件名`，改一行切版本/回滚，旧版本文件保留。
- `speech` 恒为 `hook + body + cta` 三段，缺段由 `lint.mjs` 报错；`intent` 与回答同一次决策产出。
- 无答案时登记 `followups.jsonl` 并返回 `kind: "followup"`，话术只说「记成待补第 N 号」，不承诺不存在的后续。

## 边界

- 不执行舞台动作（由 `stage-director` / 频道 adapter 执行）。
- 不合成语音（由 `voice-tts` 负责）。
- 不内联产品演示脚本或页面 URL（由 `channels.json` 的频道 adapter 声明）。

## 消费方

| 频道 | 消费方 | 场景 |
|---|---|---|
| `live` | `brain.mjs` | `live` |
| `meeting` | `meet.mjs` | `live`（复用同一套语料，未知问题走同一 fallback） |
| `hall` | `hall.mjs` | `hall` |

## 扩展新场合

写 `content/corpora/<scene>.vN.json` → `node lint.mjs <scene>` 0 问题 → `node pregen.mjs` 预制语音 → `active.json` 指向新文件 → 重启大脑。代码零改动。
