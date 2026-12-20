# tide-image-gate Specification

## Purpose
TBD - created by archiving change add-image-gate-for-change-pipeline. Update Purpose after archive.

## Requirements

### Requirement: 镜像面识别与树摘要为无副作用纯函数

`scripts/lib/image-gate.mjs` SHALL 提供 `imageSurfaceOf({changedFiles, dockerfileText})` 与
`imageTreeDigest(entries)`，MUST NOT 执行文件、网络或 sqlite IO。识别 SHALL 只认 Dockerfile
最终 stage 的 COPY 源与构建入口（`Dockerfile*`、`.dockerignore`、`package-lock.json`、
`dsh-matrix/**`），返回 `{relevant, matches:[{file, rule}]}`，rule 取
`dockerfile|dockerignore|build-input|final-copy` 之一。摘要 SHALL 按 path 排序后对
`blobSha path` 行做 sha256，顺序无关。

#### Scenario: Dockerfile 改动命中镜像面

- **WHEN** `changedFiles` 含 `Dockerfile` 或 `.dockerignore`
- **THEN** `imageSurfaceOf` SHALL 返回 `relevant:true`，且对应 match 的 rule 为 `dockerfile` 或 `dockerignore`

#### Scenario: 纯 openspec/docs 改动不命中（负向对照）

- **WHEN** `changedFiles` 仅为 `openspec/changes/add-image-gate-for-change-pipeline/proposal.md`、`docs/registry-maintenance.md`、`web/src/App.tsx`、`.github/workflows/ci.yml`
- **THEN** `imageSurfaceOf` SHALL 返回 `relevant:false`，`matches` 为空数组

#### Scenario: 运行时目录命中最终 COPY 源

- **WHEN** `changedFiles` 含 `server/tide-gate.js`、`facet/index.js`、`scripts/tide-image-gate.mjs`、`lib/wave-ledger.js`、`agent-runner/index.js`
- **THEN** 每一条 SHALL 以 rule=`final-copy` 出现在 matches 中

#### Scenario: 带 --chown 前导的 COPY 仍命中最终 COPY 源

- **WHEN** `dockerfileText` 的最终 stage 写作 `COPY --chown=node:node --from=builder /app/server ./server`（本仓最终 stage COPY 的真实形态：全部带 `--chown=node:node` 前导），`changedFiles` 含 `server/tide-gate.js`
- **THEN** `imageSurfaceOf` SHALL 返回 `relevant:true` 且该条 rule=`final-copy`；实现 MUST NOT 依赖 `^COPY --from=builder` 前缀匹配（该形态命中 0 行）

#### Scenario: 摘要顺序无关且随 blob 变化

- **WHEN** 同一组 `{path, blobSha}` 以两种不同顺序传入，且其中一条 blobSha 被替换
- **THEN** 两种顺序的 `imageTreeDigest` 结果相等，换 blob 后结果不等

### Requirement: 镜像判定请求幂等点火且默认干跑

`node scripts/tide-image-gate.mjs request --change <id> --worktree <dir>` SHALL 对 worktree（含未提交/未跟踪，
只写临时 index）计算 `sourceDigest`，经 `scripts/make-public-snapshot.mjs` 清洗后对快照树计算
`snapshotDigest`，force push 镜像仓 `tide-gate/<sourceDigest12>` 并
`gh workflow run image-build-check.yml --ref` 触发构建；MUST NOT 直接推送未清洗的私有工作树。
`drive.image_gate_requested` 事件 SHALL 同时记录 sourceDigest 与 snapshotDigest。同 sourceDigest
已有事件 SHALL 幂等返回既有 runId 且不再 push/dispatch/写事件；`--dry-run` MUST NOT push、
dispatch 或写事件。

#### Scenario: 同 sourceDigest 二次请求幂等

- **WHEN** 同一 worktree 连续运行两次 `request`
- **THEN** 第二次 SHALL 不产生新的分支、workflow run 或 `drive.image_gate_requested` 事件，并打印第一次的 runId

#### Scenario: 镜像字节变化产生新请求

- **WHEN** worktree 中任一镜像面文件的 blob 变化后再次 `request`
- **THEN** `sourceDigest` SHALL 变化，SHALL 产生新的 `tide-gate/<sourceDigest12>` 分支与新的 requested 事件

#### Scenario: dry-run 零副作用

- **WHEN** 以 `--dry-run` 运行且镜像面 relevant
- **THEN** 命令 SHALL 打印 sourceDigest、snapshotDigest、分支名与将执行的命令，且 MUST NOT 调用 push、workflow dispatch 或写任何 `wave_events` 行

#### Scenario: 清洗失败不推送

- **WHEN** `make-public-snapshot` 的 scrub 或凭据扫描以非零退出
- **THEN** `request` SHALL 以非零退出结束，且 MUST NOT push 分支、MUST NOT 写 requested 事件

#### Scenario: 快照出口与谱系开关符合清洗脚本的前置

- **WHEN** `request` 调用 `make-public-snapshot.mjs` 且镜像面 relevant
- **THEN** `--out` SHALL 位于 `dist-opensource/tide-image-gate/<sourceDigest12>` 下，env SHALL 含
  `SNAPSHOT_SKIP_LINEAGE_CHECK=1`，且 MUST NOT 传 `SNAPSHOT_SKIP_LINE_CHECK`；快照目录用完即删、不入 git

#### Scenario: 落后 main 的树 request 照实失败

- **WHEN** worktree 的 shipped 树落后 `origin/main`（脚本 freshness 闸 rc=1）
- **THEN** `request` SHALL 以非零退出并打印 merge 提示，MUST NOT push、MUST NOT 写 requested 事件；
  仅当 `TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1` 时才 SHALL 转发 `--allow-behind-main` 并在事件 detail 记明

#### Scenario: 缺 gitleaks 时拒绝点火

- **WHEN** `request` 启动时 `gitleaks` 不在 PATH 且未显式声明跳过
- **THEN** `request` SHALL 以非零退出并给出安装提示，MUST NOT 以 `--skip-gitleaks` 静默继续、
  MUST NOT push

### Requirement: 判据只接受同树 run 且失败不落 pass

`node scripts/tide-image-gate.mjs record --digest <sourceDigest> --run <id>` SHALL 经 GitHub API 复算 run head tree
的 digest；仅当 workflow 名为 `image-build-check`、run 已完成且复算 digest 等于该 sourceDigest
请求事件记录的 `snapshotDigest` 时 SHALL 写入以 sourceDigest 为键的 `drive.image_gate_verdict`。
树不相等 SHALL 以退出码 2 拒绝且不写 pass；失败结论 SHALL 照实记录为非 success 值，
MUST NOT 记为 pass；同 sourceDigest 与 runId 的重复 record SHALL 不重复写事件。

#### Scenario: 不同树的 run 被拒绝

- **WHEN** run 的 head tree 复算 digest 与请求事件记录的 `snapshotDigest` 不相等
- **THEN** 命令 SHALL 以退出码 2 结束，且 MUST NOT 写入 pass verdict

#### Scenario: 失败构建照实记录

- **WHEN** run 已完成且 conclusion 为 `failure`
- **THEN** SHALL 写入一条 `drive.image_gate_verdict`，其 conclusion 为 `failure`，后续 gate 的 image 检查读作 fail

#### Scenario: 同 run 重复 record 幂等

- **WHEN** 同一 sourceDigest 与 runId 已有一条 verdict 事件后再次 record
- **THEN** SHALL NOT 产生第二条同 sourceDigest 同 runId 的事件

#### Scenario: 无请求记录的 digest 拒绝 record

- **WHEN** 对没有任何 `drive.image_gate_requested` 事件的 sourceDigest 运行 `record`
- **THEN** 命令 SHALL 以退出码 2 结束，打印「判定必须先有请求」，且 MUST NOT 写入任何 `drive.image_gate_verdict`

### Requirement: change gate 对镜像面改动追加 image 检查

`server/tide-dispatch.js::gateProbesOf` SHALL 恒接线 `buildImageGateProbe`。当
`evidence.changedFiles` 触达镜像面时，`runTideGate` SHALL 在四项之后追加 `image` 检查：
同 sourceDigest 的 pass verdict → pass；失败 verdict → fail；无 verdict → unknown
（fail-closed，reason 带 sourceDigest 与 request 命令）。非镜像面 diff 的 checks SHALL 恰为四项；
`TIDE_IMAGE_GATE=off` SHALL 不追加检查。

#### Scenario: 镜像面 + pass 判据使 gate 可 pass

- **WHEN** diff 含 `server/tide-gate.js` 且存在对应 worktree `sourceDigest` 的 pass verdict
- **THEN** gate SHALL 含 `{id:"image",status:"pass"}`，且总 verdict 可为 `pass`

#### Scenario: 无判据时 fail-closed

- **WHEN** diff 触达镜像面且没有同 sourceDigest 的 verdict
- **THEN** gate SHALL 追加 `{id:"image",status:"unknown"}`，总 verdict MUST NOT 为 `pass`，且 `missing` 含 `image`

#### Scenario: 非镜像面 change 保持四项（负向对照）

- **WHEN** diff 仅含 `openspec/changes/add-image-gate-for-change-pipeline/proposal.md` 与 `docs/registry-maintenance.md`
- **THEN** gate 的 checks id 序列 SHALL 恰为 `file-whitelist,ci,acceptance,openspec`，不含 `image`

#### Scenario: kill switch 关闭检查

- **WHEN** `TIDE_IMAGE_GATE=off` 且 diff 触达镜像面
- **THEN** gate MUST NOT 追加 `image` 检查，checks 保持四项

#### Scenario: gate 组装路径恒接线 image probe

- **WHEN** 以 change-bound 任务调用 `gateProbesOf`
- **THEN** 返回对象 SHALL 含 `typeof probes.image === "function"`

### Requirement: change-bound 卡片携带镜像判定点火指令

`buildTidePrompt` 对 `changeId` 非空的卡 SHALL 在 prompt 中包含命令
`node scripts/tide-image-gate.mjs request --change <changeId> --worktree .`，并说明
`not image-relevant` 输出为成功；对无 `changeId` 的 plain 卡 MUST NOT 增加该行。

#### Scenario: change-bound 卡含点火命令

- **WHEN** 为 `changeId=add-image-gate-for-change-pipeline` 的卡生成 prompt
- **THEN** prompt SHALL 含字符串 `tide-image-gate.mjs request` 与该 changeId

#### Scenario: plain 卡不含点火命令（负向对照）

- **WHEN** 为无 `changeId` 的 plain 卡生成 prompt
- **THEN** prompt MUST NOT 含 `tide-image-gate.mjs request`

### Requirement: plan 与 status 为只读视图

`node scripts/tide-image-gate.mjs plan --change <id> --worktree <dir>` SHALL 打印镜像面 relevance、matches 与
sourceDigest 后退出；`node scripts/tide-image-gate.mjs status --digest <sourceDigest>` SHALL 打印该 sourceDigest
的最新 verdict（无 verdict 时明示 `no verdict`）后退出。两者 MUST NOT push 分支、dispatch
workflow 或写 `wave_events`——点火只有 `request`，判据只有 `record`。

#### Scenario: plan 零副作用

- **WHEN** 对镜像面 relevant 的 worktree 运行 `plan`
- **THEN** 输出 SHALL 含 `relevant:true`、至少一条 match 与 sourceDigest，且 MUST NOT push、dispatch 或写 `wave_events`

#### Scenario: status 读出最新 verdict

- **WHEN** 某 sourceDigest 已有 pass verdict 后运行 `status`；另一无 verdict 的 digest 运行 `status`
- **THEN** 前者输出 SHALL 含该 verdict 的 conclusion 与 runId，后者 SHALL 输出 `no verdict`
