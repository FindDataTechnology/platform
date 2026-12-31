# interaction-surface 故事 ↔ change ↔ 验收证据映射

核对日期 2026-12-31，蓝图 `product-blueprints/interaction-surface.yaml` v3 → v4。

## 六个 change 完成度

| change | 已勾 / 总任务 | 剩余 |
|---|---|---|
| `add-surface-contract` | 18 / 18（1.1 以 vendor + 等价 `ds verify --full` 兑现，git subtree 历史不可用） | 0 |
| `add-component-registry` | 20 / 20 | 0 |
| `add-workbench-runtime` | 17 / 17 | 0 |
| `bind-ability-to-dashboard` | 13 / 13 | 0 |
| `redesign-tide-workbench` | 23 / 24 | 5.3 归档合并（需用户确认，非功能缺口） |
| `add-dashboard-spec-migration` | 19 / 19 | 0 |

## 逐故事证据

| story | status | 真命令证据 |
|---|---|---|
| `us-surface-contract` | ready | `npm --prefix packages/ds run verify` → `ds verify --full: 3/3 specs valid`、7 surfaces；`packages/ds/scripts/lint-ast.mjs` 对未知 surface 报 `SURFACE_UNKNOWN`、越界组件报 `SURFACE_COMPONENT_NOT_ALLOWED` |
| `us-fd-components-adopted` | ready | `node packages/ds/scripts/lint-imports.mjs` → `✓ ds lint:imports: 541 files, 0 violation(s)`；`web/src/components/ui/*.tsx` 仅转发层；`facet/web` 对 `web/src` 的别名已清零 |
| `us-ui-import-gate` | ready | 同上 541 files 0 violation；设计 lint `frozen-old-primitive` 拒绝新增 `@/components/ui/*` 导入 |
| `us-workbench-spec-schema` | ready | `node packages/ds/scripts/workbench-check.mjs packages/facet-components/spec/examples/serious-text-board.json` exit 0；`node --test packages/facet-components/test/workbench-spec.test.mjs` 5/5，含 `WIDGET_ABILITY_REQUIRED` / `SPEC_INLINE_RENDER_FORBIDDEN` |
| `us-widget-kit` | ready | `packages/facet-components/src/workbench/providers.mjs` 注册 6 类 provider（timeline / status-grid / log-viewer / graph / action-form / iframe），`SOURCE_NOT_DECLARED` 拒绝未注册 iframe 来源 |
| `us-surface-renderer` | ready | `packages/facet-components/src/workbench/index.tsx` `<Workbench>` 吃 spec；`scripts/workbench-parity.mjs` 对三份样板渲染双宿主 |
| `us-dual-host-parity` | ready | `node scripts/workbench-parity.mjs --spec <name> --structure-only` 三条全绿：investment-research-board 182 行、knowledge-board 117 行、serious-text-board 251 行 |
| `us-ability-interface-decl` | ready | `bind-ability-to-dashboard` 1.1–1.4 + `ability-endpoint-registry` 9/9；`ABILITY_SURFACE_UNKNOWN` 等四码 |
| `us-dashboard-action-rbac` | ready | `bind-ability-to-dashboard` 2.1–2.3；`dashboard.read` / `dashboard.run` 落同一 `rbac-decision`，deny 优先 |
| `us-widget-ability-trace` | ready | `bind-ability-to-dashboard` 3.1–3.3；`ability_call_events` 成功/失败分别计数、跨主体伪造被拒 |
| `us-dashboard-from-spec` | ready | `add-dashboard-spec-migration` 19/19；`/api/dashboards` 带 spec digest 与来源标记 |
| `us-dashboard-read-honest` | ready | `add-dashboard-spec-migration` 19/19；ErrorState + reason、空态、sources/sampledAt |
| `us-interaction-surface-orchestration-loop` | ready | v2/v3 既有 |
| `us-interaction-surface-acp-packet-parallel` | ready | v3 既有 |
| `us-interaction-surface-evidence-self-iteration` | ready | v2/v3 既有 |

## 如实缺口

- `add-surface-contract` 1.1 的 git subtree 保留历史不可用（`.ds-tooling/ds` 仅 23 个提交且无远端、工作树脏），实际以 vendor 54 文件 + `packages/ds/scripts/cli.mjs` 的 `ds verify --full` 兑现同等能力；`tasks.md` 1.1 已按等价交付说明勾选，不声称满足「保留历史」字面要求。
- `redesign-tide-workbench` 5.3 归档与 spec delta 合并仍需用户确认合入/上线，未执行；不影响 12 条功能故事的验收证据。
