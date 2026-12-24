# steward merge BLOCKED (round 5) — fix-judge-fix-package-test-faces

- 日期：2026-12-25 01:58 CST
- 角色：tide-steward（主理人 · 合并回合，续跑第 5 轮）
- repo（工作树）：`/Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt`
- 分支：`drive/fix-judge-fix-package-test-faces`
- 当前 HEAD：`5e6339cff42b3c5412d7f114af3b37b0ef949f16`（本卡基线）
- 当前 origin/main：`b308ce5c60d56a5bf2c7f0314236557ac333e584`

## 结论

**BLOCKED(no-admit)**：合并脚本第 1 步 `tide admit` 读面仍返回 `ok: false`（exit 1），
按硬规则在 merge 之前 `STOP(no-admit)`（exit 4）。未执行 merge / validate-archive / push。
本回合只在白名单目录 `openspec/changes/fix-judge-fix-package-test-faces/notes/` 新增本阻塞记录，
未改任何 feature 代码、tasks.md 或台账里的 verdict。

## 复跑命令与真实输出

```sh
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt
node scripts/tide.mjs admit --change fix-judge-fix-package-test-faces --json --db /Users/chengsishi/.facet/tide.db
echo "ADMIT_RC=$?"
```

真实返回（`ADMIT_RC=1`，合并脚本因之 `STOP(no-admit)`，exit 4）：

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

## 台账事实（PostgreSQL tide @ 127.0.0.1:5432，本回合直查 `task_ledger` / `wave_reviews` / `wave_ledger`）

| task_id | kind | status | wave_id | 备注 |
|---|---|---|---|---|
| `bl-fix-judge-fix-package-test-faces` | implement | `running` | `backlog-1798134503320-q0l7ql`（open，本合并卡所在波） | 即本 steward 合并卡自身（attempt 1，lease_owner=`backlog-doubao-acp`）；`evidence_ref: NULL` → `gate: null` |
| `bl-fix-judge-fix-package-test-faces--review` | review | `done` | `backlog-1797866885887-5x8npj`（closed） | verdict `pass` |
| `bl-fix-judge-fix-package-test-faces--verify` | verify | `queued` | `backlog-1798134099425-7oprii`（closed） | `evidence_ref: NULL` → `gate: null`；attempt 0 |

- verify 最新判词（`wave_reviews`，verdict `block`，round 1，at 1798111105397）：`missing: ci, acceptance`；
  `ci: unknown — CI: in_progress …`；`acceptance: fail — 1 acceptance item(s) not pass: verify-verdict`。
- verify 卡验收项：`openspec/changes/fix-judge-fix-package-test-faces/notes/verify.md` 需含
  `verdict: pass`——该文件当前写的是 `verdict: block`。
- verify 卡所在波 `backlog-1798134099425-7oprii` 已 closed；该行（queued）在 `task_events` 里反复
  `task.adopted_from_closed_wave` → `offered` → 波被 `closeWave` 强关 → `task.stale_offered_reclaimed`
  回到 `queued`（最近一次 01:47:36–01:47:37），仍未被 verifier lane 真正跑到。
- 公开仓 CI：`gh run list --repo FindDataTechnology/platform --commit 5e6339cff42b3c5412d7f114af3b37b0ef949f16 --limit 5 --json ...` → `[]`；
  `--commit feb8d7c0366ae3a117f9d3a5ba3e3827144000d1` → `[]`（分支/基线提交在公开仓无 run）。

## 旁证（不改变 admit 结论）

- `openspec validate fix-judge-fix-package-test-faces --strict` → `Change 'fix-judge-fix-package-test-faces' is valid`（rc=0，skip_specs INFO）。
- `git status --short` 只有既有的 ` M .facet-acp-sessions.json`（未触碰）。
- 本卡验收 `ticks`（tasks.md 含 `- [x]`）已满足：tasks.md 4 条全 `[x]`。

## 解除条件

1. verify 行 `bl-fix-judge-fix-package-test-faces--verify`（当前 `queued`，所在波已 closed）需验证岗
   真正跑一轮并把 verdict 落成 `pass`：先 `tide dispatch --changes fix-judge-fix-package-test-faces --role verifier`，
   再 `node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces--verify --role verifier`；
   过闸前提是 `ci` 有覆盖该提交的真实绿 run 且 `notes/verify.md` 写 `verdict: pass`。
2. verify 过闸后 `missing` 只剩本卡行 `bl-fix-judge-fix-package-test-faces:gate`（steward 自身 running 行），
   此时可用 `STEWARD_ALLOW_OWN_ROW=1` 重跑合并回合脚本（clean guard → merge --no-ff → strict/notes/archive → push）。
3. 两条 `missing` 清零（或只剩本卡行）后重跑主理人合并回合脚本。

## 本回合未做

- 未 merge、未 push、未 archive、未改 feature 代码或 tasks.md、未动生产 tag；
- 未改 `notes/verify.md`（verdict 是验证岗的裁决，主理人不越权自证）；
- 只在白名单目录 `openspec/changes/fix-judge-fix-package-test-faces/notes/` 新增本记录（未提交）；
- 既有 `.facet-acp-sessions.json` 脏改动未触碰。