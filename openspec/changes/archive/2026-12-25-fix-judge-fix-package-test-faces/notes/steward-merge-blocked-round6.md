# steward merge BLOCKED (round 6) — fix-judge-fix-package-test-faces

- 日期：2026-12-25 02:12 CST
- 角色：tide-steward（主理人 · 合并回合，续跑第 2 轮）
- repo（工作树）：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt`
- 分支：`drive/fix-judge-fix-package-test-faces`
- 当前 HEAD：`28df68a258f145c0739fad487fd42f4aca5151bd`（本卡基线）
- 当前 origin/main：`a2ded4a3d06e4f8c4407d95eb3538132268e3f2d`

## 结论

**BLOCKED(no-admit)**：合并脚本第 1 步 `tide admit --change fix-judge-fix-package-test-faces --json`
仍返回 `ok: false`，按硬规则在 merge 之前 `STOP(no-admit)`（exit 4）。未执行 merge / validate-archive / push。
本回合只在白名单目录 `openspec/changes/fix-judge-fix-package-test-faces/notes/` 新增本阻塞记录，
未改任何 feature 代码、tasks.md 或 verdict。

## 复跑命令与真实输出

```sh
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt
node scripts/tide.mjs admit --change fix-judge-fix-package-test-faces --json --db /Users/chengsishi/.facet/tide.db
echo "ADMIT_RC=$?"
```

真实返回（脚本内 `STOP(no-admit)`，整体 exit 4）：

```json
{
  "ok": false,
  "changeId": "fix-judge-fix-package-test-faces",
  "archived": null,
  "missing": [
    "bl-fix-judge-fix-package-test-faces:gate",
    "bl-fix-judge-fix-package-test-faces--verify:verify"
  ],
  "evidence": {
    "implement": [
      { "taskId": "bl-fix-judge-fix-package-test-faces", "status": "running", "gate": null }
    ],
    "review": [
      { "taskId": "bl-fix-judge-fix-package-test-faces--review", "verdict": "pass", "reasons": [] }
    ],
    "verify": [
      { "taskId": "bl-fix-judge-fix-package-test-faces--verify", "verdict": "block", "gate": null, "envGatedPending": false }
    ]
  },
  "envGatedPending": [],
  "verifySource": "verify-row",
  "nextActions": [
    {
      "taskId": "bl-fix-judge-fix-package-test-faces--verify",
      "stage": "verify",
      "role": "tide-verifier",
      "status": "queued",
      "action": "tide dispatch --changes fix-judge-fix-package-test-faces --role verifier",
      "filing": "node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces--verify --role verifier"
    }
  ]
}
```

## 与 round 5 对比

- 缺失项完全一致：`bl-fix-judge-fix-package-test-faces:gate`、`bl-fix-judge-fix-package-test-faces--verify:verify`；
- implement 行仍 `running` / `gate: null`；review 行 `verdict: pass`；verify 行 `verdict: block` / `gate: null`；
- 工作树仅既有 ` M .facet-acp-sessions.json`（未触碰），未提交任何改动。

## 解除条件

1. verify 行 `bl-fix-judge-fix-package-test-faces--verify`（`queued`）由验证岗真正跑一轮并把 verdict 落成 `pass`：
   `tide dispatch --changes fix-judge-fix-package-test-faces --role verifier` →
   `node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces--verify --role verifier`；
   过闸前提：CI 有覆盖该提交的真实绿 run 且 `notes/verify.md` 写 `verdict: pass`。
2. verify 过闸后 `missing` 只剩本卡行 `bl-fix-judge-fix-package-test-faces:gate`（steward 自身 running 行），
   此时可用 `STEWARD_ALLOW_OWN_ROW=1` 重跑合并回合脚本（clean guard → merge --no-ff → strict/notes/archive → push）。
3. 两条 `missing` 清零（或只剩本卡行）后重跑主理人合并回合脚本。

## 本回合未做

- 未 merge、未 push、未 archive、未改 feature 代码或 tasks.md、未动生产 tag；
- 未改 `notes/verify.md`（verdict 是验证岗裁决，主理人不越权自证）；
- 只在白名单目录 `openspec/changes/fix-judge-fix-package-test-faces/notes/` 新增本记录（未提交）；
- 既有 `.facet-acp-sessions.json` 脏改动未触碰。