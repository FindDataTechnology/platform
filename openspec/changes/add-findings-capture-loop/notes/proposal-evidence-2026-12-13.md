# 提案证据 — add-findings-capture-loop（2026-12-13）

> 本文件给 review/verify 复现用；所有命令在仓根、只读。

## 1. findings 有真量且带分级前缀

```bash
sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM wave_reviews; \
  SELECT COUNT(*) FROM wave_reviews WHERE reasons!='[]' AND reasons IS NOT NULL; \
  SELECT verdict,COUNT(*) FROM wave_reviews GROUP BY verdict;"
```

真实输出：

```
549
495
block|392
pass|157
```

分级前缀实样（`change_id='add-human-tide-board'` 最近一条 block）：

```
["MUST1 验证链未到真判定环: gh run list --commit 9429029965 -> [] ..."]
["BLOCK1 无CI: git ls-remote github refs/heads/drive/add-human-tide 空", ...]
```

## 2. findings 无下游（负向对照）

```bash
sqlite3 ~/.facet/tide.db "SELECT kind,COUNT(*) FROM wave_events GROUP BY kind;"
```

真实输出：

```
drive.proposal_suggestions|1
wave.closed|2164
```

唯一一条建议事件的 detail 只含 `gaps/covered/claimed`（蓝图缺口），无 findings 键。

```bash
grep -c review scripts/tide-archive-sweep.mjs   # 0
grep -rn "findings" scripts/tide-drive.mjs      # 仅 :307 一行注释
```

已归档且带 block 判词的 change（8 个）：

```
add-human-tide-board, add-ops-blueprint, career-compat-paste-fixes, recruitment-fail-closed,
tide-browser-evidence-live, tide-cross-repo-story-links, tide-product-blueprint, tide-watch-notify
```

复跑：

```bash
sqlite3 ~/.facet/tide.db "SELECT change_id FROM wave_reviews WHERE verdict='block' GROUP BY change_id;" \
  | sort -u > /tmp/blocked.txt
ls openspec/changes/archive | sed -E 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}-//' | sort -u > /tmp/archived.txt
comm -12 /tmp/blocked.txt /tmp/archived.txt | wc -l   # 8
```

## 3. skeleton 验收

```bash
node scripts/check-optimization-skeletons.mjs add-findings-capture-loop
# ✓ add-findings-capture-loop  (rc=0)
npx openspec validate add-findings-capture-loop --strict
# rc=0
```

## 4. 点火可见性

```bash
TIDE_DRIVE_REPO=$PWD node scripts/tide-drive.mjs --first-dispatch --dry-run --json
# planned: [{"changeId":"add-findings-capture-loop","mode":"first_dispatch"}]
```

说明：真实首派在 tide 提交本卡白名单文件后由 first-dispatch 轮完成——dispatch 的工作树
从 HEAD 分支创建，未提交的 skeleton 目录不可见，故本卡不提前点火（避免派出一个看不到
plan 文件的空 lane）。
