---
lane: fix
stories:
  - us-wxr-tenant-policy-ops
---

# Change: tenant-policy-ops

## Why

v7 pkt-004（`tenant-policy-conflict`）只在调度器进程内的回调触发冲突，`force` 覆盖也没有管理入口：跨副本时运维只能查 conflicts 表或快照，改策略要么翻代码要么直接改表。本 change 补 `facet fleet tenant-quota` 运维入口（复用 runner 自己的账本模块，不复制规则），并绑到故事 `us-wxr-tenant-policy-ops`。

## What Changes

- `facet/cli/fleet-commands.mjs`：新增 `cmdTenantQuota` 与 `tenant-quota` 分发、`FLEET_USAGE` 用法段；`--url` 缺省取 `AGENT_RUNNER_TENANT_QUOTA_PG_URL`、`--schema` 缺省取 `AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA`/`public`；无 `--max-concurrent` 打印快照（ledger 元信息 + `snapshot.tenants` + `policyConflicts` + `stats`，`--json` 结构化）；`--tenant`+`--max-concurrent`（+`--weight`/`--force`/`--runner-id`）声明策略；`POLICY_CONFLICT` 时 stderr 输出结构化 `{ok:false,error:{code:"POLICY_CONFLICT",message,details:{tenant,existing,requested,conflict}}}` 并以 **退出码 3** 结束；`--tenant` 无 `--max-concurrent` 或缺 URL → 退出码 2；`ownsPool` 时 `finally` 关池。
- `facet/cli/facet.js`：`fleet` 用法与 summary 增加 `tenant-quota`。
- `docs/facet-fleet-cli.md`：新增「共享租户配额账本的运维入口（`fleet tenant-quota`）」小节（连接串/schema 必须与 runner 一致、幂等/冲突/force 语义、退出码、四个 env 名）。
- `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs`：A3（进程内 CLI 契约）、A4（`facet/cli/facet.js` 真实进程退出码 0/3/2/0）。

## 判据口径（2026-12-31 实测）

- `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass
- `node facet/cli/facet.js fleet tenant-quota --help` → usage 列出 `init|doctor|status|up|node|tenant-quota`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-ops --scenario A1` → `pass`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-ops --scenario A2` → `pass`
- `node --test facet/cli/fleet-commands.test.mjs` → 10/10 pass
