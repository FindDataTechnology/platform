# steward merge BLOCKED (round 2) — fix-judge-fix-package-test-faces

- 日期：2026-12-25 01:14 CST
- 角色：tide-steward（主理人 · 合并回合，续跑第 2 轮）
- repo（工作树）：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt`
- 分支：`drive/fix-judge-fix-package-test-faces`
- 当前 HEAD：`dab56addca24e12930547b7d6a92ec73006b0b0f`
- 当前 origin/main：`e33c086dbdf69862a86204bf501e246d00223d98`
- 交付提交（已在 origin/main）：`b17ba23885288af17c1b7aa44329dd879ae0acb4`
  （`git merge-base --is-ancestor b17ba23885 origin/main` → rc=0）

## 结论

BLOCKED(no-admit)：第 1 步 admit 读面仍返回 `ok: false`（exit 1），按脚本硬规则在
merge 之前 STOP。未执行 merge / archive / push。

## admit 真实输出

复跑命令：

```sh
node scripts/tide.mjs admit --change fix-judge-fix-package-test-faces --json --db /Users/chengsishi/.facet/tide.db
echo "ADMIT_RC=$?"
```

真实返回（exit 1）：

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
      {
        "taskId": "bl-fix-judge-fix-package-test-faces",
        "status": "running",
        "gate": null
      }
    ],
    "review": [
      {
        "taskId": "bl-fix-judge-fix-package-test-faces--review",
        "verdict": "pass",
        "reasons": []
      }
    ],
    "verify": [
      {
        "taskId": "bl-fix-judge-fix-package-test-faces--verify",
        "verdict": "block",
        "gate": null,
        "envGatedPending": false
      }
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

`ADMIT_RC=1`

## 旁证（不改变 admit 结论）

- `openspec validate fix-judge-fix-package-test-faces --strict` → `Change 'fix-judge-fix-package-test-faces' is valid`（rc=0，`skip_specs` INFO）。
- 本 change 的交付提交 `b17ba23885` 已是 origin/main 的祖先（rc=0）；当前 active change 目录仍留在 openspec/changes/。
- 但台账 implement 行仍是 `running` + `gate: null`，verify 行仍是 `verdict: block` + `gate: null`，缺的两条证据没有补齐，合入门不得开启。

## 解除条件

1. 调度/验证岗按 `nextActions` 补齐验证证据：
   `node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces--verify --role verifier`
   （或 `tide dispatch --changes fix-judge-fix-package-test-faces --role verifier`），把 verify 行推进到 pass。
2. implement 行 `bl-fix-judge-fix-package-test-faces` 落 gate 并退出 running。
3. 两条缺失项清零后，`tide admit --change fix-judge-fix-package-test-faces --json` 返回 `ok: true`，再重跑主理人合并回合（本回合之后的 clean guard → merge → validate/archive → push）。

## 本回合未做

- 未 merge、未 push、未 archive、未改任何 feature 代码或 tasks.md；
- 只在白名单目录 `openspec/changes/fix-judge-fix-package-test-faces/notes/` 新增本阻塞记录（未提交）；
- 既有 `.facet-acp-sessions.json` 脏改动未触碰。