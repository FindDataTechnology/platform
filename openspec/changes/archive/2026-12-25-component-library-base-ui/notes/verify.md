# Verify — component-library-base-ui

- verdict: **pass**
- byRole: verifier (MainAgent direct session)
- at: 2026-12-25
- verifiedCommit: 09667cec2e (gitee/main)
- publicSnapshot: 44185c1e25 (FindDataTechnology/platform main)
- ciRun: https://github.com/FindDataTechnology/platform/actions/runs/51792786953（completed / success，17/17 jobs success，updatedAt 2026-12-25T13:55:58Z）

## 验收结果

- **严格规格校验**：`npx openspec validate component-library-base-ui --strict` → `Change 'component-library-base-ui' is valid`（rc 0）。
- **6.2 真实页面迁移**：`grep -n "@/components/ui" web/src/pages/ResourcesPage.tsx` 无输出；页面保留 `@finddatatechnology/facet-components` 的 ConfirmDialog/EmptyState/ErrorState/LoadingState，其余 keep 原语改从唯一实现导入（`@ds/blocks/page-shell`、`@ds/blocks/toast`、`@ds/atoms/{input,button,checkbox}`）。
- **构建与类型**：`npm --prefix web run typecheck` rc 0；`npm --prefix web run build` rc 0（`✓ built in 9.47s`）。
- **门禁与测试**：`node scripts/design-lint.mjs` rc 0（no new violations）；`node --test scripts/test-design-lint-freeze.mjs` 17 pass；`node --test scripts/test-design-lint.mjs` 29 pass；14/14 `scripts/test-facet-components-stories.mjs` 场景 pass（含 `us-fc-migration-path.A1`）。
- **机检复跑**：`check-migration-map.mjs` 25/25 绿；`check-registry.mjs` 10 item / 33 files 绿；`check-agent-discovery.mjs` 9 组件 ↔ 10 registry item、契约版本 1.1.0 绿；`verify-schema-version.mjs` 7 schema / 9 entries 全部 1.1.0；`check-component-adoption.mjs --self-check` systems 18（react 13 + astro 5）；`check-design-tokens.mjs` 两包 coverage 100%（200/200、181/181）、对比度 62/62 对过 AA。
- **公开快照与 CI**：`paas_ci_mirror_sync.sh` 成功推出公开快照 `44185c1e25`（基于 gitee/main `09667cec2e`）；CI run `51792786953` 最终 `completed / success`，17/17 jobs（含 unit 8/8、e2e 4/4、lint/typecheck/build）全部 success，失败列表为空。
- **环境门与遗留**：3.2 的 npm 发布由维护者 token bootstrap 完成并已实查 registry `1.1.0`/`1.0.0`；Trusted Publisher 已于 2026-12-25 注册（FindDataTechnology/platform · facet-components-publish.yml · npm publish + npm stage publish，状态 Pending validation，下次 tag 发布验证）。未修改任何生产 tag、未合并额外分支。

## 复跑命令

```bash
cd <worktree>
npx openspec validate component-library-base-ui --strict
npm --prefix web run typecheck
npm --prefix web run build
node scripts/design-lint.mjs
node --test scripts/test-design-lint-freeze.mjs
node --test scripts/test-design-lint.mjs
gh run view 51792786953 -R FindDataTechnology/platform --json status,conclusion,jobs
```