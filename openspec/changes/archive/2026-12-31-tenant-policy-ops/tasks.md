# Tasks: tenant-policy-ops

## 1. 实现（us-wxr-tenant-policy-ops）

- [x] 1.1 `facet/cli/fleet-commands.mjs`：`cmdTenantQuota` + 分发 + usage
- [x] 1.2 `facet/cli/facet.js`：`fleet` 用法补 `tenant-quota`
- [x] 1.3 `docs/facet-fleet-cli.md`：运维入口小节（语义/退出码/env）
- [x] 1.4 `agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` A3/A4 + stories 探针 A1/A2

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test agent-runner/test/tenant-slot-sweep-and-scope.test.mjs` → 6/6 pass
- [x] 2.2 `node facet/cli/facet.js fleet tenant-quota --help` → usage 列出 `init|doctor|status|up|node|tenant-quota`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-ops --scenario A1` → `pass`
- [x] 2.4 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-policy-ops --scenario A2` → `pass`
- [x] 2.5 `node --test facet/cli/fleet-commands.test.mjs` → 10/10 pass
