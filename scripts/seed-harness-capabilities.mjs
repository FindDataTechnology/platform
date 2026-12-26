#!/usr/bin/env node
// Idempotently registers the Spec-Driven Harness platform capabilities in the
// shared PG capability ledger and records their real reuse events.
// Usage: node scripts/seed-harness-capabilities.mjs [--tenant default] [--json]
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";

export const HARNESS_CAPABILITIES = [
  {
    id: "cap.harness-contract-evaluator",
    kind: "service",
    name: "规范驱动 Harness 契约评估",
    contract: "故事 harness_contract + change harness-contract.yaml 解析与门禁；缺失/未解析即红；旧故事不追溯",
    sourceRefs: ["lib/harness-contract.js", "scripts/lib/harness-contract-repo.js"],
    tests: ["test/harness-contract.test.mjs", "test/harness-contract-gate.test.mjs"],
    tags: ["harness-contract", "gate", "spec-driven"],
    changeId: "facet-spec-harness-contract",
    evidenceRef: "test/harness-contract-gate.test.mjs",
  },
  {
    id: "cap.spec-gate-integration",
    kind: "service",
    name: "契约门禁接入蓝图检查与归档判定",
    contract: "check-product-blueprint changes + tide-archive-sweep 归档前 + tide-audit-contract CLI 共用同一契约规则",
    sourceRefs: ["scripts/check-product-blueprint.mjs", "scripts/tide-archive-sweep.mjs", "scripts/tide-audit-contract.mjs"],
    tests: ["test/harness-contract-gate.test.mjs", "scripts/test-archive-sweep-gate.mjs"],
    tags: ["harness-contract", "archive-gate", "blueprint-gate"],
    changeId: "facet-spec-harness-contract",
    evidenceRef: "test/harness-contract-gate.test.mjs",
  },
  {
    id: "cap.capability-ledger-core",
    kind: "service",
    name: "能力账本纯规则",
    contract: "capability-ledger/1：ready 强制 contract+tests+sourceRefs；复用事件带证据；reuse-first 确定性排序；审计汇总",
    sourceRefs: ["lib/capability-ledger.js"],
    tests: ["test/capability-ledger.test.mjs"],
    tags: ["capability-ledger", "reuse-first", "pure"],
    changeId: "facet-spec-harness-contract",
    evidenceRef: "test/capability-ledger.test.mjs",
  },
  {
    id: "cap.capability-ledger-store",
    kind: "service",
    name: "能力账本 PG 存储与复用事件",
    contract: "共享 PostgreSQL harness_capabilities / harness_capability_reuse_events；非 ready 不可记录复用",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/harness-layer-store-pg.test.mjs"],
    tags: ["capability-ledger", "postgresql", "store"],
    changeId: "facet-spec-harness-contract",
    evidenceRef: "test/harness-layer-store-pg.test.mjs",
  },
  {
    id: "cap.capability-ledger-surface",
    kind: "service",
    name: "能力账本 HTTP/CLI/看板读面",
    contract: "GET/POST /api/harness/capabilities* + facet spec capability + observability.html#harness-layer",
    sourceRefs: ["facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/harness-routes-pg.test.mjs", "test/harness-spec-cli.test.mjs", "facet/observability-html.test.mjs"],
    tags: ["capability-ledger", "http", "cli", "board"],
    changeId: "facet-spec-harness-contract",
    evidenceRef: "test/harness-routes-pg.test.mjs",
  },
  {
    id: "cap.harness-memory-contract",
    kind: "service",
    name: "跨 harness 记忆契约",
    contract: "harness 无关地址 hmem:<tenant>:<project>:<scope>；ACP/CDP 同源上下文包；CDP prompt 注入；候选-回执与卫生/复用/跨 harness 评测",
    sourceRefs: ["lib/harness-memory-contract.js"],
    tests: ["test/harness-memory-contract.test.mjs"],
    tags: ["multi-harness", "memory", "pure"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/harness-memory-contract.test.mjs",
  },
  {
    id: "cap.harness-memory-store",
    kind: "service",
    name: "记忆候选/回执/条目 PG 存储与 supersede",
    contract: "harness_memory_candidates/receipts/entries；重复候选幂等；同 subject 新证据 supersede-not-delete；反馈计数",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/harness-layer-store-pg.test.mjs"],
    tags: ["multi-harness", "memory", "postgresql", "store"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/harness-layer-store-pg.test.mjs",
  },
  {
    id: "cap.work-session-memory-injection",
    kind: "service",
    name: "work-session 跨 harness 记忆上下文包注入",
    contract: "openWorkHarnessSession 在 ACP systemPrompt 与 CDP promptPrefix 注入同版本记忆包与写回契约；CDP 不伪报 MCP",
    sourceRefs: ["facet/cli/work-session.mjs"],
    tests: ["test/harness-work-session-memory.test.mjs"],
    tags: ["multi-harness", "memory", "work-session"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/harness-work-session-memory.test.mjs",
  },
  {
    id: "cap.perspective-ledger",
    kind: "service",
    name: "多视角账本投影与结构化智能体交互纯规则",
    contract: "perspective-ledger/1：all_tasks/task/change 同源投影；agent-interaction/1 六种 intent、decision/objection 强制证据",
    sourceRefs: ["lib/perspective-ledger.js"],
    tests: ["test/perspective-ledger.test.mjs"],
    tags: ["perspective", "agent-interaction", "pure"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/perspective-ledger.test.mjs",
  },
  {
    id: "cap.harness-layer-store",
    kind: "service",
    name: "Harness 层统一 PG 存储",
    contract: "共享 5432 facet 库逻辑隔离；能力/复用/记忆候选/回执/条目/智能体交互六表；无 SQLite 回退",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/harness-layer-store-pg.test.mjs"],
    tags: ["harness-layer", "postgresql", "store"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/harness-layer-store-pg.test.mjs",
  },
  {
    id: "cap.harness-routes-surface",
    kind: "service",
    name: "Harness 层 HTTP/CLI/看板真实可见面",
    contract: "/api/harness/* + facet spec + observability.html#harness-layer；未认证 401、跨租户 403、缺 PG 503",
    sourceRefs: ["facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/harness-routes-pg.test.mjs", "test/harness-spec-cli.test.mjs", "facet/observability-html.test.mjs"],
    tags: ["harness-layer", "http", "cli", "board"],
    changeId: "facet-harness-memory-perspective",
    evidenceRef: "test/harness-routes-pg.test.mjs",
  },
  {
    id: "cap.capability-runtime-assembly",
    kind: "service",
    name: "运行时装配纯模块（runtime-assembly/1）",
    contract: "capability-set/1 + 记忆层 → 确定性 runtime-assembly/1：persistentLayers.capability/memory、runtime.mode=ephemeral-sandbox、api/rbac binding 挂载、fail-closed 校验与 Markdown 渲染",
    sourceRefs: ["lib/capability-runtime.js", "packages/facet-kernel/src/capability-assembly.js", "lib/capability-ledger.js"],
    tests: ["test/capability-runtime.test.mjs"],
    tags: ["capability", "runtime-assembly", "sandbox", "pure"],
    changeId: "facet-capability-sandbox-runtime",
    evidenceRef: "test/capability-runtime.test.mjs",
  },
  {
    id: "cap.capability-runtime-store",
    kind: "service",
    name: "运行时装配 PG 存储",
    contract: "共享 PG facet 库 harness_runtime_assemblies；按 tenant/project/goal 持久化并可按 assemblyId 读回；无 SQLite 回退",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/harness-runtime-pg.test.mjs"],
    tags: ["capability", "runtime-assembly", "postgresql", "store"],
    changeId: "facet-capability-sandbox-runtime",
    evidenceRef: "test/harness-runtime-pg.test.mjs",
  },
  {
    id: "cap.capability-runtime-surface",
    kind: "service",
    name: "运行时装配 HTTP/CLI/看板可见面",
    contract: "/api/harness/runtime/assemblies* + overview.runtimeAssemblies + facet spec runtime + observability.html#harness-layer 运行装配表；401/403/400/404 fail-closed",
    sourceRefs: ["facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/harness-runtime-pg.test.mjs", "facet/observability-html.test.mjs"],
    tags: ["capability", "runtime-assembly", "http", "cli", "board"],
    changeId: "facet-capability-sandbox-runtime",
    evidenceRef: "test/harness-runtime-pg.test.mjs",
  },
  {
    id: "cap.acp-session-load-resume",
    kind: "service",
    name: "ACP 会话 load 优先恢复",
    contract: "session/load 优先、session/resume 兼容、失败才回落 session/new；flotilla lane 仍报 SessionResumeRequiredError；真实双进程探针可恢复上下文",
    sourceRefs: ["agent-runner/harness/acp.js", "scripts/probe-acp-session-load.mjs"],
    tests: ["test/acp-session-continuity.test.mjs", "agent-runner/test/flotilla-acp-lane.test.mjs"],
    tags: ["acp", "session-continuity", "resume"],
    changeId: "facet-capability-sandbox-runtime",
    evidenceRef: "test/acp-session-continuity.test.mjs",
  },
  {
    id: "cap.resumable-work-executor",
    kind: "service",
    name: "可恢复会话工作执行器与稳定 session",
    contract: "Goal 稳定 sessionKey/sessionId；可重试失败（quota/timeout/transport/ACP exit）指数退避最多 7 次并重开同一 sessionId 续接；记录 attempts/attemptHistory；不可重试立即失败",
    sourceRefs: ["packages/facet-kernel/src/work.js", "facet/cli/work-session.mjs", "lib/goal-loop-work-adapter.js"],
    tests: ["test/acp-session-continuity.test.mjs", "test/facet-goal-loop-drive-pg.test.mjs"],
    tags: ["goal-loop", "acp", "retry", "session-continuity"],
    changeId: "facet-capability-sandbox-runtime",
    evidenceRef: "test/acp-session-continuity.test.mjs",
  },
  {
    id: "cap.runtime-sandbox-enforced",
    kind: "service",
    name: "运行时沙箱边界实际强制（OS 沙箱 + 环境过滤）",
    contract: "workspaceWrites=task-cwd-only/hostWrites=forbidden 在 macOS 由 sandbox-exec 真实拒绝越界写；secrets=by-reference 过滤环境中的凭证类变量并保留声明绑定；cwd 逃逸 workspaceRoot 报 SANDBOX_CWD_ESCAPE；网络仅审计不伪报拦截；真实 doubao ACP 探针在沙箱内 end_turn",
    sourceRefs: ["lib/runtime-sandbox.js", "facet/cli/facet.js", "scripts/probe-acp-sandbox.mjs"],
    tests: ["test/runtime-closure-pg.test.mjs"],
    tags: ["runtime-assembly", "sandbox", "enforcement"],
    changeId: "facet-runtime-enforcement-closure",
    evidenceRef: "test/runtime-closure-pg.test.mjs",
  },
  {
    id: "cap.runtime-ledger-binding",
    kind: "service",
    name: "能力账本与运行时装配约束闭环",
    contract: "能力声明/atom 可选 ledgerId 进入 capability-set 快照；runtime 装配把选定 atom 绑定账本能力并要求 ready（未就绪 RUNTIME_CAPABILITY_NOT_READY、严格模式未绑定 RUNTIME_CAPABILITY_NOT_BOUND）；保存装配自动幂等记录复用事件",
    sourceRefs: ["lib/capability-runtime.js", "packages/facet-kernel/src/capability-assembly.js", "lib/harness-layer-store.js"],
    tests: ["test/runtime-closure-pg.test.mjs"],
    tags: ["capability-ledger", "runtime-assembly", "enforcement"],
    changeId: "facet-runtime-enforcement-closure",
    evidenceRef: "test/runtime-closure-pg.test.mjs",
  },
  {
    id: "cap.runtime-lifecycle-audit",
    kind: "service",
    name: "运行执行审计、检查点、会话租约与幂等回合账本",
    contract: "共享 PG harness_runtime_executions/checkpoints/leases/turns；每回合自动写审计与检查点；同 goal 同会话租约冲突派生确定性 fork lane 不互相覆盖；同 task+prompt 已完成回合幂等重放不重复副作用；HTTP/CLI/看板可读",
    sourceRefs: ["lib/harness-layer-store.js", "facet/cli/work-session.mjs", "facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/runtime-closure-pg.test.mjs", "test/harness-runtime-pg.test.mjs", "facet/observability-html.test.mjs"],
    tags: ["runtime-assembly", "audit", "checkpoint", "lease", "idempotency"],
    changeId: "facet-runtime-enforcement-closure",
    evidenceRef: "test/harness-runtime-pg.test.mjs",
  },
  {
    id: "cap.runtime-degraded-resume-checkpoint",
    kind: "service",
    name: "原生会话恢复降级标记与持久检查点兜底",
    contract: "ACP 原生 session/load/resume 不可用回落 session/new 时显式标 resumeDegraded；work-session 把上次成功回合检查点 Markdown 注入 systemPrompt，降级恢复时以持久检查点与记忆层继续而不是假装从未执行",
    sourceRefs: ["agent-runner/harness/acp.js", "facet/cli/work-session.mjs", "packages/facet-kernel/src/work.js"],
    tests: ["test/acp-session-continuity.test.mjs", "test/runtime-closure-pg.test.mjs"],
    tags: ["acp", "resume", "checkpoint", "multi-harness"],
    changeId: "facet-runtime-enforcement-closure",
    evidenceRef: "test/acp-session-continuity.test.mjs",
  },
  {
    id: "cap.capability-candidate-core",
    kind: "service",
    name: "能力候选纯规则与复用优先判重",
    contract: "capability-candidate/1：候选身份由 tenant+project+kind+name 确定性生成；kind/name/evidence 校验；按同租户 ready/draft 账本输出 ledgerMatches 与 reuse/merge/adopt 建议；重复观测幂等合并 evidenceRefs/tests/sourceRefs；晋升委托 normalizeCapability 校验 contract/tests/sourceRefs；审计统计",
    sourceRefs: ["lib/capability-precipitation.js"],
    tests: ["test/capability-precipitation.test.mjs"],
    tags: ["capability-precipitation", "reuse-first", "pure"],
    changeId: "facet-capability-precipitation",
    evidenceRef: "test/capability-precipitation.test.mjs",
  },
  {
    id: "cap.capability-candidate-store",
    kind: "service",
    name: "能力候选 PG 队列与显式晋升",
    contract: "共享 PostgreSQL harness_capability_candidates；propose 幂等合并与判重；promote 校验通过后原子写 ledger ready 与候选 promoted（重复 promote 幂等 alreadyPromoted）；reject 保留原因；被拒/已晋升不可误改；tenant/project 隔离与 audit 统计",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/capability-precipitation-pg.test.mjs"],
    tags: ["capability-precipitation", "postgresql", "store"],
    changeId: "facet-capability-precipitation",
    evidenceRef: "test/capability-precipitation-pg.test.mjs",
  },
  {
    id: "cap.capability-candidate-runtime-hook",
    kind: "service",
    name: "运行时成功回合自动沉淀能力候选",
    contract: "work-session 成功回合把 unbound capabilitySet atom 与 result.capabilityProposals 自动提议为带 runtime-turn/runtime-assembly 证据的 proposed 候选；失败/幂等重放回合不新增；摘要写 runtimeAudit、execution metadata 与 checkpoint state；只在有 runtime audit store 时启用且失败不阻断成功回合",
    sourceRefs: ["facet/cli/work-session.mjs", "lib/capability-precipitation.js"],
    tests: ["test/capability-precipitation-pg.test.mjs"],
    tags: ["capability-precipitation", "runtime-assembly", "runtime-hook"],
    changeId: "facet-capability-precipitation",
    evidenceRef: "test/capability-precipitation-pg.test.mjs",
  },
  {
    id: "cap.capability-candidate-surface",
    kind: "service",
    name: "能力候选 HTTP/CLI/overview/看板读面",
    contract: "GET/POST /api/harness/capability-candidates 与 /:id、/:id/promote、/:id/reject；overview.capabilityCandidates 计数与 recent；facet spec capability candidates/candidate/propose/promote/reject；observability.html#harness-layer 能力候选 pill/卡片/表格；未认证 401、跨租户 403",
    sourceRefs: ["facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/capability-precipitation-pg.test.mjs", "facet/observability-html.test.mjs", "test/harness-spec-cli.test.mjs"],
    tags: ["capability-precipitation", "http", "cli", "board"],
    changeId: "facet-capability-precipitation",
    evidenceRef: "test/capability-precipitation-pg.test.mjs",
  },
  {
    id: "cap.memory-precipitation-core",
    kind: "service",
    name: "运行时记忆沉淀纯规则与复用优先计划",
    contract: "memory-precipitation/1 + memory-candidate-plan/1 + memory-reuse-receipt/1 + memory-precipitation-audit/1：从 result.memoryProposals/memoryCandidates 提取候选并加 runtime-turn/runtime-assembly 证据；按 active 记忆/候选/回执给出 adopt|reuse|merge|supersede|rejected；按 entryId+turnKey 生成确定性复用事件；审计统计 pending/accepted/rejected、推荐/种类分布、证据覆盖、入口复用率与回执计数",
    sourceRefs: ["lib/memory-precipitation.js"],
    tests: ["test/memory-precipitation.test.mjs"],
    tags: ["memory-precipitation", "reuse-first", "pure"],
    changeId: "facet-memory-precipitation",
    evidenceRef: "test/memory-precipitation.test.mjs",
  },
  {
    id: "cap.memory-precipitation-store",
    kind: "service",
    name: "记忆候选 PG 队列、复用事件与审计",
    contract: "共享 PostgreSQL harness_memory_candidates 扩展 recommendation/matches/updated_at 与 harness_memory_usage_events；proposeMemoryCandidate 只落 pending、复用 active 累证据、pending/rejected 合并证据不复活；recordMemoryUsage 按 event_id 幂等递增 used_count，跨租户/不存在/非 active 跳过；listMemoryUsageEvents 与 memoryPrecipitationAudit",
    sourceRefs: ["lib/harness-layer-store.js"],
    tests: ["test/memory-precipitation-pg.test.mjs"],
    tags: ["memory-precipitation", "postgresql", "store"],
    changeId: "facet-memory-precipitation",
    evidenceRef: "test/memory-precipitation-pg.test.mjs",
  },
  {
    id: "cap.memory-precipitation-runtime-hook",
    kind: "service",
    name: "运行时成功回合自动沉淀记忆与注入记忆复用回执",
    contract: "work-session 成功回合自动从 result.memoryProposals 生成 pending 记忆候选（证据 runtime-turn/runtime-assembly），并对注入的 memory context pack citations 记录 entryId+turnKey 幂等复用回执；失败/幂等重放回合不沉淀不计数；摘要写入 runtimeAudit、execution metadata 与 checkpoint state（memoryCandidateIds/memoryReusedEntryIds）",
    sourceRefs: ["facet/cli/work-session.mjs", "lib/memory-precipitation.js"],
    tests: ["test/memory-precipitation-pg.test.mjs"],
    tags: ["memory-precipitation", "runtime-assembly", "runtime-hook"],
    changeId: "facet-memory-precipitation",
    evidenceRef: "test/memory-precipitation-pg.test.mjs",
  },
  {
    id: "cap.memory-precipitation-surface",
    kind: "service",
    name: "记忆候选 HTTP/CLI/overview/看板读面",
    contract: "GET /api/harness/memory/candidates 支持 projectId/kind/recommendation/status 过滤；overview.memory.candidates 计数/recent/audit；facet spec memory candidates|audit|usage；observability.html#harness-layer 记忆候选 pill/卡片/表格（pending/total、复用回执、复用率）",
    sourceRefs: ["facet/harness-routes.js", "facet/cli/spec-commands.mjs", "facet/web/public/observability.html"],
    tests: ["test/memory-precipitation-pg.test.mjs", "facet/observability-html.test.mjs", "test/harness-spec-cli.test.mjs"],
    tags: ["memory-precipitation", "http", "cli", "board"],
    changeId: "facet-memory-precipitation",
    evidenceRef: "test/memory-precipitation-pg.test.mjs",
  },

];

export async function seedHarnessCapabilities({ tenantId = "default", env = process.env } = {}) {
  const store = createHarnessLayerStore({ env });
  try {
    await store.ensureSchema();
    const capabilities = [];
    const reuseEvents = [];
    for (const def of HARNESS_CAPABILITIES) {
      const cap = await store.upsertCapability({
        id: def.id,
        tenantId,
        kind: def.kind,
        name: def.name,
        status: "ready",
        contract: def.contract,
        owner: "facet",
        version: "1.0.0",
        tags: def.tags,
        sourceRefs: def.sourceRefs,
        tests: def.tests,
      });
      capabilities.push(cap.id);
      const existing = await store.listCapabilityReuseEvents({ capabilityId: def.id, limit: 500 });
      const already = existing.some((ev) => ev.changeId === def.changeId && ev.evidenceRef === def.evidenceRef && ev.outcome === "reused");
      if (!already) {
        await store.recordCapabilityReuse({
          capabilityId: def.id,
          changeId: def.changeId,
          outcome: "reused",
          evidenceRef: def.evidenceRef,
          actor: "seed-harness-capabilities",
          note: "契约层落地复用证据",
          tenantId,
        });
        reuseEvents.push(def.id);
      }
    }
    const audit = await store.capabilityAudit();
    return { ok: true, schema: "harness-capability-seed/1", tenantId, capabilities, newReuseEvents: reuseEvents, audit };
  } finally {
    try { await store.close(); } catch { /* best-effort */ }
  }
}

if (process.argv[1] && process.argv[1].endsWith("seed-harness-capabilities.mjs")) {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--tenant");
  const tenantId = idx >= 0 ? args[idx + 1] : "default";
  try {
    const result = await seedHarnessCapabilities({ tenantId });
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(`Harness capabilities seeded: ready=${result.audit.ready}, total=${result.audit.total}, reuseEvents=${result.audit.reuseEvents}, new=${result.newReuseEvents.length}`);
  } catch (err) {
    console.error(`seed-harness-capabilities: ${String(err?.message ?? err)}`);
    process.exitCode = 1;
  }
}