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
