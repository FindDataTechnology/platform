---
lane: fix
stories:
  - us-ability-training-package-integrity
---

# Change: ability-training-v25-package-integrity-evidence

## Why

蓝图 v2 的 `us-ability-training-agentic-projection` 记录了已知缺口：新格式训练包仅缺失 `normalized_leakage` / `length_profile` / `readiness` 块时，`validate-package` 仍按 legacy warning 放行。上游 `zhiyantai-internal` v25 已收紧新格式包校验：只要 manifest 含 `agentic/` 文件（新格式），缺任一自描述块必须判 invalid 并给出具名 failed_check；旧版本 legacy 包继续按旧 seed 复算 package_id 并保持 valid + legacy warning。需要将该契约登记为独立 Tide change 与可复跑场景证据。

## Stories

- `us-ability-training-package-integrity` — 作为 r-platform-architect，希望新格式训练包缺任一自描述校验块时 `validate-package` 明确判 invalid 并给出具名检查失败，同时旧版 legacy 包仍保持 valid + warning，以便新产出缺陷不被 legacy 兼容逻辑掩盖，历史包也不会被误判损坏。

## What Changes

1. 扩展 `scripts/test-ability-training-stories.mjs` 新增 `us-ability-training-package-integrity.acc-ability-training-package-integrity-1` 只读探针：
   - v24 新格式包 `validate-package` exit 0、valid=true、warnings=[]；
   - v19 legacy 包 exit 0、valid=true、`package_id_recomputes` ok=true，保留 agentic/normalized_leakage/length_profile/readiness 四类 legacy warning；
   - 在临时目录复制 v24 包并分别删除 `normalized_leakage` / `length_profile` / `readiness` 块，`validate-package` 均 exit 1、valid=false、分别 failed `normalized_leakage_present` / `length_profile_present` / `readiness_block_present`，且不回退为 legacy warning。
2. 更新 `us-ability-training-agentic-projection.acc-ability-training-agentic-2` 探针与蓝图验收：移除“缺块仍按 legacy warning 放行”的已知缺口描述，加入缺 normalized_leakage 明确 invalid 的反证。
3. 新增 `acceptance.yaml`、`specs/ability-training-v25-package-integrity-evidence/spec.md` 与 `tasks.md`。
4. `product-blueprints/ability-training.yaml`：新增故事 `us-ability-training-package-integrity` 并登记 `links.changes: [ability-training-v25-package-integrity-evidence]`；version 3、updated 2026-12-29、追加 history v3；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `acc-ability-training-package-integrity-1` → pass（exit 0）：v24 valid=true/0 warning；v19 legacy valid=true + 4 类 legacy warning + package_id 按旧 seed 复算通过；三个临时反例包分别 invalid 且 failed_checks 命中对应 `*_present`，warnings 不含对应 legacy 放行项。
- `us-ability-training-agentic-projection.acc-ability-training-agentic-2` → pass（exit 0）：legacy v19 valid+3 类 warning；新包删 agentic 文件 invalid（file_present + agentic_matches_splits）；新包缺 normalized_leakage invalid normalized_leakage_present。

## Non-goals

- 不改 `zhiyantai-internal` 校验实现，不改任何既有训练包，不重写历史 manifest。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 package-integrity 场景并收紧 agentic-2 断言）。
- 文档/规格：`openspec/changes/ability-training-v25-package-integrity-evidence/*`、`product-blueprints/ability-training.yaml`。