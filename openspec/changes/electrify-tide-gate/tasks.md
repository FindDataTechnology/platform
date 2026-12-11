# Tasks

## 1. CI 桥（github remote 解析回退链）

- [x] 1.1 `server/tide-dispatch.js` 新增 `githubSlugFromRemote(repoPath)`：`git -C <repo> remote get-url github` 成功 → 解析 owner/name；失败返回 null — **verify**: 单测在临时 git 仓（`git init && git remote add github git@github.com:a/b.git`）解析出 `a/b`；无 remote 时 null
- [x] 1.2 `probes.ci` 构造顺序改为：verdict 文件 → `githubSlugOf` → `githubSlugFromRemote`；全部失败记 unknown 且 reason 点名三层 — **verify**: 三条路径各一条单测（文件优先 / URL 形态 / remote 回退）；负例：三层皆无 → unknown
- [x] 1.3 负例自证：gitee-only 克隆（无 github remote）时 ci 仍 `unknown` — **verify**: 测试夹具断言 reason 含「no CI predicate source」

## 2. 白名单推导质量

- [x] 2.1 `scripts/tide-run-backlog.mjs` 的 `whitelistFor()` 重写：按行状态机跟踪 code fence，fence 内抓反引号路径或裸路径；fence 外仅收 `-`/`*`/数字列表开头且含目录分隔符的行 — **verify**: 夹具三件——散文含 `Next.js` 零命中、code fence 含 `scripts/tide.mjs` 命中、Impact 清单全收
- [x] 2.2 `variants()` 的扩展名扩充（.ts→.tsx/.js/.jsx）仅对含 `/` 的路径生效 — **verify**: `Next.js` 不再生成 4 变体；`server/tide-gate` 仍正常扩充
- [x] 2.3 对现有 change（facet-components 的 119 路径声明）重跑推导，对比新旧产物数量与垃圾路径 — **verify**: 新产物不含 `Next.js`/`index.d.tsx`/`package-lock.ts`；真文件覆盖率不降（与旧产物交集核对）

## 3. change-bound 越界 pass-with-note

- [x] 3.1 `server/tide-gate.js` file-whitelist 分支：changeBound && outside>0 → `pass`，reason `N path(s) outside derived scope — recorded, not blocking`，evidence 保留 outside — **verify**: 正例（change-bound 越界 → pass + evidence.outside）；负例（plain card 越界 → fail 不变）
- [x] 3.2 更新 `server/tide-gate.test.js` 既有断言（原「change-bound 越界 → unknown」改为 pass-with-note） — **verify**: `node --test server/tide-gate.test.js` 全绿
- [x] 3.3 在 gate 文件头注释更新 ENFORCED/advisory 边界：file-whitelist 对 change-bound 降为证据记录，明写理由与 33/34 实测 — **verify**: 注释可读，含实测引用

## 4. 验收：真实台账出现首条 pass

- [x] 4.1 三处落齐后，对一条 CI 已绿的 ready 任务跑 `node scripts/probe-tide-gate.mjs`（或 conductor 手动触发） — **verify**: 输出含 verdict: pass 或明确写明缺哪项 — **[2026-12-11 达成：实际经 `node scripts/tide-regate.mjs bl-facet-components`（conductor 等价路径）取得 verdict=pass；task settle 后 probe-tide-gate「No open waves」无在飞任务可判，故用 regate。见 notes/2026-12-11-first-gate-pass.md]**
- [x] 4.2 台账查询确认首条 pass：`sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM task_events WHERE kind='task.gate' AND detail LIKE '%\"verdict\":\"pass\"%'"` — **verify**: 计数 ≥ 1（修复前恒 0）；记录 task_id 与时间 — **[2026-12-11 实测 count=1；task_id=bl-facet-components；settled done]**
- [x] 4.3 验收记录写入 change 的 notes/（含 task_id、四项检查状态、复现命令） — **verify**: notes 文件存在且可复跑 — **[notes/2026-12-11-first-gate-pass.md]**

## 5. 契约与归档

- [x] 5.1 `openspec validate electrify-tide-gate --strict` — **verify**: 退出码 0 — **[2026-12-11 实测：Change 'electrify-tide-gate' is valid，exit 0]**
- [x] 5.2 更新 `scripts/probe-tide-gate.mjs` 头注释说明新的 ci 判据来源 — **verify**: 注释与实现一致
- [ ] 5.3 归档时与 `wire-tide-gate-verdict-into-settle` 按序合并进主 specs — **verify**: `openspec archive` 两 change 后主 specs 的 tide-verified-completion 与 tide-gate-electrification 同时存在 — **[2026-12-11 可做半完成：delta 目标核对 + 合并顺序执行清单 + 归档演练见 `notes/2026-12-11-archive-merge-order.md`；结论：wire 先/electrify 后、wire 的 `tide-coding-fleet` 是唯一 MODIFIED（代码仓根无靶、工作区根 :92 有靶）、electrify 为纯 ADDED；archive 本身未执行（wire 尚余 4.4/6.2/6.4/7.2/7.3 五个 env-gated 项），根的选择与白名单文义冲突待拍板（同文件 §5 D1/D2）]**

## Workflow follow-up

- finddata-40 可直接先落任务 1（CI 桥 20 行），不等完整流程；2/3 走 change。
- 任务 4 的验收需要 github remote 可解析且有对应 CI run；若当日的 baseSha 尚无 run，记录「机床已转，verdict=unknown(reason: no CI run yet)」并留到下一快照。
