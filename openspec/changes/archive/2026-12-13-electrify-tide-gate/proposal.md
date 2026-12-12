# Proposal

## Why

tide 台账全量实证（38 任务 / 34 次 gate 求值，`~/.facet/tide.db`）：**gate 有史以来 0 次 pass**。任务台账 36 ready + 1 blocked + 1 offered，0 done。

逐检查项统计：

| 检查项 | 状态分布 | 根因 |
|---|---|---|
| `ci` | **unknown 34/34** | `server/tide-dispatch.js:301-313` 只有两条构造路径：`TIDE_CI_VERDICT_FILE`（**全仓无写入方**，仅测试/probe 读取）或 `githubSlugOf(task.repo)`——task.repo 是 gitee 私有仓本地路径（`/Users/chengsishi/finddata/paas-tide`），正则只认 `github.com[/:]`，恒 null。CI 实际跑在 GitHub 公开镜像 `FindDataTechnology/platform`，但桥不存在 |
| `file-whitelist` | unknown 33, pass 1 | change-bound 任务越界一律 unknown（`server/tide-gate.js:112-113`，ce95a2e90 有意设计）；且白名单推导 `scripts/tide-run-backlog.mjs:242` 用正则扫 .md 全文，从 prose 抓出 `Next.js`/`index.d.tsx`/`package-lock.ts` 等垃圾路径（`variants()` 还会把 `.ts` 扩充成 4 种扩展名），worker 合法改动几乎必越界 |
| `acceptance` | pass 34/34 | 健康 |
| `openspec` | pass 33, fail 1 | 健康（那 1 fail 是真发现：任务号重复） |

**合取语义澄清**：gate 任一检查 unknown 则整体 unknown，所以当前 33/34 的直接断点是 `ci`。file-whitelist 噪声不是「0 次 pass」的充分原因，但**修完 CI 桥后它就是下一个瓶颈**——change-bound 任务仍会因白名单噪声越界 unknown。三条须按序处理，缺一条 gate 仍无法产出 pass。

`wire-tide-gate-verdict-into-settle` 把「done 只能由 gate 产生」接通了；本变更把 gate 本身通电，使之在真实环境里**能够**产出 pass。

## What Changes

1. **CI 桥（A 方案）**：dispatcher 解析 CI 判据时，先尝试 `git remote get-url github`（本仓 `github` remote = `git@github.com:FindDataTechnology/platform.git`）得 slug，失败回退既有 `githubSlugOf()`；slug + baseSha 齐备 → `buildGithubCiProbe`。附一条本机可测单测：构造带 github remote 的临时 git 仓 → slug 解析出。
2. **白名单推导质量**：`whitelistFor()` 只从 code fence 与显式文件清单段落抓路径，不扫 prose；`variants()` 的 `.ts` 扩展到 `.ts/.tsx/.js/.jsx` 限定在明确路径形态（带目录分隔或已知扩展名上下文），抑制 `Next.js` 类误抓。
3. **change-bound 的 file-whitelist 判定改 pass-with-note**：有 `changeId` 的任务越界 → `pass`，证据里写明越界文件列表（供人看，不再阻塞）；无 changeId 的 plain card 仍硬判 `fail`。理由用实测：33/34 change-bound 任务越界——实现面不可预枚举是常态，四柱（convergence + CI + openspec + tasks.md 打勾）才是交付判据。

## Capabilities

### New Capabilities

- `tide-gate-electrification`: tide 确定性 gate 在真实环境产出 pass 的完整条件——CI 判据从 GitHub 公开镜像桥接、白名单推导的信噪比、change-bound 越界的 pass-with-note 语义，以及三者叠加后的「本机可复现 pass」验收。

### Modified Capabilities

（无——`tide-verified-completion` 仍停留在 `wire-tide-gate-verdict-into-settle` 的未归档 delta 中，主 specs 里尚无该能力，故对它的语义变更以本 change 新能力内的要求表达；两 change 按序归档时以本 change 的 pass-with-note 为准。）

## Impact

- 代码：`server/tide-dispatch.js`（CI probe 构造回退链）、`scripts/tide-run-backlog.mjs`（whitelistFor 正则收窄 + variants 限定）、`server/tide-gate.js`（change-bound 越界语义）。
- 测试：`server/tide-gate.test.js` / `scripts/test-tide-gate-wire.mjs` 增 pass-with-note 与 remote 解析用例；负例自证（无 github remote → 仍 unknown；plain card 越界 → 仍 fail）。
- 数据：无 schema 变更；`task_events` 的 `task.gate` 记录中 file-whitelist 越界证据结构不变（status 变 pass，evidence.outside 保留）。
- 验收（真实数据）：修后在现有 36 条 ready 任务中任选一条 re-gate，若 CI 桥命中（该 sha 在公开镜像有绿 run）+ 白名单无越界 → 出现历史上第一个 `verdict: "pass"`；台账查询可验证。
- 与在途关系：`wire-tide-gate-verdict-into-settle`（已归档侧）的接线不动；本变更只补判据来源与判定语义。`finddata-40` 可直接先落 CI 桥 20 行（不等完整流程），whitelist 语义变更走本 change。
