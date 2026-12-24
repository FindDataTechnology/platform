# Review — fix-pack-memory-noop-stale-baseline（审核岗）

verdict: pass

- wave: backlog-1797775000803-ch4882
- change: fix-pack-memory-noop-stale-baseline（skip_specs: true，无 specs/ delta；契约 = proposal What Changes + tasks.md）
- branch: drive/fix-pack-memory-noop-stale-baseline
- base: 10b06049938b053f57bc8e3a13d7e68785e85c52
- head: 25183f55859056432c9a0cca37d4ecc3663c4da6（tide-collector 的交付提交，其父即 base）
- 判据对象：`git diff 10b0604993..HEAD` = scripts/test-pack-memory-noop.mjs(235→453) + 本 change 的 proposal/tasks/notes；`lib/` 零改动
- 本轮：四维全部实测（含独立重建的 pre-wiring 树做正向 + 四项负向对照），MUST 级发现 0 条 → 通过；should-fix 3 条已记录，交提案岗/主理人在合并前处置

## 一、四维结论

| 维 | 结论 | 关键证据 |
|---|---|---|
| ① spec 一致性（对拍 proposal What Changes + tasks 1.1–1.5） | pass | 5 条任务声明逐条复现，行号指针 11 处全部精确命中（见 §2.2） |
| ② 代码质量（ponytail） | pass，should-fix 3 | 独立正向/负向对照全过；无 must-fix（见 §3） |
| ③ 五条硬约束 | 判据在真实数据触发 ✔ / 验证链到本地判定环 ✔、CI 环不可达（记录）/ 不宣称闭环（如实）/ 无抓取 / 单子项目 ✔ | 见 §2.3–§2.5、§4 |
| ④ 词汇（CONTEXT.md Language _Avoid_） | pass（本 change 零命中） | `node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs` 的红全部落在 `../fleet-packs` 自身（role set / 5 条硬约束 vs 7 文件），本 change 未触任何被点名文件（见 §3.4） |

## 二、实测证据（命令 + 真实输出）

### 2.1 交付树与白名单
```
$ git rev-parse HEAD → 25183f5585…4da6
$ git diff --stat 10b0604993..HEAD
  scripts/test-pack-memory-noop.mjs | 246 +++++---   （唯一产品文件）
  …/proposal.md / tasks.md / notes/*.md                （本 change 自身）
$ git log --oneline --merges 10b0604993..HEAD → 空（未合并 main）；HEAD 的父 = base
$ gh api repos/FindDataTechnology/platform/commits/25183f5585… → 422 No commit found（未推送）
```

### 2.2 tasks.md 的行号指针逐条核对（11/11 命中）
`:159 ACCEPTED_DRIFT_ROWS` / `:203 ACCEPTED_DRIFT` / `:208 acceptedDrift` / `:293 消费点`（`const accepted = acceptedDrift(label, before, after);`）/ `:310 fired 断言` / `:394`、`:427` 两条无历史判据 / `:102 REQUIRE_DIFFERENTIAL` / `:103 unavailable` / `:58 gitOrNull` / `:77 historyDepth`。

### 2.3 交付树（导出形状）跑 tasks 声明的单文件测试
```
$ node --test scripts/test-pack-memory-noop.mjs
ℹ tests 6  ℹ pass 2  ℹ fail 0  ℹ skipped 4   rc=0
$ REQUIRE_DIFFERENTIAL=1 node --test scripts/test-pack-memory-noop.mjs
ℹ pass 2  ℹ fail 4  ℹ skipped 0   rc=1
  AssertionError: REQUIRE_DIFFERENTIAL=1 but the differential did not run:
  the introducing commit is this export's root (no parent) — nothing to compare against
```
与 tasks 1.2 / 1.4 声明逐字一致（「6 / 2 / 4」并非「差分跑了」，文件本身在注释里也这么写）。

### 2.4 独立重建真 pre-wiring 树：正向 + 四项负向对照（本轮自建，跑完即删）
建法：`git -C ../paas archive 030583096 lib` 作首提交 + 8 空提交 + 当前 lib/scripts/packages/package.json，
`git rev-list --count HEAD` = 10，`git log -S validateMemoryBlock` 唯一命中 = 末提交。
```
A 正向（白名单在，真漂移）                → tests 6 / pass 6 / fail 0 / skipped 0  rc=0
B 负向（消费点 accepted=null = 改前行为） → 1 fail，差异恰好两条且逐字等于登记行，无第三条
    before:[agent_a1_declares_nope] after:[agent_a1_extends_resources]
    before:[…agent, or bot]        after:[…agent, bot, or declarative module]
C 负向（acceptedDrift → ACCEPTED_DRIFT_ROWS[0]） → 2 fail，含
    "a third drift on an accepted label was silenced"（+ fired 断言）
D 负向（driftKey 退化为 label-only）            → 1 fail
E 负向（已白名单 manifest 注入 memory 声明）    → 2 fail：「changed behaviour…」+「no longer matches today's validator」
```
E 是本轮补的最强一条：**白名单没有把绊线弄瞎** —— 同一标签上出现 memory 相关升级仍会红。
另：登记白名单的 `before` 不是自证 —— `git -C ../paas show 030583096:lib/pack-manifest.js` grep 到
`agent 'a1' declares '${name}' … which the pack itself does not declare`（:1815）与
`a pack must contain at least one skill, MCP reference, agent, or bot`（:2326），且 `grep -c validateMemoryBlock` = 0
（接线前），转录为真。

### 2.5 判据在真实数据上触发（真 public CI 日志，不是「提交在祖先链」）
```
$ gh api …/runs/49520172117 --jq .head_sha → 793f4d97c266…23de
$ gh api …/runs/49520172117/jobs → 唯一红 = unit (shard 5/8)
$ gh api …/jobs/152471394514/logs | grep -c test-pack-memory-noop → 0   （shard 5 里本文件 0 次出现）
$ 该日志唯一失败断言 → scripts/test-route-assembly.mjs:164
$ gh api …/jobs/(shard 1)/logs → "▶ scripts/test-pack-memory-noop.mjs"
  ℹ tests 4 / pass 0 / fail 0 / skipped 4（export 形状：root commit 无父，四条差分全 skip，job success）
```
即：**提案 Why 的「CI 红 = 本文件断言失败」不成立**（本文件在该 run 里跑过且绿，红是 route-assembly），
实施岗在 proposal「前提核对」与 notes §3 已自行实测记录，未隐瞒 —— 这条按 should-fix 交提案岗改叙事，不作 block。

## 三、findings（ponytail 分级，无 must-fix）

**Should fix**

1. **测试头注释的源码指针已过期**（`scripts/test-pack-memory-noop.mjs:18`，源头同错见 `proposal.md:19`）
   - 现状：写 memory 校验在 `lib/pack-manifest.js:2568/3238` 触发。
   - 复现：`sed -n '2568p;3238p' lib/pack-manifest.js` → 2568 是 harness/model 注释、3238 是 delegation
     去重 fail；真正的闸是 **:2600/:2608**（`a.memory`/`a.memory_scope` → `validateAgentMemory`）与
     **:3279/:3280**（`manifest.memory` → `validateMemoryBlock`）。
   - 后果：本 change 的全部论证（「两处漂移与 memory 无关」）就挂在这两个指针上，读者按指针找不到闸 → 论证不可复核。
   - 最小修法：改成 `:2600/:3279`，或去掉行号只写字段名（行号必再腐化）。`proposal.md:15` 的 `:2632` 同样过期（实际 2655-2681）。
2. **proposal 行数与文件不符**（`proposal.md:42`）
   - 写「235 → 446 行」，实测 `wc -l` = 453，tasks.md 1.2 自己也写 453。
   - 后果：唯一核对手段是对不上；改一字即可。
3. **Why 的红不存在且归因错**（`proposal.md:9-21`）
   - 复现见 §2.5：本文件在 shard 1 跑过且 4 skip 全绿；同 run 的红是 `scripts/test-route-assembly.mjs`。
   - 后果：按现叙事入档，归档里会留下一条查无此事的红；合并本 change 不会让任何 job 由红转绿（它修的是「真历史树上必红」的腐化，本轮 §2.4-B 已证）。
   - 处置：提案岗重写 Why（或主理人合并前在 change 里加一句更正），实施岗无权改叙事。

**Nice to have**

4. `GIT_HAS_NO_ANSWER`（`scripts/test-pack-memory-noop.mjs:54-55`）把 `ambiguous argument` 也归入「问不出」，
   而注释只声明「三类」。今天没有可复现的错误结果（rename 情形会被 `:394` 的 readFileSync 直接打红），
   故不升级；若要收紧，删掉该分支即可。

## 四、未验到的一环（如实记录，不作 pass 依据）

- **CI 关**：本分支 8 处字节一次也没进过 CI（`gh api …/commits/25183f55…` → 422；`git ls-remote github refs/heads/drive/…` 空）。
  本轮把「同一判定环」在本地重建的真 pre-wiring 树上跑通（§2.4-A），CI 关只能等合并后由 main 触发 —— 未验到。
- **闭环**：`REQUIRE_DIFFERENTIAL=1` 全仓与 CI 无任何作业/定时任务设它；实施岗自己在 tasks 1.4 与 notes §4 写「不宣称闭环」，
  故不构成「宣称闭环缺读者」的 block。真 CI 日志（§2.5）恰好证明该 flag 的必要性：export 形状下 pass 0 / skipped 4 仍是绿的。

## 五、复跑命令（任一条都可独立重放）

```
node --test scripts/test-pack-memory-noop.mjs
REQUIRE_DIFFERENTIAL=1 node --test scripts/test-pack-memory-noop.mjs
node scripts/check-tide-norm-drift.mjs --pack ../fleet-packs
openspec validate fix-pack-memory-noop-stale-baseline --strict
gh api repos/FindDataTechnology/platform/actions/jobs/152471394514/logs | grep -c test-pack-memory-noop
```
