# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/gov-politics.yaml` 为 `us-gov-dossier-timeline` 登记 `links.changes: [gov-politics-dossier-timeline-evidence]`（附实现指针注释）并追加蓝图 history v7（version 6→7，updated 2026-12-29；不改故事正文、acceptance 文本与 draft 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/gov-politics-dossier-timeline-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-tl-1` / `acc-gov-tl-2`
- [x] 1.3 复跑既有实现与判据（不改时间线实现与探针）：`node --test lib/entity-dossier-timeline.test.mjs` 10/10 pass，`scripts/test-gov-politics-stories.mjs` 两条场景判据均 pass

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-dossier-timeline --scenario acc-gov-tl-1` 与 `--scenario acc-gov-tl-2`，两条均 `pass`
- [x] 2.2 负例对照：`GOV_STORIES_DOSSIER_FILE` 指向把 `counts.events` 改为 5 的变异副本时 acc-gov-tl-1 具名报红（exit 1），证判据非空转
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-dossier-timeline-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml` 与 `openspec validate gov-politics-dossier-timeline-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-dossier-timeline-evidence/spec.md` 到 `openspec/specs/gov-politics-dossier-timeline-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-gov-dossier-timeline` 缺口。