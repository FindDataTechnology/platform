# Pre-flight 锚点复核 — add-image-gate-for-change-pipeline（2026-12-13）

立账后、派卡前对 design 引用的每个锚点做了一遍**对当前树**的复核（HEAD=`3de91b5`）。
每条都给复跑命令与真实输出；**blocking** 表示按旧 design 实施会在运行时直接失败。

复跑环境：仓根；`export PATH=/opt/homebrew/bin:$PATH`。

## 汇总

| # | 结论 | 锚点 | 级别 |
|---|------|------|------|
| F1 | `--out` 必须落在 `dist-opensource/` 下，`--out <tmp>` 直接 rc=2 | `scripts/make-public-snapshot.mjs:267-270` | **blocking** |
| F2 | 谱系闸判不出即拒（rc=2），build-only 切片必须显式 `SNAPSHOT_SKIP_LINEAGE_CHECK=1` | `scripts/make-public-snapshot.mjs:214-258` | **blocking** |
| F3 | freshness 闸：ref 落后 `origin/main` 的 shipped 树即 rc=1 | `scripts/make-public-snapshot.mjs:163-186` | **blocking** |
| F4 | `SNAPSHOT_SKIP_LINE_CHECK` 只对 `REF==="HEAD"` 生效，传 sha 时是 no-op | `scripts/make-public-snapshot.mjs:137` | 断言修正 |
| F5 | 最终 stage 的 COPY 全部带 `--chown=node:node` 前导；`^COPY --from=builder` 命中 0 行 | `Dockerfile` 36 行 vs 0 行 | **blocking** |
| F6 | `openspec/changes/` 整目录不进公开快照（负向对照是结构性的） | `scripts/make-public-snapshot.mjs:529` | 佐证 |
| F7 | 无 `gitleaks` 二进制 → 清洗失败即中止（本机已装：`/opt/homebrew/bin/gitleaks`） | `scripts/make-public-snapshot.mjs:1032` | 前置 |
| F8 | `git commit-tree` 需要 committer 身份，洁净环境须显式给 `GIT_*` | 本机 git 行为 | 实施注意 |
| F9 | 旧 design 的三个行号对当前树已漂移 | 见下 | 断言修正 |
| F10 | `tide drive` 的仓根取 `TIDE_DRIVE_REPO`（本机 env 指向 `paas-tide`），不看 cwd | `scripts/tide-drive.mjs:46` | 点火核对陷阱 |

## F1 `--out` 出口守卫（blocking）

```bash
sed -n '265,272p' scripts/make-public-snapshot.mjs
```

```
const outRel = relative(REPO_ROOT, OUT);
if (outRel.startsWith("..") || !outRel.startsWith("dist-opensource")) {
  // rm -rf safety: this script only ever replaces paths under dist-opensource/.
  console.error(`--out must live under dist-opensource/ (got ${outRel})`);
  process.exit(2);
}
```

→ design D3 原写 `--out <tmp>`：`request` 100% rc=2，点火路径整条死。改为
`--out dist-opensource/tide-image-gate/<sourceDigest12>`，用完即 `rm -rf`。

## F2 谱系闸（blocking）

```bash
sed -n '214,232p' scripts/make-public-snapshot.mjs
```

```
const LINEAGE_SKIP_SWITCH = process.env.SNAPSHOT_SKIP_LINEAGE_CHECK
  ? "SNAPSHOT_SKIP_LINEAGE_CHECK"
  : args.includes("--allow-lineage-regression")
    ? "--allow-lineage-regression"
    : null;
...
  console.log(
    `lineage   ⊘ 跳过：${LINEAGE_SKIP_SWITCH}=1 —— 不比对「线上在跑什么」\n` +
      `            （调用方声明本切片不推送/不具判定条件；真出片请不带开关跑，或走 check-deploy-lineage）`,
  );
```

→ `image-build-check` 是 build-only（`push: false`，不产 tag），正属脚本自述的
「不推送/不具判定条件」档；`request` 必须显式设 `SNAPSHOT_SKIP_LINEAGE_CHECK=1`，
否则无集群凭据的机器上判不出 → rc=2 拒切。

## F3 freshness 闸（blocking）

```bash
sed -n '163,186p' scripts/make-public-snapshot.mjs
```

```
const SHIPPED_TREES = ["agent-runner", "lib", "server", "gateway", "web/src", "miniapp", "facet", ...];
...
    if (behind === "0") { ... } else {
      console.error(`\n✗ this branch is ${behind} commit(s) BEHIND origin/main in the shipped code trees:\n ...`);
      process.exit(1);
    }
```

→ wave 分支落后 main 是常态。`request` 必须**照实失败并把 merge 提示透给 worker**，
不允许静默 `SNAPSHOT_SKIP_FRESHNESS_CHECK`；例外只在 `TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1`
显式打开时转发 `--allow-behind-main`（理由写进事件 detail）。

## F4 `SNAPSHOT_SKIP_LINE_CHECK` 是 no-op（断言修正）

```bash
sed -n '135,140p' scripts/make-public-snapshot.mjs
```

```
// Skipped when the caller exports an arbitrary ref (a docs snapshot from an old
// tag has no business failing on today's line state).
if (!process.env.SNAPSHOT_SKIP_LINE_CHECK && REF === "HEAD") {
```

→ `request` 传的是 dangling commit sha，`REF !== "HEAD"`，该开关根本不会读。
脚本 `:222` 的注释还记着 2026-11-15 一次 CI 被**写错开关名**打死的旧账
（`openspec/changes/bind-snapshot-skip-knobs`）——所以 design 里不能留这个错的开关名。

## F5 COPY 行前导标志（blocking，最隐蔽）

```bash
grep -c "^COPY --from=builder" Dockerfile          # → 0
grep -c "COPY --chown=node:node --from=builder" Dockerfile   # → 36
grep -n "^COPY --from=builder /app" Dockerfile     # → 无输出
```

真实形态（`Dockerfile:333` 节选）：

```
COPY --chown=node:node --from=builder /app/facet/index.js ... /app/facet/tide-intervention-routes.js ./facet/
```

→ 若实施者按 `^COPY --from=builder /app` 正则解析，**源集合为空** → 所有 change 都判
`not image-relevant` → 第五检查永不触发（假阴性，比假阳性更坏：静默失效）。
规则必须是「去掉 `COPY` 后按空白切词，任意顺序跳过 `--xxx` 标志，取 `--from=builder`
之后的每个 `/app/...` 源」。该形态必须有 spec scenario 钉住（已补）。

## F6 `openspec/changes/` 结构性排除（佐证）

```bash
grep -n '"openspec/changes/"' scripts/make-public-snapshot.mjs   # → 529
```

→ 纯 openspec change 的 diff 既不在快照树、也不在镜像面，负向对照不是「碰巧」，是构造性的。

## F7 gitleaks 前置

```bash
sed -n '1022,1033p' scripts/make-public-snapshot.mjs   # gitleaks dir <OUT> --config .gitleaks.toml
command -v gitleaks                                     # → /opt/homebrew/bin/gitleaks（本机已装）
```

→ 未装时 `fail("gitleaks unavailable ... brew install gitleaks")`；`request` 的前置检查
（`plan --doctor` 或 request 首步）应把它变成一句人话，而不是让 worker 在 25 分钟后才看见。

## F8 `git commit-tree` 身份

本机 `git config user.email` 可能有值，洁净 CI/新 worktree 常没有。D2 的临时 index 铸
commit 必须显式带 `-c user.name=... -c user.email=...`（或 `GIT_AUTHOR_*`/`GIT_COMMITTER_*`），
否则 `commit-tree` 直接失败并让整个 request 红在第一步。

## F9 行号漂移（对当前树）

| design 旧引 | 当前树实际 | 证据 |
|---|---|---|
| `lib/wave-ledger.js:152`（wave_events DDL） | `:164` | `grep -n "CREATE TABLE IF NOT EXISTS wave_events" lib/wave-ledger.js` |
| `lib/wave-ledger.js:2527-2615`（completeTask） | 起于 `:2539` | `grep -n "export function completeTask" lib/wave-ledger.js` |
| `lib/wave-ledger.js:1537`（listWaveEventsSince） | `:1549` | `grep -n "export function listWaveEventsSince" lib/wave-ledger.js` |
| `server/tide-gate.js:163` runTideGate | `:163`（未漂） | `sed -n '163p'` |
| `server/tide-dispatch.js:285` gateProbesOf | `:285`（未漂） | `grep -n "export async function gateProbesOf"` |
| `server/tide-task-card.js:344` buildTidePrompt | `:344`（未漂） | `grep -n "export function buildTidePrompt"` |
| `server/tide-gate-probes.js:367` buildGithubCiProbe | `:367`（未漂） | `grep -n "function buildGithubCiProbe"` |

→ 实施卡按本表读行号；旧 design 的三处已同步改正。

## F10 点火核对陷阱（`TIDE_DRIVE_REPO`）

```bash
sed -n '46p' scripts/tide-drive.mjs      # const REPO = process.env.TIDE_DRIVE_REPO || process.cwd();
echo "TIDE_DRIVE_REPO=$TIDE_DRIVE_REPO"  # → /Users/chengsishi/finddata/paas-tide
```

本会话 env 把 drive 的仓根钉在 `paas-tide`，所以在 `...-optimization-c-wt` 里直接跑
`node scripts/tide.mjs drive --first-dispatch --dry-run` 得到 `planned: []`——**看起来像已点火，
其实是扫了另一个仓**。按本 worktree 重扫：

```bash
TIDE_DRIVE_REPO=/Users/chengsishi/finddata/paas-tide-drive-optimization-c-wt \
  node scripts/tide.mjs drive --first-dispatch --dry-run --json
```

```
"planned": [{ "changeId": "add-image-gate-for-change-pipeline", "mode": "first_dispatch" }]
```

→ 结论：本 change **尚未进台账**（`task_ledger` 该 change 行数 = 0）。台账是全局
`~/.facet/tide.db`，点火命令（由调度侧执行，本岗不自行开波）：

```bash
node scripts/tide.mjs dispatch --changes add-image-gate-for-change-pipeline --repo . --cwd .
```
