---
story: none
story_exempt_reason: "跨仓 change 的故事登记断（F18）——机制面"
---
# Proposal: tide-cross-repo-story-links

## Why（F18，b7 扫全蓝图实测）

career-wave1-compat-entry 在 fd-recruitment-mcp 仓，proposal 声明 stories: [us-a-seeker-search, us-a-fetch-truth,
us-h-seeker-choose-path]；career.yaml 这三条 links 全空；同仓 career-compat-paste-fixes 也声明 us-a-fetch-truth。
check-product-blueprint changes 只扫 paas-tide 自己的 openspec/changes → 跨仓 change 永不被双向校验，tide blueprint
board 上 career 故事关联恒空——蓝图实现进度在看板层面不可见。career 是第一个跨仓领域，这是所有未来领域的通用形态。

## What Changes（2026-12-12 定形，详见 design.md）

- **载体选 per-story `links.repos`**（repo id 列表，如 `[fd-recruitment-mcp]`），不把校验器全局 `--repos` 当主机制：
  关系是 story 的属性，全局 flag 在 board/CI/dashboard 任一调用点漏传就又静默。机器路径只留在调用边缘的新 flag
  `--repo id=path`（不进蓝图）；无 `links.repos` 时不新增 git 子进程，与今天同判。
- **校验器**：`check-product-blueprint changes --strict` 解析目标仓 `origin/main` 的 change 声明（不读工作树、不 fetch），
  与本仓 change 走同一套双向校验；解析只用该 story 自己声明的 repos；新增错误码 `STORY_LINKS_REPOS_INVALID` /
  `STORY_LINKS_REPOS_ORPHAN` / `STORY_LINK_REPO_UNRESOLVED` / `RELATION_CHANGE_AMBIGUOUS`，复用 `RELATION_ONE_SIDED` /
  `RELATION_CHANGE_UNKNOWN`。
- **看板**：change 行带 repo，gate 先按 `(repo, changeId)` 再按 `changeId` 查；显示 `changeId:verdict@repo`；
  repo 不可达时故事不判绿（`reason: STORY_LINK_REPO_UNRESOLVED`），不冒充通过。
- **判据不变**：career.yaml 三条故事填上 links 后，board 显示关联与 gate 状态；`us-a-fetch-truth` 需同时登记
  `career-wave1-compat-entry` 与 `career-compat-paste-fixes`（远端实况，见 Evidence）。

## Evidence（2026-12-12 复测，远端 main）

- `git ls-remote`：paas-tide `refs/heads/main` = `10308d56b77131b62da79fe7e01e9ae89f2fab29`（= 本地 HEAD；本地
  remote-tracking `origin/main` 停在 `2d14786`，落后 **238 个提交**——闸读 ref 必须记 sha）；fd-recruitment-mcp
  `origin/main` = `eb996ca5e7d3c64d9c59bdce1dfd47fba94d8436`（本地 checkout HEAD `9cf7a23`，落后 2 个提交，
  验证一律 `git show origin/main:…`）。
- 远端 main 的 `openspec/changes/career-wave1-compat-entry/proposal.md` 声明 **三条**故事：
  `us-a-seeker-search` / `us-a-fetch-truth` / `us-h-seeker-choose-path`（无 `## Stories` 段，只有 frontmatter）。
- **同仓 `career-compat-paste-fixes` 也声明 `us-a-fetch-truth`**（created 2026-12-12，同样无 `## Stories` 段）——
  迁移时 `us-a-fetch-truth.links.changes` 必须同时登记这两个 change，只登一个，联邦扫描第一天就 `RELATION_ONE_SIDED` 红。
- `product-blueprints/career.yaml:111,306,391` 三条故事当前无任何 `links:` 键。
- 探针（今天复跑，rc 真实）：`check-product-blueprint changes --strict` rc=0（跨仓关系不在场也不报，静默；输出有 legacy
  warnings，strict 仍绿）；只填 `links.changes` 不给 repo → `RELATION_CHANGE_UNKNOWN`；按本设计给 `links.repos` →
  今天报 `STORY_LINKS_EXTRA_KEY`（strict 下红）。

## Capabilities

### New Capabilities

（无——本 change 是定形 change，创建时登记 `skip_specs: true`，不落行为、不改正式规格。）

### Modified Capabilities

- `story-change-relation`：实施 change 必须携带 `links.repos` 与跨仓看板的 delta（正文见 design.md「Delta 草案」）。

## Impact

- 本 change 只改 `proposal.md` / `design.md` / `tasks.yaml` 三件，不动代码、不动正式规格。
- 后续实施 change 的切片（见 design.md Migration）：`lib/blueprint-rules.js`、`scripts/check-product-blueprint.mjs`、
  `scripts/tide-blueprint.mjs`、`lib/story-verdict.js` 及各自测试；迁移卡改 `product-blueprints/career.yaml` v6。
- 兼容：`links.repos` 可选，不填与今天同判；JSON/看板只加字段。
