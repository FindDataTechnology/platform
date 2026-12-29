# Tasks: verification-scaffold-manifest

- [x] 新增 `lib/ability-manifest.js`：`validate` 校验 `requires/grades/contract/ontology_ext/paradigm/provider_prefs` 六槽（缺则 `MANIFEST_SLOT_MISSING` + `path`），出现 `implementation/memory_config/rbac_policy/code/entry/handler` 任一返回 `MANIFEST_IMPLEMENTATION_FORBIDDEN` 且不写产物
- [x] 同文件 `resolve(manifest, registry)`：provider 全命中→`state=ok`；有缺失→`state=degraded`+`binding_missing`+`downgraded`，`effectiveGrades` 为 `grades` 子集且不高于 `L1`，不抛错不 blocked
- [x] 新增 `schemas/ability-manifest.schema.json`：六槽必填，六个实现字段以 `false`/`not` 显式禁止
- [x] 新增 `scripts/probe-ability-manifest.mjs`：`acc-us-vs-ability-manifest-1`（六槽齐备通过并输出六槽摘要；缺 `paradigm`→`MANIFEST_SLOT_MISSING`；六个实现字段逐个被拒且临时目录文件清单前后一致）
- [x] 同探针补 `acc-us-vs-ability-manifest-2`（缺 `memory` 绑定→`degraded`/`binding_missing=["memory"]`/`effectiveGrades=["L1"]`；补齐后→`state=ok`）
- [x] 新增 `docs/verification/ability-manifest.md`：六槽含义、禁止字段理由、降级语义

## 收口

- [x] 本 change 的探针两条场景全绿
- [x] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-manifest` 通过
