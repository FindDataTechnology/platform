# Design

## Context

见 proposal.md — Why。三条实证决定实现形状：

- `~/.facet/tide.db` 全量 34 次 gate 求值：`ci: unknown 34/34`、`file-whitelist: unknown 33 / pass 1`、`acceptance: pass 34/34`、`openspec: pass 33 / fail 1`；台账 38 任务 0 done。
- `server/tide-dispatch.js:301-313`：`probes.ci` 只有 `TIDE_CI_VERDICT_FILE`（无写入方）与 `githubSlugOf(task.repo)`（gitee 路径必 null）两条路径。
- 本仓 `git remote -v`：`gitee → fd-craw-private`（任务派发面），`github → FindDataTechnology/platform`（公开镜像，CI 实际运行处）。桥的两端都存在，中间 20 行代码不存在。
- `scripts/tide-run-backlog.mjs:242`：白名单用 `/[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.(js|mjs|...)/g` 扫 .md 全文，`variants()`（228-238）把每个 `.ts` 扩充成 4 扩展名——散文里的 `Next.js` 会产 4 条垃圾。
- `server/tide-gate.js:112-113`：change-bound 越界 → `unknown`（ce95a2e90 有意设计：「实现型 change 合法改面不可预枚举」）。
- gate 合取语义（同文件 162-164）：任一 `fail` → `block`；否则任一 `unknown` → `unknown`；全 pass 才 pass。**故当前 33/34 的直接断点是 ci；whitelist 是修完 ci 后的下一个瓶颈。**

## Goals / Non-Goals

**Goals:**
- gate 在真实台账上可产出 `pass`（至少一条真实记录落账）
- CI 判据来源有回退链且每层可单测
- 白名单推导具备信噪比（散文零误抓，代码块与清单全收）
- change-bound 越界不再阻塞交付，但证据保留可查

**Non-Goals:**
- 不改「done 只由 gate 产生」的语义（wire-tide-gate 已定，不动）
- 不改 acceptance/openspec 两项判据
- 不做 CI verdict 文件写入方（A 方案用 remote 解析绕开；文件路径保留为优先级最高）
- 不重写 gate 的四态合取语义
- 不为 plain card 放水（越界仍 fail）

## Decisions

### D1 CI 桥用 remote 解析回退链，不加新 env

**选择**：`probes.ci` 构造顺序 = `TIDE_CI_VERDICT_FILE`（若配置）→ `githubSlugOf(repo)`（URL 形态）→ 新增 `githubSlugFromRemote(repo)`：`git -C <repo> remote get-url github` 成功则取 owner/name。

**理由**：本仓两端都在（gitee 写、github 读），20 行内闭环；无需外部进程写 verdict 文件。测试可构造临时 git 仓带 github remote。

**备选**：让快照/镜像管道写 `TIDE_CI_VERDICT_FILE` —— 需要新写入方 + 文件生命周期管理，比 remote 解析重；作为将来增强保留。

### D2 白名单扫描改为「块内 + 清单行」双通道

**选择**：`whitelistFor()` 先按行切分，状态机跟踪 code fence 开合；fence 内匹配反引号路径或裸路径；fence 外仅收「`- `/`* `/`1. ` 开头且含 `/` 或已知扩展名的行」。`variants()` 的扩展名扩充仅对「含目录分隔符」的路径生效。

**理由**：change 文档的文件清单天然在 Impact 段、tasks 条目、code fence 中；散文提到 `Next.js` 这类框架名不该进白名单。

**备选**：正则在 prose 里加停用词表 —— 不可靠（框架名无穷）；维护成本高。

### D3 change-bound 越界改 pass-with-note，plain card 不动

**选择**：`server/tide-gate.js:112-115` 分支改为——changeBound && outside>0 → `pass`，reason 写 `N path(s) outside derived scope — recorded, not blocking`，evidence 保留 `outside`；非 changeBound 保持 `fail`。

**理由**：34 次求值 33 次 change-bound 越界是常态，实锤证明「实现面不可预枚举」。交付判据由四个检查中的其余三个 + convergence + tasks.md 打勾承担；白名单降为「证据记录」。**这是四个检查里的一个语义收窄，须显式承认。**

**备选**：直接删 file-whitelist 检查 —— 过度，plain card 仍需要它防越权改动；pass-with-note 保留观测价值。

### D4 验收 = 台账里出现第一条真实 pass

**选择**：完成判据不是「测试绿」，而是 `task_events` 查询出现 `verdict: "pass"`。在现有 36 条 ready 任务中，对一条 CI 已绿的（如 facet-components 的 baseSha 在平台镜像有 run）手动 re-gate。

**理由**：符合工作区约束 `criterion-must-fire-on-real-data`——判据必须在真实数据上触发过。本地单测只是辅助，落账的 pass 才是证据。

**备选**：只做单测 —— 绿测试不是证据。

### D5 与 wire-tide-gate 的关系：补充而非修改

**选择**：本 change 不改 `tide-verified-completion` 的 delta（未归档），语义变更以新能力 `tide-gate-electrification` 的要求表达；两 change 按序归档，后者生效。

**理由**：对未进主 specs 的能力用 MODIFIED 会被 openspec 归档拒绝（实测两例：web-design-primitives / web-shell-kit）。保持两 change 各自 ADDED，归档时自然合并。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| github remote 在部分任务仓不存在（worktree / 裸克隆） | 回退链第三层失败 → unknown（不伪造 pass）；测试覆盖「无 remote 仍 unknown」负例 |
| 公开镜像的 CI run 对 gitee 侧的 baseSha 可能尚未对应（快照有滞后） | probe 返回 `unknown` 并 reason 写明「no CI run for commit X yet」；不强求首日就有 pass——先让机床转起来 |
| pass-with-note 收窄了一个检查的语义 | proposal/design 显式记录；plain card 保留 fail；evidence.outside 供审计 |
| 白名单推导收窄后可能漏收真文件 → 越界更多 → 噪声更多 | 打 pass-with-note 后不再阻塞；且 D2 的清单行通道覆盖 Impact/tasks 两大来源 |
| 改 gate 的判定可能影响依赖它的下游（e9 的 probe-tide-gate 四态） | probe 的 exit code 语义不变（pass/fail/unknown/error）；只看 verdict 分布 |

## Migration Plan

1. **CI 桥**（20 行）：`server/tide-dispatch.js` 加 `githubSlugFromRemote()`；顺序接入。finddata-40 可直接落，不等完整流程。
2. **白名单推导**：`scripts/tide-run-backlog.mjs` 的 `whitelistFor()` 重写扫描器（块内/清单行）；成本约 60 行。
3. **gate 语义**：`server/tide-gate.js` 的 file-whitelist 分支改 pass-with-note；改测试期望。
4. **测试**：`tide-gate.test.js` 增 pass-with-note 正负例；`tide-run-backlog` 测试加散文/代码块/清单三类夹具；`tide-dispatch` 测试加 remote 解析与负例。
5. **验收**：三处落齐后，`node scripts/probe-tide-gate.mjs` 对一条真实 ready 任务求值；`task_events` 出现首条 `verdict: "pass"`。
6. 归档后 `wire-tide-gate-verdict-into-settle` 与 `electrify-tide-gate` 顺序归入主 specs。

## Open Questions

无——三件事的边界均在上述 decision 中定死。finddata-40 负责 CI 桥的提前落地（它已确认今晚可做）。
