# ability-training-v25-package-integrity-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-package-integrity` 验收场景的证据口径：新格式训练包缺失 `normalized_leakage` / `length_profile` / `readiness` 自描述块时 `validate-package` 明确判 invalid 并给出具名检查失败；legacy 包仍按旧 seed 复算 package_id 且 valid + legacy warning。证据以上游 CLI 对真实落盘 v24/v19 包及临时反例包为准。

## ADDED Requirements

### Requirement: acc-ability-training-package-integrity-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-package-integrity --scenario acc-ability-training-package-integrity-1` SHALL 核验 v24/v19 正向包校验与三个缺失块反例包的 invalid 具名检查。

#### Scenario: 新格式缺块明确 invalid、legacy 包保持兼容

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-package-integrity --scenario acc-ability-training-package-integrity-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-package-integrity.acc-ability-training-package-integrity-1`：v24 新格式包 `validate-package` exit 0、valid=true、warnings=[]；v19 legacy 包 exit 0、valid=true、`package_id_recomputes` ok=true，warnings 含 agentic/normalized_leakage/length_profile/readiness 四类 legacy warning；临时复制 v24 包分别删除 `normalized_leakage` / `length_profile` / `readiness` 后 `validate-package` 均 exit 1、valid=false，failed_checks 分别含 `normalized_leakage_present` / `length_profile_present` / `readiness_block_present`，且 warnings 不再包含对应 legacy 块 warning

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-v25-package-integrity-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-package-integrity` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`；`us-ability-training-agentic-projection` 的验收不再声明缺块按 legacy warning 放行。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-v25-package-integrity-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `1 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`