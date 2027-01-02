# Work 领域虚拟归属与多模式调度（work-domain/1）

> 解决的问题：多台机器共同开发时，机器不应被写死成某个领域，也不能只剩“所有机器抢同一批卡”的通用池。领域是一个**虚拟席位**：它声明自己负责哪些模块路径、用哪种调度模式；当前由哪台机器承担，是共享工作账里一条**可随时变更、带审计**的绑定。工作卡只携带 `requires.domain`，每次领取时按最新绑定路由，改归属不需要重启节点或改写卡片。

## 1. 模型

`work-domain/1` 记录保存在工作账本里（Sqlite/JSONL/Memory 的 `domains`，PostgreSQL 的 `work_domains` 表），由 `facet work domain` 管理：

| 字段 | 说明 |
| --- | --- |
| `id` | 领域 id（如 `facet-kernel`、`tide-scheduler`） |
| `title` / `description` | 领域说明 |
| `paths` | 该领域拥有/负责的模块路径 glob（如 `packages/facet-kernel/**`、`facet/cli/work-*.mjs`） |
| `mode` | `owner`（默认） / `pool` / `overflow` |
| `ownerNode` | 当前主归属节点 id，可为空 |
| `memberNodes` | 同领域可共同领取的节点（备份/副手/大领域多机） |
| `overflowAfterMs` | `overflow` 模式下允许其他节点接手的等待阈值 |
| `revision` / `updatedAt` / `updatedBy` / `reason` / `history` | 每次 create/update/assign 的审计记录，历史保留最近 50 条 |

**虚拟归属**的含义：领域 id 是卡片上的稳定身份；`ownerNode`/`memberNodes` 只是这个席位“当前借给哪台机器”，变更只改绑定记录。`history` 记录 from/to，例如：

```text
from: { ownerNode: "node-a", mode: "owner", ... }
to:   { ownerNode: "node-b", mode: "owner", ... }
```

## 2. 调度模式

工作卡仍走现有的能力/项目/资源过滤 + 租约抢占；通过过滤后，如果卡上有 `requires.domain`（且没有显式 `requires.node`），再按共享账本里该领域的**当前绑定**裁决：

- **`owner`（默认，领域常驻）**：只有 `ownerNode` 和 `memberNodes` 能领取。没分配任何人时 fail-closed（`domain_unassigned`），不会静默退回通用池。领域未登记时同样拒绝（`domain_unknown`）。
- **`pool`（共享池，兼容旧行为）**：忽略领域归属，任何满足能力/项目/资源条件的节点都能领取。
- **`overflow`（溢出/救急）**：`ownerNode` + `memberNodes` 优先；只有当已分配节点全部不在线（心跳过期/状态离线），或卡片等待超过 `overflowAfterMs`（默认 5 分钟）时，其他合格节点才可以接手。已分配节点在线且未超时时报 `domain_owner_active`。

兼容规则：

- 显式 `requires.node` 是硬 pin，优先级高于领域策略（保留原来的“钉死一台机器”能力）。
- 没有 `requires.domain` 的卡完全按旧逻辑调度（默认的通用池行为不变）。
- 跨领域的大需求：拆成多张各带自己 `requires.domain` 的卡，用现有 `needs` 依赖边编排先后/并行；同一领域里需要并行的机器用 `memberNodes` 或 `pool`/`overflow`。

## 3. 模块代码怎么处理

1. **按任务分支隔离**：每张卡在各自工作区执行，交付走 `facet-work/<taskId>` 分支，机器之间不共享工作树。
2. **路径归属表**：领域的 `paths` 是代码模块归属的机器可读声明；`facet work domain resolve <path>` 可以查到某个文件属于哪个领域；多个领域匹配时会全部列出，提示需要拆卡或收窄边界。
3. **交付范围门禁**：`integrateGitDelivery` 在合并前检查交付分支相对共享基线的 changed files；如果卡属于某个声明了 `paths` 的领域，任何改动落在 `paths` 之外的交付会被拒绝（`DOMAIN_SCOPE_VIOLATION`，返回 `outside` 列表），规范仓库保持未合并状态，不产生半合并工作树。领域不声明 `paths` 时只做路由、不做代码范围限制。
4. **在飞任务与交接**：改归属不会杀正在跑的任务；当前持有租约的卡继续完成并交付（结果仍归属原任务/分支，历史不丢）。**下一次领取**立即使用新归属，旧的 owner 自动停止拿到新卡（drain 语义）。需要立刻收回某台机器时，直接把 `--owner` 改到新节点或 `--owner none`。
5. **跨领域修改**：不要在别人的领域卡里顺手改别的模块——会被交付范围门禁拦住；正确做法是拆出对应领域的卡，用 `needs` 串起来，或者显式把该路径加进该领域的 `paths`（两者都在审计历史里）。

## 4. 操作

```bash
# 声明领域与初始归属（创建即绑定）
facet work domain set --id facet-kernel --title "FACET kernel" \
  --paths "packages/facet-kernel/**,facet/cli/work-*.mjs" \
  --mode owner --owner node-a --members node-a,node-b \
  --reason "initial domain seats"

# 变更当前归属：下一次领取立即生效，不改卡片、不重启节点
facet work domain assign facet-kernel --owner node-b --reason "handoff"
# 批量/临时让出
facet work domain assign facet-kernel --owner none --members none

# 查看 / 列表 / 路径归属解析 / 删除
facet work domain show facet-kernel
facet work domain list
facet work domain resolve packages/facet-kernel/src/work.js
facet work domain remove facet-kernel

# Goal Loop 目标按领域路由（卡片只带 requires.domain，不再 round-robin 钉节点）
facet goal drive ... --domain facet-kernel
```

`facet work domain ...` 与 `facet work tick/up` 使用同一个 `FACET_WORK_STORE_URL`（PostgreSQL 共享账本），多台节点和 Mac 控制端看到的是同一份归属绑定。

## 5. 旧 bundle 兼容（账本级硬闸）

线上节点可能仍运行不认识 `requires.domain` 的旧 bundle（会把它当未知字段忽略，从而错误地抢领域卡）。因此 PostgreSQL 账本额外安装 `work_task_lease_domain_gate` 触发器：在 `work_leases` 写入任务租约时按 `work_domains` 当前绑定做同样的 `owner`/`pool`/`overflow` 裁决（未知领域/未分配/非归属节点全部拒绝）。即使旧 bundle 自己裸写 SQL 抢租约也会被数据库拒绝。写入 `requires.node` 的硬 pin 卡不受领域闸限制。

`work_domains` 是后加的表：连接 PostgreSQL 账本时，`work-store.js` 会把它的 owner 与表级 `SELECT/INSERT/UPDATE/DELETE` 授权对齐 `work_tasks`（从 `information_schema.role_table_grants` 读取节点角色授权并补齐；非 superuser 无权限时静默跳过）。这样全新 schema 上节点角色（`fleetwork`/`tideworker`）不会因为新表缺授权而整机 tick 失败。注意同步 PG 线协议会把布尔结果返回为 `true`/`"t"`/`"true"` 文本，判定时都要接受。

## 6. 代码位置

- 纯判据/记录校验/路径 glob：`packages/facet-kernel/src/work.js`
  （`normalizeDomainInput`、`buildDomainRecord`、`domainPlacementVerdict`、`matchDomainPath`、`domainsForPath`、`domainScopeVerdict`）
- 共享账本存储与 PG 触发器：`packages/facet-kernel/src/work-store.js`
  （`work_domains` / `domains` 表、`putDomain/getDomain/listDomains/deleteDomain`、`work_task_lease_domain_gate`）
- CLI：`facet/cli/work-commands.mjs`（`facet work domain ...`）
- Goal Loop 适配：`lib/goal-loop-work-adapter.js`（`--domain`、不钉节点的领域卡、实际节点回填、交付 scope 透传）
- 交付范围门禁：`lib/facet-work-git-delivery.js`（合并前 `DOMAIN_SCOPE_VIOLATION`）
- 测试：`test/facet-work-domain.test.mjs`、`test/facet-work-git-delivery.test.mjs`
