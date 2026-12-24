# steward merge — yongyi-memory-story-evidence-batch1

- repo: /Users/chengsishi/finddata/paas-tide-drive-yongyi-memory-story-evidence-batch1-wt
- worktree: /Users/chengsishi/finddata/paas-tide-drive-yongyi-memory-story-evidence-batch1-wt
- branch: drive/yongyi-memory-story-evidence-batch1
- merged: 8f2e42bcc87147d040a60705ee280210185a5e68

eval delta:
done_cards_aligned: 127（近 7 天合计；done_cards 348）
gate_pass_code: 89.7%（近 7 天 434/484）
slot_hours_per_card: 5.98 h/卡（近 7 天均值）

- post-merge admit: exit 0 (archived=null; missing=[])

---

## 第 4 轮（steward merge round，2026-12-24）实况

- admit（step 1）: exit 0 —— missing: []；implement 1.1 gate=pass；review-verify verdict=pass；verify combined-judge-card gate=pass
- worktree clean guard（step 2）: `git checkout -- .facet-acp-sessions.json` 后 `git status --porcelain` 干净（上一轮 pre_existing_dirt 已解除）
- merge --no-ff drive/yongyi-memory-story-evidence-batch1 → origin/main: `Already up to date.`（分支 tip == origin/main == 8f2e42bcc；未产生新 commit）
- 注：step 3 首推被 pre-push `lint-changed` 拦（临时 merge worktree 无 node_modules/biome）；在 merge worktree 里 symlink node_modules 后重推 → `Everything up-to-date` rc=0
- validate --strict（step 4）: `Change 'yongyi-memory-story-evidence-batch1' is valid`（skip_specs: true，zero deltas accepted）
- ensure-purpose（step 3.5）: 无需补齐
- archive（step 6）: `2026-12-24-yongyi-memory-story-evidence-batch1`；备份 /tmp/openspec-specs-20261224-080916-yongyi-memory-story-evidence-batch1
- push drive/yongyi-memory-story-evidence-batch1（step 7）: **rejected (non-fast-forward)** —— 远端 lane 分支停在 b871b0e3（2026-12-20），与本地（已 ff 到 origin/main 8f2e42bc）分叉（远端 15 条不在 main、本地 926 条不在远端）→ STOP(push) exit 7
- step 8 未执行：post-merge admit 重跑 exit 0（见上），但未 file `bl-yongyi-memory-story-evidence-batch1--merge` 的 review-state（脚本在 step 7 停）

### 前轮记录（第 1–3 轮，归档前原文）

# steward merge round — yongyi-memory-story-evidence-batch1

- 时间：2026-12-23（Asia/Shanghai）
- repo/worktree：`/Users/chengsishi/finddata/paas-tide-drive-yongyi-memory-story-evidence-batch1-wt`
- lane 分支：`drive/yongyi-memory-story-evidence-batch1`
- 当前 worktree HEAD：`2eee4dcc02`（= 任务基线 `2eee4dcc02d14edffecd4609b339144bcb42ed96`）
- 结果：**BLOCKED(no-admit)** —— 合并门拒绝，未开合并、未 `git add -A`、未改任何代码、未归档。

## 1. 门禁实跑（第 1 步，唯一裁决依据）

命令：

```sh
node /Users/chengsishi/finddata/paas-tide-drive-yongyi-memory-story-evidence-batch1-wt/scripts/tide.mjs \
  admit --change yongyi-memory-story-evidence-batch1 --json --db /Users/chengsishi/.facet/tide.db
```

真实输出（exit 4 → 脚本按 `STOP(no-admit)` 结束回合）：

```json
{
  "ok": false,
  "changeId": "yongyi-memory-story-evidence-batch1",
  "archived": null,
  "missing": [
    "bl-yongyi-memory-story-evidence-batch1--1.1:gate",
    "bl-yongyi-memory-story-evidence-batch1--review-verify:review",
    "verify"
  ],
  "evidence": {
    "implement": [{ "taskId": "bl-yongyi-memory-story-evidence-batch1--1.1", "status": "ready", "gate": "block" }],
    "review": [{
      "taskId": "bl-yongyi-memory-story-evidence-batch1--review-verify",
      "verdict": "block",
      "reasons": [
        "判据面停在静态文本锚：scripts/test-yongyi-memory-stories.mjs:23 has()=text.includes（全文 76 处 has()，无 exec/spawn/网络调用），20/20 探针只 readFileSync 本仓与同级 ../fd-memory 的源码/测试文本，不跑真实端点",
        "us-ym-cross-session.A1 名不副实（scripts/test-yongyi-memory-stories.mjs:31-38）：then 要「注明其来源会话/时间」，探针只锚 fd-memory/src/mcp.ts:118 sourceOf=own|shared",
        "us-ym-pack-shared.A1（scripts/test-yongyi-memory-stories.mjs:88-97）then「写共享区被拒」被实现反证：sharedGrants 仅 lib/memory-scope.js:82 读出无人消费",
        "us-ym-pack-shared.A2（scripts/test-yongyi-memory-stories.mjs:99-105）判据不触真数据：仅锚 memory-scopes.json:3 note 文案 + lib/pack-memory.js:1152 错误串",
        "注释锚可假绿+外部依赖未钉版：fd-memory/src/auth.ts:427-428 与 fd-memory/src/db.ts:1149 锚点在注释里；scripts/test-yongyi-memory-stories.mjs:12 FD=../fd-memory 无 sha 锁"
      ]
    }],
    "verify": []
  },
  "verifySource": "missing"
}
```

`missing` 里没有本卡自己的 `bl-yongyi-memory-story-evidence-batch1--merge:review` 行，因此 **own-row 例外不适用**；缺的是 `1.1:gate`、`review-verify:review`、`verify` 三个他人段落 → 按任务书 `Any OTHER missing segment → STOP and report BLOCKED(no-admit)`。

## 2. 附加事实（本轮亲自观察）

- `openspec/changes/yongyi-memory-story-evidence-batch1/` 当前只有 `acceptance.yaml / proposal.md / tasks.md / tasks.yaml / notes/`，**没有 `specs/<capability>/spec.md` delta**；即使门禁放行，`openspec validate --strict`/`archive` 也缺 delta 可归档。
- worktree `git status --porcelain` 只有 ` M .facet-acp-sessions.json`（框架会话文件，非本回合产物）；无本 change 的未提交实现产物 ⇒ 分支内容停在基线，合并即便放行也只是搬一个空增量。

## 3. 解除条件（全部满足才可重开本卡）

1. `bl-yongyi-memory-story-evidence-batch1--1.1` 由实施岗重做判据面后 `gate=pass`：探针须真实调用 fd-memory 端点（`memory_write_page` / `memory_read_page` 跨会话取回），`FD=../fd-memory` 固定 sha，禁止 `has()` 静态文本锚与注释锚。
2. `bl-yongyi-memory-story-evidence-batch1--review-verify:review` 重新裁决为 `pass`（上表 5 条 reasons 逐条消解，其中 `us-ym-pack-shared.A1「写共享区被拒」` 与实现相反，需么改实现么改 Story 的 THEN）。
3. `verify` 段有证据来源（当前 `verifySource: "missing"`）。
4. change 目录补齐 `specs/<capability>/spec.md` delta，`openspec validate --strict` rc=0。

## 4. 待 owner 拍板的 4 个选项（默认记录后继续）

1. **打回实施岗重做判据面**（推荐）：按上列解除条件 1/2/3 重跑，再走验证岗 → 本卡。
2. **收窄 change 范围**：把无法实证的 3 条 story（`us-ym-cross-session.A1`、`us-ym-pack-shared.A1/A2`）摘出单独立账，只合可实证部分，按新 `tasks.yaml` 重跑合并。
3. **降为 demo 车道**：若本意是「先做个 demo 看看」，按 OpenSpec 手册 demo 不建 change，改落 `docs/demos/<slug>.md`，本卡作废。
4. **维持 BLOCKED 挂账**，等 owner 补证据后再来。

---

# 第 2 轮（续跑，2026-12-24 Asia/Shanghai）——仍 BLOCKED(no-admit)

- 本轮 worktree HEAD：`f20d9f1cd8`（= 本波任务基线 `f20d9f1cd8160476e1e944eeb3faa4c9db89de48`，分支相对基线 **0 个新提交**）
- 结果：**未开合并、未 push main、未 archive、未改任何代码/规格**；本轮唯一写入就是本 note。

## 1. 门禁复跑（同一脚本、同一 DB）

```sh
node <repo>/scripts/tide.mjs admit --change yongyi-memory-story-evidence-batch1 --json --db /Users/chengsishi/.facet/tide.db
```

真实结论（脚本按 `STOP(no-admit)` 退出，exit 4）：

```
tide admit: yongyi-memory-story-evidence-batch1
  ok=false  archived=null  verifySource=missing
  missing:
    bl-yongyi-memory-story-evidence-batch1--1.1:gate        （status=ready, gate=block）
    bl-yongyi-memory-story-evidence-batch1--review-verify:review （verdict=block）
    verify
  evidence.verify = []        ← 空
  nextActions[0]: review / tide-reviewer / queued
    tide dispatch --changes yongyi-memory-story-evidence-batch1 --role reviewer
```

缺的仍是**三段他人段落**，不含本卡自己的 `--merge:review` 行 ⇒ `STEWARD_ALLOW_OWN_ROW=1` 例外不适用，派单里「admit exit 0、缺失（无）」的转述与实时台账不符，采信本次 rc≠0 的实证。

reviewer 的 5 条 block 理由与第 1 轮完全一致（判据面静态文本锚 / `us-ym-cross-session.A1` 名不副实 / `us-ym-pack-shared.A1` 被实现反证 / `us-ym-pack-shared.A2` 不触真数据 / 注释锚可假绿且 `../fd-memory` 未钉 sha），本轮无一条被消解。

## 2. 本轮新增观察

- 环境层面：本机 `PATH` 里没有 `/bin:/usr/bin`（且含未展开的 `$PATH` 片段），直接跑 `bash -c '…'` 会得到 `bash: command not found`。本轮先 `export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH` 才跑通门禁——**这是本机环境问题，不是门禁原因**，记录以免下次误判为「脚本坏了」。
- change 目录仍**没有 `specs/<capability>/spec.md` delta**（只有 `acceptance.yaml / proposal.md / tasks.md / tasks.yaml / notes/`），即使门禁放行，`openspec validate --strict` 与 `openspec archive` 也无 delta 可归档。

## 3. 解除条件（与第 1 轮一致，未变）

1. `--1.1` 由实施岗重做判据面至 `gate=pass`：探针真实调用 fd-memory 端点（跨会话 `memory_write_page` → `memory_read_page` 取回），`FD=../fd-memory` 钉 sha，禁用 `has()` 静态文本锚与注释锚。
2. `--review-verify` 复判 `pass`（5 条理由逐条消解；`us-ym-pack-shared.A1` 要么实现拒绝语义、要么改 Story 的 THEN）。
3. `verify` 段出现证据来源（现为 `missing`）。
4. 补齐 `specs/<capability>/spec.md` delta 且 `openspec validate --strict` rc=0。

## 4. 待 owner 拍板（同第 1 轮 4 选项，默认记录后继续）

① 打回实施岗重做判据面（推荐）；② 收窄 range 只合可实证部分；③ 降 demo 车道作废本卡；④ 维持 BLOCKED 挂账。

report_status：`batches_merged: 0`；`open_escalations: 1`（no-admit：review-verify 判据面静态化，需实施/复核侧重做判据后重判，非主理人可自解）。
