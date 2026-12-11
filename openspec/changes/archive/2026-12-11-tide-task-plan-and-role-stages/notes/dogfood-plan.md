# dogfood plan — 下一个真实 change 走 `tide` schema

> 目的：`openspec/schemas/tide/schema.yaml` 只是工件图定义。它有没有用，取决于下一个**真实** change
> 能不能按 tasks.yaml 派发、能不能用三卡（implement / review / verify）走到合并准入。
> 本文件是那份验收清单；本 change 自己仍是存量 `spec-driven`（`tasks.md` 形态），不在本轮迁移。

## 0. 前置检查（1 分钟）

```bash
openspec schemas --json | grep -A6 '"name": "tide"'   # 必须出现 tide，source=project
openspec context --json | grep '"path"'               # 确认根：本仓 = /Users/chengsishi/finddata/paas-tide-taskplan-wt
git status --short                                    # 树必须干净再开新 worktree
```

`tide` 没列出来 = 本机的 `openspec` 版本不认 project-local schema（本仓实测 2.1.0 认）。

## 1. 建 change，用 tide schema

```bash
openspec new change "<next-change>" --schema tide --json
cat openspec/changes/<next-change>/.openspec.yaml        # 必须是 schema: tide
openspec status --change "<next-change>"                 # 5 个工件，含 task-plan / tasks.yaml
```

产出：`proposal.md → specs/<cap>/*.md → design.md → tasks.yaml → tasks.md`。
`openspec status` 到这里只回答「工件写完没」——**不要**拿它当任务进度。

## 2. 写 task-plan（唯一派发输入）

按 `openspec instructions task-plan --change "<next-change>"` 的指导写 `tasks.yaml`。每条至少：

```yaml
- id: "1.1"          # 与 tasks.md 编号一致
  kind: implement    # implement | review | verify
  role: tide-implementer
  change: <next-change>
  files: [<这张卡的点名文件>]
  acceptance: [{ id: u1, kind: command-succeeds, command: node --test <file> }]
  cls: codeable
```

自检（结构闸，派发前跑一遍）：

```bash
node --test server/tide-task-plan.test.js     # 同一份校验器；负例三条必红
node -e 'import("./server/tide-task-plan.js").then(m=>console.log(m.loadTaskPlanFile("openspec/changes/<next-change>/tasks.yaml",{changeId:"<next-change>"}).ok))'
```

- `review` 行不必写 `needs`（自动等本 change 全部 implement）；
- `verify` 行不必写 `needs`（自动等全部 review）；
- `cls: env-gated` 只给「本机判不了」的尾项（真机 / 真 CI / 独立仓）。

## 3. 派发：先看分卡，再真派

```bash
# 计划长什么样（一张卡一条 TIDE_PLAN；不派发、不写台账）
TIDE_PLAN_DUMP=1 node scripts/tide-run-backlog.mjs \
  --changes <next-change> --repo <仓> --cwd <隔离 worktree> --dry-run

# 真派
node scripts/tide-run-backlog.mjs \
  --changes <next-change> --repo <仓> --cwd <隔离 worktree> --limit 4
```

判据：

- 报告里每张卡是 `bl-<next-change>--<任务id>  [implement|review|verify]`；
- `needs` 没 done 的卡不会被 offer（悬空 id 会写 `task.needs_dangling` 事件并点名）；
- 计划坏（id 重 / 环 / 未知 kind / acceptance 空）→ exit 2、stderr 点名 task/字段、**一张卡都不派**；
- 没有 `tasks.yaml` 的 change 走旧路并在报告里标 `legacy`（那是存量路径，不是本次目标）。

## 4. 三卡阶段与合并准入

```bash
tide list --wave <波次id>      # 三类卡都在，kind 不同、needs 链正确
tide show <bl-...--1.1>        # implement 卡的 gate 结论
```

- implement 卡 done 只来自 gate `pass`（CI / acceptance / 文件白名单 / openspec strict 四项）；
- review 卡的 verdict 由审核岗记进台账（block 必须带非空 reasons，逐条带 文件:行号 或复跑命令）；
- verify 卡的 verdict `pass`，或 `env_gated_pending` 并注明未验尾项；
- 合并准入 = implement gate pass ∧ review pass ∧ verify pass|env_gated_pending，缺哪段点名哪段
  （`server/tide-task-plan.js` 的 `mergeGateFor`，判定同时写一条 `task.merge_admission` 事件）。

**合并前**（主理人）：

```bash
openspec validate "<next-change>" --strict     # 规格层仍是真闸
node --test server/tide-task-plan.test.js      # 合并准入的负例仍然红
```

## 5. 回填与归档

- `tasks.md` 的复选框由台账 done 状态回填（投影同步，**不是**交付判据）；
- 归档前备份：`cp -R openspec/specs /tmp/openspec-backup-$(date +%Y%m%d-%H%M%S)/`；
- `openspec archive "<next-change>"`。

## 失败模式（看到就停，不要绕过）

| 现象 | 含义 | 处理 |
|---|---|---|
| `openspec schemas --json` 里没有 tide | project-local schema 没被读到 | 查 `openspec/schemas/tide/schema.yaml` 是否在根下；别用 `npx` 顶替 |
| exit 2 + `task X field needs` | 计划结构坏 | 改 tasks.yaml，不要手改台账 |
| 卡一直 `queued` 且 offer 计划里 `needs_pending` | 依赖没 done | 先派依赖卡，不要改 needs 骗过门 |
| review verdict 记了但 merge 仍拒 | 缺 gate pass 或缺 verify | 按 `mergeGateFor.missing` 点名的那段补，不要口头放行 |
