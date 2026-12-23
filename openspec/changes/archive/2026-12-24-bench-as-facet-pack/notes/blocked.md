# steward merge — BLOCKED (pre_existing_dirt)

- change: `bench-as-facet-pack`
- branch: `drive/bench-as-facet-pack`
- repo/worktree: `/Users/chengsishi/finddata/paas-tide-drive-bench-as-facet-pack-wt`
- date: 2026-12-23
- 结论: **BLOCKED**，脚本在步骤 2/8 的 worktree clean guard 退出（exit 3），合并未开始。

## 已跑到哪一步（真实输出要点）

1/8 `node scripts/tide.mjs admit --change bench-as-facet-pack --json --db ~/.facet/tide.db` → exit 0：

```json
{"ok": true, "changeId": "bench-as-facet-pack", "archived": null, "missing": [],
 "verifySource": "verify-row",
 "evidence": {
   "implement": [
     {"taskId": "bl-bench-as-facet-pack--1.2", "status": "ready", "gate": "unknown"},
     {"taskId": "bl-bench-as-facet-pack--1.1", "status": "ready", "gate": "unknown"}],
   "review":  [{"taskId": "bl-bench-as-facet-pack--2.1", "verdict": "pass"}],
   "verify":  [{"taskId": "bl-bench-as-facet-pack--3.1", "verdict": "pass", "gate": "pass"}]}}
```

2/8 worktree clean guard：`git checkout -- .facet-acp-sessions.json` 已还原该文件，但仍有以下**非本 change** 的未提交改动命中 guard：

```
?? openspec/changes/archive/2026-12-17-gate-snapshot-pin-discipline/notes/verify-1797965177871.md
?? openspec/changes/archive/2026-12-17-gate-snapshot-pin-discipline/notes/verify-1797965189495.md
?? openspec/changes/archive/2026-12-17-gate-snapshot-pin-discipline/notes/verify-1797965197585.md
?? openspec/changes/archive/2026-12-17-gate-snapshot-pin-discipline/notes/verify-1797965211343.md
?? openspec/changes/archive/2026-12-17-gate-snapshot-pin-discipline/notes/verify-1797965263384.md
?? openspec/changes/pack-demo/
?? openspec/changes/steward-demo/
STOP(pre_existing_dirt): 未提交改动不是本回合的清理对象
```

（注：`openspec/changes/archive/<slug>/notes/` 不在 guard 的排除正则 `\?\? openspec/changes/[^/]+/notes/` 覆盖范围内，且 `pack-demo/`、`steward-demo/` 是其他会话的 active change 目录。）

## 解除条件

- 上述 5 个 archive verify notes 与 `openspec/changes/pack-demo/`、`openspec/changes/steward-demo/` 须由归属会话提交/清理（或由维护者决定其去向），使 `git status --porcelain` 对 guard 为空。
- 工作树干净后重跑 steward merge 脚本即可继续：admit 已 exit 0、`missing: []`，无需 `STEWARD_ALLOW_OWN_ROW`。

## 第 2 轮复跑（2026-12-23，续跑）

- 环境：Bash 默认 PATH 缺 `git`/`grep`/`bash`（首跑 exit 127 "bash: command not found"、次跑 exit 5 "git: command not found"，均未改动仓库）；`export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"` 后重跑脚本。
- 1/8 admit：exit 0，`ok: true`, `missing: []`，`verifySource: "verify-row"`，implement 1.1/1.2 `status=ready gate=unknown (env_gated_pending: ci-not-covered commit 5e2b2d795)`，review 2.1 `pass`，verify 3.1 `pass gate=pass`。
- 2/8 worktree clean guard：同样的 7 项脏改动命中，`STOP(pre_existing_dirt)`，**exit 3**；合并/校验/归档/push 均未执行。
- HEAD 仍为 `fcbfee509a`，分支 `drive/bench-as-facet-pack`，无新提交。

## 复跑命令

```sh
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
node /Users/chengsishi/finddata/paas-tide-drive-bench-as-facet-pack-wt/scripts/tide.mjs admit --change bench-as-facet-pack --json --db /Users/chengsishi/.facet/tide.db
```