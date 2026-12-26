## ADDED Requirements

### Requirement: Context pack 访问日志账本

系统 SHALL 在共享 PostgreSQL（5432）facet 库提供 `collab_context_pack_access` 表（schema `collab-context-access/1`），记录 `access_id`（主键）、租户、叙事、pack 版本、token 预算/估算、`trimmed`、`within_budget`、format、source、actor、session/task、role、harness、profile、standards、metadata 与 created_at，并建立 tenant/time、narrative/time、session/time 索引。重复写入同 `access_id` MUST 幂等且不新增行；列表读取 MUST 按租户隔离；不提供 SQLite 回退。

#### Scenario: 访问记录幂等落库且跨租户隔离
- **WHEN** 记录一次合法 context pack 访问并重复记录同一 `access_id`，再以另一租户按窗口读取访问列表
- **THEN** 首次返回 `recorded:true` 且 `access_id` 符合 `cpa:<24hex>`；重复回放返回 `recorded:false, duplicate:true` 且表内不新增行；另一租户读取为空

### Requirement: 访问日志记录永不阻断上下文加载

访问日志记录 MUST 为 best-effort：存储抛错或 pack 非法 MUST NOT 改变 context pack 的返回码、内容或字节稳定性，HTTP JSON 响应 MUST NOT 在记录失败时附带成功的 `contextAccess`。

#### Scenario: 日志存储失败仍返回完整上下文包
- **WHEN** 访问日志存储 `record()` 抛错时调用 `GET /api/work-narratives/:id/context`
- **THEN** 响应仍为 200 且上下文包完整、`ok:true`；响应不含 `contextAccess`

### Requirement: 上下文预算合规率

`context_budget_compliance_rate` MUST 按窗口内 `within_budget=true` 的访问数 ÷ 全部访问数计算；无访问 MUST 返回 `value:null, reason:"no_context_pack_access"`；`sourceCounts` MUST 含 accesses/withinBudget/overBudget/trimmed。

#### Scenario: 裁剪超预算计入不合规
- **WHEN** 窗口内 4 条访问日志中 3 条未超预算、1 条被裁剪且超预算
- **THEN** 指标值为 0.75，分子 3、分母 4，`sourceCounts.trimmed=1`、`overBudget=1`

### Requirement: 上下文加载率与北极星代理口径

访问日志缺失时 `context_pack_load_rate` 与 `north_star_continuation_success_rate` MUST 显式 `value:null, reason:"context_pack_access_log_unavailable"`。有日志时加载率 MUST 以 work_tasks id、work_* 事件 `meta.taskId` 与访问会话的并集为合格会话集合并标注 partial；北极星 MUST 按叙事+会话取窗口内最早访问为机会，访问后 24h 内同叙事出现进展事件且 pack 版本非空才算成功，并标注 partial 与 24h note。

#### Scenario: 加载率与北极星代理来源计数可核对
- **WHEN** 窗口含 4 条访问日志、2 个任务会话（其中 1 个与加载会话关联）、3 个加载会话与 2 次 24h 内进展事件
- **THEN** 加载率为 0.75 且 `sourceCounts` 含 taskSessions=2、loadedSessions=3、linkedLoads=1、unlinkedLoads=2、qualifiedSessions=4；北极星分子 2 分母 3 值 0.666667、`traceable=2`、`dataQuality.status=partial`

### Requirement: 标准引用扫描来源与去重

系统 SHALL 扫描窗口内叙事 `metadata.standards`、事件 `meta.standards`/standard 类事件 `meta.standardId+version`/`refs` 的 `standard:` 前缀/`evidence` 中 kind 含 standard 的条目以及访问日志 `standards`。同源引用 MUST 按 standardId 去重且显式版本优先于无版本；扫描源计数 MUST 区分 narrativeRefs/eventRefs/contextPackRefs。

#### Scenario: 多源引用去重并分源计数
- **WHEN** 窗口内叙事、4 条事件与 2 条访问日志各含标准引用（其中同源重复引用同一标准）
- **THEN** 扫描后总引用数为去重后的 7，`sourceCounts` 为 narrativeRefs=1、eventRefs=4、contextPackRefs=2

### Requirement: 标准引用解析与漂移计数

无版本引用在标准状态 effective/active/approved 且 `activeVersion` 非空时 MUST 算已解析；显式版本与 `activeVersion` 相等或 ≥8 位哈希前缀等价（忽略 `sha256:` 前缀）MUST 算已解析；指向已知非 active 版本 MUST 计入 `standard_drift_count` 且算未解析；未知标准/版本算未解析；无扫描源 MUST 为 `reference_scan_unavailable`；有源无引用时解析率 `value:null, reason:"no_standard_references"`、漂移数为 0。

#### Scenario: 生效版本、旧版本漂移与未知引用分别计数
- **WHEN** 扫描 7 条引用（含生效版本、哈希前缀、无版本、旧版本和未知标准）
- **THEN** `standard_reference_resolution_rate` 为 5/7=0.714286；`standard_drift_count` 为 1 且 `driftSamples[0].reason="non_active_version"`
