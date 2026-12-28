# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/career.yaml` 为 `us-h-recruiter-decide-bid` 登记 `links.changes: [career-recruiter-decide-bid-evidence]`（status 保持 ready，history v11），并新增 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/career-recruiter-decide-bid-evidence/spec.md`
- [x] 1.2 审阅卡与三形拍板内核、CLI 与单测在场：`lib/bid-review.js`、`scripts/bid-review.mjs`、`lib/bid-review.test.mjs`（8 条单测）；`scripts/test-career-stories.mjs` 新增 `us-h-recruiter-decide-bid.acc-h-bid-1` / `acc-h-bid-2` 两条真跑 CLI 的场景判据

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs career-recruiter-decide-bid-evidence` → 2 scenario declaration(s) valid
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-h-recruiter-decide-bid --scenario acc-h-bid-1` 与 `--scenario acc-h-bid-2` 均 pass；`node --test lib/bid-review.test.mjs` 8/8 pass
- [x] 2.3 `openspec validate career-recruiter-decide-bid-evidence --strict` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` 通过；`node --test scripts/test-openspec-archive-hygiene.mjs` 中本 change 已不在未归档 offender 列表（该套件当前红于并行包 `erp-credit-exposure-evidence` 与 `ops-incident-*` 的待归档条目，非本包范围）

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-28-career-recruiter-decide-bid-evidence/` 并把 `specs/career-recruiter-decide-bid-evidence/spec.md` 合并进 `openspec/specs/career-recruiter-decide-bid-evidence/spec.md`；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`，Goal Loop 扫描不再出现该 change 缺口。