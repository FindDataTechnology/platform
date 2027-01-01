# 范式转换过渡开发模式（Domain Pattern Transition）

> 2027-01-01 · 对应 ADR-0038《Ability 交付 contract+toolkit/components/dashboards，pack 只引用不复制》
> 目标：打通「范式转换 → 领域按新范式做定制调整 → 多路并发修改 → 串行整合发布」的开发模式。

## 1. 解决什么问题

范式升级（例如 0.4.0 → 0.5.0 引入 Ability 组装要求）不能靠人工逐域改蓝图、抄模块、改共享对照表，否则：

- 17 个领域重复劳动，无法并行；
- 多个工作包同时改写 `domain-pattern-map.yaml` 必然冲突；
- 领域定制差异被「升级 pin」这种机械动作掩盖，验收门不知道哪里该补。

本能力把范式转换拆成确定性的三步：

1. **计算差异**：`lib/domain-pattern-transition.js` 读取 `patterns/<id>@from` 与 `patterns/<id>@to`，算出新增/变更模块、新增平台能力、新增验收门；
2. **按域切工作包**：每个领域一个 packet，声明 `owns.files`（蓝图、域内 pattern-modules、验证绑定分片）与 `owns.sharedFiles`（只由 integrator 串行写的 map）；同一批 `owns.files` 互不重叠，可放进 Tide 多路并发布局；
3. **单域应用 + 汇合门禁**：`applyPatternTransitionDomain` 负责单域的 pin 升级、模块脚手架物化、受管 contract/manifest 重写与平台能力模块证据登记；跨域门禁与共享 map 由 integrator 串行收口。

## 2. 使用方式

```bash
# 1) 查看某个范式的跨域过渡计划（默认人类可读；加 --json 输出机器可读 packet）
node scripts/domain-pattern-transition.mjs plan \
  --pattern retrieval-catalog --from 0.4.0 --to 0.5.0 --max-slots 18

# 2) 只规划单个领域
node scripts/domain-pattern-transition.mjs plan \
  --pattern retrieval-catalog --from 0.4.0 --to 0.5.0 --domain education --json

# 3) 单域 dry-run（默认不写盘）
node scripts/domain-pattern-transition.mjs apply \
  --domain education --pattern retrieval-catalog --from 0.4.0 --to 0.5.0

# 4) 单域落盘（升级蓝图与对照表 pin、物化 ability-kits 骨架、写实现证据）
node scripts/domain-pattern-transition.mjs apply \
  --domain education --pattern retrieval-catalog --from 0.4.0 --to 0.5.0 --write

# 5) 校验能力组装清单 / pack 语义引用
node scripts/domain-pattern-transition.mjs validate-abilities
```

CLI 也登记为 `npm run domain-pattern:transition -- plan ...`。

## 3. 多路并发与串行整合规则

- **可并行（每域独占）**：`product-blueprints/<domain>.yaml`、`domains/<domain>/pattern-modules/<patternId>/**`、`verification/bindings/<domain>.yaml`；
- **只串行（integrator 独占）**：`docs/domain-patterns/domain-pattern-map.yaml`；工作包严禁改共享 map；
- **槽位**：默认 18 槽（与 Tide 保持 18 并发一致）；包数超过槽位时按 `slots.batches` 分批；
- **汇合门禁**：`check-domain-patterns --strict`、`check-platform-capabilities`、`check-domain-pattern-modules --run`、`domain-orchestration verify --all --strict`、`tide-verification validate`；
- **发布纪律**：0.5.0 以 `draft` 形态试点；全部 17 领域迁完并通过门禁后，才把 5 套业务范式 0.5.0 的 `status` 提升为 `active`。

## 4. 0.5.0 范式内容与试点状态

- 5 套业务范式新增 `0.5.0`（`analysis-workbench` / `execution-tooling` / `retrieval-catalog` / `surface-entry` / `transaction-fulfillment`，status=draft）：
  - 新增模块 `ability-kits`（uses `ability-composition`）；
  - 平台能力注册表新增 `ability-composition`（`lib/ability-composition.js`）；
  - 新增验收门 `ability-composition`（复用 `platform-bindings` 检查 kind）；
  - 提供 `0.4.0 → 0.5.0` 迁移说明。
- 引擎约束：
  - `latestVersionsOf(..., { activeOnly: true })`：draft 不触发「behind」误报，9 个「落后」告警不会因草案产生；
  - `domain-orchestration` 的 pin 检查改为 `*@>=0.4.0`，0.5.0 仍满足编排约束；
  - `planModuleScaffold` 支持显式 `pin` 覆盖，便于 dry-run 预演目标版本缺失/陈旧模块。
- 试点：`education` 已迁到 `retrieval-catalog@0.5.0`（draft）：
  - `verifyDomainPattern(education)`：10/10 门 pass（含 `ability-composition`），模块 11/11 implemented；
  - 蓝图版本 15、harvest/contract/manifest 均按 0.5.0 重写，`ability-kits` 模块证据绑定 `lib/ability-composition.js`；
  - `check-domain-patterns --strict` 通过（仅一条 `BLUEPRINT_PATTERN_DRAFT` 提示），模块证据巡检 176/176 implemented。
- 剩余 16 领域工作包见 `docs/domain-patterns/transitions/ability-composition-0.5.0-plan.md` / `.json`（`domain-pattern-transition-batch/v1`，16 packet / 1 批 / 18 槽，`owns.files` 互不重叠）。

## 5. 能力组装契约（lib/ability-composition.js）

- `validateAbilityComposition(manifest, { root })`：`contract`（input/output/boundary）必需；`toolkit` / `components` / `dashboards` 可选交付面；校验重复 id、入口文件与 tests 证据存在性；声明多个交付面但未声明 `host_mount` 时给 warning；
- `parseAbilityRef` / `satisfiesAbilityRange` / `resolveAbilityReferences`：支持 `abilityId@range` 与 `{id, range}`，范围语法支持 `= ^ ~ >= > <= <` 与空格 AND；缺失返回 `ABILITY_NOT_FOUND`，不兼容返回 `ABILITY_RANGE_MISMATCH`；
- `loadAbilityManifests` / `validatePackAbilityReferences`：扫描 `abilities/**/ability.json` 与 `packs/*/manifest.json` 的 `abilityRefs`；
- 测试：`lib/ability-composition.test.mjs`，绑定在 `verification/bindings/ability-layer.yaml`（`us-ability-composition-paradigm` 的 3 个场景）。

## 6. 相关文件

- `lib/ability-composition.js`、`lib/domain-pattern-transition.js`、`scripts/domain-pattern-transition.mjs`
- `lib/domain-pattern.js`（draft 感知的 latest、draft pin 提示、diff 不回退）
- `lib/domain-orchestration.js`（pin >=0.4.0 兼容）
- `docs/domain-patterns/patterns/*@0.5.0.yaml`（5 份 draft）
- `docs/domain-patterns/platform-capabilities.yaml`（v1.2.0，ability-composition）
- `docs/domain-patterns/transitions/ability-composition-0.5.0-plan.{md,json}`
- `product-blueprints/ability-layer.yaml`（v15，`us-ability-composition-paradigm`）
- `verification/bindings/ability-layer.yaml`（3 条场景绑定）
