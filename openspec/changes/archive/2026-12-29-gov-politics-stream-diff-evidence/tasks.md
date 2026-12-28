# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/gov-stream-diff.js` 与 `lib/gov-stream-diff.test.mjs`：两时点信息流差分器（两水位端点 + `list_since` 分页按 `(from, to]` 分类 `new`/`updated`、条目逐条带 id 与时间、陈旧/区间外/他源排除计数、无变化显式空差分附两端水位、分页不完整/端点缺水位/终点水位对不上/水位变而列表空均 fail-closed）与 11 条单测
- [x] 1.2 新增合成契约样例 `test/fixtures/gov/stream-diff.json`（显式 `_fixture.not_a_receipt=true`，非 fd-info 实时回执）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-stream-diff.acc-gov-diff-1` / `acc-gov-diff-2` 场景判据
- [x] 1.3 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 9）为底，为 `us-gov-stream-diff` 登记 `links.changes: [gov-politics-stream-diff-evidence]` 与指针注释，version 9→10 并追加 history v10（不改故事正文、acceptance 文本与 draft 状态）
- [x] 1.4 新增 `acceptance.yaml` 与 `specs/gov-politics-stream-diff-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-diff-1` / `acc-gov-diff-2`，并锁住「合成样例不构成实时回执、故事保持 draft」的证据边界

## 2. 验证

- [x] 2.1 复跑 `node --test lib/gov-stream-diff.test.mjs`（11/11 pass）
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-stream-diff --scenario acc-gov-diff-1` 与 `--scenario acc-gov-diff-2`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-stream-diff-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml`、`openspec validate gov-politics-stream-diff-evidence --strict` 与 `node scripts/openspec-ensure-purpose.mjs --root . --change gov-politics-stream-diff-evidence`

## Workflow follow-up

- 已用 `openspec archive gov-politics-stream-diff-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-gov-politics-stream-diff-evidence/`，并把 `specs/gov-politics-stream-diff-evidence/spec.md` 合并进 `openspec/specs/gov-politics-stream-diff-evidence/spec.md`（4 条 Requirement 新增）；Goal Loop 扫描不再以 `no-carrier` 报 `us-gov-stream-diff` 故事缺口；故事 status 保持 draft，由 Tide gate/verdict 按证据判定是否 verified。
- 后续拿到 `fd-info/stream_health` 与 `fd-info/list_since` 带日期的真实调用回执后，再评估是否把 `us-gov-stream-diff` 升为 `verified`；当前不手改。