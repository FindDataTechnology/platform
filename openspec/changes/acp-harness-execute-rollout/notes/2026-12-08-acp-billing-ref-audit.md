# ACP 条目 billing_key_ref 只读审计（2026-12-08）

## 0. 范围与口径

- 触发背景：standing `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` 现已 403 `INSUFFICIENT_BALANCE`（见 `2026-12-08-qwen-canary-blocked.md` §3）。无 `billing_key_ref` 的 ACP 条目会回退 standing 凭据，一跑就 403，属于「能选但跑不通」的哑弹风险。
- 凭据合并顺序（`agent-runner/harness/registry.js:143`）：`childEnv = {...spawnSpec.env, ...acpEnv, ...(spawnSpec.acpCredentialEnv ?? {})}`。条目带 `billing_key_ref` 时，`agent-runner/manager.js:2222-2232` 按 ref 取 pack 自带 billing key 注入 `acpCredentialEnv`，覆盖 standing；无 ref 则只用 standing `acpEnv`。
- 数据源：registry `GET {AGENT_SERVING_REGISTRY_URL}/api/agents?limit=500`；meter 行取自两 runner `/data/meter.jsonl`（serving 31909 行、c 9521 行，截至 2026-12-08 07:48Z）。agent key 派生：`/packs/<packId>/<agentId>` → `packs-<packId>-<agentId>`。
- 只读审计：未改 registry、未改 secret、未改 allowlist、未 bump 部署仓。

## 1. 全量 ACP 条目（harness = `acp-claude-code` 及 `acp-` 前缀变体，共 10 条）

| 条目 path | runner | enabled / visibility | billing ref | 最近一次 turn | 最近成败 | ok / fail 计数 | 备注 |
|---|---|---|---|---|---|---|---|
| `/packs/acp-perm-pub-202612061257/acp` | runner-serving | disabled / private | **无** | 无 meter 记录 | — | — | security-pending；从未在本 runner 留下 turn 行 |
| `/packs/akzfUIr5_nGl70K31jiGSA/acp-guest` | runner-serving | disabled / private | 有 `pk_473…` | 2026-12-07 20:33Z | ok | 2 / 0 | 访客岗，已禁用 |
| `/packs/dqfjUfd6nHGWisghJlJojw/acp-guest2` | runner-serving | disabled / private | 有 `pk_6db…` | 2026-12-07 21:40Z | ok | 6 / 0 | 访客执行岗，已禁用 |
| `/packs/eMdGueipICw-rZhkuilSLg/acp-lead` | runner-serving | disabled / private | 有 `pk_93d…` | 2026-12-07 20:11Z | ok | 3 / 0 | 值班长，已禁用 |
| `/packs/eMdGueipICw-rZhkuilSLg/acp-report` | runner-serving | **enabled / public** | 有 `pk_b06…` | 2026-12-07 21:50Z | ok | 13 / 0 | 在服公开条目，自带 ref，最近 turn 成功 |
| `/packs/g_zslHvsh-9LgomV6rP6PQ/acp-alpha` | runner-serving | enabled / private | 有 `pk_7b7…` | 2026-12-08 07:40Z | ok | 50 / 1 | 唯一 fail 为 `SIGTERM`（进程退出/预算），非余额 403 |
| `/packs/g_zslHvsh-9LgomV6rP6PQ/acp-beta` | runner-serving | enabled / private | 有 `pk_8a0…` | 2026-12-08 07:40Z | ok | 39 / 0 | 在服私有条目 |
| `/packs/harness-adapter-probe-20261014/acp-side` | runner-serving | disabled / private | **无** | 2026-11-12 05:36Z | ok | 11 / 7 | 旧探针，记录均在 standing 余额耗尽之前 |
| `/packs/harness-adapter-probe-20261206/acp-side` | runner-serving | **enabled** / private | **无** | 2026-12-07 20:03Z | **fail** | 1 / 2 | **见 §2 决策项** |
| `/packs/yR3UXQQFwUFqFyB9OS8sdw/acp-member` | runner-serving | disabled / private | 有 `pk_d34…` | 2026-10-14 22:40Z | ok | 2 / 0 | 物化验证条目，已禁用、health unhealthy |

> ref 前缀仅取前 6 位脱敏；ref 存在不等于对应 key 仍有余额，有效性以最近 meter `ok` 为准。本审计未向计费侧查询各 ref key 的实际余额。

## 2. 缺 billing ref 的条目（单独列出，待 MainAgent 决策：补 ref 或下架）

### 2.1 【已处置 · 原在服 enabled，现已禁用】

- `/packs/harness-adapter-probe-20261206/acp-side`（验证 ACP 侧）
  - 处置前：`is_enabled=true`，private，runner-serving，backend `http://100.64.0.9:8792`；**无 `billing_key_ref`**；`registered_by=wanxing-agent-runner`。
  - meter 实况：2026-12-06 12:56Z 一行 ok（tokens 6640，余额耗尽前）；2026-12-07 19:58Z、20:03Z 两行 fail，错误均为 `ACP Internal error: Failed to authenticate. API Error: 403 Insufficient account balance`。
  - **处置（MainAgent 批准禁用，2026-12-08）**：该条目是探针产物不是产品供给，留在 enabled 只会给能选中它的人一个必 403 的档位，故禁用。
    - 调用方式：`POST https://mcp.finddatatech.cloud/api/agents/packs/harness-adapter-probe-20261206/acp-side/toggle?enabled=false`，`Authorization: Bearer <registry token>`；鉴权身份经 `GET /api/auth/me` 核实为 `platformtest`，`is_admin=true`，`ui_permissions.toggle_agent=[all]`。
    - 返回：HTTP 200，body `{"message":"Agent disabled successfully","path":"/packs/harness-adapter-probe-20261206/acp-side","is_enabled":false}`。
    - 改后自证：重新 `GET /api/agents/packs/harness-adapter-probe-20261206/acp-side` → HTTP 200，`is_enabled=false`（原件 `evidence/probe-20261206-after-disable-2026-12-08.json`）。
  - 若将来要重新启用，必须先补有效 `billing_key_ref`，否则复现 standing 403。

### 2.2 【已禁用 · 低风险，保持不动】

- `/packs/acp-perm-pub-202612061257/acp`（ACP）：`is_enabled=false`，无任何 turn 记录；重新启用前必须补 billing ref（看护项 F5）。
- `/packs/harness-adapter-probe-20261014/acp-side`（验证 ACP 侧）：`is_enabled=false`；旧 11 ok / 7 fail 均为 2026-11-12 及以前（standing 余额耗尽前）。重新启用前必须补 billing ref（看护项 F5）。
- 处置后复核：两条仍为 `is_enabled=false`，未改动其 harness/runner/metadata。

## 3. 结论与局限

- 10 条 ACP 条目中 7 条带 billing ref，3 条无 ref；原唯一在服无 ref 哑弹 `harness-adapter-probe-20261206/acp-side` 已于 2026-12-08 禁用；另两条无 ref 保持 disabled。
- 带 ref 的在服条目（acp-report / acp-alpha / acp-beta）最近 turn 均 ok，未见 standing 余额 403；alpha 的唯一 fail 是 SIGTERM 退出，不计入计费/凭据失败。
- **系统级单点（进 BLOCKERS 清单）**：standing `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` 余额不足是当前 ACP 面的系统级单点——所有无 `billing_key_ref` 的 ACP 条目都回退依赖它，一旦被选中即 403；带 ref 条目靠 pack 自带 billing key 隔离。解除路径：给 standing 账号充值，或为每个无 ref 条目补有效 billing ref。
- 局限：未校验各 ref key 实际余额；meter 只覆盖两 runner 本地落盘行，早于最近一次重启的历史 turn 可能缺失；条目「公开/私有」以 registry `visibility` 为准。本审计与禁用操作未改 allowlist、未改 secret、未 bump 部署仓。
- 原始数据（本地未入库）：`evidence/registry-agents-2026-12-08.json`、`evidence/meter-serving-2026-12-08.jsonl`、`evidence/meter-c-2026-12-08.jsonl`、`evidence/acp-billing-ref-audit-2026-12-08.json`、`evidence/probe-20261206-after-disable-2026-12-08.json`；审计脚本 `evidence/audit-acp-billing-ref.py`。
