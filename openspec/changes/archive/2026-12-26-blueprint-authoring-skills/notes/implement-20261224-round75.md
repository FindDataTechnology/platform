# 第七十五轮实施记录 — 给探针补上「读者」半边

- 日期：2026-12-24
- 分支：`drive/blueprint-authoring-skills`
- 基线：`d9091809bd537ae7f8a5843e052d355d8abef90b`
- 任务：`bl-blueprint-authoring-skills` / `backlog-1798065743068-u0e15t`
- 本轮不看的环境门 task：3.2（`BLOCKED(needs-environment)`，见文末）

## 一、开工时的缺口（两条读数，都可复跑）

| # | 读数 | 命令 |
|---|---|---|
| 1 | 探针零读者 | `git grep -n "probe-scenarios" HEAD -- .github scripts` → **零命中** |
| 2 | 探针在单仓形状上不可读 | `FP_PACKS_ROOT=/tmp/definitely-no-packs node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` → `scenarios=21 pass=0 fail=21`、`RC=1` |

第 2 条是关键：21 个判块全部调 `load()`，没有 fleet-packs 检出就只能抛 `ENOENT`。所以「加个 CI step」在那之前等于加一条**必红**的闸——这正是 `closed-loop-must-have-probe-and-reader` 说的「缺读者」的真实形态：不是忘了加，是加了会红所以没人加。

第 2 条还藏着一个自我欺骗：那一轮 `spec deltas: …=14/14 covered` 照样打印 `covered`，因为它按「登记过的块」算，而不是按「本轮真跑过的块」算。**21 条全红时覆盖读数仍是 14/14。**

第七十四轮闭的是校验器那一半（`server/tide-topology.test.js` 进 unit 车道、活 pack 用例按 `PACK_SKIP` 切、内存夹具让四条分支在 CI 输入上判红）。

## 二、改了什么（2 个文件 + 记录）

### `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`

1. **`scenario()` 加 `needsPack` 选项，默认 `true`（fail-closed）**：缺 pack 时该块落 `SKIP` 并打印它找了哪两棵文件，不再是 `FAIL`。默认 true 是有意的——一个「忘了声明」的新块在无 pack 形状下会 skip（并且**按名打印**），而不是偷偷在它没有的形状上跑。
2. **退出码二态 → 四态**：`0 GREEN` / `1 RED` / `2 NOT_JUDGED` / `3 ANCHOR_BROKEN`，末行固定 `probe-exit=<n> (<NAME>)`，读者不必猜。
3. **coverage 拆成 anchor / gap**：
   - **anchor**（形状无关，无 pack 也能判）：delta 不可读、delta 里没 Scenario、orphan claim、`COVERS` 里有个 id 没有任何块认领；
   - **gap**（只在 `skip=0` 时判）：delta 有 Scenario 没块判、`COVERS` 的 id 没跑。
   分开的原因：有 skip 时**每个** delta Scenario 都会「看起来缺判」，那不是缺陷。
4. **`covered` 口径改成只算真跑过的块**（`ran`，pass 或 fail）。这一条是修自我欺骗：旧口径在 21 条全红/全 skip 时报 `14/14 covered`。

### `.github/workflows/ci.yml`（`gates` job，「Spec ↔ code constants」之后）

新增一步 `Blueprint authoring probe (four-state exit code)`：

- `0` / `2` → **过**，各打一条 `::notice::`（`2` 明说「本环没有 fleet-packs 检出，Scenario 未判，上面逐条点名」）；
- `3` 与其他任何码 → **红**，打 `::error::`；
- 探针文件不在树里（change 归档后 / 公开快照不含 `openspec/changes`）→ notice + 过，并点名该 change 的持久读者是 `server/tide-topology.test.js`（unit 车道）。

这一步是**真的判事**而不是打点：`state 3` 在无 pack 形状下就会红，也就是「delta 里加了一个没人判的 Scenario」在 CI 里立刻可见。整步只有一个 `run:`（2026-11-24 那次「一个 step 两个 `run:` 让 workflow 零 job」的形状不再复现）。

`server/tide-topology.js`、两份 spec delta **零改动**。

## 三、验证读数

### 四个状态，各一次实测

| 状态 | 命令 | 读数 |
|---|---|---|
| 0 GREEN | `node …/probe-scenarios.mjs`（活 pack `../fleet-packs`，manifest sha256 `cad2a9c8b2e6`） | `scenarios=21 pass=21 fail=0 skip=0` / `14/14 + 6/6 covered` / `coverage=OK` / `probe-exit=0 (GREEN)` / `RC=0` |
| 2 NOT_JUDGED | 同上 + `FP_PACKS_ROOT=/tmp/definitely-no-packs` | `pass=0 fail=0 skip=21` / `0/14 + 0/6 covered` / `coverage=NOT-JUDGED` / `probe-exit=2` / `RC=2`；每条 SKIP 下打印 `needs a fleet-packs checkout; looked for …manifest.json and …manifest.json` |
| 1 RED | `FP_PACKS_ROOT=/tmp/fp-r75`（`../fleet-packs` 的副本，删掉 proposer 的 `mcpTools["blueprint-author"]`） | `state=RED failed=[R1S1, R1S3b, R1S4, R1S5, R2S1, R2S3, R3S1, RECON1e, RECON2]` / `probe-exit=1` / `RC=1` |
| 3 ANCHOR_BROKEN | 往 `specs/tide-proposer-recon/spec.md` 插一条 `#### Scenario: round75 …`（无判块） | `state=ANCHOR-BROKEN tide-proposer-recon: missing=[round75 red control …]` / `probe-exit=3` / `RC=3`，`cmp` 还原 → `RESTORED_IDENTICAL` |

### 读者的四个分支（把 step 的 shell 原样抽成 `/tmp/reader-step.sh` 逐分支实跑）

| 形状 | 读数 |
|---|---|
| state 0 | `STEP_RC=0` + `::notice::probe state 0 (GREEN)` |
| state 2 | `STEP_RC=0` + `::notice::probe state 2 (NOT_JUDGED)` |
| state 1 | `STEP_RC=1` + `::error::probe state 1` |
| state 3 | `STEP_RC=1` + `::error::probe state 3 (ANCHOR_BROKEN)` |
| probe 不在树（`cd /tmp`） | `STEP_RC=0` + `::notice::probe 不在树里…` |

**读者会红，才是读者**（前三轮反复踩的正是「只加了展示层、没加会红的那一环」）。

### YAML 与未受影响

- `ruby -ryaml -e 'YAML.load_file(".github/workflows/ci.yml")'` → `YAML_OK jobs: tier-plan,unit,unit-coverage,gates,e2e,e2e-budget,dsh-contracts`
- `openspec validate blueprint-authoring-skills --strict` → `Change 'blueprint-authoring-skills' is valid` / `RC=0`
- `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` → `tests 57 / pass 12 / fail 0 / skipped 45`（第七十四轮读数不变）
- `node --test scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0`
- `node --check openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` 通过。`npx biome check` 对该路径报 `No files were processed`——`openspec/` 被 biome 配置忽略，不是漏检。

本机没有跑全量（8GB 机器，纪律如此）；全量交 CI。

## 四、仍然没闭的两半（不宣称闭环）

1. **单仓 CI 形状只到 `state 2`**：21 个 Scenario 一个都没判。它们要 fleet-packs 检出，而 CI 是单仓检出——要让它们在 CI 里真判，得把 pack 声明搬进仓内夹具（那就是第二个真源，会漂），或者让 CI 检出 fleet-packs（跨仓依赖，需调度岗定）。本轮不自己拍板。
2. **`validateTideTopology` 仍无生产调用方**：`grep -rn "tide-topology"` 排除自身后零 importer，复证未变。把校验器接进 gate 是**改调度/可靠性行为**，按 `pattern-change-needs-blueprint-story` 要有蓝图故事授权（本 change 头部是 `story: none` + 「纯工具/测试基建」豁免），本岗位不自行拍板 → 报回调度岗与主理人。

## 五、环境门

**3.2 端到端真机演练**：仍 `BLOCKED(needs-environment)`，未勾。解除条件：一台有活舰队运行时的机器（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面都在线），按 tasks 2.35 的五步留证据链。本机 8GB 没有舰队运行时，伪造五步证据链比不勾更坏。

## 六、未提交

按轮次规则不 `git commit`、不合并、不动生产 tag；改动面 4 个文件（`notes/probe-scenarios.mjs`、`.github/workflows/ci.yml`、`tasks.md`、`proposal.md`）+ 本记录，由 Tide 门在 gate 后结账。
