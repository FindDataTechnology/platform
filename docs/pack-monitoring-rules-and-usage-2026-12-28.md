# Pack 监控结构化规则 + Pack/Agent Token/成本/子 Agent 事实源（2026-12-28）

本轮补齐统一观测（bench_obs）中 Pack/Agent 域的「可执行告警规则」与「成本/Token/子 Agent」事实写入/读取；不新建第二套指标层，全部复用 FACET 现有 `facet/agent-monitoring.js`、`facet/pack-monitoring.js`、`lib/monitoring-spec.js` 与主 PG 表。

## 1. Pack 监控规则 DSL（`monitoring.anomaly_criteria` / `monitoring.rules`）

Packs 的 manifest 里 `monitoring` 段现在支持**结构化规则对象**，与原有自由文本判据可混排：

```json
{
  "monitoring": {
    "anomaly_criteria": [
      "人工备注：分录缺单据引用时人工复核",
      { "metric": "usage_error_rate", "op": ">=", "threshold": 0.05, "severity": "high", "description": "回合失败率达到 5%" }
    ],
    "rules": [
      { "id": "tokens-high", "metric": "pack.agent_tokens_per_turn_avg", "op": "gt", "threshold": 200000, "severity": "normal" }
    ],
    "escalate": { "threshold": "high 级交 owner", "severity_default": "normal" },
    "notify": "proposal-channel"
  }
}
```

- **字段**：`metric`（报告 metric id，可带 `pack.` 前缀，会自动归一化）、`op`（`gt|gte|lt|lte|eq|neq`，也接受 `> >= < <= == !=`）、`threshold`（有限数字，必须可执行，不接受文本阈值）、`severity?`（`low|normal|high`，缺省用 `escalate.severity_default`，再缺省 `normal`）、`description?`、`id?`（缺省 `packId:criterion-N` / `packId:rule-N`）。
- **校验**：`lib/monitoring-spec.js` 保持闭集校验；非法项产出具名错误码（`monitoring_rule_metric_missing/invalid`、`monitoring_rule_op_invalid`、`monitoring_rule_threshold_invalid`、`monitoring_rule_severity_unsupported` 等）。
- **编译**：`facet/pack-monitoring.js` 的 `compileMonitoringDeclaration(s)` 把自由文本编译为 `executable:false / requires_operator_review:true`，结构化条目编译为 `executable:true / requires_operator_review:false`；`counts` 新增 `executable_rules_total`、`prose_only_packs`。
- **执行**：`evaluatePackMonitoringRules({ declarations, metrics })` 对报告自身 metric 列表求值：
  - 命中 `severity=high` → 报告 `evaluation` 的 `anomaly_rules` check 为 `fail`（整体 `evaluation.status=fail`）；
  - 命中非 high 或规则不可用 → `warn`；
  - 全部命中规则求值通过 → `pass`；
  - `executable=0`（仅自由文本）→ check 为 `blocked` + `no_executable_rules`（不把「没规则」伪装成绿色），但不会单独把 `evaluation.status` 打成 `warn`。
  - 规则引用的 metric 缺失或值为 null/quality 不可用 → `status=unavailable` + `rule_metric_missing` / `no_usage_token_samples` 等具名 gap，绝不当作 `ok` 或触发。
- **告警接入**：`buildPackMonitoringReport` 输出 `anomaly_rules`（`executable/evaluated/triggered/unavailable/by_severity/results/alerts`）；`facet/agent-monitoring.js` 的 `readyReport()` 把触发的规则幂等写入 `facet_monitoring.agent_alerts`（id=`pack-rule:<pack_id>:<rule_id>:<UTC日>`，`ON CONFLICT DO NOTHING`），并通过 `/api/agent/monitoring/usage` 暴露 `anomaly_rules`。
- **存量 60 条自由文本**：12 个 pack 的 60 条现有判据是中文自由文本，**不自动转阈值**（无法安全推断指标/算子/阈值），继续保留为非执行声明；`prose_only_packs` / `monitoring_executable_rules_total=0` / check `blocked` 会显式暴露，owner 按上面 DSL 迁移后即自动执行。

## 2. Pack 回合 Token / 成本事实（`main.pack_usage_events`）

`facet/agent-monitoring.js` 启动时对 `main.pack_usage_events` 做幂等加列（不动旧列）：

```
prompt_tokens BIGINT, completion_tokens BIGINT, total_tokens BIGINT,
cache_read_tokens BIGINT, cache_write_tokens BIGINT,
model TEXT, cost_usd DOUBLE PRECISION, cost_basis TEXT
```

- **写入**：`facet/acp-chat.js` 的 `recordTurnMonitoring` 从 ACP turn 的 `usage` 读取 token（复用 `server/model-price-table.js` 的 `normalizeTokenUsage`），用 `server/turn-pricing.js` 的 `estimateTurnCost` + `ratesFor(model)` 估算成本，然后调用 `agentMonitoring.recordPackUsage({...})`；`cost_basis` 标记 `price_table|partial|free`，模型无价/无 usage 时为 `null`，不写假 0。`task.execution` 事件 payload 同步带 `tokensUsed`/`model`。
- **读取**：24h 聚合新增 `tokens_total/token_samples/cost_usd_total/cost_samples`；报告新增指标：
  - `usage_tokens_total`：无带 token 样本时 `value=null, status=unavailable, gap_code=no_usage_token_samples`；
  - `usage_cost_usd_total`：无带成本样本时 `value=null, status=unavailable, gap_code=no_usage_cost_samples`。
- **本地现实**：当前 doubao ACP 本地 turn 的 `usage` 为 `null`，因此本机真实回合仍会如实显示 `unavailable`（不补假数）；一旦 harness 返回 usage（如测试里的 fake ACP 3+4 tokens），列与报告即时产出真实值。

## 3. 子 Agent 使用事实（`main.subagent_usage_events`）

- **PG runtime 写入**：`createAgentMonitoringRuntime()` 新增 `recordSubagentUsage(row)`，写 `main.subagent_usage_events`（`prompt_tokens/completion_tokens/total_tokens/attribution_source/model/...`）。
- **HTTP 摄入口**：`POST /api/agent/monitoring/subagent-usage`（与 `/api/agent/monitoring/events` 同样的 loopback 或 `FACET_AGENT_EVENT_TOKEN` 鉴权），支持单条或 `{ "events": [...] }`（1–100 条）：

```json
{
  "parent_session_id": "s-1", "parent_turn_id": "t-1",
  "child_session_id": "child-1", "agent_id": "agent-child", "pack_id": "pack-a",
  "outcome": "ok", "model": "doubao-seed", "attribution_source": "upstream",
  "prompt_tokens": 20, "completion_tokens": 30
}
```

- **读取**：报告 `subagent.turns_total`、`subagent_tokens_total` 口径不变；无事件时保持 `no_denominator`。

## 4. 验收记录（本机）

- 单测：`node --test lib/monitoring-spec.test.js facet/pack-monitoring.test.mjs facet/agent-monitoring.test.mjs facet/acp-chat.test.mjs`（22 + 13 通过）。
- 真 PG 集成探针（临时库 `facet_obs_p3_probe`，已 drop）：写入 2 条 pack usage（1 条带 165 tokens / $0.12 / price_table，1 条 error 无 usage）、1 条 subagent（50 tokens）；`readyReport()` 得 `usage_tokens_total=165`、`usage_cost_usd_total=0.12`、`subagent_tokens_total=50`、规则 `err-high` 触发并写入 `facet_monitoring.agent_alerts` 1 条（重复调用 `alerts_recorded=0` 幂等）；`pack_usage_events` 8 个新列全部存在。
- bench_obs 侧 `pack-observation-v1.yaml` 从 31 增至 35 个定义（新增 `pack.usage_cost_usd_total`、`pack.monitoring_executable_rules_total`、`pack.monitoring_rules_triggered`、`pack.monitoring_rules_unavailable`），待发布采集后生效。