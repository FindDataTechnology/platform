# 任务：wanxing-ai-native-cloud-infra

- [x] 1.1 `product-blueprints/wanxing.yaml` v3 → v4：vision/problem/outcomes/roles/out_of_scope 重写为「AI 原生云端基础设施」；新增 5 条 draft 故事（挂本 change）；旧 10 条故事保留 active
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `OK — 15 story(ies), version 4`
- [x] 1.2 `product-blueprints/wanxing-runtime.yaml` v2 → v3：运行面口径对齐（vision/problem 措辞 + O5 多负载共用运行面契约）；3 条故事不改
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml` → `OK — 3 story(ies), version 3`
- [x] 2.1 `CONTEXT.md` 萬星词条 + `web/public/domains.json` / `facet/web/public/domains.json` 的 wanxing 定位字段同步
  - 验证：`node scripts/check-domain-access.mjs`（`domain access vocabulary OK (2 files)`）、`node scripts/check-domains-no-private-paths.mjs`（`✓ domains.json 无私有仓路径（扫描 2 个文件）`）、`test-wanxing-runtime-stories.mjs` 4 场景全 pass
- [x] 2.2 跨仓 `fd-wanxing`：`PRODUCT.md` 的 Product Purpose / Positioning 同步（隔离 worktree `fd-wanxing-wanxing-cloud-infra-wt`，分支 `blueprint/wanxing-ai-native-cloud-infra-20261225`，commit `98ee8c2`；同提交同步 CONTEXT.md / README.md / README.zh-CN.md 首段口径）。2026-12-26 续：commit `5a7bb86` 同步站点前台文案（IntroView h1/副标题、页脚定位行、页头副标题）、`views.test.jsx` 断言、`openspec/specs/wanxing-web/spec.md` 页脚定位行、`openspec/config.yaml` context、`package.json` description；`npm --prefix wanxing-web test` 171/171 pass，`npm test`（根）564 pass / 0 fail / 3 skipped
- [x] 3.1 影响报告落 `notes/blueprint-impact.md`（`node scripts/tide-blueprint.mjs triage --from origin/main --to HEAD` 实跑输出：档位 A 增补 · requiresChange no；+5 ~0 -0）
- [x] 3.2 `openspec validate wanxing-ai-native-cloud-infra --strict`（`Change 'wanxing-ai-native-cloud-infra' is valid`）通过；`node scripts/check-product-blueprint.mjs changes --strict` 本 change 0 告警 0 违反（rebase 后基线上 3 处违反全部来自 origin/main 既有 change `agent-rbac-entry-identity`，非本 change 引入）