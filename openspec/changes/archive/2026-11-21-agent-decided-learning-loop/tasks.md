# Tasks

## 1. 修晋升断链（前置，独立可验）

- [x] 1.1 `server/skill-evolution.js` 的 `promote()` 改为「写 DB → 调 `skillMaterialize.writeSkill()` → 校验磁盘文件存在 → 才返回成功」；任一步失败则删除刚写的 `custom_skills` 行并返回失败原因（不跨 await，同一次同步调用内完成）
- [x] 1.2 举证：一次晋升返回成功后，在**不重启**的前提下下一回合该技能可见；把「返回值 == 磁盘有文件」写成断言
- [x] 1.3 删掉 `skill-evolution.js:116` 那句「materializer mirrors on the next CRUD broadcast」——它描述的行为不存在；改为指向 1.1 的同步物化
- [x] 1.4 `skills_changed` 广播保留，但注释写明它只服务前端刷新，服务端不得依赖它（避免下一个人再把它当物化触发器）
- [x] 1.5 persona 晋升按同一口径处理：`server/persona-evolution.js` 的晋升路径要么同步物化、要么在响应里明确「需下一次组合生效」并给出判据（不得沉默）

## 2. 独立性判定（核心）

- [x] 2.1 `lib/precedent-grade.js` 新增 `classifyProvenance` 的第二入口（接收 `{proposer, decider, grader, graderModel, deciderModel, blind}`），返回五等级之一 + `independence: {proposer_ne_decider, decider_ne_grader, model_differs, blind, acyclic, ok, verified}`
- [x] 2.2 保留旧入口的签名（`{resolvedBy, sourceKind, amended}`）并把它映射到新逻辑，避免一次性改动所有调用点；旧值 `deputy-ruled` 落到 `agent-self`
- [x] 2.3 环检查：从 decider 出发沿 `proposer`/`grader` 扩展至多 3 跳，回到已出现坐标即判不成立，`independence.cycleAt` 记命中的坐标
- [x] 2.4 自检：三坐标同舰队但互不相同 → `ok: true`；`proposer === decider` → `agent-self`；无 grader → `verified: false` 且等级为 `agent-independent-unverified`
- [x] 2.5 纯函数，不读 DB——坐标由调用方解析后传入（与 `pack-memory.js` 的 leaf-module 纪律一致）

## 3. 判例引用闸

- [x] 3.1 `server/routes/fleets-db.js` 的 `listCitablePrecedents` 去掉 `resolved_by = 'owner'`，改为按 `precedent_grade IN (...)` 取四个可引用级
- [x] 3.2 `listApprovedPrecedentRules` / `listPrecedentRejections` 同步检查是否也有身份过滤，有则一并改
- [x] 3.3 举证：一条 `agent-self` 记录不出现在检索结果；一条 `agent-independent` 记录出现并带「已/未独立验证」标注

## 4. 裁决写入携带整条链

- [x] 4.1 `server/routes/fleets.js` 的 deputy 裁决（`:2667-2674` 一带）把 `resolvedBy` 从字面量 `"deputy"` 改为成员坐标，并写入 `detail.chain = {proposer, decider, grader, deciderModel, graderModel, independence}`
- [x] 4.2 auditor 裁决路径同样落 `grader` 坐标与模型
- [x] 4.3 `detail.counterfactual` 仅在 risk ∈ `NON_DOWNGRADABLE` 时写入；其余档位显式省略该键（省略与空值可区分）
- [x] 4.4 审计面（`server/owner-inbox.js`）加一条读取：能把一条判定的整条链读成一段；不新增 lane，挂在现有 `fleet-decision` lane 的条目上

## 5. 人的位置改为可介入

- [x] 5.1 `server/skill-evolution-routes.js:127` 的 promote 授权改为「独立性成立 ∨ 人类主体」；独立性成立但提议者 = 裁决者时拒绝并给出 `agent-self` 理由
- [x] 5.2 persona 晋升端点同一口径
- [x] 5.3 deputy 裁决端点接受独立性成立作为裁决依据（现有六道闸全部保留不动）
- [x] 5.4 不可降级档撤销窗：`destructive` / `publish` 生效后开窗，人可撤销；撤销记独立审计事件，不改写原记录
- [x] 5.5 举证：一条完整的「提议 → 独立验证 → 晋升 → 生效」链路全程无人类点击，且事后可读出整条链

## 6. 回归与闸

- [x] 6.1 存量记录惰性重分类自检：读到旧 `deputy-ruled` 无独立信息 → 归 `agent-self`，检索不含它，且不报错
- [x] 6.2 成本门：盲比调用仍走既有 `eval-queue` 的日预算；新增判定不得绕过预算门（复现 `budget_exhausted` 场景验证降级而非失败）
- [x] 6.3 `node --test` 覆盖 D1 五条件、D2 环检查、D4 重分类、D5 物化失败回滚
- [x] 6.4 `openspec validate agent-decided-learning-loop` 绿；archive 前跑一次 `openspec archive --dry-run`（`--skip-specs` 不得使用）
