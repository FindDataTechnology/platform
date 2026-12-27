# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/wire-platform.yaml` 为 `us-wp-tenant-isolation` 登记 `links.changes: [wire-platform-tenant-isolation-evidence]` 并追加蓝图 history v5（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/wire-platform-tenant-isolation/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 新增 `scripts/test-wire-platform-tenant-isolation.mjs` + `scripts/wire-tenant-isolation-probe.py`：真实运行 `fd-wire` cell-manager 隔离/授权束 pytest 7 例与真实 provision/grant payload，真实跑 `fd-mcp-registry` 的 scope 解析 + `GET /api/servers` 目录过滤（A1）与 auth_server `/validate` patch-key 鉴权（A2）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wire-platform-tenant-isolation.mjs --story us-wp-tenant-isolation --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wire-platform-tenant-isolation-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wire-platform.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate wire-platform-tenant-isolation-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/wire-platform-tenant-isolation/spec.md` 到 `openspec/specs/wire-platform-tenant-isolation/spec.md`，并确认 Goal Loop 扫描不再出现 `us-wp-tenant-isolation` 缺口。