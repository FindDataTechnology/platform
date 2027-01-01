# 资产耐久性契约：规范锁 + 产物缓存（Spec Lock & Artifact Cache）

> 状态：已生效（2027-01-01，ADR-0039）
> 代码：`lib/asset-durability.js`、`scripts/durability.mjs`
> 策略与锁：`config/durability/policy.json`、`config/durability/spec-lock.json`
> 测试：`lib/asset-durability.test.mjs`

## 1. 一句话

**规范层只能发新版本，不能原地改写；实现与产物是可再生产物，只按锁定规范重建受影响的部分；事实只追加。**

这把「范式变更」从一次全仓人工对齐，变成一次**内容寻址的增量重建**：改一份规范 → 算出受影响领域 → 只重建 stale 的受管产物 → 其余保持 cache hit；同版本改写规范会被直接拦下。

## 2. 四类资产

| 类 | 例子 | 变更方式 | 谁可以改 |
| --- | --- | --- | --- |
| `spec` 规范资产 | `docs/domain-patterns/patterns/*.yaml`、`abilities/**/ability.json`、`product-blueprints/*.yaml`、平台能力注册表/范式对照表 | `new-version`：新版本文件、或抬 `version` + 历史记录；发布后不可原地改写 | 人或强 AI 提议 → diff/评审 → 新版本 |
| `fact` 事实与证据 | `domains/*/pattern-modules/**/implementation.json`、验收/执行事实、训练导出 manifest | `append-only`：只追加不覆盖；可从事实重算视图 | 运行时/验收/训练管道 |
| `artifact` 可再生产物 | 受管生成的 `contract.mjs` / `manifest.mjs`、模块 README、toolkit/components/dashboards 实现、页面、文档教程 | `rebuild`：从锁定规范整份重建；受管文件带 `@generated-by` 标记与写保护 | 确定性构造器、强 AI（在规范内） |
| `derived` 派生视图 | Ability portfolio 快照、看板、报告、训练行导出 | `recompute`：从规范/事实重算，不作为事实源 | 任意读模型/脚本 |

判断口径只有一个问题：

> **改它，会不会改变「能力是什么」「模型训练/评测对齐哪个版本」「对外承诺」？**
> 会 → `spec`；不会、只是实现/呈现 → `artifact`/`derived`；是发生过的事实 → `fact`。

## 3. 规范锁（Spec Lock）

`durability lock --write` 对所有版本化规范计算**语义摘要**（YAML/JSON 解析 → canonical JSON → sha256；注释/缩进变化不算改动），写入 `config/durability/spec-lock.json`。

`durability check` 的判定：

| 情况 | 结果 | code |
| --- | --- | --- |
| 同 `id@version` 的范式文件内容变了 | 失败 | `IMMUTABLE_SPEC_MUTATED` |
| Ability/蓝图同 `version` 改了内容 | 失败 | `SPEC_VERSION_NOT_BUMPED` |
| 版本被回退 | 失败 | `SPEC_VERSION_DOWNGRADED` |
| 已锁定规范被删除 | 失败 | `LOCKED_SPEC_REMOVED` |
| 新增范式版本 / 抬了版本 | 提示（`--strict` 才升级为错误） | `UNLOCKED_SPEC` / `SPEC_VERSION_ADVANCED` |

`durability lock --write` 是显式的重锁动作；`schema`/policy/规范内容变化会反映在 lock diff 里，进代码评审。

## 4. 产物缓存（Artifact Cache）

- 复用既有 `domain-pattern` 的 `planModuleScaffold` / `applyModuleScaffold` 与 `checkManagedWrite` 写保护；不造第二套生成器。
- `durability plan` 按领域计算内容 key：`generator + domain + pin + patternDigest + blueprintDigest`；现状分 `fresh` / `stale` / `blocked` / `exempt`，并检测旧范式或旧版本留下的孤儿受管产物。
- `durability rebuild --write` **只重建 stale/missing 的领域**；没有变化的领域零写入（cache hit）。receipt 带 `cacheKey`、写入文件、`outputsDigest`、重生前后状态。
- 当前基线（2027-01-01）：**475 个受管文件** = 104 spec + 176 fact + 193 artifact + 2 derived；**102 条版本化规范已锁定**；89 个受管生成文件全部有归属一致的生成标记；**17/17 领域 100% cache hit，0 待重建，0 孤儿产物**。

## 5. Ability 规范层 vs 实现层

`abilitySpecDigest(manifest)` 只对语义规范投影取摘要，去掉仅表示实现绑定/留证的键（`entry` / `tests` / `evidence` / `source` / `files` / `artifactDigest` 等）以及 `version` / `compatibility` 等生命周期键。`classifyAbilityChange(prev, next)` 给出判定：

| 变更 | 判定 | 结果 |
| --- | --- | --- |
| 同版本、内容有变 | `in-place-mutation` | 拒绝 `IMMUTABLE_VERSION_MUTATED` |
| 版本上升、语义摘要不变（只换实现/入口/测试证据） | `implementation-regeneration` | 允许，发新版本；`trainingImpact=same-spec-new-version` |
| 版本上升（minor/patch）、语义摘要变化 | `spec-change` | 允许，发新版本；`trainingImpact=new-spec-version`，需谱系评审 |
| major 变更且未声明 `compatibility.breaking=true` | `spec-change` | 拒绝 `BREAKING_CHANGE_UNDECLARED` |
| major 变更且已声明 breaking | `breaking-spec-change` | 允许；旧版本与旧训练样本不改写 |
| 版本回退 / Ability id 改变 | `version-downgrade` / `identity-change` | 拒绝；rename 走 append-only 谱系 |

命令：

```bash
node scripts/durability.mjs ability-change --from old-ability.json --to new-ability.json
```

含义：**重新生成实现是被允许且常态化的**，但只要涉及 Ability 规范或已发布版本，就必须以新版本进入，训练样本继续用 `id@version@digest` 与 `spawn_execution_id` 对齐，旧版本永不被重写。`skills` 正文、`contract`、MCP/权限、工具 schema 都在规范投影里，不会被当成普通可再生产物。

## 6. 命令与退出码

```bash
node scripts/durability.mjs inventory [--verbose] [--json]   # 资产四类盘点
node scripts/durability.mjs lock [--write] [--json]          # 构建/写入规范锁
node scripts/durability.mjs check [--strict] [--json]        # 规范锁 + 产物边界 + 缓存状态；违规退出 1
node scripts/durability.mjs plan [--domain <id>] [--verbose] [--json]  # 增量重生计划
node scripts/durability.mjs rebuild [--domain <id>] [--write] [--receipt <file>] [--json] # 默认 dry-run
node scripts/durability.mjs ability-change --from a.json --to b.json [--json]
```

`npm run durability` / `npm run check:durability` / `npm run test:durability` 提供同样的入口。

## 7. 和训练、技术选型的关系

- **训练对齐**：`ability/1` 发布后不可变；`ability_versions.digest`、`ability_relations` 的 append-only 谱系、`ability_spawn_executions` 的挂载快照（含 `promptDigest` / `abilityPromptRenderer`）和 `bench_obs` 的 `ability.snapshot` / `ability.relation` / `ability.spawn_execution` 都依赖稳定的 `id@version@digest`。本机制把「实现重建」与「规范变更」在入口就分开，避免 AI 重生成时悄悄改掉规范坐标。
- **技术选型**：`platform-capabilities.yaml`、`ability/1` 对象模型、prompt renderer、训练导出契约属于 `spec`（governed/版本化），变更要显式评审；组件库、页面、dashboard 源码与生成物属于 `artifact`，可以在锁定规范下替换。
- **成本控制**：范式演进时只重建受影响领域/产物；日常探索改实现不会触发规范锁失败；只有真正改规范才需要 `ability-change` + 新版本。

## 8. 当前边界与下一步

- 目前 `artifact` 缓存覆盖 **domain-pattern 受管产物 + 模块 README**，`derived` 覆盖 Ability portfolio 快照；其它目录可通过向 `config/durability/policy.json` 加规则扩展，不需要改代码。
- 还没有把 `durability check` 设为 CI 硬门（等锁文件随首个提交稳定后再接）；`check --strict` 可直接用于发布门。
- 下一步：把存量项目的 Ability 规范抽取（`contract` / skills / 验收场景）作为 `spec` 新版本纳入锁，再让 AI 在锁内重生实现并用 `ability-change` 判定；不直接重写历史版本。
