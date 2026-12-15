---
stories: [us-tide-role-handoff-carries-context]
---

## Stories

- us-tide-role-handoff-carries-context — 岗位交接带上下文：判词回流/交付摘要/会话交接

# Proposal: tide-role-memory-scope — 每岗位独立记忆与知识库读取范围

> 用户 2026-12-15：「永忆和知库要能让不同的 agent 只能看到和检索他需要的信息，
> 给每个岗位配备独立的记忆和知识库，然后在交接或者管理机制的时候向岗位开放
> 对应的读取范围和权限」。

## Why（底座已备、接线缺位，2026-12-15 实测）

**永忆底座本来就有分区与授权模型**（fd-memory v2，add-memory-scopes-and-cluster-sharing）：
- 命名空间非层级隔离：`d/<packId>/<agentId>`=成员私有 project、`d/<packId>`=pack
  shared；member token 不能经 pack 授权读到兄弟的私有 project（src/auth.ts:83-95 实测）。
- 授权模型：grants = (token, scope_kind∈{agent,pack,owner}, mode∈{r,rw})；
  `token mint --kind agent --namespace d/<packId>/<agentId>` 铸成员令牌（CLI 实测在 README:74-90）。
- handoff 工具已带 `target:'own'|'shared'` + `to_agent` 参数面。

**缺的三层全在 tide 侧**：
1. **岗位没有身份**：七岗位共享同一个 `${YONGYI_TOKEN_CLAUDE_CODE}`（.claude.json 实测），
   pack member 隔离形同虚设——任何岗位写入都可以被任何岗位读到。
2. **知库检索不分域**：`lib/context-priming.js` 的 facts/docs 检索对所有岗位用同一
   白名单（无 path 过滤）——implementer 拿到审核域的判据讨论，verifier 拿到与判据
   无关的实现细节，噪声稀释 signal。
3. **交接没有收放**：handoff 文件（tide-role-handoff C 层）落 change 树后所有岗位
   可读；「向岗位开放对应读取范围」没有机制面——哪些交接面向哪些岗位开放全凭自觉。

## What（三层，各自可独立裁决）

### A. 岗位身份：每岗位独立令牌与 member project

- lane 启动时按 role 解析令牌：`TIDE_ROLE_TOKEN_<role>` 环境变量优先；未设时
  回落到共享令牌并在 prompt 里明示「共享身份：本岗位写入对其他岗位可见」（不静默）。
- 岗位↔namespace 映射为数据：`fleet-packs/tide/tide-coding-roles/memory-scopes.json`
  （role → {project: d/tide-coding-roles/<role>, sharedGrants: [...]}）。
- 铸造脚本 `scripts/mint-role-tokens.mjs`（幂等，输出到 ~/.facet/role-tokens.json，
  不进仓）。

### B. 知库检索分域：context-priming 按岗位路径白名单

- `primeContext` 增 `roleScope`：implementer→实现域（facts/memory 中实现纪律类、
  docs/adr、change 树）；reviewer→判据域（acceptance 写作、判据缺陷类型学、
  review 事故）；verifier→证据域（CI/快照/flake、regate、探针）；proposer→蓝图域；
  steward→合并域。白名单为数据文件（`memory-scopes.json` 的 knowledgePaths）。
- 未知 role 回落全库（不回落到空——「判不出方向」不是「不给资料」）。

### C. 交接收放：handoff 与记忆读取范围按岗位开放

- 交接文件（handoff-*.md）头部写 `audience: [role...]`（默认全部）；下游岗位
  prompt 只注入 audience 含自己的交接（不匹配的不注入，但路径在台账可查）。
- 跨岗位 handoff（fd-memory `target:'shared'` + `to_agent`）由 runner 在 settle
  时按 memory-scopes.json 的 sharedGrants 决定写不写共享区（list 为空=只写 own）。

## 验收判据

1. A：两个岗位令牌分别写入 own 区后，用 B 岗位令牌 query 不到 A 的 own 区条目
   （真令牌、真 server；共享令牌回落时 prompt 含明示行）。
2. B：同一 change 的 implementer vs reviewer prompt 的「先验知识」节条目集合
   不同，且各自条目全部命中本域白名单路径（真库检索断言）。
3. C：audience 不含 verifier 的 handoff 不出现在 verifier prompt；`TIDE_MEMORY_SCOPE=0`
   时行为与现役字节等价（全库、全部交接——回滚开关）。
