# ADR-0039: 资产耐久性契约——规范锁、事实账本与产物缓存

日期: 2027-01-01
状态: 已接受（用户 2027-01-01 裁决：Ability 规范层长期固定、与模型训练强绑定；实现层可再生产；范式变更要避免高摩擦浪费）

## 背景

`ADR-0038` 把 Ability 升格为可装配能力包（`contract` + 可选 `toolkit` / `components` / `dashboards`），Tide 的领域范式也进入高频演进期。但此前「代码是范式编译产物」的说法过于宽泛，会把两类完全不同的东西混为一谈：

1. **规范层**：`ability/1` 的 `contract` / `skills` / `mcpServers` / `permissions` 等语义字段、领域范式源、领域蓝图与验收判据；它们决定能力是什么、模型看到什么 prompt、训练样本引用哪个 `id@version@digest`。这类资产必须长期稳定、不可原地改写。
2. **实现层与产物层**：toolkit/components/dashboards 的具体源码、页面/布局、受管生成的 `contract.mjs`/`manifest.mjs`、README、派生看板/导出等；它们可以在锁定规范下由 AI 或确定性构造器重建。

如果缺少明确边界，会出现两种浪费：

- **治理过重**：每次范式微调都要求全量人工迁移、逐文件改写或重写全部文档，探索期被规则拖死；
- **治理真空**：AI 或脚本为了「对齐新范式」直接改写已发布规范、技能正文或训练相关契约，污染历史版本与训练数据，事后无法对账。

## 裁决

1. **采用四类资产分层，单一策略文件驱动**
   - `config/durability/policy.json`（schema `asset-durability-policy/1`）把仓库路径归入：
     - `spec` 规范资产：`new-version`，不可原地改写；
     - `fact` 事实与证据：`append-only`；
     - `artifact` 可再生产物：`rebuild`，由锁定规范重建；
     - `derived` 派生视图：`recompute`，从规范/事实重算。
   - 资产类别不是文档约定，而是可执行策略：`inventory` 输出真实计数，`check`/`plan`/`rebuild` 都读取同一份 policy。

2. **规范锁（Spec Lock）**
   - 对版本化规范计算语义摘要（YAML/JSON 解析后 canonical JSON 的 sha256；注释与缩进变化不触发违规，语义改动才触发）。
   - `immutable-file`（领域范式 `id@version` 文件）：已发布文件不得原地改写，只能新增版本文件。
   - `ability-version` / `blueprint-version`（带 `version` 字段的规范）：内容变化必须抬版本；同版本改内容报 `SPEC_VERSION_NOT_BUMPED`，回退版本报 `SPEC_VERSION_DOWNGRADED`，删除已锁定规范报 `LOCKED_SPEC_REMOVED`。
   - 新版本/新规范默认作为 info `UNLOCKED_SPEC` / `SPEC_VERSION_ADVANCED` 提示，不阻塞日常迭代；`--strict` 才将其升级为错误。规范锁文件是唯一的 `config/durability/spec-lock.json`，由 `durability lock --write` 重锁。

3. **产物缓存（Artifact Cache）**
   - 可再生产物复用既有 `domain-pattern` 构造器与写保护契约（`@generated-by` 标记、`checkManagedWrite`），不造第二套生成器。
   - `durability plan` 按领域计算内容 key（`domain + pin + patternDigest + blueprintDigest + generator`），通过 `planModuleScaffold` 判 fresh/stale/blocked，并检测旧范式/旧版本留下的孤儿受管产物。
   - `durability rebuild --write` 只重建 stale/missing 的受管文件；其他领域/文件保持 cache hit；该命令复跑一次 0 写入。输出 receipt 带 `cacheKey`、`outputsDigest`、重生前后的领域状态。
   - 这是「范式变更的构建缓存」：范式源改动后只影响依赖它的领域产物；未受影响的不重写，不为对齐范式做全仓大爆炸。

4. **Ability 规范层与实现层分离判定**
   - `abilitySpecProjection(manifest)` 去掉仅表示实现绑定/留证的字段（`entry` / `tests` / `evidence` / `source` / `files` / `artifactDigest` 等）与 `version` / `compatibility` 等生命周期字段，得到语义规范投影；`abilitySpecDigest` 对投影取 canonical sha256。
   - `classifyAbilityChange(prev, next)` 是纯函数判定：
     - 同 `version` 内容变化 → `IMMUTABLE_VERSION_MUTATED`（拒绝）；
     - 版本上升、语义摘要不变 → `implementation-regeneration`（允许；作为新版本发布，`trainingImpact=same-spec-new-version`）；
     - 版本上升、语义摘要变化 → `spec-change`（需要新版本与谱系评审）；major 变更未声明 `compatibility.breaking=true` → `BREAKING_CHANGE_UNDECLARED`（拒绝）；
     - 版本回退 / id 变化 → 拒绝。
   - 已发布的 Ability 版本、prompt renderer 版本与执行快照保持不可变；重新生成实现不能原地覆盖旧版本，只能发新版本并保留旧版本与训练样本的坐标。

5. **AI 与 Harness 的分工**
   - 强 AI 可以自由重写 `artifact` 层（实现、页面、受管生成物、文档），负责探索新做法；但每次重生都落在锁定规范内，产出的差异受产物缓存与验证门约束。
   - 弱 AI / 确定性 Harness 负责 `spec lock`、边界检查、`plan`/`rebuild`、写保护、版本与 receipt 生成；不让模型决定「要不要改写规范」。
   - 若实现需要改变规范（contract、skills、工具 schema、权限），必须显式走 `ability-change` 判定 → 新版本 manifest +（如破坏性）`compatibility.breaking` + append-only 谱系，不允许静默修改。

## 直接后果

- 新增 `lib/asset-durability.js`、`scripts/durability.mjs`、`config/durability/policy.json`、`config/durability/spec-lock.json`。
- 新增测试 `lib/asset-durability.test.mjs`：策略分类、规范锁拦截/放行、产物标记归属、按域选择性重建与缓存命中、Ability 变更判定。
- 新增规范说明 `docs/tide/durability-contract.md`，并写入 `docs/tide/development-philosophy.md` 与 `AGENTS.md` 的范式级规则。
- 现有 `domain-pattern` 的受管生成物与 17 个领域 pin 直接成为首期缓存对象；`ability/1` 的不可变存储语义不变，本 ADR 只补齐「语义规范 vs 实现绑定」的判定口径。

## 非目标

- 不把任意业务源码都塞进受管生成器；`artifact` 层的策略规则可按需扩展，但 `spec` 层不能由生成器自动改写。
- 不替代 `ability-store` 的版本不可变门禁、`domain-pattern` 的蓝图 pin/迁移门禁、`artifact-ledger` 或 `bench_obs` 训练导出契约。
- 不建第二套训练平台/构建服务；`durability` 是仓内纯函数 + CLI + 单一锁文件，可被 CI、Tide 工作包和本地 AI 直接调用。
- 不在本 ADR 中把所有存量项目一次性迁完；它先给出「改哪里、不该改哪里、重生成哪些产物」的可执行边界与缓存，再逐域铺开。
