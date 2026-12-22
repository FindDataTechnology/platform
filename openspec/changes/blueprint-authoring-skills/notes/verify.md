# Verify — blueprint-authoring-skills（平台侧 delta）· gate evidence 槽

- task: `bl-blueprint-authoring-skills--verify`（wave `backlog-1797930977432-roj0ho`）
- role: tide-verifier（只产证据：未改功能代码、未勾实现任务、未改验收标准、未提交、未合并）
- tree: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt` @ `e7894a077edd8518c9b50a98da5af89f842073fe`
- 任务卡基线: `355e424aacb40279ce154aaf3604da099abb74d3`
- at: 2026-12-22 17:26 CST
- verdict: **block**

**本文件不写通过行。** 13 条 Scenario 在本机真实判官上全绿（探针 13/13 + 覆盖闸 OK、单文件 34/34、车道闸 8/8、strict rc=0），但完成判据的另一半「CI 绿」拿不到真实结果：判点提交 `355e424` 不在公开镜像（`gh api` 422），退到 pushed base `64e031ae7` 被判 `unrelated / parallel rewrite`；分支从未推 github（`git ls-remote github refs/heads/drive/…` 空），gitee 分支头 `5d86b7b` 还是更早的交付树。CI = no-run，no-run 不是绿。

逐 Scenario / 逐任务表与完整复跑清单：`notes/verify-20261222-172646.md`。

## 1. CI（公开仓真实 run）

```bash
$ gh run list --repo FindDataTechnology/platform \
    --commit 355e424aacb40279ce154aaf3604da099abb74d3 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]
RC=0

$ gh api repos/FindDataTechnology/platform/commits/355e424aac…   # HTTP 422 No commit found
$ node -e '… buildGithubCiProbe({slug:"FindDataTechnology/platform",
              sha:"355e424aac…", fallbackSha:"64e031ae7…", repoRoot: 本树})'
{"status":"unknown",
 "reason":"pushed base 64e031ae7 cannot stand for judged 355e424aa: … (parallel rewrite)",
 "relation":"unrelated"}
```

结论：**judged commit 无 run（no-run）**；`giteeBaseOf` = `64e031ae7`，与 `355e424` 平行（`merge-base --is-ancestor` → 1），代判被拒。

公开仓最近的 run（`gh run list --limit 8`，同一时刻）判的是 `1881c5ac09`（main 树，不含本 change 的 176/419 行改动）：`CI` **51018962219 in_progress**、`image` `51018962171` success、`image-build-check` `51018962179` success、`facet-image` `51018962026` success。run id + 结论真实，但不是本卡判点树，不能代替。

## 2. openspec

```bash
$ openspec validate blueprint-authoring-skills --strict
Change 'blueprint-authoring-skills' is valid
STRICT_RC=0
```

## 3. Acceptance（真实判官，活 pack）

```bash
$ node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
pack sha256 = e57562dab337       # ~/finddata/fleet-packs（exists=true）
PASS  R1S1 / R1S2 / R1S3 / R2S1 / R2S2 / R2S3 / R2S4 / R2S5 / R3S1 / R3S2
PASS  RECON1 / RECON1b / RECON2
scenarios=13 pass=13 fail=0
spec deltas: blueprint-authoring-skills=10/10 covered, tide-proposer-recon=3/3 covered
coverage=OK — every Scenario in both spec deltas is judged by a block that ran
PROBE_RC=0

$ node --test server/tide-topology.test.js
ℹ tests 34 / pass 34 / fail 0        RC=0

$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8 / pass 8 / fail 0          RC=0

$ node_modules/.bin/biome check server/tide-topology.js server/tide-topology.test.js \
    openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
Checked 2 files in 62ms. No fixes applied.     BIOME_RC=0
```

**判据进不了公开 CI**：`server/tide-topology.test.js:22` 声明 `workspace-only`，`scripts/unit-shard.mjs:229` 在单仓 checkout 下整文件摘除（实测 `workspacePresent=false && declaresWorkspaceOnly=true`）⇒ 公开 CI 零执行这 13 条判官。

## 4. 核心流程

本 change 无 HTTP/UI 面：`validateTideTopology` 无生产 importer（只有测试 / 探针 / `lib/memory-scope.test.mjs` 的常量导入）→ ego-browser **N/A**，不伪造截图。`tasks.md:126` 的 3.2 五步真机链维持 **BLOCKED(needs-environment)**（需活舰队运行时），**未勾**。

## 5. gate 结算（原样）

```bash
$ node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
fatal: cannot change to '…/paas-tide-drive-blueprint-authoring-skills-wt': No such file or directory
bl-blueprint-authoring-skills--verify [blocked] → verdict unknown (missing: file-whitelist,ci,acceptance,openspec,lint)
  review row: already block (round 1) — no duplicate filed
REGATE_RC=2
```

`2 = unknown（证据不足，未升级为 pass）`。原因：台账行 `repo` / `runCwd` 指向已删除的 `…/paas-tide-drive-blueprint-authoring-skills-wt`，`base_sha` 仍是 `8a4bd30a`（非本卡 `355e424`），`wave_id` 仍是 `backlog-1797780979636-vezyk1`（非本卡 `backlog-179793…-roj0ho`）⇒ 五个检查都读不到树。这是台账 setup 缺陷，不是本 change 的红。

## 6. 残余与解除条件

1. 交付收编进 `gitee/main` → 快照提交在公开仓触发 CI，`CI` 工作流 completed/success（当前 no-run）。
2. 台账行判点修正：`repo` / `runCwd` → `…paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`，`base_sha` → `355e424`，`wave_id` → `backlog-1797930977432-roj0ho`。
3. `tasks.md` 3.2 在活舰队上有真跑证据（五步产物落 `notes/`）。
4. 三条脏文件（`.facet-acp-sessions.json`、`openspec/changes/platform-data-migration-cheap5/tasks.md`、`scripts/test-tide-watch-cursor.mjs`）非本轮改动，属别的卡，本岗未动。

## 7. 复跑

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt
gh run list --repo FindDataTechnology/platform --commit 355e424aacb40279ce154aaf3604da099abb74d3 --limit 5 --json headSha,conclusion,status,databaseId
openspec validate blueprint-authoring-skills --strict
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
node --test server/tide-topology.test.js
node --test scripts/test-unit-shard-coverage.mjs
node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```
