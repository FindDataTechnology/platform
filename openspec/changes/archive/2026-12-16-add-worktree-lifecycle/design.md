# Design: add-worktree-lifecycle

## Context

- memo §B6（`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:50-53`）
  要求 drive 收编后自动回收已合并 worktree，且给「每周一次 worktree 清点报告」。
- drive 建树路径：`scripts/tide-drive.mjs:476`（`git worktree add wt -b drive/<slug>`，
  wt=`~/finddata/paas-tide-drive-<slug>-wt`），全仓只有 `add`，没有 remove/sweep
  （缺席证明见 proposal）。
- `lib/run-worktree.js` 的 remove（`:158`）属 run-workbench 域（platform worker 的
  工作台），路径/生命周期都不同；复用会把两个域绑死，所以本提案另立纯函数。
- 已归档规格 `worktree-hygiene`（`openspec/specs/worktree-hygiene/spec.md:10`）已给出
  「幻影不算脏」的判据（逐文件 hash vs 远端跟踪分支），本提案复用同一判据。

## 复跑（2026-12-13，本 worktree @ 444987dd5，集成线 integrate/tide=33aafb736）

```bash
REF=integrate/tide
for b in $(git for-each-ref --format='%(refname:short)' refs/heads/drive/); do
  git merge-base --is-ancestor "$b" $REF 2>/dev/null || continue
  w=$(git worktree list --porcelain | awk -v br="refs/heads/$b" '/^worktree /{w=$2} $0=="branch "br{print w}')
  real=0
  while IFS= read -r line; do
    st=${line:0:2}; p=${line:3}
    case "$p" in .facet-acp-sessions.json|node_modules/*|.facet-home/*) continue;; esac
    if [ "$st" = "??" ]; then
      if git cat-file -e "$REF:$p" 2>/dev/null; then
        [ "$(git -C "$w" hash-object "$p")" = "$(git rev-parse "$REF:$p")" ] || real=$((real+1))
      else real=$((real+1)); fi
    else
      [ "$(git -C "$w" hash-object "$p" 2>/dev/null)" = "$(git rev-parse "$REF:$p" 2>/dev/null)" ] || real=$((real+1))
    fi
  done < <(git -C "$w" status --porcelain 2>/dev/null)
  echo "$real $b"
done | sort -n
```

真实输出（节选；完整 24 行）：

```
0 drive/blueprint-chan
0 drive/dispatcher-ins
0 drive/watch-notify
1 drive/add-ops-bluepr
1 drive/must-fire-stru
2 drive/bundle-coheren
…
21 drive/flotilla-multi
112 drive/add-payment-le
142 drive/add-domain-blu
```

磁盘（`du -sk`）：29 棵 drive 树共 6.8 GB；3 棵可回收树各约 142–144 MB。
未合入的 5 棵（`acp-harness-ex`、`budget-aware-o`、`gate-judgment-`、`merge-gate-ci-`、
`platform-data-`）一律 keep。

## Goals / Non-Goals

**Goals**

- 已合并分支的真净 drive 树可被逐棵判定、点名、回收；判定纯函数化可 `node --test` 覆盖。
- 默认零删除（报告模式）；真删需显式 `TIDE_WORKTREE_AUTORECLAIM=1`。
- drive 每轮只读扫一次、最多删 5 棵、失败不阻断派发。

**Non-Goals**

- 不删分支 ref（`git worktree remove` 天然保留 ref，可 `worktree add` 拉回）。
- 不回收非 `paas-tide-drive-*` 前缀的树（`/private/tmp/*` 越界树归 `worktree-hygiene` 域报）。
- 不改 `lib/run-worktree.js`；不实现每周报告（sweep 每轮打印即「清点」，周报另立）。
- 不清理未合入分支、不清理有真脏交付的树——这些要人判断（可能是在途交付）。

## Decisions

**D1：纯函数 `reclaimableWorktrees({ worktrees, isMerged, dirtyOf })` 放新文件
`scripts/lib/worktree-lifecycle.mjs`。**
`worktrees: [{path, branch}]`；`isMerged({branch}) -> boolean`；
`dirtyOf({path, ref}) -> string[]`（只返回真脏文件，幻影/忽略面调用方已扣）。
返回 `{reclaim, keep}`，keep 带 `blockers: {merged, dirty[], outOfRoot}`。
理由：`scripts/tide-drive.mjs` 顶层是 CLI 脚本（启动即读 argv/env 并跑 sqlite），
纯逻辑留在里面测试会踩进程副作用——与 `add-blueprint-gap-scan` D1 同款约束。

**D2：合入判据 = `git merge-base --is-ancestor <branch> integrate/tide`，不是 `main`。**
memo 原文「已合入 main」指运行语义上的合并落点；实测本工作线 `origin/main` 落后
（本地 HEAD 444987dd5 不在 `origin/main`=85ee4de47 内），用 main 判会让所有树永远「未合并」。
集成线 `integrate/tide` 是 tide 的真实合并落点（`tide merge` 合到该线），所以判据用它。
注释记 `shortcut: 合入线硬编码 integrate/tide，合并线改名时升级`。

**D3：`dirtyOf` 的幻影判据复用 `worktree-hygiene` 的口径。**
对每个 `git status --porcelain` 条目（排除忽略面：`.facet-acp-sessions.json`、
`node_modules/`、`.facet-home/`）：
- 未跟踪（`??`）：若 `<ref>:<path>` 存在且 `hash-object(path)` 等于它 ⇒ 幻影；
  否则算真（新交付文件）；
- 已跟踪改动：`hash-object(path)` 与 `<ref>:<path>` 相等 ⇒ 幻影，否则算真。
`ref` 由调用方传集成线（sweep 脚本传 `integrate/tide`）。
实测这条判据把 `drive/add-ops-bluepr` 的 `?? product-blueprints/ops.yaml`（集成线上已存在、
内容相同）判为幻影——不扣掉它，24 棵里连 1 棵都回收不了。

**D4：默认零删除 + 限速。**
`TIDE_WORKTREE_AUTORECLAIM` 未设或非 `1` 时 sweep 只打印；`=1` 时每轮最多删 5 棵
（`--limit` 可覆盖，`--dry-run` 恒只打印）。删除用 `git worktree remove`（不加 `--force`），
失败逐棵打印原因、继续下一棵，不中断整轮。

**D5：drive 轮尾调用，失败 best-effort。**
`scripts/tide-drive.mjs` 在派发循环之后（`planned.length > 0` 或 `dryRun` 时都跑一次
只读扫描；真删只在非 dry-run 且 env=1）调用 sweep；任何异常打警告、退出码不变。
sweep 结果写一条 `wave_events`（kind=`drive.worktree_sweep`，wave_id=`drive`），
幂等：与上一条同 kind 事件 detail 相同则不写。

## Risks

| Risk | Mitigation |
|------|------------|
| 误删有未提交交付的树 | D3 幻影判据 + D4 默认关闭；`dirtyOf` 返回非空即 keep，并点名文件 |
| 幻影判据把真改动当幻影 | 逐文件 `hash-object` 对比，内容不同即真；测试有负向对照 |
| 每轮删 5 棵打满 IO | 限速 5；`git worktree remove` 单棵毫秒级（目录删除本身由 OS 缓存） |
| 集成线改名 | D2 注释点名升级条件；sweep 脚本 `--ref` 可覆盖 |
| 删了正在被 lane 使用的树 | 只回收「已合入 ∧ 真净」；在跑 lane 的树必有真脏或未合入 |

## Migration

无迁移：新增文件 + 两个脚本接线。首轮 `--dry-run` 会对现存 3 棵净树报可回收、
21 棵报阻塞原因；`TIDE_WORKTREE_AUTORECLAIM=1` 后首轮删 5 棵、次轮删余下——分支 ref 保留。
