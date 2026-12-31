# live-stage-real-kb Specification

## Purpose

直播里观众问到固定语料覆盖不到的边角问题，大脑能补查真永忆/知库并带着出处说出来；知库不可用时照实说按本地语料兜底，不假装查到了。

## ADDED Requirements

### Requirement: 固定语料未命中才补查知库，命中带出处

`server/intro.mjs` 的 `answerAsync(text, user, scene, opts)` MUST 先查固定语料，命中即返回 `sourceLevel: "local-corpus"` 且 MUST NOT 调用知库；
固定语料未命中且显式开启（`opts.enabled` 或 `KNOWLEDGE_ENABLED=1`）时 MUST 经 `ability/intro-corpus/knowledge.mjs` 的 `queryKnowledge`
向 `KNOWLEDGE_MCP_URL`（默认 `http://127.0.0.1:7391/mcp/fd-memory`）POST JSON-RPC `tools/call memory_query {q, limit:3}`。
知库有命中时 MUST 返回 `kind: "kb"`、`source: "fd-memory"`、`sourceLevel: "kb"`、`kbRef: {title, page, entry}`、`kbHits[]`，
且 `speech` MUST 说出「知库」、命中的条目名与命中页面/条目；该次应答 MUST NOT 登记待补。

#### Scenario: A1 固定语料外的问题由知库答上

- **WHEN** 问题不在现行 live.v1 语料内，且 fixture 知库端点返回一条 `经验包 experience-bundle/1` / `zhiku/experience/index` / `mem-exp-001`
- **THEN** `answerAsync` 返回 `kind: "kb"`，`speech` 含「知库」+条目名+命中页面，`kbRef` 三项齐全，fixture 恰收到 1 次 `memory_query`；
  固定语料问题仍走本地且不查知库；真 brain 子进程丢入该弹幕后 `state.json` 的 `a` 即该句且 `sourceLevel=kb`、`source=fd-memory`

### Requirement: 知库不可达/无命中/未开启 → 如实回退本地口径并标注来源等级

知库不可达、无命中或未开启时，`answerAsync` MUST 走本地兜底（登记待补，返回 `kind: "followup"`、`sourceLevel: "local-corpus"`），
MUST 在 `kbFallback` 记录原因；非 `disabled` 时 MUST 在 `speech` 追加如实说明（不可达：知库这会儿没连上…按本地语料兜底，不算知库答案；
无命中：知库里这条没查到…按本地语料兜底，不算知库答案），MUST NOT 出现「刚从知库里查到 / 出处是知库」等知库命中措辞。
`server/brain.mjs` MUST 把 `sourceLevel / source / kbRef / kbFallback` 写进 `state.json`，让字幕面能看到来源等级。

#### Scenario: A2 知库不可达 / 无命中 / 未开启

- **WHEN** 知库端口关着，或端点返回空 `results`，或未开启知库，或 brain 收到弹幕时 `KNOWLEDGE_MCP_URL` 不可达
- **THEN** 返回 `kind: "followup"`、`sourceLevel: "local-corpus"`、无 `source/kbRef`、`kbFallback` 为对应原因；话术含本地兜底说明且不含知库命中措辞；
  brain 的 `state.json` 同步反映来源等级与原因，待补记录恰好登记 1 条
