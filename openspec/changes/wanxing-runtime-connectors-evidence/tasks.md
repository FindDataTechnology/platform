# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/wanxing-runtime.yaml` 为 `us-wxr-connectors` 登记 `links.changes: [wanxing-runtime-connectors-evidence]` 并追加蓝图 history v4（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/wanxing-runtime-connectors-evidence/spec.md`，以真实可跑命令声明覆盖 `us-wxr-connectors.A1` / `us-wxr-connectors.A2`
- [x] 1.3 固化 `scripts/test-connector-retarget.mjs` 与 `scripts/test-wanxing-runtime-stories.mjs` 两条连接器场景真跑判据（真实 MCP-over-HTTP 双实例重指向 + 无监听端口不可达）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-connectors --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wanxing-runtime-connectors-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`
- [x] 2.3 复跑 `node --test scripts/test-connector-retarget.mjs` 与 `node --test scripts/test-connector-mediation.mjs` 全绿

## Workflow follow-up

- 归档时合并 `specs/wanxing-runtime-connectors-evidence/spec.md` 到 `openspec/specs/wanxing-runtime-connectors-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-wxr-connectors` 缺口。