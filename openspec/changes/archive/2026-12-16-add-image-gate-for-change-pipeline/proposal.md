---
story: none
story_exempt_reason: "变更流水线的镜像判定面——给 change gate 补第五检查；产品故事由 tide 门禁规格另行承接"
---
# Proposal: add-image-gate-for-change-pipeline

## Why（数据）

- **真实判词卡在镜像判据上（台账实测，2026-12-13 22:39 对 HEAD `797066a61` 复跑）：**

  ```bash
  sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM wave_reviews WHERE reasons LIKE '%image%'; \
    SELECT COUNT(*) FROM wave_reviews WHERE reasons LIKE '%image-build%';"
  ```

  输出：`38`、`24`（同日 22:39 对当前台账复跑；早前落库时为 `31`、`23`，
  17:02 轮为 `37`、`23`）。按 change 分布 top：
  `add-human-tide-board=6`、`add-tide-harness-usage-skill=4`、
  `land-fleet-workspace-shared-agent-declaration=3`、`platform-data-migration-cheap5=3`、
  `add-facet-pack-dashboard-ia=2`、`flotilla-multi-device-session-layer=2`。
  block 判词原文长这样：`ci: unknown — image-build-check: in_progress`、
  `ci: unknown — image: in_progress`——判官只能把镜像构建写进 reasons，gate 却没有这个检查面。

- **最硬一例（`add-human-tide-board` BLOCK1，判词原文）：**
  > "③无CI：gh run list --repo FindDataTechnology/platform --commit 33aafb736/ca9d6343e/8238b0a5d/0b287a79/d007c536 全为 []，
  > 对照 4b23e2973 有 CI+image success，且 gh api commits/33aafb736 → 422 不在 CI 远端——
  > 本 change 改 Dockerfile:333 与 facet/index.js:298-330，真判定只能由 image build 给"

  今天复跑仍成立：

  ```bash
  gh api repos/FindDataTechnology/platform/commits/33aafb736 --jq .sha
  → {"message":"No commit found for SHA: 33aafb736", ... "status":"422"}
  gh api repos/FindDataTechnology/platform/commits/4b23e2973 --jq .sha
  → 4b23e2973f32536b4cff983ef11202e1dc142a75
  gh run list --commit 4b23e2973f... --json name,conclusion
  → CI success / image-build-check success / image success
  ```

  即：change 自己的 commit 在镜像仓不存在（422），image 判据只在**合并后的快照 commit** 上出现。

- **镜像层缺陷真在合并后咬人（历史修复提交，全部是「漏 COPY / 启动即崩」）：**
  - `73120a6a8 fix(dockerfile): facet 镜像补 tide-human-board/tide-intervention-routes（2.1 交付漏 COPY）`——
    "facet role 上产会 crashloop"。
  - `593e1d1bc fix(dockerfile): agent-runner 镜像补 claude/ COPY——compose-acp.js 静态 import ../claude/settings.js（b7 07:00 实测 crashloop）`——
    "fd-prod 三个 agent-runner-c pod 全 0/1，ERR_MODULE_NOT_FOUND"。
  两例的改动面都是 Dockerfile（外加镜像模块检查脚本），说明 COPY 缺陷在 change 回合没有被
  构建判过。

- **gate 没有 image 面（代码事实）：**
  - `server/tide-task-fields.js:44-49`：`TIDE_GATE_CHECKS = ["file-whitelist","ci","acceptance","openspec"]`。
  - `grep -n image facet/acceptance/acceptance.js` → 0 命中（无 image acceptance kind）。
  - `server/tide-gate-probes.js:367` 的 `buildGithubCiProbe` 用 `gh run list --commit <sha>`；而镜像仓只有
    `main` 的 snapshot 会跑 `image-build-check`：`gh run list --workflow image-build-check.yml --limit 4`
    的 `headBranch` 全是 `main`、标题 `snapshot: paas gitee/main <sha>`；
    `.github/workflows/image-build-check.yml:13-16` 只挂 `push: branches: [main]` + `workflow_dispatch`。
  - `sqlite3 ~/.facet/tide.db "SELECT kind,COUNT(*) FROM wave_events GROUP BY kind"` → 只有
    `wave.closed=2801`、`drive.proposal_suggestions=1`；**零条镜像判定事件**——机制从未存在。

- **负向对照（判定不会误伤）：** 纯 openspec 提交（`c00390be7`，`git show --name-only` 全是
  `openspec/changes/tide-optimization-carrier/notes/*.md`）不在任何最终镜像 COPY 源内；
  原型判定（`notes/2026-12-13-evidence.md` 收录）对 `openspec/**`、`docs/**`、`web/src/**`、
  `.github/**` 全输出 `not-relevant`，对 `server/**`、`facet/index.js`、`scripts/**`、`lib/**`、
  `agent-runner/**`、`Dockerfile` 输出 relevant。

## What Changes

1. **纯函数镜像面识别 + 树摘要**（新 `scripts/lib/image-gate.mjs`，零 IO）：
   `imageSurfaceOf({changedFiles, dockerfileText})` 以最终 stage 的 `COPY --from=builder /app/<src>`
   源（目录/文件/`*` glob）加构建入口（`Dockerfile*`、`.dockerignore`、`package-lock.json`、
   `dsh-matrix/*`）判 relevant；`imageTreeDigest(entries)` 对排序后的 `blobSha path` 行做 sha256，
   得到可被 GitHub tree API 复算的树摘要（源树与清洗后快照树各算一份）。
2. **image-gate 子命令 CLI**（新 `scripts/tide-image-gate.mjs`，入口 `node scripts/tide-image-gate.mjs
   <plan|request|record|status>`，不经 `tide` 动词路由——TIDE_COMMANDS/TIDE_SCRIPTS 是固定清单）：
   - `plan`：打印 relevance/matches/sourceDigest（只读）；
   - `request`：把 worktree（含未提交/未跟踪）经临时 index 铸成一次性提交，走
     `make-public-snapshot` 清洗管线出快照，对快照树算 snapshotDigest，推镜像仓
     `tide-gate/<sourceDigest12>` 分支并 `workflow_dispatch image-build-check.yml --ref`；
     写 `wave_events` `drive.image_gate_requested`（含 sourceDigest 与 snapshotDigest）；
     同 sourceDigest 幂等；`--dry-run` 零副作用。
   - `record`：只接受 workflow=`image-build-check` 且 run head tree 的 digest 等于事件里的
     snapshotDigest 的 run，写以 sourceDigest 为键的 `drive.image_gate_verdict`；
     树不等 rc=2，不落 pass。
   - `status`：打印最新 verdict。
3. **gate 第五检查 `image`**（`server/tide-gate.js` + `server/tide-gate-probes.js` +
   `server/tide-dispatch.js`）：`gateProbesOf` 恒接线 `buildImageGateProbe`；当 change 的真实 diff
   触达镜像面时，gate 追加 `image` 检查：同 sourceDigest 的 pass 判据 → pass；失败判据 → fail；
   无判据 → unknown（fail-closed，绝不白给 pass）。非镜像面 change 的 checks 保持四项不变。
   `TIDE_IMAGE_GATE=off` 是显式 kill switch。
4. **卡片提示**（`server/tide-task-card.js`）：change-bound 卡的 prompt 增一行
   `node scripts/tide-image-gate.mjs request --change <id> --worktree .`（未触达镜像层会打印
   `not image-relevant` 并 rc=0），让 worker 在回合内点火构建；plain 卡不变。

## Impact

- 代码面：`scripts/lib/image-gate.mjs`（新）、`scripts/test-image-gate.mjs`（新）、
  `scripts/tide-image-gate.mjs`（新）、`scripts/test-tide-image-gate.mjs`（新）、
  `server/tide-gate.js`、`server/tide-gate-probes.js`、`server/tide-dispatch.js`、
  `server/tide-image-gate-probe.test.js`（新）、`server/tide-task-card.js`、
  `server/tide-image-gate-prompt.test.js`（新）、`lib/wave-ledger.js`（两个 wave event 写/读）。
- 状态面：复用 `wave_events`，新增两种 kind：`drive.image_gate_requested` /
  `drive.image_gate_verdict`；无 schema 迁移。
- 外部面：镜像仓新增 `tide-gate/*` 分支（已清洗快照；`image-build-check` 是 build-only，
  不推镜像、不出 tag）。公开仓 Actions 免费，私有仓零分钟。
- 基线：`55b0bad2b0ec483dd90b97aea4d79bc14d160496`（本卡任务卡基线；初版提案时为
  `c92de345b90ebc867189a377fcc583ea60f6c7eb`）。

## 判据

- 本 change skeleton 自身：`node scripts/check-optimization-skeletons.mjs add-image-gate-for-change-pipeline` rc=0。
- 实施验收（后续卡）：`node --test scripts/test-image-gate.mjs`、`node --test scripts/test-tide-image-gate.mjs`、
  `node --test server/tide-image-gate-probe.test.js`、`node --test server/tide-image-gate-prompt.test.js`
  全绿；负向对照必须齐——纯 openspec/docs diff 不判 relevant、无判据的镜像面卡 gate 必须 unknown
  （missing 含 `image`）、非镜像面卡 checks 恰为四项、`TIDE_IMAGE_GATE=off` 不加检查、
  tree digest 不等的 run 拒绝落 pass。
- `npx openspec validate add-image-gate-for-change-pipeline --strict` rc=0。
