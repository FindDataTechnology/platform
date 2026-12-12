# Spec Delta

## Purpose

定义 tide 确定性 gate 在真实环境中产出 `pass` 的完整条件：CI 判据可从 GitHub 公开镜像桥接、白名单推导具备信噪比、change-bound 任务的越界文件以 pass-with-note 记录而不阻塞。三者叠加使 gate 从「结构性 0 次 pass」变为「可实测产出 pass」。

## ADDED Requirements

### Requirement: CI 判据可从 GitHub 镜像桥接

gate 构造 `probes.ci` 时 SHALL 在既有 `TIDE_CI_VERDICT_FILE` 与 `githubSlugOf(repo)` 两条路径之外，增加第三条回退：对任务仓库执行 `git remote get-url github`，成功则取 slug 构造 `buildGithubCiProbe`。三条路径依次尝试，任一成功即用；全部失败时 ci 检查 SHALL 记 `unknown`（沿用现语义，MUST NOT 伪造 pass）。

#### Scenario: gitee 本地仓经 github remote 解析出 slug

- **WHEN** 任务仓库路径为 gitee 克隆（`git remote origin` 指向 gitee），但同仓存在 `github` remote 指向 `git@github.com:FindDataTechnology/platform.git`
- **THEN** dispatcher 解析出 slug `FindDataTechnology/platform`，构造 `buildGithubCiProbe`，ci 检查不再是「CI probe not wired」

#### Scenario: 无 github remote 时保持 unknown

- **WHEN** 仓既无 `TIDE_CI_VERDICT_FILE`、`githubSlugOf` 解析失败、且 `git remote get-url github` 报错
- **THEN** ci 检查为 `unknown`，reason 指明三条路径均不可用

#### Scenario: 有判据文件时优先文件

- **WHEN** `TIDE_CI_VERDICT_FILE` 指向可读的 `{status:"pass"|"fail"}` 文件
- **THEN** 使用该文件，不执行 remote 解析

### Requirement: 白名单推导不扫散文

`whitelistFor()` 的路径提取 SHALL 只在 code fence（``` 块）与显式的文件清单行（以 `-`、`*` 或数字列表开头且包含路径的段落）中进行，MUST NOT 在散文段落里匹配任意形似文件名的 token。扩展名变体扩充（`.ts`→`.tsx/.js/.jsx`）SHALL 仅应用于带目录分隔符或出现在代码块内被反引号包裹的路径。

#### Scenario: 散文中的 Next.js 不被抓

- **WHEN** design.md 散文出现「Next.js」字样
- **THEN** `whitelistFor()` 产物不含 `Next.js`，也不含其扩展变体

#### Scenario: 代码块中的真实路径被抓

- **WHEN** tasks.md 的 code fence 内含 `scripts/tide.mjs`
- **THEN** `whitelistFor()` 产物包含 `scripts/tide.mjs` 及其允许的扩展变体

#### Scenario: 显式文件清单被完整收录

- **WHEN** proposal 中存在「Impact」段落的文件清单（`- server/tide-gate.js` 等）
- **THEN** 全部路径进白名单

### Requirement: change-bound 越界为 pass-with-note

对携带 `changeId` 的任务，file-whitelist 检查在存在越界文件时 SHALL 判 `pass`，并把越界文件列表写入 `evidence.outside` 与 `reason`（人读可见）；该检查 MUST NOT 因越界降级为 `unknown` 或 `fail`。对无 `changeId` 的 plain card，越界 SHALL 继续硬判 `fail`（现语义不变）。

#### Scenario: change-bound 任务越界仍 pass

- **WHEN** 任务带 `changeId: "some-change"`，改动含 `web/src/i18n/zh-CN.json`（不在白名单）
- **THEN** file-whitelist 判 `pass`，`evidence.outside` 含该文件，`reason` 写明「N path(s) outside derived scope — recorded, not blocking」

#### Scenario: plain card 越界仍 fail

- **WHEN** 任务无 `changeId`，改动含白名单外文件
- **THEN** file-whitelist 判 `fail`，与现语义一致

### Requirement: 本机可复现的 pass 验收

三条改动叠加后，系统 SHALL 在现有台账上产出一条真实 `verdict: "pass"`（对一条 CI 绿、验收过、openspec strict 过的任务 re-gate）。验收 SHALL 以 `task_events` 查询为准：`SELECT COUNT(*) FROM task_events WHERE kind='task.gate' AND detail LIKE '%"verdict":"pass"%'` ≥ 1。

#### Scenario: 首条 pass 落账

- **WHEN** 对一条满足全部四检查的任务执行 `node scripts/probe-tide-gate.mjs`（或 conductor 手动触发）
- **THEN** `task_events` 出现 `verdict: "pass"` 记录，台账可见

#### Scenario: 负例自证 — 越界在白名单噪声下不再阻塞

- **WHEN** 构造一条 change-bound 任务，越界 3 个文件，其余检查全 pass
- **THEN** 整体 `verdict: "pass"`（而非修复前的 `unknown`）
