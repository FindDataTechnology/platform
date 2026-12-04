# Proposal

## Why

团队 serving 的配额**只扣输出估算字符，输入 token 完全不计**：`estimateTokens` 明确注释「mid-stream guard only」，却被当作账本口径；dispatch 返回的 provider usage 未用于记账。5 万 token 的提示 + 100 字回复只记约 25 token，`tokensPerDay` 可被放大数百倍使用；CJK 按 4 字符 1 token 严重低估。

事实链（`paas/server/team-serving.js`，以 gitee/main 为准）：

- `:68-71`：`estimateTokens(text) = ceil(len/4)`，注释限「中途护栏」。
- `:220-230`：流式仅对 `deltaText` 扣费。
- `:274-284`、`:304-314`：非流式仅对回复 `text` 扣费。
- 请求/上下文的 prompt 从未进入 charge；provider 的 usage 未使用。
- 测试只断言输出增量。

**失败场景**：调用方发送 50k token 上下文、模型回 100 字。账本只记约 25 token；一天内可发起远超 `tokensPerDay` 的真实消耗。CJK 长文更甚。

## What Changes

- **用真实 usage。** dispatch/provider 返回 usage 时，配额记账 SHALL 使用其 input/output（含缓存）token；MUST NOT 只按输出字符估算。
- **输入计入。** 无 provider usage 时，估算 SHALL 至少把输入（prompt/上下文）与输出一起计入，并对 CJK 采用按字符/字节的合理估算；MUST NOT 只算输出。
- **口径说明。** `estimateTokens` 若仍作为护栏，SHALL 与账本口径分离并在注释/字段中说明。
- **补负例自证（旧实现必红）：**
  1. 50k 输入 + 100 字输出 ⇒ 记账约 50k+；旧实现 ~25 ⇒ 红。
  2. CJK 长文 ⇒ 不被 4:1 低估。
  3. 有 provider usage ⇒ 精确记账（正例）。
  4. 配额超限在真实用量下正确拒绝（正例）。
- **不改**：日界；配额上限；上游协议。

非目标：不引入 tokenizer 依赖（可用 provider usage/保守估算）；不改前端；不回溯历史。

## Capabilities

### Modified Capabilities

无 spec 行为变更（`skip_specs: true`）：`team-serving-quota` 已要求「配额按真实用量」；本 change 修记账输入。

## Impact

- `server/team-serving.js`：usage 来源与估算。
- 测试：输入/CJK 负例；旧实现先红。
- 发版：paas 发布通道。
- 不在本 change 内：日界、上限、前端。

## 证据

- `git show gitee/main:server/team-serving.js | sed -n '64,74p;218,232p;272,286p;302,316p'`
