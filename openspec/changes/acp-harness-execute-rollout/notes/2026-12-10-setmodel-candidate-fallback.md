# 2026-12-10 setModel 形态回退落地（F3 独立适配项）

口径：本轮只做本仓代码 + 单测；未改 allowlist、未改 secret、未动部署仓、未在 registry 写任何条目。真机接受形态仍待 A2A 真 turn 证实。

## 1. 问题

旧 `setModel`（`agent-runner/harness/acp.js`）把 `[provider, model]` JSON 作为 `session/set_config_option` 的 model 值单发：

```js
value: JSON.stringify([provider, model])
```

qwen 0.28.7 对该 tuple 回 `-32602 Invalid params: Model '["finddata","deepseek-v4.1-flash"]' not found for authType 'anthropic'`（2026-12-08 真机）；适配器抛错后由 `turn()` 回退代理默认模型完成回合 —— 能跑，但声明的模型从未生效，也没有尝试 qwen 可能接受的裸模型 id 形态。

## 2. 修复

`agent-runner/harness/acp.js:758-780`：

- 候选形态按序尝试（`#MODEL_VALUE_CANDIDATES`）：
  1. `tuple`：`JSON.stringify([provider, model])`（dsh / claude-code-acp 既有契约，先试以保持零漂移）；
  2. `model`：`JSON.stringify(model)`（裸模型 id，qwen 形态候选）。
- 仅当错误码为 `-32602`（invalid params，即「该形态被拒绝」）才落下一候选；传输层 / 方法不存在类错误直接上抛，不掩盖。
- 首个被接受的候选写入会话记录：`rec.model = { provider, model, shape, value }`；`turn()` 的 `modelFromDeclaration` 增加 `shape`（`acp.js:803`），记录实际生效形态。
- 全部候选被拒时沿用既有回退：`fromDeclaration=false`、`model=null`、`reason` 保留原始拒绝信息（不虚报模型已生效）。

## 3. 单测

`test/acp-usage-model.test.mjs` 新增两条：

- `:163` `ACP setModel falls back to bare model id when the tuple shape is rejected (-32602)`：fake 对 tuple 回 `-32602`、对裸模型 id 成功；断言候选顺序（先 tuple 被拒、后 model 接受）、`shape="model"`、裸 id 透传。
- `:227` `ACP setModel: every shape rejected → turn records fallback default, reason preserved`：两候选均 `-32602`；断言 `fromDeclaration=false`、`model=null`、reason 含拒绝原文。

复跑命令与真实输出（2026-12-10，本机 node v26.13.0）：

```
$ node --test test/acp-usage-model.test.mjs
✔ ACP turn returns res.usage as billing usage, not context window
✔ ACP turn without res.usage: usage is null, contextWindow still collected
✔ ACP turn harvests chunk _meta.usage when prompt response omits usage (qwen bridge shape)
✔ ACP setModel falls back to bare model id when the tuple shape is rejected (-32602)
✔ ACP setModel: every shape rejected → turn records fallback default, reason preserved
✔ ACP turn returns model info from setModel success
ℹ tests 6  ℹ pass 6  ℹ fail 0
```

相邻回归：`node scripts/test-agent-runner.mjs` 76/76；`node --test test/manager-model-fallback.test.mjs` 6/6；`node --test agent-runner/test/` 153 pass / 0 fail / 2 skipped。

## 4. 未证实项（不勾）

- 裸模型 id 候选在 qwen 0.28.7 真机上是否被接受**尚未证明**：依赖 allowlist + runner-c qwen pack 条目上线后的 A2A 真 turn（F3 剩余项）。
- 真机证据落地前，catalog qwen `capabilities.liveModelSwitch` 不改判；若裸 id 同样被拒，行为是回退默认模型 + reason 留痕。

## 5. 与既有分支的关系

同一修复曾落在 `integrate/acp-rollout` 042fff1fa；本树（`tide/consume8`，基线 `67c5e380d`）未含该 hunk（HEAD 的 `setModel` 仍是 tuple 单发），本轮按当前行文手工重落，未整支 cherry-pick。
