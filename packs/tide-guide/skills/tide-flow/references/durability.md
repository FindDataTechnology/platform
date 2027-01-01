# 资产耐久性与范式变更（durability.md）

> 触发：触碰 `abilities/**/ability.json`、`docs/domain-patterns/**`、`product-blueprints/*.yaml`、平台能力注册表 / 领域范式对照表，或做领域范式升级、把存量项目迁入当前范式。依据 ADR-0039（资产耐久性契约）与 ADR-0038（Ability 组装范式）。

## 先判层（只问一个问题）

**改它会不会改变「能力是什么」「模型训练/评测对齐哪个版本」「对外承诺」？**
会 → `spec`；是发生过的事实 → `fact`；只是实现或呈现 → `artifact` / `derived`。

| 类 | 规则 | 谁可以改 |
| --- | --- | --- |
| `spec`（Ability 规范、领域范式、蓝图、平台协议） | **只能发新版本**，不原地改写 | 人或强 AI 提议 → 确认 → 新版本 + 重锁 |
| `fact`（证据、实现事实、训练导出 manifest） | **只追加** | 运行时 / 验收 / 训练管道 |
| `artifact`（实现、页面、受管生成物、文档） | 锁定规范下**重建** | 确定性构造器或强 AI（在锁内） |
| `derived`（看板快照、报告、导出视图） | 从规范/事实**重算** | 任意读模型/脚本 |

普通实现改动（artifact 层）不受规范锁约束，直接做；只有触碰 spec 才走下面的版本化流程。

## 命令（仓库启用 `config/durability/policy.json` + `scripts/durability.mjs` 时）

```bash
node scripts/durability.mjs inventory [--verbose] [--json]   # 四类资产盘点
node scripts/durability.mjs check [--strict] [--json]         # 规范锁 + 产物边界 + 缓存状态；违规退出 1
node scripts/durability.mjs lock [--write] [--json]           # 重锁（改了规范之后显式执行）
node scripts/durability.mjs plan [--domain <id>] [--json]     # 只列 stale/missing；默认只读
node scripts/durability.mjs rebuild [--domain <id>] [--write] [--receipt <file>]  # 默认 dry-run；只重建 stale
node scripts/durability.mjs ability-change --from old.json --to new.json [--json]
```

仓库迁移初期还没有 `config/durability/policy.json` / `scripts/durability.mjs` 时：不要伪造锁或跳过版本纪律——仍按「spec 抬版本、artifact 重生、旧版本不改」执行，并在汇报中注明「本仓未启用 durability 门」。

## 改规范（spec）

- 版本化规范（蓝图、`ability/1`）内容变化必须抬 `version`；领域范式 `id@version` 文件只能**新增**新版本文件，不能改旧文件。未抬版本会被 `SPEC_VERSION_NOT_BUMPED` / `IMMUTABLE_SPEC_MUTATED` 拦下。
- Ability 变更先跑 `ability-change --from old.json --to new.json`：
  - 同 `version` 内容有变 → `IMMUTABLE_VERSION_MUTATED`，拒绝，停下说明；
  - 版本上升但语义摘要不变（只换 `entry` / `tests` / `evidence` 等实现绑定）→ `implementation-regeneration`：允许，但仍发新版本（`same-spec-new-version`），不原地覆盖旧版本；
  - 版本上升且语义摘要变化 → `spec-change`（新版本 + 谱系评审）；major 变更必须声明 `compatibility.breaking=true`，否则 `BREAKING_CHANGE_UNDECLARED`；
  - 版本回退 / Ability id 改变 → 拒绝（rename 走 append-only 谱系）。
- **`skills` 正文、`contract`、MCP/权限、工具 schema 属于 spec**，不能当普通产物重生；训练对齐依赖稳定的 `id@version@digest` 与 `spawn_execution_id`，旧版本与旧训练样本永不被改写。
- 规范更新须显式记录在变更/回复里；确认后跑 `node scripts/durability.mjs lock --write` 重锁，提交锁 diff；再 `check` 确认 0 违规。
- 错误码 `IMMUTABLE_SPEC_MUTATED` / `SPEC_VERSION_NOT_BUMPED` / `SPEC_VERSION_DOWNGRADED` / `LOCKED_SPEC_REMOVED` / `IMMUTABLE_VERSION_MUTATED` / `BREAKING_CHANGE_UNDECLARED` → 停下报告，不绕过、不手改锁文件。

## 范式升级 / 重建（artifact）

- 范式变更后的正确动作是内容寻址的增量重建：`plan` 看受影响领域和缓存 key，`rebuild --write` 只重建 stale/missing 的受管产物并留 receipt；未受影响领域零写入（cache hit）。
- 不手改 `@generated-by: domain-pattern` 受管文件（`contract.mjs` / `manifest.mjs` 等）；不为对齐新范式全仓大爆炸，`rebuild` 复用现有 `domain-pattern` 构造器与写保护。
- 领域范式按版本迁移用 `node scripts/domain-pattern-transition.mjs plan/apply --pattern <id> --from <v> --to <v> [--domain <id>] [--write]`：一个领域一个 packet，`owns.files` 互不重叠；共享 `domain-pattern-map.yaml` 只由 integrator 串行写；先试点单域，再按批次推其余领域。5 套业务范式 `0.5.0`（含 `ability-kits` / `ability-composition`）已于 2027-01-01 完成 17 领域迁移并升 active；后续范式升级仍按 draft 试点 → 逐域 → active 推进。
- 新/改 Ability、pack、dashboard 按 ADR-0038 `ability-composition`：`contract` 必需，`toolkit` / `components` / `dashboards` 可选；pack 只通过 `abilityRefs` + 版本范围引用 Ability，不复制源码、不依赖 pack 私有状态；校验 `node scripts/domain-pattern-transition.mjs validate-abilities` 与 `node scripts/check-domain-patterns.mjs --strict`。
- 收口验证：`node scripts/durability.mjs check`、`node scripts/durability.mjs plan`（已命中缓存/只重建 stale）、`node scripts/check-domain-patterns.mjs --strict`。

## AI 与 Harness 分工

- **强 AI**：在锁定规范内自由重写实现、页面、受管生成物和文档；但不得静默改动 spec，不得绕过 `ability-change` 判定。
- **弱 AI / 确定性 Harness**：负责规范锁、边界检查、`plan` / `rebuild`、写保护、版本校验与 receipt 生成；不让模型自行决定「要不要改写规范」。
- 变更汇报写清：改了哪类资产、版本变化、是否重锁、重建了哪些领域/receipt、还有哪些未迁移。

## 参考

- `docs/adr/0039-asset-durability-contract.md`、`docs/tide/durability-contract.md`
- `docs/adr/0038-ability-delivers-contract-toolkit-components-dashboard-kit.md`、`docs/domain-patterns/ability-composition-requirement.md`
- `docs/domain-pattern-transition.md`、`docs/tide/development-philosophy.md`
