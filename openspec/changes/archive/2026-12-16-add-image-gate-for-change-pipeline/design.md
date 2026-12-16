# Design: add-image-gate-for-change-pipeline

## Context

- Gate 的机器检查集是四项：`server/tide-task-fields.js:44-49`
  （`file-whitelist` / `ci` / `acceptance` / `openspec`）；`runTideGate` 在
  `server/tide-gate.js:163` 逐项组装，`server/tide-gate.js:186-256` 是四项的判定算术。
  `completeTask`（`lib/wave-ledger.js:2539` 起）只要求这四项全部 satisfied（pass /
  not_applicable）；多命名一个非 satisfied 的检查会阻止 done——这正是第五检查的挂点。
- CI 探针是 `server/tide-gate-probes.js:367` `buildGithubCiProbe`：`gh run list --commit <sha>`。
  镜像仓只对 `main` 的 snapshot 跑 workflow（`.github/workflows/image-build-check.yml:13-16`
  只有 `push: branches: [main]` + `workflow_dispatch`；`gh run list --workflow
  image-build-check.yml` 的 headBranch 全是 `main`），而 change 的 commit 从不在镜像仓
  （`gh api .../commits/33aafb736` → 422）。所以 `ci` 绿只可能来自 base 快照，判不到
  change 的镜像字节。
- 最终镜像的内容在 `Dockerfile` 最终 stage 的 COPY 源里（as of HEAD `55b0bad2b`，2026-12-13 复核）：
  `Dockerfile:333`（facet 模块）、`:388`（server）、`:406-414`（lib/scripts/product-blueprints/
  supervisor/bootstrap/skills）、`:430/434`（agent-runner/claude）、`:423`（dsh-profile-template）、
  `:314/344`（web dist / facet dist）。
  运行时目录不在最终镜像里的只有 `openspec/`、`docs/`、`web/src`、`.github/` 等。
- 真实缺陷形态：`73120a6a8`（facet COPY 漏两模块 → crashloop）与 `593e1d1bc`
  （agent-runner 跨目录 import 但 COPY 没跟上 → 三个 pod 0/1），都是 change 合入后才被
  image / 真机抓到。
- 公开镜像仓可承接按树构建：`image-build-check.yml` 是 `push: false` 的纯构建 + smoke，
  `workflow_dispatch` 支持任意 ref；`scripts/make-public-snapshot.mjs:5` 已有
  `--ref` + scrub + gitleaks 的清洗管线；`gh auth status` 实测 token 带 `workflow` scope。
- 清洗管线的三个硬闸已对当前树复核（行号与复现见 `notes/2026-12-13-preflight-anchors.md`）：
  `--out` 只能在 `dist-opensource/` 下（`:267`）、谱系闸判不出即拒需
  `SNAPSHOT_SKIP_LINEAGE_CHECK=1`（`:214`）、freshness 落后 main 即 rc=1（`:163`）。
  前置二进制：`gitleaks`（本机 `/opt/homebrew/bin/gitleaks`；缺失时脚本 `:1032` 直接 fail）。

## Goals / Non-Goals

**Goals**

- 把「这棵树的镜像能不能构建/起得来」变成 change gate 的一个机器检查（`image`），
  与 `ci`/`acceptance`/`openspec` 同级；判据绑定到**内容寻址的树摘要**，不是分支名或时间。
- 只对真正触达镜像面的 change 加检查：判据来自最终 stage 的 COPY 源，纯文档/规格 change
  零影响（负向对照）。
- 构建走公开仓免费 Actions，绝不本地 `docker build`（AGENTS.md 硬纪律），也不推镜像。
- 判定可复用：同一 sourceDigest 的树只建一次；多个 change 共享同一镜像字节时共享同一 verdict。

**Non-Goals**

- 不自动修 COPY、不自动合并、不改 Dockerfile。
- 不把前端源码（`web/**`、`facet/web/src/**`）纳入镜像面——构建产物 `web/dist` 由既有
  CI/e2e 判；镜像面只认最终 stage 的 COPY 源与构建入口。
- 不做镜像发布（`image.yml` / `image-publish.yml` 的推 registry 路径不在本 change 内）。
- 不回溯历史 change：只对上线后进 gate 的卡生效。

## Decisions

**D1：镜像面识别是纯函数，规则只认 Dockerfile 最终 stage。**

`scripts/lib/image-gate.mjs::imageSurfaceOf({changedFiles, dockerfileText})`：

1. 取最后一个 `^FROM ` 之后的 `COPY` 行；解析 `--from=builder /app/<src...>` 的每个源
   （去掉 `/app/` 前缀；非 `/app/` 前缀的上下文源按仓库相对路径处理；`*` 按单层 glob；
   无扩展名当目录前缀）。**切词后必须按任意顺序跳过 `--xxx` 标志再找 `--from=builder`**：
   本仓最终 stage 的 37 行 COPY（as of `55b0bad2b`）全部写成
   `COPY --chown=node:node --from=builder /app/...`（`Dockerfile:295-442` 区间），
   `grep -c "^COPY --from=builder" Dockerfile` = 0。
   按前缀正则解析会得到**空源集合**，第五检查永不触发——这是本 change 最隐蔽的失败模式，
   已由 spec scenario「带 --chown 前导的 COPY 仍命中」钉住（复现：`notes/2026-12-13-preflight-anchors.md` F5）。
2. 加构建入口规则：`Dockerfile`、`Dockerfile.*`、`.dockerignore`、`package-lock.json`、
   `dsh-matrix/**`（builder 阶段先于 `COPY . .` 使用它们）。
3. 返回 `{relevant, matches:[{file, rule: "dockerfile"|"dockerignore"|"build-input"|"final-copy"}]}`。
   不在上述集合的路径（`openspec/**`、`docs/**`、`web/src/**`、`.github/**`）不判 relevant。

原型已对真 Dockerfile 跑过（`notes/2026-12-13-evidence.md`）：73 个最终 stage COPY 源；
`server/tide-gate.js`、`facet/index.js`、`scripts/*`、`lib/*`、`agent-runner/*` 命中；
`openspec/**`、`docs/**`、`web/src/**`、`.github/**` 全不命中。

**D2：摘要用 git blob sha，分源树与快照树两份。**

`imageTreeDigest(entries)` 的 entries 是 `{path, blobSha}`；digest =
`sha256(sorted(paths).map(p => `${blobSha} ${path}\n`).join(""))`。选 git blob 的理由：
GitHub tree API 直接返回每个 path 的 blob sha，record 侧无需下载文件就能复算 digest；
本地 worktree（含未提交/未跟踪**但未被 .gitignore 忽略**的文件——`git add -A` 的边界就是它）
用 `GIT_INDEX_FILE=<tmp> git add -A && git write-tree` 得到 tree，再 `git ls-tree -r` 取 blob——
**只写临时 index，不碰仓库 index/HEAD**。`commit-tree` 必须显式带身份
（`-c user.name=... -c user.email=...` 或 `GIT_AUTHOR_*`/`GIT_COMMITTER_*`）：洁净 worktree
常没有 git identity，缺了会让 request 红在第一步（preflight F8）。

清洗管线会删文件、改写引用（`scripts/make-public-snapshot.mjs`），所以推送树 ≠ 源树。
因此有两份摘要：`sourceDigest` = 私有 worktree 的镜像面树摘要（请求与 verdict 的键）；
`snapshotDigest` = 清洗后快照树的镜像面树摘要（绑定到真正被构建的字节）。两者不可互换。

**D3：request 先清洗再出快照，永不直推私有工作树。**

入口固定为 `node scripts/tide-image-gate.mjs <plan|request|record|status>`，不新增
`tide image-gate` 子命令：`scripts/tide.mjs` 的 TIDE_COMMANDS / TIDE_SCRIPTS 是固定清单，
加动词要同步改 `scripts/build-facet-tide.mjs` 的 inlining 清单，本 change 不扩这个面；
worker 提示词与 gate reason 均用 node 入口。

`node scripts/tide-image-gate.mjs request --change <id> --worktree <dir>`：

1. 用 D2 的临时 index 铸一个 dangling commit（`git commit-tree <tree> -p HEAD`，带身份
   `-c user.name/-c user.email`），算 `sourceDigest`。
2. `node scripts/make-public-snapshot.mjs --ref <commit> --out dist-opensource/tide-image-gate/<sourceDigest12> --init`
   （env：`SNAPSHOT_SKIP_LINEAGE_CHECK=1`）。三个必守的闸（recon：preflight F1/F2/F3）：
   - `--out` **必须**落在 `dist-opensource/` 下（`scripts/make-public-snapshot.mjs:267-270`
     直接 rc=2 拒绝对其它路径 `rm -rf`）；用完即删，不进 git；
   - 谱系闸在不推镜像的切片上必须显式 `SNAPSHOT_SKIP_LINEAGE_CHECK=1`（`:214-232`；
     脚本自述该开关正是给「不推送/不具判定条件」的调用方），并把这句写进 requested 事件 detail；
   - freshness 闸**保持开启**：ref 落后 `origin/main` 的 shipped 树时脚本 rc=1（`:163-186`），
     `request` 照实失败并透出 `git merge origin/main` 提示；只有
     `TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1` 才转发 `--allow-behind-main`（理由入事件）。
   - **不要**再写 `SNAPSHOT_SKIP_LINE_CHECK`：它只在 `REF==="HEAD"` 时被读（`:137`），传 sha 是 no-op
     （`:222` 记着 2026-11-15 写错开关名打死 CI 的旧账，openspec：bind-snapshot-skip-knobs）。
   清洗/凭据扫描失败（含缺 `gitleaks` 二进制，`:1032`）即中止，不推。
3. `--init` 由脚本自己 `git init + 单提交`（`:1099-1122`，2026-12-13 复核）；从 `<out>` 取 `git rev-parse HEAD`，
   再对提交树算 `snapshotDigest`（不要再手写一次 init/commit）。
4. `git push --force <mirror-url> HEAD:refs/heads/tide-gate/<sourceDigest12>`；
   分支名只含 sourceDigest 前 12 位。
5. `gh workflow run image-build-check.yml --repo <mirror> --ref tide-gate/<sourceDigest12>`，
   读回 runId（`gh run list --branch ... --limit 1`）。
6. 写 `wave_events(wave_id='drive', kind='drive.image_gate_requested',
   detail={changeId,sourceDigest,snapshotDigest,branch,headSha,runId,at})`；同 sourceDigest 已有
   requested 事件则直接打印旧 runId 并 rc=0（幂等，不再推/派）。`--dry-run` 逐步打印且不写、
   不推、不派。

镜像仓默认 `FindDataTechnology/platform`（`TIDE_IMAGE_GATE_REPO` 可覆盖）。
workflow 只在 `main` push 触发，推 `tide-gate/*` 分支不会误触 CI/image/image-publish；
只有显式 dispatch 的 `image-build-check` 会跑。

**D4：record 只认同树、同 workflow 的已完成 run。**

`node scripts/tide-image-gate.mjs record --digest <sourceDigest> --run <id>`：

1. 从 `drive.image_gate_requested` 取该 sourceDigest 的 `snapshotDigest` 与 `headSha`；
   无请求记录 → rc=2（判定必须先有请求）。
2. `gh api repos/<mirror>/actions/runs/<id>` → 要求 `name=="image-build-check"`、
   `status=="completed"`。
3. `gh api repos/<mirror>/git/commits/<head_sha>` 取 tree sha；`gh api
   repos/<mirror>/git/trees/<tree>?recursive=1`（只取 `type=="blob"`），按 D1 规则过滤后
   按 D2 复算 digest。
4. 复算 digest ≠ `snapshotDigest` → rc=2，打印差异路径样本，不写事件。
5. 相等 → 写 `drive.image_gate_verdict`（detail={sourceDigest,snapshotDigest,conclusion,
   runId,url,treeSha,at}）；同 sourceDigest+runId 已有事件则不重复写。
   失败结论（failure/timed_out/cancelled）也照实记，gate 读 fail。

**D5：gate 第五检查是「有 probe 才追加」，非镜像面保持四项。**

`server/tide-gate-probes.js::buildImageGateProbe({task, evidence, cwd, digestOf, readVerdict})`
返回 `{applicable, status, reason, sourceDigest}`：

- `evidence.changedFiles` 缺失或 `cwd/Dockerfile` 不可读 → `applicable:false`（不判，不伪造）；
- `imageSurfaceOf` 不 relevant → `applicable:false`；
- relevant → 用 D2 算 worktree 的 `sourceDigest`，读最新 `drive.image_gate_verdict`（按
  sourceDigest）：pass 判据 → status `pass`；失败 → `fail`；无 → `unknown`（reason 带
  sourceDigest 与 `node scripts/tide-image-gate.mjs request --change <id> --worktree .` 命令）。

`runTideGate` 在 openspec 检查之后：`if (typeof probes.image === "function")` 且
`applicable` 才 `checks.push(check("image", ...))`。因此未接线的测试/旧 lane 仍得到四项
（`server/tide-gate.test.js:22` 的四项断言不变），而 `gateProbesOf`
（`server/tide-dispatch.js:285`，dispatch 与 tide-regate 共用）恒接线——新增 harness 测试
断言 `probes.image` 是函数。`TIDE_IMAGE_GATE=off` 时 probe 返回 `applicable:false`
（kill switch，不是常规路径）。

**D6：判定存 `wave_events`，按 sourceDigest 全局复用。**

新增写/读 helper 到 `lib/wave-ledger.js`（复用 `wave_events` DDL `:164` 与
`listWaveEventsSince` `:1549` 的读法）：`recordWaveEvent(waveId,kind,detail)`、
`latestImageGateVerdict(sourceDigest)`、`imageGateRequestFor(sourceDigest)`。verdict 以
sourceDigest 为键，是树级的、不绑定 change——同一镜像字节的第二个 change 直接复用第一个的 pass。
CLI（1.2）的默认 ledger 适配器静态 import 这组 helper，因此 `tasks.yaml` 把 1.2 排在 1.3
之后（`needs: ["1.1","1.3"]`）：helper 未落地时 1.2 会在 import 期红，而不是测试断言红。

**D7：卡片提示点火，不改变判据。**

`buildTidePrompt`（`server/tide-task-card.js:344`）对 change-bound 卡追加一行：先跑
`node scripts/tide-image-gate.mjs request --change <id> --worktree .`，输出
`not image-relevant` 也是成功。这不是 ENFORCED 检查（prompt 是 advisory），
判据仍在 D5 的 gate check 里。

**D8：plan / status 是只读视图，不产生判据。**

`plan` 复用 D1 的 `imageSurfaceOf` 与 D2 的 worktree digest，只打印 relevance/matches/
sourceDigest；`status` 只读 D6 的 `latestImageGateVerdict`。两者都不 push、不 dispatch、
不写事件；这也是 Migration ① 上线前统计在途镜像面占比的操作入口。spec 的
「plan 与 status 为只读视图」Requirement 钉住零副作用。

## Risks

| Risk | Mitigation |
|------|------------|
| 私有仓字节被推到公开镜像仓 | 只走 `make-public-snapshot` 的 scrub + gitleaks 管线；request 不提供 raw push 选项；清洗失败即中止 |
| 构建 25–30 分钟推迟 settle | worker 回合内 request（D7）；gate 首轮 unknown，构建完成后 re-gate 读 pass；gha cache 复用 |
| 分支堆积 | `tide-gate/<sourceDigest12>` 每 sourceDigest 一条、force push 幂等；后续可加清理命令，不在本 change |
| 摘要把非镜像文件算进去 / 漏算 | 规则只认最终 stage COPY 源 + 构建入口；正负样本测试钉住（openspec/docs/web/src 不命中） |
| 判定误伤纯文档 change | `applicable:false` 时 gate 不追加检查；负向对照测试断言 checks 恰四项 |
| 镜像面 change 全部变 unknown 造成阻塞 | 这是 fail-closed 的本意；上线前用 `plan` 统计在途占比，异常时 `TIDE_IMAGE_GATE=off` 兜底 |
| 快照分支误触其它 workflow | 所有 workflow 只在 `main` push 触发；gate 分支只 dispatch `image-build-check` |
| `workflow_dispatch` 权限不足 | 实测 token 已有 `workflow` scope（proposal 证据）；无权限时 request rc 非 0 且不写事件 |
| 清洗管线三道闸把 request 打成永久红 | 已按 preflight 定死：`--out` 收进 `dist-opensource/tide-image-gate/`；build-only 切片显式 `SNAPSHOT_SKIP_LINEAGE_CHECK=1`；freshness 失败照实透出 merge 提示（`TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1` 例外） |
| 解析按 `^COPY --from=builder` 前缀 → 源集合为空，检查永不触发 | 规则改为「切词后任意顺序跳过 `--xxx` 标志」；spec scenario「带 --chown 前导的 COPY 仍命中」钉住（37 行真实形态 vs 0 行前缀正则） |
| 机器缺 `gitleaks` → request 红在清洗步 | request 首步做前置检查并给 `brew install gitleaks` 一句话；不静默 `--skip-gitleaks`（那会绕过泄漏门） |

## Migration

无 schema 迁移。上线后：新进 gate 的卡按 D5 自动判定；历史卡与已归档 change 不受影响。
建议上线顺序：① 先在 fleet 上跑 `node scripts/tide-image-gate.mjs plan` 统计在途 change 的镜像面占比；
② 置 `TIDE_IMAGE_GATE=enforce`（默认）；③ 若 public runner 排队失控，置 `off` 作为显式应急，
并在 `docs/registry-maintenance.md` 记一笔。回滚只需设回 `off`，无数据迁移。
