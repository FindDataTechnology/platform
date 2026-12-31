# 范例驱动塑形手册（Pattern Shaping Playbook）

## 这个模式解决什么问题

把一个可复用的**领域范式 + 样板模块 + 验证门**（范例）应用到存量或新项目，让 Tide 并行把软件塑造成范例定义的样子，而不是每个会话手工写一次性补丁。

范例来源在中央仓库的 `docs/domain-patterns/`：
- `patterns/<id>@<version>.yaml`：范式契约、模块要求、平台能力绑定与验证门；
- `<id>@<version>` 选中的项目通过项目根 `domain-pattern.yaml` pin 住；
- 项目内受管契约 `domains/<domain>/pattern-modules/<patternId>/contract.mjs` 与各模块骨架/manifest/README。

## 规划（plan）

1. 对目标项目运行审计，拿到真实差距：
   `node scripts/domain-pattern-rollout.mjs audit --project <path> --json`
   如项目尚未接入，先只生成接入计划（默认 dry-run，不写文件）。
2. 按 `blueprint` / 领域 / 模块边界切出塑形工作包。每个包必须声明：
   - 拥有的模块目录与 `implementation.json`；
   - 拥有的验证分片 `verification/bindings/<blueprint>-<packet>.yaml`（不要改共享根清单 `verification/verification.yaml`）；
   - 确定性验收命令（项目测试 + `node scripts/tide-verification.mjs validate` + 范式审计）；
   - 平台能力缺口与待补证据门，不能把缺口混进实现任务假装已完成。
3. 每个包独立 worktree / 分支，由 Tide Sprint 18 槽并发执行；同 blueprint 的包通过不同分片文件避免写冲突。

## 实现（implement）

1. 接入或升级 pin：`node scripts/domain-pattern-rollout.mjs apply --project <path> --write`（只在工作包确实负责接入时执行；已有 pin 时默认不覆盖，升级需显式 `--upgrade`）。
2. 只实现本包拥有的模块：
   - 以 `contract.mjs` 和范式要求的模块职责为约束；
   - 为每个模块写真实 `implementation.json`，证据指向项目内真实文件/测试并跑通；
   - 生成器产出的骨架/manifest 不等于实现，禁止把 scaffold 记成 implemented。
3. 需要覆盖补挂时，只新增/修改本包的 `verification/bindings/*.yaml` 分片，内容 schema 为 `tide-verification-bindings/1`；根清单会自动汇总所有分片并在校验/审计时拒绝重复绑定。
4. 平台能力若由平台侧提供，在绑定证据中明确列出平台能力 id 与引用；无法在当前项目验证的记为缺口，不伪造本地实现。

## 验证（verify）

必须同时通过：
- 项目定向测试（真实输出，环境缺失标 BLOCKED）；
- `node scripts/tide-verification.mjs validate`（如项目有验证清单/分片）；
- 范式审计：`node scripts/domain-pattern-rollout.mjs audit --repo <central-repo> --project <path> --json`。

审计结果里仍有 pending 验证门或 missing 平台能力时，变更摘要必须如实写明，不能写“全部完成”。

## 交付（land）

按 fast-sprint 治理模板走批次集成、批次 CI 与显式 release；变更摘要包含：本批覆盖的模块/分片、测试命令与输出摘要、范式审计摘要、剩余缺口与下一批建议。
