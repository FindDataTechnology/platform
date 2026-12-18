---
story: none
story_exempt_reason: "纯工具/测试基建：提案产线机制面（提案泵的立案幂等判据）；产品故事由 tide.yaml/us-tide-blueprint-drives-itself 另行承接"
---

# Proposal: fix-proposer-white-account-refile

## Why（2026-12-18 实测，负向对照已证）

提案泵 `scripts/tide-proposer-sweep.mjs` 的「已立案」判据只看**活动目录**：

- `scripts/tide-proposer-sweep.mjs:307` — `selectShallowFromEvents` 的 `isTaken` 是 `existsSync(openspec/changes/deepen-<domain>)`
- `scripts/tide-proposer-sweep.mjs:187` — `createShallowSkeleton` 的幂等守卫同样是 `existsSync(<changeDir>/proposal.md)`

但一个 change **归档后名字会再次变闲**：`openspec/changes/archive/2026-12-15-deepen-marketing/` 已存在，活动目录却不在。于是泵每拍都会重新立一份同名 change —— **白账**：

| 域 | 归档中的同名 change | 台账 | 本轮新建的活动目录 |
|---|---|---|---|
| marketing | `2026-12-15-deepen-marketing` | `bl-deepen-marketing--{1.1,review-verify,merge}` 全 `done` | `openspec/changes/deepen-marketing/` |
| serious-social | `2026-12-15-…` + `2026-12-16-…` | 全 `done` | `openspec/changes/deepen-serious-social/` |
| serious-text | `2026-12-15-deepen-serious-text` | 全 `done` | `openspec/changes/deepen-serious-text/` |

复现（本回合 15:05 真跑，非构造）：
```
$ node scripts/tide-proposer-sweep.mjs --repo .
proposer-sweep: created deepen-marketing (depthGap=2) at openspec/changes/deepen-marketing
proposer-sweep: created deepen-serious-social (depthGap=2) at openspec/changes/deepen-serious-social
proposer-sweep: created deepen-serious-text (depthGap=2) at openspec/changes/deepen-serious-text
```

**为什么是死账而不是可派发的账**：卡片 id 由 `server/tide-task-plan.js:780` 固定拼成 `bl-<change>--<id>`，与归档轮的 id 逐字节相同；`task_ledger.task_id` 是主键（`lib/wave-ledger.js:1141`），dispatch 的注册会跳过已存在的 done 行，而 first-dispatch 只接「零台账行」的 change（`scripts/tide-drive.mjs:2066` 的 `!ledgerChanges.has(name)` 过滤）。三重轮次全部跳过它：

```
$ node scripts/tide.mjs drive --first-dispatch --dry-run | grep -i "deepen-marketing"
（无输出 —— 不在 launch，也不在 skip 列表）
$ sqlite3 ~/.facet/tide.db "SELECT task_id,status FROM task_ledger WHERE change_id='deepen-marketing';"
bl-deepen-marketing--1.1|done
bl-deepen-marketing--review-verify|done
bl-deepen-marketing--merge|done
```

后果有两层：① 目录永不被派发，看起来像「已立案」实则无人能接；② 该域在 `isTaken` 里常年为真，**真缺口被自己的白账挡住**——泵再也不会为 marketing 重新立一份能派发的 deepen。

同一缺陷在缺失域轴（`add-domain-<domain>`，`scripts/tide-proposer-sweep.mjs:301`）与载体轴（`carry-<product>-stories`，`:314`）同构：三条轴的 `isTaken` 都是活动目录判据。

## What Changes

1. **`scripts/tide-proposer-sweep.mjs` 增加 `hasArchiveNamesake` 判据**：给出 `openspec/changes/archive/` 下 `<date>-<changeId>` 形态的目录名存在性。
2. 三条轴的 `isTaken` 与三个骨架构造函数的幂等守卫都改成「活动目录 **或** 归档同名」——归档即已立案，泵不再重建。
3. `main()` 里三处 `isTaken` 调用改走同一判据（live repo root）。
4. 测试：在临时根里造 `archive/2026-01-01-deepen-demo/`，断言 `createShallowSkeleton` 返回 `created:false`、`selectShallowFromEvents` 过滤掉该域；无归档时行为不变（负向对照）。

## 判据

- 正例：`archive/<date>-deepen-demo` 存在时，`createShallowSkeleton({domain:"demo"})` 返回 `created:false` 且目录不被创建；`selectShallowFromEvents` 不再返回 `demo`。
- 负例：无归档同名时，`created:true`（原行为不被误伤）。
- 真数据：`node scripts/tide-proposer-sweep.mjs --repo .` 对 marketing / serious-social / serious-text 输出 `already archived, skipped`，`openspec/changes/` 下不再出现这三个目录。
