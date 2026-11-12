# Tasks — add-pack-memory-declaration

> 每条带**可失败的验收**。纪律：不写「完成某文件」，写「某命令／某观测给出某个值」；新守卫先证明能红。
>
> 前置：仓库根 `add-agent-memory-declaration` 已实施（`fd-agent-graph` 281 条、`fd-memory` 244 条测试绿，共享 fixture 已就位）。本变更**只消费**那份语义。
>
> 每阶段合入前跑：`npm test`（按既有分批约定，40 文件一批）。

## 0. 开工前置

- [ ] 0.1 确认 paas 是不是活线 — 记下 `git log -1 --format='%cd %h'` 与 `git status --porcelain | wc -l`。**实测 2026-11-12 立变更时**：HEAD `a312e5e3d`（13:02），66 个已修改跟踪文件（他人未提交）。按 `AGENTS.md` 协定第 1、3 条：**只 add 自己新增的 openspec 目录，不用 `-A`**；不在这棵树上 rebase/reset
- [ ] 0.2 基线 — `npm test` 记录失败项数量；后续每步以「不多于该数」为绿
- [ ] 0.3 复述词表边界 — 从 `fd-agent-graph/fd_agent_graph/memory_decl.py` 抄出四轴与枚举到实施笔记（`store.home` 三值、`read.scope` 四值、`write.authority` 二值、`process` 三键 + `EXECUTED_SUBKEYS`）。验收：笔记里每个取值都与该文件逐字一致

## 1. 形状校验（只读，不落地）

- [ ] 1.1 `lib/pack-manifest.js` 增顶层 `memory` 段校验 — 验收：四轴分别合法值通过；未知轴、未知子键、`store.home` 寻址（`d-mypack`、`d/pack/member`、`/var/...`）、`read.budget` 越界、`write.authority` 收 `user|project|local` 五个负例各自以**具体错误码**拒收，且错误里带出错键路径
- [ ] 1.2 `agents[].memory` 块同一份校验 — 验收：agent 级与 pack 级走同一条校验路径（不是复制一份），同一 fixture 喂两处得到相同判决
- [ ] 1.3 `memory_scope` 作为 `write.authority` 简写 — 验收：两种写法给不同值时拒收并同时指名两个值；只写简写时归一为 `write.authority`
- [ ] 1.4 `guidance` 与 `authority` 互不替代 — 验收：只写 `guidance` 通过、只写 `authority` 通过、都不写通过、`guidance` 超 600 字拒收（四条各一例）
- [ ] 1.5 跨仓 fixture 复用 — 验收：校验用例从 `fd-memory/fixtures/memory-policy-cases.json` 读同一份数据；把该 fixture 里某条期望值改错一格后本仓测试必须变红，改回即绿（两次输出留档）

## 2. 等价归一并跑通继承

- [x] 2.1 `knowledge.memory` ↔ `memory.read` 等价判定 — **已完成**（`server/knowledge-profile.js` + `scripts/test-memory-read-axis.mjs` 18 条）：两拼写逐键比对，不一致拒收 `read_memory_conflict` 并指名两处路径；只一处提到某键不算冲突；`enabled:false` ↔ `scope: off` 双向归一，矛盾组合一律解析为 off
- [ ] 2.2 继承链 agent → pack → 部署默认 — 验收：三列（声明／来源／生效）在样例 pack 上逐轴断言；未声明轴的来源必须是 `pack` 或部署层，**不得跳过 pack 直接取平台默认**（反向用例：pack 声明 on、agent 不声明 → 生效 on 且来源 pack）
- [ ] 2.3 存量零改动 — 验收：取一个只写 `knowledge.memory` 的既有 pack，变更前后物化出的成员注入段逐字节相同（比对两段文本，不是「看起来一样」）

## 3. 读面：四列 + executed

- [x] 3.1 `server/knowledge-profile.js` 增四列输出 — **读轴已完成**：`describeKnowledgeProfile()` 返回 `declared / inherited_from / effective / executed`，另加 `shadowed_by`（整段替换顶掉声明时）；`EXECUTED_READ_KEYS` 只含 `scope`、`budget`（本仓唯一消费方是 fleet-context 注入梯子），process 轴的 executed 仍待 pack 声明面落地后由根仓语义透传
- [x] 3.2 坏声明不回落 — 读轴已验证：`describeKnowledgeProfile({read:{scope:"nonsense"}})` 返回 `ok:false` 且 `rows` 为 `undefined`（不留一张填满默认值的表，那会被读成「一切正常」）。process 子键部分待 pack 面落地
- [ ] 3.3 未执行子键明示 — 验收：声明 `cold_after_days: 90` 后读面 `executed=false` 且出现在未执行清单；声明 `distill: off` 后 `executed=true`
- [ ] 3.4 管理面渲染 — 验收：e2e 断言页面出现四列表头与至少一行三列有值；窄屏（390px）下四列不重叠、不被裁切（截图比对，不只看断言通过）

## 4. 落地：process → 团队记忆策略

- [ ] 4.1 团队物化写 policy — 验收：一个声明 `process.distill: off` 的 pack 落地为团队后，`GET /policy`（记忆服务）对该团队 root 返回 `declared: off, inherited_from: <团队>`；**对照**：未声明 process 的团队返回 `inherited_from: deployment`
- [ ] 4.2 幂等 + 归档清理 — 验收：同一 pack 连续落地两次，policy 行数与内容不变（`SELECT count(*)` 相同）；团队归档后该行消失
- [ ] 4.3 两方向行为验证（借记忆服务实测，不是只查库） — 验收：① 部署默认 off + 团队声明 on → 该团队蒸馏游标推进；② 部署默认 on + 团队声明 off → 游标不动。判据取目标团队自己的 `distill_state` 行
- [ ] 4.4 回退 — 验收：清空该团队 policy 行后 4.3 两个场景回到部署默认决定，无需改代码

## 5. 兼容与收口

- [ ] 5.1 不声明 `memory` 的 pack — 验收：安装、导出、预览三条路径的输出与变更前逐字节一致（比对文本）。**部分已验证**：`scripts/test-knowledge-profile.mjs` 29 条既有用例全绿（含缺省即默认、缺省 profile 重新物化）
- [ ] 5.2 `enabled` 退出 UI 入口 — 验收：UI 不再渲染 `enabled` 开关；API 仍接受 `enabled:false` 并等价于 `scope: off`（一条 API 用例）
- [ ] 5.3 文档 — 验收：pack 作者文档里给出四轴最小声明示例与「未声明即继承」的一句话说明；示例能被 1.1 的校验接受（用校验器跑一遍文档里的示例）
- [ ] 5.4 归档前校验 — 验收：`openspec validate add-pack-memory-declaration --strict` 通过；本变更触及的两个 capability（`pack-memory-declaration`、`member-knowledge-profile`）各自 `--type spec --strict` 通过，新能力 Purpose 无 TBD
