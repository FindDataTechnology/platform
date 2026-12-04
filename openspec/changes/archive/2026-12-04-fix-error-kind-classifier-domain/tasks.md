# Tasks

## 1. 收紧/补齐判据

- [x] 1.1 `server/fleet-events.js` 的 `business_refused`：`/refused|.../` 改为带词边界的 `\brefused\b`（中文分支保留），使 `ECONNREFUSED` 不再命中。验证：`refused by policy` → business_refused；`connect ECONNREFUSED 127.0.0.1:32080` → 非 business_refused。
- [x] 1.2 `model_upstream`：加入 `ECONNREFUSED`/`ECONNRESET`、HTTP 4xx 配额/订阅文案（`积分余额不足`、`SUBSCRIPTION_NOT_FOUND`、`insufficient balance`、`\b4\d{2}\b` 配 `quota|余额|balance|subscription`）。验证：上三条真机文本分别判 `model_upstream`（或 `quota`）。
- [x] 1.3 若新增 `quota` 类：在 `cron-runner` 的降级/熔断与 `fleet-ops-manager` 的 model 权限门里把 `quota` 等同 `model_upstream` 处理，避免分类改了但门没认。验证：`quota` 触发换模型/熔断。

## 2. 负例与回归

- [x] 2.1 负例：`refused by policy`、工具权限拒绝仍分别判 `business_refused` / `tool_permission`，不被上游规则吞掉。验证：断言四类文本的分类。
- [x] 2.2 用真机近 2 天语料（ECONNREFUSED / 积分余额不足 / SUBSCRIPTION_NOT_FOUND）跑分类，`business_refused` 从 93 → 0，`model_upstream`（或 quota）吸收这批；附计数证据。
