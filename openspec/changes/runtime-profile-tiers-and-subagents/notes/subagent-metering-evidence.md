# 子会话计量双读数验收（5.3）

状态：**BLOCKED_ENV**（本机无可用 LLM 凭据、8GB RAM，无法起一次真 fan-out 回合；单元测试侧的落表/归因/隔离合同已绿，见下）。

## 已在本机验证（合成事件序列，非真机）

复跑：`node --test scripts/test-subagent-metering.mjs` → tests 8 / pass 8 / fail 0。

- 表结构：迁移 v154 建 `subagent_usage_events`（父会话/父回合/子会话、归因来源、prompt/completion/total tokens、model、outcome）。
- 子行独立落账：一个子会话回合一条子行，`total_tokens = prompt + completion`；父行留在 `pack_usage_events`，不携带、不合并子会话 token（无双算、无并表）。
- 归因三路径（`lib/subagent-metering.js` `resolveParentIdentity`）：
  1. `upstream`：子会话自带的 descriptor 父身份优先（模型/子会话不可伪造）；
  2. `dispatch`：上游无身份时取平台派发时登记的链接（`ctx.linkSubagentChild`）；
  3. `none`：两路都取不到仍落行，键为空、`attribution_source=none`，关闭时 `console.warn` 点名，不丢行。
- 多步用量累加：同一子会话多个 `assistant/message` 步骤的 input/output 累加；`turn/end` reason `error` → outcome `error`。
- 失败隔离：recorder 内部 try/catch，写入失败不抛进父回合或子代理执行。

## 待真机补的双读数（5.3 判据）

在带有效 LLM 凭据的 runner 上，跑一个父回合派发 3 个子代理、各自完成，然后：

1. 台账里应存在 3 条子行 + 1 条父行，3 条子行均反链该父回合（`parent_session_id` / `parent_turn_id`）；
2. 核对：`Σ(子行 total_tokens) + 父行 total_tokens` 与按模型 provider 真数（usage 回调 / 账单）一致；
3. 把三行子行 + 一行父行的实际数值（模型、prompt/completion、来源）与核对过程回填本文件。

读面对账 SQL（表名以 v154 为准）：

```sql
SELECT parent_session_id, parent_turn_id, child_session_id, model,
       prompt_tokens, completion_tokens, total_tokens, attribution_source
  FROM subagent_usage_events
 WHERE parent_session_id = ? AND parent_turn_id = ?
 ORDER BY ts ASC;
```

## 阻塞条件与解除

- 阻塞：本机未配置可用的 LLM provider 凭据（`.env` 无有效 key / sub2api mint 通道在测试环境不可用），且内存水位不足以常驻父 + 3 子进程；无法产生真 turn 事件流。
- 解除：在有凭据的部署环境跑完上面的 fan-out 对账，回填真实数值；若发现子行/父行 token 双算或漏算，先修 `server/dsh-events.js` 的拦截分支与 `server/usage-telemetry.js` 的落账口径，再回到本条补证据。
