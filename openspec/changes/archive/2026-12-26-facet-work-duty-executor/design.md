# Design: facet-work-duty-executor

## 边界

- 内核 `packages/facet-kernel/src/work.js` 保持 host-agnostic：不改内核契约，复用现成的 `createSessionHarnessExecutor` 风格（`kind:"harness"`、`capabilities`、`execute(task)` 返回 `{success,output,facts,evidence,error}`）。
- 值守语义（采集项、duty prompt、JSON 契约、报告 schema）只保留一份，落在 `lib/steward-duty-workflow.js` 的 `runStewardDutyRound`；`scripts/steward-duty-run.mjs` 与 `facet/cli/work-duty-executor.mjs` 都是薄调用方。
- pack 会话上下文复用 `facet chat` 的 pack 解析与 `acpPackMcpServers`/平台义务 MCP 路径，不新造 system prompt 拼接器。

## 卡契约

```json
{
  "title": "tide-watch 值守",
  "input": {
    "duty": "tide-watch",
    "pack": "packs/facet-steward-team/manifest.json",
    "harness": "doubao",
    "cwd": "/abs/path/to/paas-tide-pump-wt"
  },
  "requires": { "kinds": ["harness"], "capabilities": ["steward-duty"] },
  "cadence": { "every": "30m" }
}
```

`input.duty` 可以是字符串 `tide-watch|tide-diagnose` 或对象 `{duty, pack?, harness?, fixture?, timeoutMs?}`。对象形态允许测试注入 `fixture`；无 fixture 时走真实采集。`pack` 默认 `packs/facet-steward-team/manifest.json`（相对 cwd 或绝对路径）。

## 执行流

1. 校验 duty：缺失/未知 → 直接 `{success:false,error}`（不开会话）。
2. 采集（真实或 fixture）+ `planDutyRun` 选岗；`NO_ELIGIBLE_ROLE` 直接失败。
3. 构造 duty prompt（现有 prompt 文案原样搬入共享实现，含只读边界与 JSON 输出契约）。
4. `openSession(task, { pack, agent })`：解析 pack、取 `agent` 的 persona 与 `mcpServers`，与 `facet chat --pack --agent` 同源；返回真实 ACP 会话句柄。
5. `session.turn(prompt, {taskId})`：正常结束（`stopReason=end_turn` 或 legacy `null`）且无 error 才继续。
6. `parseDutyJsonFromText` + `validateDutyOutput`：失败 → 任务失败，`evidence.validated=false`。
7. 写报告 `~/.facet/data/steward-duty/reports/<stamp>-<duty>-<status>.json`（`reportDir` 可由 `STEWARD_DUTY_REPORT_DIR` 覆盖）。
8. 回执：`healthy`/`issue` → `{success:true, output:<summary>, facts:{duty,status,assignee,reportPath,validated:true}, evidence:{verdict,reportPath,assignee,validated:true}}`；`unknown` → `success:false`，同样带 `validated:true` 与 `reportPath` 便于审计。

## 失败语义

- 任何“读不到/跑不起/答非契约”都不当成功：`success:false` + 明确 error。
- `issue` 不是执行失败：任务执行成立，但 verdict 与 escalate 原样记入 facts/evidence，后续处置由 watch.act 策略层决定。
- 报告落盘失败（磁盘满/权限）→ 任务失败（没有可审计产物的执行不算完成）。

## 兼容

- 不带 `steward-duty` 能力要求的普通 harness 卡仍由原 `createSessionHarnessExecutor`（`capabilities: []`）处理，路径不变。
- `openWorkHarnessSession` 新增 pack 参数为可选；未传时 `session/new` 参数与现有测试快照字节一致。