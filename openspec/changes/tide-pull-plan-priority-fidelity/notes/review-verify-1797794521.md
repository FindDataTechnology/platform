# Review evidence — bl-tide-pull-plan-priority-fidelity--review-verify

- verdict: **block**
- byRole: tide-reviewer（审核岗）
- at: 2026-12-21T03:22+08:00 (epoch 1797794521)
- HEAD: 6d4ef1bc2767121434fc8d66e4ca89ed46e931b9（== origin/main）；工作树 diff 仅 M .facet-acp-sessions.json + ?? notes/

## 实跑输出（本树，命令原文）

1) `openspec validate tide-pull-plan-priority-fidelity --strict`
   → `Change 'tide-pull-plan-priority-fidelity' is valid`  rc=0

2) `node --test scripts/test-pull-plan-priority-fidelity.mjs`
   → tests 17 / pass 17 / fail 0  rc=0（该文件 :12 只 import ./lib/pull-plan.mjs，全文无 sliceRound / tide-drive）

3) `node --test scripts/test-tide-drive.mjs`
   → tests 55 / pass 55 / fail 0  rc=0（其中 :668-686 是唯一能在 capacityDeferred 映射回退时变红的断言）

4) 三场景探针（node --input-type=module 导入 scripts/tide-drive.mjs sliceRound + scripts/lib/pull-plan.mjs mergePlan）
   - A1: sliceRound({ranked:[prio(pool,100),low(pool,0),rw(rework,0)],limit:20,free:0})
     → capacityDeferred = [rw(rework,0), prio(pool,100), low(pool,0)]；prio.priority===100 true / prio.mode===pool true / rw.mode===rework true / low.priority===0 true
   - A2: planEntryOf 同款映射 → mergePlan([], next, {now}) → 顺序 rw|rework|0 → prio|pool|100 → low|pool|0（prio 在 low 前，二者 pool）
   - A3: 同 priority 输出 first,second；sliceRound free=2 时 planned = rw-a|rework|120, pl-c|pool|10

5) 突变实测（/tmp 副本，不改工作树）
   - 突变 1：scripts/tide-drive.mjs:1144-1147 的 `...p` 还原为 `{ changeId: p.changeId, reason }`
     - `node --test scripts/test-pull-plan-priority-fidelity.mjs` → tests 17 / pass 17 / fail 0（无区分力）
     - `node --test scripts/test-tide-drive.mjs` → tests 55 / pass 54 / fail 1（✖ sliceRound: 无空槽时 capacityDeferred 保留 rework 的 mode/redo/priority；actual: undefined, expected: 'rework'）
   - 突变 2：scripts/tide-drive.mjs:2792-2801 planEntryOf 改为 `{ changeId, mode:"pool", priority:0, at, repo }`
     - test-pull-plan-priority-fidelity 17/17 pass、test-tide-drive 55/55 pass、test/tide-drive-plan-liveness 4/4 pass（全绿，A2 映射无任何测试覆盖）

6) `node scripts/tide-regate.mjs bl-tide-pull-plan-priority-fidelity--review-verify --role verifier --dry-run --db ~/.facet/tide.db`
   → verdict unknown (missing: ci)
   - file-whitelist: pass — 1 path(s) outside derived scope
   - ci: unknown — no CI run for commit 6d4ef1bc2 yet (nor for its pushed base 6d4ef1bc2)
   - acceptance: pass
   - openspec: pass
   - lint: pass

7) `node scripts/check-story-acceptance-decl.mjs tide-pull-plan-priority-fidelity`
   → rc=1：ACCEPTANCE_STORY_UNKNOWN us-tide-pull-plan-priority-fidelity.A1/A2/A3（故事不在任何产品蓝图里；17 个在途 change 中 10 个同红）

## 判词

- ① spec 一致性：Requirement 与 A1/A2/A3 行为在最终文件成立（见 4）。
- ② 代码质量：生产实现无 bug（scripts/tide-drive.mjs:1144-1147 / :2792-2813）；
  must-fix：acceptance.yaml:5-19 把三场景映射到的单文件测试零引用 sliceRound（突变 1 仍 17/17 绿）；
  must-fix：A2 的 planEntryOf 映射零测试（突变 2 三套测试全绿）；
  should-fix：scripts/test-pull-plan-priority-fidelity.mjs:156-175 test #6 注释仍称「capacityDeferred 来自 sliceRound，可能没有 mode 字段（默认 pool）」，与 A1 相反。
- ③ 硬约束：① 负向对照在指定判据上不触发（突变 1）；② 验证链停在本地，CI 未判（no CI run for 6d4ef1bc2）。
- ④ 词汇：『内容』3 处（proposal.md:44、acceptance.yaml:3、tasks.yaml:20）一般名词，不阻断。
- 越界改动：无功能代码越界；仅 .facet-acp-sessions.json（运行时状态）+ 本 notes。
