---
stories: [S-live-real-kb]
---

# live-stage-real-kb — 固定语料之外的边角问题补查真知库并带出处，查不到就如实回退本地口径

## Stories

- `S-live-real-kb` A1 — 知库中存在、但不在固定语料（19/现行 live.v1 条目）里的问题：弹幕提问后播出回答带知库出处（条目名 + 命中页面/条目），`sourceLevel: "kb"`；固定语料仍优先，命中固定语料绝不查知库
- `S-live-real-kb` A2 — 知库不可达 / 无命中 / 未开启：如实回退本地口径并标注来源等级（`sourceLevel: "local-corpus"`、`kbFallback`、`kbFallbackNote`），话术明说按本地语料兜底、不算知库答案，绝不冒充知库答案

## 为什么

`s-live-real-kb` 在蓝图里 `links.changes` 为空。现场读代码：`ability/intro-corpus/knowledge.mjs`（与 `scripts/knowledge.mjs` 同内容）的 `queryKnowledge(text, opts)` 已实现 JSON-RPC `memory_query` 调用，但全 live-stage **没有任何调用方**；`server/intro.mjs` 的 `answer()` 同步、未命中直接登记待补；`brain.mjs` 的 `decide()` 同步调 `introAnswer`，没有知库通路，也没有来源等级字段。README 却把「回退本地语料记为待补」列为现状，即真实缺口：知库永远查不到。

## 做什么

1. **`server/intro.mjs` 接入真知库（固定语料优先）**：
   - 拆出纯本地查找 `localLookup(text, scene)`（不登记待补、不碰知库）与 `makeFallback(text, user, scene, ctx, extra)`；
   - `answer()` 行为保持（命中三段回答 + 意图；未命中登记待补），结果新增 `sourceLevel: "local-corpus"`；
   - 新增 `answerAsync(text, user, scene, opts)`：本地命中即返回 `sourceLevel: "local-corpus"`；本地未命中才 `await queryKnowledge(text, opts)`（显式 `opts.enabled` 或 `KNOWLEDGE_ENABLED=1` 才查，端点 `opts.url` / `KNOWLEDGE_MCP_URL`）；
   - 知库有命中 → `composeKbAnswer`：`kind: "kb"`、`source: "fd-memory"`、`sourceLevel: "kb"`、`kbRef: {title,page,entry}`、`kbHits[]`（归一条目/页面/条目 id/content/score，最多 3 条），`speech` = 「这个刚从知库里查到。」+「知库条目「<标题>」写的是：<摘要>。」+「出处是知库 <页面/条目>。」+ 收尾；
   - 知库不可达 / 无命中 / 未开启 → `makeFallback`（登记待补）+ `sourceLevel: "local-corpus"`、`kbFallback: <reason>`；非 `disabled` 时 `speech` 追加 `kbFallbackNote`：不可达「知库这会儿没连上，这条按本地语料兜底，不算知库答案。」、无命中「知库里这条没查到，先按本地语料兜底，不算知库答案。」。
2. **`ability/intro-corpus/index.mjs`** 门面导出 `answerAsync`；`ability.json` 版本 1.1.0 补契约输出（`sourceLevel` / `source` / `kbRef` / `kbHits` / `kbFallback` / `kbFallbackNote`）；`SPEC.md` 补「真知库补答（仅 answerAsync）」节；README 外部依赖行改为 intro-corpus knowledge adapter 实接描述。
3. **`server/brain.mjs`**：`decide` 改 `async`，调 `introAnswerAsync(text, "", scene)`，透出 `sourceLevel / source / kbRef / kbFallback`；`handle` `await decide(...)`，两次 `writeState` 附 `sourceLevel, source, kbRef, kbFallback`（语音换声分支 `sourceLevel: "local-voice"`），日志加 `src=<sourceLevel>`。
4. **新测试 `live-stage/test/real-kb.test.mjs`（2 tests，真跑优先）**：
   - A1：真子进程 import 仓内 intro-corpus 门面（cwd=os.tmpdir()，临时 `LIVE_STAGE_ROOT`）——先断言该问题在固定语料里 `answer()` 只回 `followup`（不在 19 条内）；再起本机 HTTP fixture 当 fd-memory 端点（`structuredContent.results` 返回一条 `经验包 experience-bundle/1` / `zhiku/experience/index` / `mem-exp-001`），带 `{enabled:true,url}` 调 `answerAsync`：断言 `kind: "kb"`、`sourceLevel: "kb"`、`source: "fd-memory"`、`speech` 含「知库」+条目名+命中页面、`kbRef` 深等、`kbHits[0].rank=1`；fixture 恰收到 1 次 `tools/call memory_query {q, limit:3}`；同进程问「有宣传片吗」仍走本地 `promo-video`（`sourceLevel: "local-corpus"`）且不再查知库；知库答上的问题不写 `followups.jsonl`；真起 `brain.mjs`（预置匹配 TTS 缓存、`KNOWLEDGE_ENABLED=1` + `KNOWLEDGE_MCP_URL=fixture`）弹幕触发后 `state.json` `kind=kb`、`speaking=false`、`a` 等于门面同句、`sourceLevel=kb`、`source=fd-memory`、`kbRef` 一致、`kbFallback=null`，brain 日志 `src=kb`。
   - A2：知库端口关着 → `answerAsync` 返回 `kind: followup`、`sourceLevel: "local-corpus"`、无 `source/kbRef`、`kbFallback` 非 disabled/nohits、`speech` 含「没有核实过的答案」「知库这会儿没连上」「本地语料兜底」「不算知库答案」且不含「刚从知库里查到/出处是知库」、临时 `followups.jsonl` 1 行；知库可达但 `results: []` → `kbFallback: "no_hits"`、话术「知库里这条没查到…」；未开启知库 → `kbFallback: "disabled"`、话术不提知库、不访问端点；真起 `brain.mjs`（`KNOWLEDGE_ENABLED=1` + 不可达 URL）弹幕触发后 `state.json` `kind=followup`、`speaking=false`、`a` 同门面回退句、`sourceLevel=local-corpus`、`source=null`、`kbRef=null`、`kbFallback` 为失败原因、brain 日志 `src=local-corpus`，`followups.jsonl` 1 行且 text 为该问题。

## 验收

- `node --test live-stage/test/real-kb.test.mjs` 2/2 绿（约 4.1s）；整套 `node --test live-stage/test/` 32/32 绿（约 14s）。
