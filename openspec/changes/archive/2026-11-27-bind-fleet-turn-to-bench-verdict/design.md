# Design

## Context

见 `proposal.md — Why`。这里只记实现所依赖的现状事实，都是本轮读码确认过的：

```
壹座（paas, fleets.db SQLite）                     知验台（law-bench, Postgres）
────────────────────────────────────               ──────────────────────────────
lib/turn-claim-store.js:32  turn_claims             src/bench/agent_runs.py:179
  turn_ref PK · closed_at · close_reason              record_external_run(runner_ref…)
  「可变字段只能住这里」是已有契约                  src/web/routes/distribution.py:556
                                                      record_run：读 runner_ref/role/
server/routes/fleets-db.js:441  member_turn_events      task_id/counts/artifact_refs/
  只追加；导出按自增 id 增量                            outcome/remaining/detail
  ⇒ UPDATE 永不重发（已有注释钉住）                     verdict：0 次
                                                    
server/routes/fleets-db.js:166  decision_items      同文件 :893 段注释：
  ruling_evidence TEXT（自由文本，结构化未落）        「no route here creates a verdict」
  auditor_verdict / resolved_by / executed_at
                                                    
lib/bench-ops-client.js:368  recordRun               同文件 :569-620 已有校验：
  body.verdict 全有或全无校验                           runner_ref 前缀 / task_id 属域 /
  POST {domain}/runs → {id, runnerRef, created}        counts 与 artifact_refs 类型
  ⇒ 返回值在 paas 内零处保存（全仓 grep 已核）

server/bench-ops-mcp.js:288  recordRun 的唯一调用者 = MCP 工具处理器
  ⇒ 「判定写入」今天取决于 agent 是否记得调用
```

关键约束：`turn_claims` 的「可变字段只住这里」契约、`member_turn_events` 的「只追加」契约，都是既有且被注释钉住的决定，本设计不推翻任何一条。

## Goals / Non-Goals

**Goals**
- 一次回合结束即留下判定事实，且该事实能回溯到「哪一轮、依据谁的标准、产出是什么、谁据此拍板」。
- 未配置 / 写面未上线 / 结论被丢 三种状态互不混淆，且都不伪装成成功。
- 存量部署零迁移成本（无对端时行为逐字节不变）。

**Non-Goals**
- 不改 `fitness_runs`（版本级多臂裁决是脊柱的消费方）。
- 不在本仓实现 verdict 写路由、不实现域接纳抽象（companion change，见下）。
- 不重算判官可信度、不合并三态结局、不改 `inconclusive` 语义。
- 不做「按回合自动选标准」——标准由岗位配置显式给出，猜错标准是最难发现的一类错误。

## Decisions

### D1. 主语取 `turn_ref`，不取 task、不取舰队轮

`turn_ref` 已三样齐全：表（`turn_claims`）、spec（`agent-turn-claim` 闭集终态）、导出与投影链（`tools/export_platform.mjs` → `agent-run-store`）。`task_id` 是人工/调度侧句柄，粒度不对；`fitness_runs` 是聚合层。

**替代方案**：把 `verdict` 加成一列挂在 task 记录上。否决——`fitness_runs` 已是版本级多臂判定，`member_turn_events` 是执行事实，三者折进同一个可空列会让「还在跑 / 判不出 / 判过了」三种状态在读数上同形，正好违反各表最在意的纪律。

### D2. 可变字段落 `turn_claims`，不落 `member_turn_events`

`export_platform.mjs` 按 `member_turn_events` 自增 id 增量导出，且投影器把「整行重发」判为历史被改写。因此判定引用这类「回合结束后才出现、还可能被重放补齐」的字段**只能**住 `turn_claims`——该表的注释已经把这条理由写死（`turn-claim-store.js:1-25`）。

**编辑纪律**：`member_turn_events` 只新增独立列 `artifact_refs`（写入时机在插入时，不是回填）。

### D3. 回写由运行时发起，MCP 工具降为补录通道

调用点选在回合结算 seam（与 `closeClaim` 同一处收口），而非 `server/bench-ops-mcp.js`。理由：工具处理器只在该轮 agent 主动调用时执行，把「账上有没有这一轮」绑在执行者的自觉上，等于没有接。

补录通道保留但必须可区分（记 `origin=manual-backfill`），用于「当年没写的回合」这种存量场景。

### D4. 幂等键由 `turn_ref` 派生，不用 agent 自报 round

`runner_ref` 的对端形状被 `submitters.may_read_runner_ref` 钉成 `fleet:<fleet_ref>/<post>#<round>`。改成把 `<round>` 替换为 `turn_ref` 的稳定摘要，并对端 `record_external_run` 的前缀校验不变（仍是 `fleet:` 前缀）。本地以 `turn_ref` 为键记录已回写，重放命中即读回同一结论。

**替代方案**：保留 round、由运行时自增分配。否决——round 是执行者的记忆，不是事实；重放时它无从知道上一轮该是几。

### D5. 结论身份增加 `ruling_domain_path` / `ruler_derived_from`

law-bench 侧已有完整分层：`harbor` 模板标准只读（`eval/db.py:216` + `rubric_crud._assert_local` 403）、域 fork 必填 `fork_diff`（`domain_rubrics.py:58`）、`effective_rubrics()` 就近者胜且行保留 `domain_id`、机器身份成员上限 `expert`（`workspaces.add_member`）、开域是硬停动作（`hard_stops`）。缺的只是 verdict 不记「所依据的标准属于哪一层」——于是「按模板判的」和「按自有 fork 判的」只能靠 digest 猜。

两个字段都**可空但整组**：历史行与无层级概念的尺子（如 `checker-set`）读作 null，不等于「未知」。

### D6. 回执形状：三段式，被丢与未上线必须分开

回执 SHALL 是 `{run: <ref>, verdict: <ref|null>, verdict_state: "landed"|"dropped"|"write-face-absent"|"not-sent"}`。

- `dropped`：发了完整身份，对端只认了运行 —— **这是缺陷信号，不是正常态**。
- `write-face-absent`：对端明确版本不含结论写面（404 或等价的 capability 缺失）。
- `not-sent`：本轮没带身份（旧调用形状），不告警。

把 `dropped` 折进 `not-sent` 会让「客户端跑在对端前面」这个真实故障永远看不见——本轮读码正好发现它已存在。

### D7. 拍板引用用结构化三件套，不用自由文本

`decision_items.ruling_evidence` 存 JSON：`{verdict_ref, ruler_digest, outcome}`。人依据判断直接裁定的行记 `null` 并另记「无判定引用」——`null` 与「判定失败」形状不同。

## Companion change（跨仓，不在本仓交付）

写路由、以及「把不同 agents / 客户加入某个同类定义域」的接纳抽象住在 law-bench：

```
law-bench/openspec/changes/bind-verdict-write-to-domain-admission/
  · verdict 写路由（三道门：身份 × 尺子可见性 × 层级；只追加，无 UPDATE 路）
  · admitPrincipal / listPrincipals 接纳抽象（kind ∈ {user, agent, fleet} 为数据非分支，
    复用 domain_members / consumers.domains[]，存量零迁移）
  · verdict 表增加 ruling_domain_path / ruler_derived_from
```

**为什么不写在本仓**：跨仓 delta 在本仓 archive 时会被静默丢弃（已记录的坑位：delta 的目标 spec 在别仓时，本仓 archive 直接删掉它）。本仓只留依赖声明与 Phase 0 验证。

## Risks / Trade-offs

- **[verdict 写路由是新信任边界入口]** → 三道门必须一次做对，不接受「先通再补鉴权」。依据：`submitters.py` 开头记录的 2026-11-14 事故，确认闸曾按调用方自拼的字符串通过。companion change 的 tasks 必须把鉴权与写路由同一批交付。
- **[改幂等键语义会让在跑的 round 重放一次]** → 迁移期双读：新键命中→读回；新键未命中而旧键命中→读回旧行并把它标为「旧键记录」，不重写。迁移完成后旧键读取路径删除。
- **[对端长期未实现写面]** → `write-face-absent` 会持续出现。它必须是可见状态而非告警风暴：按承载者一小时一条。
- **[本仓与 companion 不同步上线]** → 本仓先用 `verdict_state=dropped` 如实记账（这正是它存在的理由），写面上线后自然转 `landed`，无需二次迁移。

## Migration Plan

1. SQLite additive 迁移（`turn_claims.bench_run_id`、`member_turn_events.artifact_refs`），存量 null。
2. 上线回写调用点，默认 `BENCH_WRITEBACK=on`；无凭据部署整段跳过并记 `not-sent`+「未配置」。
3. 观察一窗口：若 `dropped` 占比高 → companion change 未上线，这是预期；若 `not-sent` 且凭据齐全 → 调用点没接对。
4. companion 上线后，`dropped` 应趋零；若仍有，查对端 `record_run` 是否真的读了身份。

**回滚**：删调用点即回旧行为；两列 nullable，回滚无需 down-migration。

## Open Questions

- **产物引用与 CaaS `correlation` 的对齐**：CaaS 投递信封的 `correlation` 是否直接等于 `turn_ref`？若不等，`artifact_refs` 需要一层映射。可在 tasks 里以「先只记 CaaS 返回的 correlation 原文」处理，不阻塞主链。
- **`ops:` 身份是否可被「加入」域**：`agent_ids.MACHINE_PREFIXES` 把 `ops:` 单列（运维裁决，不是成员）。接纳抽象的 kind 闭集先取 `{user, agent, fleet}`，`ops:` 走旁路不纳入成员；若实际需要，companion change 再扩。
