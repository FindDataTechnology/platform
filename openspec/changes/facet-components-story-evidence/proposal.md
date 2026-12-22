---
stories:
  - us-fc-shared-tokens
  - us-fc-publish-npm
  - us-fc-base-ui-primitives
  - us-fc-registry-cli
  - us-fc-adoption-inventory
  - us-fc-migration-path
  - us-fc-agent-contract-sync
  - us-fc-visual-a11y-gate
---

# Proposal: facet-components-story-evidence

## Stories

- us-fc-shared-tokens
- us-fc-publish-npm
- us-fc-base-ui-primitives
- us-fc-registry-cli
- us-fc-adoption-inventory
- us-fc-migration-path
- us-fc-agent-contract-sync
- us-fc-visual-a11y-gate

## Why

蓝图 `facet-components` 的 8 条故事（共享 token / npm 发布 / Base UI 原语 / registry-CLI / 接入清单 / 迁移路径 / agent 契约 / 视觉门）此前 0 声明 0 探针，`tide-blueprint board` 的 evidenceGaps 把它们永远算作未覆盖。`component-library-base-ui` 已落地一部分（facet-tokens 包、design-token 机检、registry/preset、迁移映射、agent 契约、旧原语冻结），另一部分未落（npm 发布、拆源码桥、master-detail 抽屉的 focus-trap、接入清单、视觉回归门、宿主覆写链）。缺的是一份能对真文件/真命令求值的探针与声明——落了判绿、没落判红并点名缺口。

## What Changes

1. `scripts/test-facet-components-stories.mjs`：14 条场景判据（蓝图 14 个场景全覆盖：6 故事 × A1/A2 + 迁移路径 A1 + 视觉门 A1），逐条对真文件 / 真命令输出求值：真跑 `check-design-tokens` / `design-lint` / `check-registry` / `build-preset --check` / `verify-zero-deps` / `check-agent-contract` / `verify-schema-version` / `check-migration-map`，用 ajv 真校验 schema 示例，用 `design-lint --fixture` 真判负例。未落地的能力判红并打印缺什么。
2. `openspec/changes/facet-components-story-evidence/acceptance.yaml`：14 条 dotted 声明（`command-succeeds`）。
3. `product-blueprints/facet-components.yaml`：8 条故事的 `links.changes` 追加本 change（保留 `component-library-base-ui`）。

## 判据现状（探针首跑结论）

绿 6：registry-cli A1/A2、adoption-inventory A2、migration-path A1、agent-contract-sync A1/A2。
红 8（真缺口，逐条点名在探针输出里）：shared-tokens A1（两包 36 处字面色值未清）/ A2（宿主覆写链未接）、publish-npm A1（npm 404）/ A2（源码桥未拆）、base-ui A1（抽屉 focus-trap 未迁）/ A2（FilterBar 文本输入无 aria-label）、adoption-inventory A1（接入清单与校验脚本不在）、visual-a11y A1（无视觉回归门）。

## 不在本 change

- 不改产品代码、不改 `component-library-base-ui`、不补上述 8 个缺口——那是各自的实现卡。
- 不改 `status: draft`：故事转 ready/verified 由主理人按数据决定。

## 判据

- 14 条探针逐一有确定结论（绿 pass / 红 fail+exit 1）；
- `node scripts/check-story-acceptance-decl.mjs facet-components-story-evidence` exit 0；
- `openspec validate facet-components-story-evidence --strict` 通过。
