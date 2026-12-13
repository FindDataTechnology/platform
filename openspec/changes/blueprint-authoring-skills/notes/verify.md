# Verify — blueprint-authoring-skills（平台侧 delta）· gate evidence 槽

- task: `bl-blueprint-authoring-skills--verify`（当前 wave `backlog-1797082935811-ksuhk7`；本轮期间调度两次重建 wave，卡 id 未变）
- role: tide-verifier（只产证据：未改功能代码、未勾实现任务、未改验收标准、未提交）
- branch: `drive/blueprint-auth` @ `d4f902a2672cd228e5df68dd0a174426a7f81693`（收尾时任务行基线；本轮开始于 `cf8ea6a27`，中途经 `3f290ed6b`）
- at: 2026-12-12 22:05 CST
- verdict: **block**

**本文件不写通过行。** 8 条 Scenario 已在真实判官上通过（probe 6/6、判据用例 5/5、strict rc=0，在 `cf8ea6a27` / `3f290ed6b` / `d4f902a26` 三个基线上复跑均绿）；但当前任务基线的公开 CI 是 **failure**，按完成判据「CI 绿 + acceptance 打到真实判点」两者同时成立才算完成，本 change 保持未过。

本轮完整逐 Scenario / 逐任务裁决与复跑清单：`notes/verify-20261212-212323.md`。

## 1. CI（公开仓真实 run）

任务卡指定命令（原签出 `cf8ea6a27`）：

```bash
$ gh run list --repo FindDataTechnology/platform \
    --commit cf8ea6a2776353a9301952910128049212cb1cb8 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]
RC=0
```

- 精确 commit `cf8ea6a27` 是 gitee 侧提交，公开镜像不存在（`gh api .../commits/cf8ea6a27…` → HTTP 422）→ no-run；它只经快照被 CI 覆盖。
- **当前判点**：任务行 baseSha 前移到 `d4f902a26`（新 wave），`giteeBaseOf` 同为 `d4f902a26`；`mapThroughSnapshot` 映射到快照 **`49b52e78599cd8b8b0ceff0f954db66027643983`**（`snapshot: paas gitee/main d4f902a26`）：
  - `CI`：completed/**failure**，run **`48981398333`**
  - `image`：completed/success，run `48981398343`
  - `image-build-check`：completed/success，run `48981398234`
- **三红明细（全部属 `add-human-tide` lane，与本 change 无交集）**：
  - `lint → contracts → typecheck → locales → build`：2 errors —— `facet/tide-intervention-routes.js:42:7 lint/correctness/noUnusedVariables`（`IMPLEMENTER_CHECKS` 未使用）＋ `facet/tide-intervention-routes.test.mjs:43:86 lint/suspicious/noAssignInExpressions`。
  - `unit (shard 1/8)`：`test/facet-plugin-host.test.mjs:613` `✖ ac-oct-2 判据：作用域内没有新增命中，每一处存量命中都被蓝图逐行分类` —— `AssertionError: 新增的 hosted/isCloud/PAAS_MODE 命中必须先在蓝图里分类（ac-oct-2）`。
  - `unit (shard 4/8)`：`scripts/test-facet-image-files.mjs:119` `✖ Dockerfile facet COPY 清单 = facet/index.js 的可达闭包` —— `缺 COPY：facet/tide-human-board.js` / `facet/tide-intervention-routes.js` 被 `facet/index.js` 可达但未在 Dockerfile facet COPY 清单里。
- 中途基线 `3f290ed6b` 的快照 `594e68942`（CI `48979032209`）曾是 success（ci 判点短暂为 pass 的窗口）；调度在同轮把 wave 基线前移到 `d4f902a26` 后判点变红。

**为什么公开 CI 不执行本 change 的判官**：`server/tide-topology.test.js:18` 声明 `workspace-only`；公开树形状复现 `workspacePresent=false / declaresWorkspaceOnly=true / skippedIncludes=true`，`scripts/unit-shard.mjs` 整文件摘除 → 5 条判官只在 workspace 车道执行（tasks 残余 R3/R4，审核岗已记录）。

## 2. openspec

```bash
$ openspec validate blueprint-authoring-skills --strict
Change 'blueprint-authoring-skills' is valid
STRICT_RC=0
```

## 3. Acceptance（真实判官，摘要；`d4f902a26` 上复跑）

```bash
$ node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
pack sha256 = 87cda3344e2f        # fleet-packs @ eb22904，活 pack
PASS  R1S1 / R1S2 / R2S1 / R2S2 / R3S1 / R3S2
scenarios=6 pass=6 fail=0
PROBE_RC=0
# R3S1：proposer mcpServers=["fd-memory","blueprint-author"]，ok=true errors=0
# R3S2：drop memory_query / memory_read_page → must keep '<tool>' 两条红

$ node --test --test-name-pattern="proposer's blueprint face|blueprint_drafts_list|server-scoped duty|memory duty is pinned" server/tide-topology.test.js
ℹ tests 5 / pass 5 / fail 0        RC=0

$ node --test server/tide-topology.test.js
ℹ tests 29 / pass 28 / fail 1      RC=1
# 唯一红 = :459 cli verbs（merge-steward-lane pending 判据，别簇、workspace-only），非本 change

$ FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js
ℹ tests 29 / pass 7 / fail 16 / skipped 6   # 基线 27/7/16/4 + 2 skips，红数不增

$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8 / pass 8 / fail 0        RC=0
```

逐 Scenario 映射（完整表见 `notes/verify-20261212-212323.md` §3）：R1S1/R1S2 → `server/tide-topology.test.js:350` 用例 + probe；R2S1 → `:181`；R2S2 → `:195`；R3S1 → `:157` + probe（活 pack `ok=true errors=0`）；R3S2 → `:119`（`must keep` 判别词）；`tide-proposer-recon` MODIFIED S1/S2 → 同 R1S1 判官。**全部 PASS。**

## 4. 核心流程

本 change 无 HTTP/UI 面：`grep` 无生产 importer（只有 `lib/pack-manifest.js:2698` 一句注释），`validateTideTopology` 只被测试/探针调用 → ego-browser **N/A**，不伪造截图。tasks 3.2 五步真机链维持 **BLOCKED(needs-environment)**（需活舰队运行时）。

## 5. gate 结算

```bash
$ node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
（末次真实输出见本轮交卷回执）
```

## 6. 残余与解除条件

- 三条 CI 红全部属 `add-human-tide` lane 的新合入代码（`facet/tide-human-board.js`、`facet/tide-intervention-routes.js` 及 ac-oct-2 分类），与本 change 无交集；修掉它们、快照 CI 转绿后重跑本卡 gate 即可。
- `server/tide-topology.test.js:459` 文件级唯一红属 `merge-steward-lane` pending 判据；本 change 的 5 条判官全绿。
- tasks 3.2 真机演练 BLOCKED(needs-environment)；归档属主理人。

## 7. 复跑

```bash
cd /Users/chengsishi/finddata/paas-tide-drive-blueprint-auth-wt
gh run list --repo FindDataTechnology/platform --commit cf8ea6a2776353a9301952910128049212cb1cb8 --limit 5 --json headSha,conclusion,status,databaseId
gh run list --repo FindDataTechnology/platform --commit 49b52e78599cd8b8b0ceff0f954db66027643983 --limit 5 --json name,status,conclusion,databaseId
gh run view 48981398333 --repo FindDataTechnology/platform --json jobs
openspec validate blueprint-authoring-skills --strict
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
node --test --test-name-pattern="proposer's blueprint face|blueprint_drafts_list|server-scoped duty|memory duty is pinned" server/tide-topology.test.js
node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```
