# intro-corpus（三段式对象化讲解）— 能力契约 v1.1.0

## 输入 / 输出

`answer(text, user, scene)` → `{ speech, bodyOnly, intent, id, cat, tier, recipe, kind, version, file, sourceLevel, followupNo? }`

`answerAsync(text, user, scene, opts?)` → 同上，另可带 `sourceLevel: "kb"` 与 `source, kbRef, kbHits`（知库命中）或
`sourceLevel: "local-corpus"` 与 `kbFallback, kbFallbackNote`（知库不可达/无命中时如实回退）。

- `scene` 决定语料文件：`content/active.json` 中 `scene → 文件名`，改一行切版本/回滚，旧版本文件保留。
- `speech` 恒为 `hook + body + cta` 三段，缺段由 `lint.mjs` 报错；`intent` 与回答同一次决策产出。
- 无答案时登记 `followups.jsonl` 并返回 `kind: "followup"`，话术只说「记成待补第 N 号」，不承诺不存在的后续。

## 真知库补答（仅 `answerAsync`）

- 固定语料仍是权威：先查固定语料，命中即返回（`sourceLevel: "local-corpus"`），绝不查知库。
- 固定语料未命中且显式开启（`opts.enabled` 或 `KNOWLEDGE_ENABLED=1`）时，经 `knowledge.mjs` 的 `queryKnowledge`
  POST `KNOWLEDGE_MCP_URL`（默认 `http://127.0.0.1:7391/mcp/fd-memory`）JSON-RPC `tools/call memory_query {q, limit:3}`。
- 知库有命中 → `kind: "kb"`、`source: "fd-memory"`、`sourceLevel: "kb"`、`kbRef: {title,page,entry}`、`kbHits[]`，
  `speech` 明确说出「知库里查到」+ 条目名 + 出处（页面/条目）。
- 知库不可达 / 无命中 / 未开启 → 走本地兜底（登记待补）：`sourceLevel: "local-corpus"`、`kbFallback: <reason>`；
  非 disabled 时 `speech` 追加一句「知库这会儿没连上…按本地语料兜底，不算知库答案」/「知库里这条没查到…」，
  `kbFallbackNote` 记录该句；绝不把本地兜底说成知库答案。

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
