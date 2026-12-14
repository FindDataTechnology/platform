# Design

## Context

本仓**代码字节**停在 `f66d118`（其后 `ddd77f4`、`10308d5` 两个提交只动本 change 目录的文档）；真实远端 main 已是 `10308d56`。故事↔change 的双向登记只在**本仓**成立，跨仓关系从数据到校验到看板三段都不在场：

| 层 | 锚点 | 今天的实际行为 |
|---|---|---|
| 蓝图侧 | `product-blueprints/career.yaml:111,306,391` | 三条故事（`us-h-seeker-choose-path` / `us-a-seeker-search` / `us-a-fetch-truth`）**没有任何 `links:` 键**；关系根本没登记 |
| 校验器 | `scripts/check-product-blueprint.mjs:115-153` `loadChanges()` | 只枚举 `<root>/openspec/changes` 与 `archive/`；别仓 change 永远不可见——「没登记」与「登记了但找不到」都不会报 |
| 看板 | `scripts/tide-blueprint.mjs:178-223` `buildBoard()`；`lib/story-verdict.js:107-125` | change 行只来自本仓；gate 只按 `changeId` 查（`gatesFromLedger` `scripts/tide-blueprint.mjs:71-124`）。跨仓 change 不在行里，故事永远显示「不在台账里（未派发或已归档）」 |

**侦察证据（2026-12-12 复测，一律远端 main，不信本地树）**：

- paas-tide `git ls-remote` `refs/heads/main` = `10308d56b77131b62da79fe7e01e9ae89f2fab29`（= 本地 HEAD；本地
  remote-tracking `origin/main` 还停在 `2d14786`，落后 **238 个提交**——这是 D3「读 ref 的 commit 并存 sha」的现场证据：
  本地 ref 不会自己变新）。
- fd-recruitment-mcp `origin/main` = `eb996ca5e7d3c64d9c59bdce1dfd47fba94d8436`（`git ls-remote` 一致；本地 checkout
  HEAD `9cf7a23`，落后 2 个提交，所有读取用 `git show origin/main:…`）。
- 该 ref 上 `openspec/changes/career-wave1-compat-entry/proposal.md` 存在，frontmatter 是 **三条**故事：
  ```yaml
  stories:
    - us-a-seeker-search
    - us-a-fetch-truth
    - us-h-seeker-choose-path
  ```
- **同 ref 的 `career-compat-paste-fixes` 也声明 `us-a-fetch-truth`**（created 2026-12-12）。迁移时
  `us-a-fetch-truth.links.changes` 必须同时登记 `career-wave1-compat-entry` 与 `career-compat-paste-fixes`——只登一个，
  联邦扫描第一次跑就 `RELATION_ONE_SIDED` 红（见 D6）。`recruitment-fail-closed`（同 ref）没有 stories 声明、与本产品
  故事集无交集，按 D3 有界扫描跳过，不拖红。
- 两个远端 change 的 proposal **都没有 `## Stories` 段**（只有 frontmatter）。这是本仓校验器的可读性约定，
  正式规格 `openspec/specs/story-change-relation/spec.md` 并不要求它——联邦校验不能拿本仓排版约定把别仓拖红（见 D2.7）。
- 三条远端 change 的 `.openspec.yaml` 均 `created: 2026-12-12`（不落 legacy 窗口）。

**三处探针（可复跑，证明「不修就静默 / 单独填 changes 就红 / 填 repos 被当多余键」）**：

```bash
# ① 今天 strict 通过：跨仓关系不在场也不报（静默）
node scripts/check-product-blueprint.mjs changes --strict        # rc=0，输出 "✔ strict 通过"

# ② 只给 career 故事填 links.changes、不给 repo 定位 → 立即红（2026-12-12 以 career.yaml 真数据复跑）
node --input-type=module -e "…crossCheckRelations…"
# RELATION_CHANGE_UNKNOWN: story「us-a-seeker-search」声称 change「career-wave1-compat-entry」，
# 但 openspec/changes/ 下没有这个 change（归档后也不该销毁关系——归档目录同样计入）

# ③ 按本设计给 links.repos → 今天被当作多余键（--strict 下升错误；2026-12-12 复跑确认）
validateStory({…, links:{changes:[…],repos:['fd-recruitment-mcp']}})
# WARN STORY_LINKS_EXTRA_KEY user_stories[].links.repos；errors 为空（形状本身合法，只是键没被承认）
```

**约束**：

- 关系 id-only（`openspec/specs/story-change-relation`「关系解耦」）：`repos` 也只能是 repo id，不能把标题/状态搬进蓝图。
- `lib/blueprint-rules.js:1-19` 的注释即契约：纯规则半边零依赖、不得 `import node:`；git/磁盘只能在 `scripts/` 边缘。
- 派发侧已有 repo id 词汇，但它只查「非空 + 不重复」：`normalizeRepos`（`server/tide-task-card.js:112-129`）不校验字符集；
  CLI 语法是 `--repos "id:path[:branch]"`（`:146-166`）。本设计的蓝图侧把它收窄成显式字符集（D2.2）——卡上能写而
  蓝图里引用不了时**报红点名**，不静默改写。账本 `task_ledger.repo` 存本地路径且 `rowToTask` 已透出
  （`lib/wave-ledger.js:906,1184-1213`）；路径→repo id 的归一靠 `--repo` 映射（D5）。
- 跨仓「成对落地」判据已存在（`server/tide-gate.js:430-497` `evaluateCrossRepoPairing`），本设计**不碰**：那是「一个 change 拆多仓」，本设计是「一个故事跨仓引 change」。

## Goals / Non-Goals

**Goals：**

1. 蓝图 story 能声明「我的 change 去哪些仓找」（`links.repos`），校验器把别仓 change 拉进同一套双向校验。
2. 看板对跨仓 change 显示关联与 gate（`changeId:verdict@repo`），与本地 change 走同一套 verdict 计算。
3. 「找不到 / 两侧不一致 / 定位歧义 / repo 不可达」一律红，不再有静默通过。
4. 纯增量：不填 `links.repos` 的既有蓝图与今天逐字节同判，`--strict` 仍绿。

**Non-Goals：**

- 闸内不 `git fetch`、不走网络（闸必须可离线复跑、可按 sha 审计）。
- 不自动 clone 别仓；机器路径是调用边缘的输入，不进蓝图。
- 不改派发的跨仓成对语义；不改 `links.changes` 的既有 id 规则。
- 不让 change 仓反向依赖产品仓（fd-recruitment-mcp 是 change 源，不是关系裁判）。
- 不做蓝图顶层 `repos` 继承（先 per-story 显式，不引入隐式继承）。

## Decisions

### D1 载体：per-story `links.repos`，不是校验器全局 `--repos`

关系是 story 的属性（这条故事的活落在哪），必须与 `links.changes` 存在同一个地方。全局 `--repos` 是**调用约定**：`tide blueprint board`、CI、dashboard 三个调用点任一漏传，关系又消失，且不会有人报红——正是本 bug 的形态。

| 方案 | 判定 | 理由 |
|---|---|---|
| A1 蓝图 story `links.repos`（选） | ✔ | 数据与关系同源；CLI/CI 默认即可解析；id-only 不违反解耦；可逐故事精确 |
| A2 校验器全局 `--repos` | ✘ 作主机制 | 漏传静默；无法表达多产品不同仓；board 没有这个参数位 |
| A3 仓内 repo 注册表（id→path 文件） | ✘ | 机器路径不入库；多一份会漂移的真源 |

`--repos` 里唯一值得保留的是**路径映射**，以 `--repo id=path` 落在边缘（D3）——那是机器事实，本来就不该进蓝图。

### D2 形状与解析语义

```yaml
  - id: us-a-seeker-search
    links:
      changes: [career-wave1-compat-entry]   # 不变：change id 数组
      repos:   [fd-recruitment-mcp]          # 新增：去哪找这些 change（repo id）
```

1. **形状优先**：先判 `links`/`repos` 形状与字符集（D2.2），再判孤儿（D2.3）——同一份坏数据只报最上游一条，测试可确定性断言。
2. `links.repos` 可选；出现时必须是数组，元素是 repo id：`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（样例 `paas-tide` / `fleet-packs` / `fd-recruitment-mcp`）；非数组、空串、带 `/`、带 `:`、重复 → `STORY_LINKS_REPOS_INVALID`。卡侧不校验字符集（`server/tide-task-card.js:112-129`），所以卡 id 若含本字符集外的字符，在蓝图里引用会**显式红**，不会退化成「找不到 change」的假象。
3. `repos` 非空而 `changes` 空/缺 → `STORY_LINKS_REPOS_ORPHAN` 红（定位器没有定位对象）。
4. `links` 的其他键仍走 `STORY_LINKS_EXTRA_KEY`（`lib/blueprint-rules.js:190-196`），只把 `repos` 移出「多余键」名单——它是 id，不是内容复述；`links.repos` 里也禁写路径/分支（机器事实在 CLI，D3）。
5. **解析只在本 story 自己的搜索空间里做**：候选行 = 本仓行（`repo=null`）+ `repo ∈ story.links.repos` 的行；**别的 story 的 repos 不得把本 story 的搜索空间撑大**（否则一条漏填 `repos` 的故事会借邻座的声明静默通过——正是本 bug 的形态）。顺序：本仓优先（同 id 本仓有即用本仓，联邦仓里同名的无关 change 不得把本仓关系拖红）→ 再按 `repos` 声明顺序。本仓 id（`--self`，默认 `paas-tide`）视作本仓，不进联邦扫描。
6. 同一 repo 内同 id 多行（历史重归档、open+archive 并存；实测本仓有 11 个 id 如此）按 `loadChanges` 的产出顺序**取最后一份**，与今天 `crossCheckRelations` 的 `new Map(...)` 同判；`RELATION_CHANGE_AMBIGUOUS` 只在**跨 repo** 命中 ≥2 个仓时红，避免把既有历史重归档误报成歧义。
7. 找到后照旧双向校验：远端 change 的 frontmatter `stories:` 必须含该 story id；缺一侧 → `RELATION_ONE_SIDED`，消息点名 `repo@ref`。**跨仓只认 frontmatter**（复用 `parseChangeStoryDeclaration`，`lib/blueprint-rules.js:576-597`）——`## Stories` 段检查（`STORIES_SECTION_MISSING`）只对本仓 change 生效，因为正式规格不要求该段，它是本仓的可读性约定，不能外溢到别仓。
8. 本仓与该 story 的 repos 都没找到 → `RELATION_CHANGE_UNKNOWN`，消息列出「本仓 + 这条 story 搜过的 repo@ref」，不允许只说「没有这个 change」。搜索空间是**这条 story 自己的**，不是全局已加载的仓（D2.5）。

### D3 读取口径：远端 main 的 commit，不是工作树

- CLI 新参数：`--repo <id>=<path>`（可重复）、`--self <id>`（默认 `paas-tide`）、`--ref <ref>`（默认 `origin/main`，也可直接传 sha）。未给某 id 的 `--repo` 时默认同级 checkout `<root>/../<id>`。`--repo` 用 `=` 分隔，派发侧用的是 `--repos "id:path[:branch]"`（`server/tide-task-card.js:146-166`）：那边每个仓可带自己的分支，这边 `--ref` 全局一个；两种语法在 `--help` 里互相点名，防止混用。同一个 id 给两次 `--repo` → 用法错误 exit 2，不静默取一个。
- 读 `--ref` 的 **commit 对象**，不读工作树：`git rev-parse --verify <ref>` 取 sha 存档；`git ls-tree -r --name-only <ref> -- openspec/changes` 后按**与 `loadChanges` 相同的两层形状**取行——`openspec/changes/<id>/proposal.md`（开单）与 `openspec/changes/archive/<YYYY-MM-DD>-<id>/proposal.md`（归档，id 去日期前缀；`scripts/check-product-blueprint.mjs:115-153` 同判据）；`git show <ref>:<path>` 读 proposal 与 `.openspec.yaml` 的 `created`。**不 fetch**——本地落后是常态（本次实测 fd-recruitment-mcp 本地 HEAD `9cf7a23`，main 已 `eb996ca`）。
- **ref 不等于远端**：`origin/main` 是**本地 remote-tracking ref**，实测本仓这个 ref 落后真实远端 238 个提交。所以每次输出 `federated[].sha`，审阅按 sha 复现；`--ref` 可指向显式 sha。CI/nightly 跑闸前必须 `git fetch`——闸自己不做网络，只保证「读的是某个 commit 的字节」。
- **无声明短路**：本次加载的蓝图都没有 `links.repos` 时，**本功能不产生任何 git 子进程**——`--repo` 只是给已声明 id 的路径映射，单独给不触发扫描；既有 version-monotonic 的 `git show HEAD:<file>` 不属本功能。`check`/`board` 与今天逐字节同判，dashboard 每次刷新不会因本功能多起进程。联邦扫描的仓集合 = 本次加载的所有 story 的 `links.repos` 并集；未声明的 id 给了映射也不扩大扫描面（`--strict <file>` 单文件检查只看该文件的故事）。
- 联邦扫描只做一次且**有界**：枚举该 ref 下全部 proposal，只保留 `stories ∩ 本次加载的蓝图故事集 ≠ ∅` 或 `changeId ∈ links.changes`（全体故事并集）的行；其余计数进 `federated.skippedForeign`（不判红但可见）。这样别仓服务别的产品的 change 不会拖红本产品，而**指向本产品故事却没回链**的远端 change 会被抓到（单侧登记即红）。
- 无 checkout、路径不是 git 仓、ref 不存在 → `STORY_LINK_REPO_UNRESOLVED` 红。失败必须响，不许当成「没找到关系」静默过；`--json` 里该 repo 记 `{repo, path, error}`，不写 sha（不冒充扫过）。

### D4 接线：纯规则 / 磁盘边缘分层

- `lib/blueprint-rules.js`（纯、零依赖）：
  - `validateStory`：加 `repos` 校验（D2.1/2）；`links` 多余键名单移除 `repos`。
  - `crossCheckRelations({stories, changes})`：`stories[]` 增 `repos`，`changes[]` 增 `repo`（`null`=本仓）；按 D2.5-D2.8 解析并给码。纯数据进、错误出。
- `scripts/check-product-blueprint.mjs`（磁盘/git 边缘）：
  - `loadChanges(root)` 原样（本仓，`repo: null`）；
  - 新增 `loadRepoChanges({repoId, repoPath, ref, wanted, storyIds})` → 远端行 `{changeId, repo, archived, created, proposalText, ref, sha}`；远端行只走 `parseChangeStoryDeclaration`（frontmatter），**不跑** `validateChangeStoryDeclaration` 的 `## Stories` 段/豁免检查（D2.7）；
  - `check({root, strict, files, changes, repos, self})` 合并两源；`--json` 增 `federated: [{repo, ref, sha, changes, skippedForeign}]`，不可达的 repo 行 `{repo, path, error}`；
  - 新 flag：`--repo id=path`（可重复；同 id 重复 → exit 2）、`--self <id>`、`--ref <ref>`。

### D5 看板：change 行带 repo，gate 键带 repo

- `scripts/tide-blueprint.mjs`：`buildBoard({…, repos, self, ref})` 用同一 `loadRepoChanges` 合并行（同样的短路与有界规则）；`changeRows[]` / `changes[]` 增 `repo`。
- `gatesFromLedger`（`:71-124`）：账本行已有 `repo` 路径；按 `--repo` 映射 + `--self` 归一成 repo id，map 同时写 `changeId`（唯一时）与 `repoId::changeId` 两个键；无法归一的保留全路径作 id。
- `lib/story-verdict.js`：`storyVerdict` 解析 `story.links.repos`；匹配 `repoId::changeId` 优先、`changeId` 兜底；`changes[]` 行增 `repo`。多仓同 id 且故事没声明 repo → 不猜：`gateVerdict: null` + 原因「gate 归属不明」。
- 呈现：`tide blueprint show` 打 `career-wave1-compat-entry:pass@fd-recruitment-mcp`；board JSON 只加字段不改旧字段，dashboard 旧消费者不受影响。
- repo 未解析时**不判绿**：该行 `gateVerdict: null`、`reason: STORY_LINK_REPO_UNRESOLVED`，产品行尾打印未解析 repo 清单（与现有 `gateSource: unavailable` 同一「宁可说不知道也不冒充」口径）。

### D6 迁移 career.yaml（判据落地）

career v5 → v6，三条故事各加 `links`；**`us-a-fetch-truth` 必须登记同仓第二个 change**（2026-12-12 远端实测，见 Context）：

```yaml
  # us-h-seeker-choose-path / us-a-seeker-search
    links:
      changes: [career-wave1-compat-entry]
      repos:   [fd-recruitment-mcp]

  # us-a-fetch-truth —— career-compat-paste-fixes 在远端同样声明了这条故事
    links:
      changes: [career-wave1-compat-entry, career-compat-paste-fixes]
      repos:   [fd-recruitment-mcp]
```

只登 `career-wave1-compat-entry` 会让联邦扫描第一次跑就红（`RELATION_ONE_SIDED`，`career-compat-paste-fixes` 侧）——
这不是理论边界，是远端 main 的现状。若产品裁决这条故事不该由 `career-compat-paste-fixes` 认领，正确修法是改**对方仓**的
proposal 声明，不是在蓝图里忽略。

同时 `version: 6`、`updated`、`history` 追加。改完两条命令均须 rc=0：

```bash
node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml
node scripts/check-product-blueprint.mjs changes --strict --repo fd-recruitment-mcp=<checkout>
```

`tide blueprint board --product career` 里三条故事出现 `career-wave1-compat-entry:pass@fd-recruitment-mcp`（gate 为 pass 时），
`us-a-fetch-truth` 另出现 `career-compat-paste-fixes:…@fd-recruitment-mcp`。

### D7 兼容与回滚

- 不填 `links.repos` ⇒ 解析空间只有本仓，行为与今天一致，且本功能**零 git 子进程**（D3 短路）——board 的耗时与今天相同；既有 5 份蓝图的本地链接零改动。
- 新错误码只在「填了跨仓关系」后才可能触发；不填不新增红。
- 回滚 = 删 `links.repos` 行 + revert 实施 change；无数据迁移、无 schema 版本变更（字段可选）。
- JSON/看板只加字段不删字段。

## Delta 草案（交给实施 change 的 `specs/story-change-relation/spec.md`）

本 change 创建时登记 `skip_specs: true`（定形 change，不落行为）。实施 change 必须携带下述 delta；Requirement 与现有四个 requirement 并列新增（现有正式规格见 `openspec/specs/story-change-relation/spec.md`）：

### Requirement: 跨仓关系定位（`links.repos`）

蓝图 story 的 `links` SHALL 支持可选 `repos[]`（repo id 数组），声明 `links.changes[]` 中不在本仓的 change 去哪些仓解析。解析 SHALL 只使用该 story 自己声明的 `repos`；其他 story 的 `repos` MUST NOT 扩大该 story 的搜索空间。`repos` 元素 MUST 是 repo id（与派发卡 `repos[].id` 同一词汇），MUST NOT 复述 change 内容。解析 SHALL 读目标仓 `origin/main`（或显式 `--ref`）的 commit，MUST NOT 读工作树；同一仓内同 id 多份（历史重归档）SHALL 按仓内枚举顺序取最后一份，MUST NOT 判为歧义——歧义只在跨仓命中时成立。跨仓 change 侧 SHALL 以 frontmatter `stories:` 为机器可读登记；目标仓的 proposal 排版（如 `## Stories` 段）MUST NOT 成为本产品闸的判红条件。解析不到、repo 不可达、或同一 id 落在多个声明仓，SHALL 判红并点名搜索空间。

#### Scenario: 跨仓双侧一致即绿

- **WHEN** story S 的 `links.changes=[C]`、`links.repos=[R]`，且 R@origin/main 的 `openspec/changes/C/proposal.md` frontmatter `stories:` 含 S
- **THEN** `check-product-blueprint changes --strict --repo R=<path>` rc=0，`--json` 的 `federated[]` 含 `{repo:R, ref:"origin/main", sha:<40 位>}`

#### Scenario: 只填 changes 不填 repos

- **WHEN** story S 只写 `links.changes=[C]`，C 只存在于仓 R，S 未声明 `links.repos`
- **THEN** 校验器 rc=1，`RELATION_CHANGE_UNKNOWN`，消息点名 C 与「本仓」搜索空间

#### Scenario: 不得借道其他故事的 repos

- **WHEN** story S1 的 `links.repos=[R]`，R@origin/main 的 change C 的 `stories:` 只含 S2；S2 的 `links.changes=[C]` 但无 `links.repos`
- **THEN** rc=1，`RELATION_CHANGE_UNKNOWN`（S2 的搜索空间只有本仓），消息列出的搜索空间不含 R——S2 不因 S1 声明了 R 而通过

#### Scenario: repo 不可达即红

- **WHEN** S 声明 `links.repos=[R]`，但 `--repo R=<path>` 未给且 `<root>/../R` 不存在 / 不是 git 仓 / 无该 ref
- **THEN** rc=1，`STORY_LINK_REPO_UNRESOLVED`，消息含 R 与尝试的路径

#### Scenario: 同 id 落两个声明仓

- **WHEN** `links.repos=[R1,R2]`，R1 与 R2 的 origin/main 都有 change C
- **THEN** rc=1，`RELATION_CHANGE_AMBIGUOUS`，消息列出 R1、R2 与各自 sha

#### Scenario: 远端单侧登记

- **WHEN** R@origin/main 的 change C 的 `stories:` 含 S，但 S 的 `links.changes` 不含 C
- **THEN** rc=1，`RELATION_ONE_SIDED`，消息点名 R@sha 与 C

### Requirement: 跨仓关系在看板上可见

`tide blueprint board` SHALL 把跨仓 change 行并入故事 verdict 计算，行上带 repo 标识；gate 查找 SHALL 先按 `(repo, changeId)` 再按 `changeId`。repo 未解析时故事 MUST NOT 判绿，SHALL 以 `STORY_LINK_REPO_UNRESOLVED` 原因保持 ready。

#### Scenario: 跨仓 gate 通过后故事可见

- **WHEN** career 三条故事按 D6 填好，且台账里 `career-wave1-compat-entry` 的 gate=pass（repo 指向 fd-recruitment-mcp）
- **THEN** `tide blueprint show us-a-seeker-search` 的 changes 行显示 `career-wave1-compat-entry:pass@fd-recruitment-mcp`

#### Scenario: repo 缺失不冒充绿

- **WHEN** 跑 board 时 `<root>/../fd-recruitment-mcp` 不存在
- **THEN** 该行 `gateVerdict:null`、`reason:STORY_LINK_REPO_UNRESOLVED`，stderr 打印未解析 repo 清单，故事不判 verified

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| 跨仓私有仓在 CI 不可读 | 闸不联网；CI/nightly 作业显式 checkout（或 tarball）后传 `--repo`。不可读 = 红并点名，不是绿。短期接不进 CI 时先跑 nightly，`--json` 记录 `federated` 缺失——不允许把「没跑」写成「通过」 |
| `origin/main` 落后于真实远端 | 每次输出 `federated[].sha`；调用方负责 fetch；审阅按 sha 复现。闸不 fetch 是刻意的：可离线、无网络 flake。**实测本仓 `origin/main` 落后 238 个提交**，这条不是假想风险 |
| change id 跨仓撞名 | 本仓优先；跨声明仓多命中即红（D2.6），不猜 |
| 同一仓内同 id 多次归档（本仓实测 11 个 id） | 同仓按 `loadChanges` 顺序取最后一份（D2.6），`RELATION_CHANGE_AMBIGUOUS` 只判跨 repo——不把历史重归档误报成歧义 |
| 蓝图多一个字段 = 契约面变大 | 可选字段、不填零影响；`product-blueprints/README.md:38` 同步一行；机检三模式照旧 |
| `skip_specs: true` 让正式规格落后 | 上节「Delta 草案」就是实施 change 必须携带的 delta 正文；归档时按 `tide-openspec-workflow` 走 sync，不手改正式规格 |
| 远端 proposal 没有 `## Stories` 段 | 跨仓只认 frontmatter（D2.7），段检查留作本仓专有；实测 `career-wave1-compat-entry` 与 `career-compat-paste-fixes` 都是这种形态，不因排版差异把产品闸拖红 |
| 远端 `story: none` 的 change 被本故事误引 | 引用即要求双侧；`story: none` 被 `links.changes` 点名 → `RELATION_ONE_SIDED`（正确：豁免的 change 不该被故事认领） |

## Migration Plan

1. **实施 change（建议 id `tide-cross-repo-story-links-impl`，独立立项）**，按文件切片：
   - `lib/blueprint-rules.js` + `lib/blueprint-rules.test.js`（规则与纯交叉校验）
   - `scripts/check-product-blueprint.mjs` + `scripts/check-product-blueprint.test.mjs`（git 边缘、`--repo/--ref`、JSON）
   - `scripts/tide-blueprint.mjs` + `scripts/tide-blueprint.test.mjs`（board 合并、gate 键）
   - `lib/story-verdict.js` + `lib/story-verdict.test.js`（行匹配与呈现）
   - `product-blueprints/README.md`（字段一行）+ `openspec/specs/story-change-relation/spec.md`（delta）
2. **迁移卡（同批或紧随）**：`product-blueprints/career.yaml` v6，三条故事按 D6 填；跑 D6 两条命令 + board 快照。
3. **CI/nightly**：在有 org 读权限的作业里 checkout fd-recruitment-mcp，跑 `check-product-blueprint changes --strict --repo fd-recruitment-mcp=<path>`。**顺序纪律：先让解析器能读，再让蓝图填 `repos`；反过来会红一树。**
4. **回滚**：删 `links.repos`（回到今天的静默但绿）或整体 revert 实施 change；无数据迁移。

## Verification（负向对照，实施 change 的验收清单）

每条闸都必须证明「会在真实数据上红」。夹具用临时 git 仓（`git init` + commit + `git update-ref refs/remotes/origin/main HEAD`），不 mock git 调用本身：

| # | 夹具 | 期望 |
|---|---|---|
| V1 | `repos: ["Bad/Id"]` | `STORY_LINKS_REPOS_INVALID` rc=1 |
| V2 | `repos: [R]` 且 `changes: []` | `STORY_LINKS_REPOS_ORPHAN` rc=1 |
| V3 | repo 路径不存在 | `STORY_LINK_REPO_UNRESOLVED` rc=1 |
| V4 | C 只在 R，S 未填 `repos` | `RELATION_CHANGE_UNKNOWN` rc=1 |
| V5 | C 在 R 的 origin/main 且双侧一致 | rc=0，`federated[].sha` 非空 |
| V6 | R 的 C 的 `stories` 不含 S | `RELATION_ONE_SIDED` rc=1 |
| V7 | C 同时存在于 R1、R2（两个不同 repo）的 origin/main | `RELATION_CHANGE_AMBIGUOUS` rc=1 |
| V8 | C 只在 R 的工作树、不在 origin/main | `RELATION_CHANGE_UNKNOWN` rc=1（证明读 commit 不读工作树） |
| V9 | 既有蓝图（不填 repos） | rc=0，与今天同判；且本功能无 git 子进程（短路） |
| V10 | 台账两条同 changeId 不同 repo，故事声明 repo | 取 `repo::changeId` 对应 gate，不串 |
| V11 | board 缺 repo | 故事不绿，`reason=STORY_LINK_REPO_UNRESOLVED` |
| V12 | R 只由 S1 声明、C 只在 R 且声称 S2；S2 只写 `changes`、无 `repos` | `RELATION_CHANGE_UNKNOWN` rc=1（S2 不得借道 S1 的 repos） |
| V13 | S 的 `repos` 含 `--self` id（默认 `paas-tide`） | 按本仓解析 rc=0；`federated[]` 不含该 id，不起它的 git |
| V14 | `--repo R=a --repo R=b` | 用法错误 exit 2（不静默取一个） |
| V15 | 同一仓内同 id 两处归档 | 不报 `RELATION_CHANGE_AMBIGUOUS`，取最后一份，rc=0（兼容今天） |
| V16 | 真实数据：`product-blueprints/career.yaml` v6 + `--repo fd-recruitment-mcp=<checkout>` | rc=0（`us-a-fetch-truth` 同时登记 `career-wave1-compat-entry` / `career-compat-paste-fixes`；漏一个即 V6 红） |

复跑命令（实施 change 后）：

```bash
node --test lib/blueprint-rules.test.js
node --test scripts/check-product-blueprint.test.mjs
node --test scripts/tide-blueprint.test.mjs
node --test lib/story-verdict.test.js
node scripts/check-product-blueprint.mjs changes --strict
```

## Open Questions

无。CI 私有仓读权限走 checkout 还是 tarball 是运维选择，不改变契约与切片；按 Migration 3 默认先跑 nightly。
