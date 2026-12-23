# Design: steward-duty-workflow

## 形

`scripts/steward-duty-run.mjs`（CLI）+ `lib/steward-duty-workflow.js`（纯函数/可注入辅助）+ `test/steward-duty-workflow.test.mjs`（离线段）。

## 取舍

- **复用 `facet chat --pack --agent` 而不是重造 session**：pack persona 与 `steward-duty` 技能物化、ACP 适配、凭证链都已由 `facet chat` 承担（`scripts/validate-steward-team-duty-acp.mjs` 已验证同一路径）。本轮直接复用它作为「pack+role 会话执行器」；`facet work` 内建 pack+role 执行器留作后续 change（需要内核 harness executor 扩展）。
- **采集可注入**：`collectTideWatchInput` 接受 `exec/readFileSync/loadavg/hostname/now`，单测离线可判红；失败探针落 `ok:false`，不吞错、不造读数。
- **判词契约优先于语气**：模型输出一律走 `parseDutyJsonFromText` + `validateDutyOutput`；不合契约就不算判词（exit 1）。

## benchmark 对照

- frontier：定时值守技能（如 SRE runbook 自动化 / agentic on-call）普遍把「只读观察」与「写操作/升级」严格分离，并用结构化输出做机器可判。本工作流沿用同一边界：只读采集 + 能力选岗 + 结构化 verdict + escalate 带 2–6 选项。
- 更简单方案的不足：直接让 LLM 自由回答文本无法机器判 healthy/issue/unknown，也无法审计；只用固定岗位则违背「值守是能力不是岗位」的约束。

## anti_goals

- 不把解析失败/契约破坏/unknown 当 pass。
- 不在采集或运行器中执行任何写操作或改台账/改队列。
- 不新增岗位、不改 manifest 的能力矩阵。
