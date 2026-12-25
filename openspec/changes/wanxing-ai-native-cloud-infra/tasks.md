# 任务：wanxing-ai-native-cloud-infra

- [x] 1.1 `product-blueprints/wanxing.yaml` v3 → v4：vision/problem/outcomes/roles/out_of_scope 重写为「AI 原生云端基础设施」；新增 5 条 draft 故事（挂本 change）；旧 10 条故事保留 active
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing.yaml` → `OK — 15 story(ies), version 4`
- [x] 1.2 `product-blueprints/wanxing-runtime.yaml` v2 → v3：运行面口径对齐（vision/problem 措辞 + O5 多负载共用运行面契约）；3 条故事不改
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml` → `OK — 3 story(ies), version 3`
- [ ] 2.1 `CONTEXT.md` 萬星词条 + `web/public/domains.json` / `facet/web/public/domains.json` 的 wanxing 定位字段同步
  - 验证：`node scripts/check-domain-access.mjs`、`node --test scripts/test-wanxing-runtime-stories.mjs`、`node scripts/check-domains-no-private-paths.mjs`
- [ ] 2.2 跨仓 `fd-wanxing`：`PRODUCT.md` 的 Product Purpose / Positioning 同步（隔离 worktree `fd-wanxing-wanxing-cloud-infra-wt`）
- [x] 3.1 影响报告落 `notes/blueprint-impact.md`（`node scripts/tide-blueprint.mjs triage --from origin/main --to HEAD` 实跑输出：档位 A 增补 · requiresChange no；+5 ~0 -0）
- [ ] 3.2 `openspec validate wanxing-ai-native-cloud-infra --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict` 通过（不新增红）