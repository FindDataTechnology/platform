# 并线预演 · 本地线 → `release/cell-session-persona`

> 2026-11-10。方法是 `git merge-tree --write-tree --name-only`：**不写盘、不建
> worktree、不推送**，只在内存里算一遍合并。所以这份文档是预演结果，不是操作记录。
>
> 结论先行：**这不是一次「个人代理」的合并，而是六条工作线一起并入 release。**
> 27 个冲突里只有 8 个属于个人代理；13 个属于队列/cron/worker/profile/凭据那几条线，
> 得由它们的人来解。

## 一、拓扑（先记住这三个数）

| 项 | 值 |
| --- | --- |
| merge-base | `90dfdb38d` |
| 本地独有 / gitee 独有 | 85 / 108 |
| 冲突路径 | **27** |
| 生产镜像 | `sha-2040330` = `204033005` = **gitee 当前 tip** |

生产不落后 release 线。所以「上产」= 把本地这 85 条并进去再出片，不是补一个落后的洞。

## 二、27 个冲突的归属

判定方法：对每个冲突文件，数 merge-base→本地 与 merge-base→gitee 各自的增删，
再看 `git log` 里动过它的提交主题落在哪条线。不是凭文件名猜。

| 归属 | 数量 | 文件 |
| --- | --- | --- |
| **个人代理（我解）** | 8 | `lib/personal-mandate.js`、`openspec/specs/agent-personal-mandate/spec.md`、`packages/core/src/lib/surfaces.ts`、`server/routes/actions.js`、`server/routes/fleets-db.js`、`server/routes/fleets.js`、`web/src/components/settings/sections.ts`、`db.js` |
| **别的线（他们解）** | 13 | `credential-refs.js`、`cron.js`、`server/cron-runner.js`、`server/worker-slots.js`、`task-engine.js`、`dsh-profile.js`、`docs/multi-agent-collaboration-explore.md`、`scripts/missed-recalibrate.mjs`、`scripts/test-cron-session-rotation.mjs`、`scripts/test-dual-credential.mjs`、`scripts/test-history-kinds.mjs`、`scripts/test-worker-pool.mjs`、`openspec/changes/archive/2026-11-10-add-fleet-early-stop/…/cron-module/spec.md` |
| **两边都在加键（一起合）** | 6 | `web/src/locales/{zh-CN,en,es,fr,ja}/common.json`、`.env.example` |

那 13 个之所以冲突，不是因为我和他们抢，而是**同一份工作在两条线上各提交了一次**
（同题不同 sha：`be6c0318b`↔`66a41172d`、`a70ee53b5`↔`009416bda`、
`71d1fda70`↔`febe5ce27`、`9236bf9fd`↔`b0acd9e0c`）。

## 三、我这 8 个怎么解（每条都有实测判据）

### 3.1 三个 add/add：gitee 是纯子集，取本地即可

| 文件 | gitee 有而本地没有的行 |
| --- | --- |
| `lib/personal-mandate.js` | **0** |
| `openspec/specs/agent-personal-mandate/spec.md` | **0** |
| `packages/core/src/lib/surfaces.ts` | **0** |

gitee 上那份就是委托状 v1（重放成 `511c89d3b`），本地是 v2/v3 的超集。**取本地，零丢失。**

### 3.2 三个内容冲突：gitee 侧「独有行」是我自己 v1 被 v2/v3 重构掉的旧代码

这一条最容易误判——`diff` 出来的 `gitee 独有` 看着像别人的东西，其实是我自己的旧版本：

| 文件 | gitee 独有 | 实际是什么 |
| --- | --- | --- |
| `server/routes/fleets.js` | 21 行 | `if (m.targetKind === "persona")` 等旧分流判断，已被 `isPersonaBackedTargetKind` 取代 |
| `server/routes/fleets-db.js` | 15 行 | 旧 `MEMBER_TARGET_KINDS`（不含 auditor）、旧 INSERT（无 `source`）、旧 `PLAIN_COLS`（无 `route`） |
| `server/routes/actions.js` | 5 行 | 台账查询的旧版；本地已扩到 `mandate_domain`×10（gitee 6）、并加了 `audience`/`principal`/`disclose_level` |

**取本地，零丢失。** 但必须复核一条：本地 `actions.js` 的撤销窗口与
`reversibleOnly` 语义仍在（`grep` 实测：`reversible_until`×8、`reversibleOnly`×3、`content_digest`×4）。

### 3.3 `db.js`：**不能整取本地** —— 两边各加各的

| 侧 | 加了什么 |
| --- | --- |
| 本地 | migration v116/v117 + `SCHEMA_HEAD` 导出（59 行） |
| gitee | `PERSONAL_TABLE_ALLOW` 个人数据导出读面（55 行，属 `add-personal-data-export`） |

`PERSONAL_TABLE_ALLOW` 在本地 `db.js` 里 **`grep` 为 0**——不是被谁删了，是本地落后
108 条，这个能力从没到过本地（该 spec 的引入提交 `27dc05faf` 只在 gitee）。
**这一处必须两边都留**，整取本地会静默丢掉隐私导出能力。

具体合法是确定的，不是「手工看情况」：本地对 `db.js` 的增量**纯追加**——只有
`MIGRATIONS` 数组末尾两个迁移对象（v116 委托状列、v117 principal/audience）
和数组后面那一行 `SCHEMA_HEAD` 导出。所以：

```
取 gitee 版 db.js  →  在 MIGRATIONS 末尾补 v116/v117  →  数组后补 SCHEMA_HEAD 导出
```

不改任何既有迁移、不动 `PERSONAL_TABLE_ALLOW` 那一块，两边互不覆盖。

### 3.4 语言包与 `.env.example`：取并集

gitee 独有的键来自别的功能（`deepGuide`、`officialAdoptedBadge`）以及被改写的
`mandate`/`noDowngrade` 文案；本地独有的键是这一批新增的（117 行/文件）。
**并集，不择一。**

## 四、别做的事

1. **不要「整取本地」**。会丢：个人数据导出（`db.js` 55 行 + 其 spec）、语言包里
   别的功能的键、以及那 13 个属于别人的文件。
2. **不要改走 cherry-pick 我的提交**。我的代码是照本地版本的 `fleets.js` /
   `fleets-db.js` 写的，而 gitee 在这两个文件上另有整型（`replayCallerCredential`、
   `partialTurns` 归因等）。逐条摘过去会得到一个「调着不存在的形状」的分支，
   而且这种错在测试里很难照出来。**合并（merge）保两侧，摘取（cherry-pick）只保一侧。**
3. **不要在没有那 13 个文件的主人的情况下解这 13 个冲突**。那是他们的判例。

## 五、如果要动手，顺序是这样

```bash
# 1) 隔离 worktree，以 release tip 为基线（不碰主工作区）
git worktree add /tmp/merge-rehearsal gitee/release/cell-session-persona --detach

# 2) 在 worktree 里合并本地线
cd /tmp/merge-rehearsal && git merge --no-ff <本地 HEAD>

# 3) 只解我这 8 个（按 §三 的规则），其余置为未解决、交回主人

# 4) 我这半边自证：把三套验收跑一遍
node scripts/verify-agent-scenarios.mjs      # 12
node scripts/verify-personal-agent-loop.mjs  # 10
node scripts/test-personal-auditor.mjs

# 5) 出片前：lint 闸 + 公开快照线（BUILD-INFO 才有真出处）
```

第 4 步是关键：这三条跑绿只证明**我的那半边**在合并后的树上成立；13 个别人的文件
没解完之前，整棵树不该出片。

## 六、当前状态

- 本地整条线已推到备分支 `backup/cell-session-persona-local-2026-11-10`（tip `18c8516b0`），
  不碰 release 线、不触发镜像（`image-publish.yml` 只认 `main`）。
- 本文只做预演，**没有**建 worktree、**没有**解任何冲突、**没有**推送 release 线。
