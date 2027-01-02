// Fleet management routes (agent-fleet-core).
//
// Fleet = organization, Member = stable post (ADR-0031). Every write path
// ends in a synchronous reconcile (server/fleet-reconcile.js) so the
// materialized task-engine jobs always match the fleet's declared state —
// there is no background syncer to race. Auth/identity semantics mirror
// clusters.js: auth-on reads the forward-auth user, auth-off the machine
// owner; writes are owner-scoped by fleet.ownerEmail.

import { Router } from "express";
import { readdir, stat } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fetchLexUsageFor, fetchWireUsageFor } from "../../lib/board-adapters.js";
// Authorization policy is configuration, not constants (add-personal-staff-fleet
// 3b.2 / 3c.1): see lib/agent-authorization.js for the keys and defaults.
import { auditorMayReadDeputyQueue } from "../../lib/agent-authorization.js";
import { evaluateTeamMemberCall, revokeTeamPermission } from "../../lib/team-rbac.js";
import { normalizeMemberKnowledge, checkMemberKnowledgeAgainstGrants } from "../../lib/team-knowledge.js";
import { normalizeMemberMemory, checkMemberMemoryAgainstGrants } from "../../lib/team-memory.js";
import { normalizeMemberNotification, checkMemberNotificationChannelAvailable } from "../../lib/team-notify.js";
import { channelAvailability as getDeploymentChannelAvailability } from "../../lib/notification-channels/index.js";
import {
  applyUsageIterationProposal,
  rejectUsageIterationProposal,
  runUsageIterationCycle,
} from "../team-usage-iteration.js";
import { memberMemoryView, evaluateAndRecordMemberMemoryAccess } from "../member-memory.js";
import { memberNotificationView } from "../member-notify.js";
import {
  INTERACTION_TRACE_RETENTION_ENV,
  authorizeInteractionTraceExport,
  interactionTraceRetentionCutoff,
  maskInteractionTraceForExport,
  parseInteractionTraceFilters,
  resolveInteractionTraceRetentionDays,
  serializeInteractionTraceJsonl,
} from "../../lib/team-interaction-trace.js";
import { createExplicitInteractionTrace } from "../team-interaction-trace.js";
import { groupFailures, fallbackGap, diagnoseFailure } from "../../lib/failure-diagnosis.js";
import { buildFleetCadenceView } from "../../lib/fleet-cadence-view.js";
import { repairDraft } from "../../lib/fleet-ops-manager.js";
import * as cron from "../../cron.js";
import * as catalog from "../../catalog.js";
import * as chatHistory from "../../chat-history.js";
import { rosterPresetId, readFleetPluginRows } from "../../dsh-profile.js";
import { materializeFleetPlugins, declaredPluginsForFleet, composeFleetPluginView } from "../fleet-plugins.js";
import { resolveDispatchTarget } from "../../server/fleet-chat-context.js";
import { contextPressureFace } from "../context-pressure.js";
import { resolveUsagePeriod, buildUsageSummary } from "../fleet-usage-settlement.js";
import { targetRunnable } from "../fleet-target-runnable.js";
import { getClusterDatabase } from "./clusters-db.js";
import {
  getFleetDatabase,
  FLEET_STATES,
  MEMBER_TARGET_KINDS,
  WORKSPACE_MEMBER_ROLES,
  isPersonaBackedTargetKind,
  isAttributableTargetKind,
  LOCKED_BY_DEFAULT_CATEGORIES,
  REVOKE_WINDOW_MIN,
  REVOKE_WINDOW_MAX,
} from "./fleets-db.js";
import { reconcileFleet, deriveMemberStatus, cronPeriodMs, staleWindowMs } from "../fleet-reconcile.js";
import { validateOrchestration, expandedEdges, dispatchAllowed, constraintsOf, CARRIERS } from "../fleet-orchestration.js";
import { getHarness } from "../../lib/harness-catalog.js";
// Same runtime fact the turn gate uses (honor-declared-execution-harness 1.1):
// the read face must not hand-roll a second hosted set.
import { harnessReadFace } from "../cron-runner.js";
import { publicError, redactDetail } from "../../lib/error-redaction.js";
import { validateFleetDraft, applyFleetDraft } from "../fleet-architect.js";
import { buildConsoleViewModel } from "../console-blocks/index.js";
import { buildFleetRunRecords } from "../../lib/fleet-run-records.js";
import { surfaceCandidateStore } from "../surface-candidates.js";
import { splitToolTarget } from "../tool-turn.js";
import { assertPromptPlaceholders } from "../prompt-placeholders.js";
import { resolveServerEndpoint, resolveStdioServerConfig } from "../../lib/action-executor.js";
import { classifyProvenance, classifyRuling, deriveOwnerGrade, isAgentRuling, agentCoord } from "../../lib/precedent-grade.js";
import { auditorAllowedFor, validateAuditorToolFace, AUDITOR_VERDICTS, isVerdict } from "../../lib/auditor-tool-face.js";
import { buildRulingEvidence } from "../../lib/ruling-evidence.js";
import { voiceCatalog } from "../voice-catalog.js";
import { domainFor } from "../../lib/personal-domain-map.js";
import { validateRule } from "../../lib/precedent-candidate.js";
import { agentMayHandle, NON_DOWNGRADABLE } from "../../lib/personal-mandate.js";
import { setAgentFleetPost } from "../../lib/agent-serving.js";

// Registry path of a member's deployed agent (give-acp-members-fleet-attribution
// 1.1, live 2026-12-08). `member.targetId` names a chat-agent entry; the
// registry row lives at the deployment's serving face `/packs/<packId>/<agentId>`.
// Writing coordinates onto the catalog id 404s at the registry, so the write only
// ever appeared to run. resolveTarget already derives the serving path for the
// summon face — reuse that one answer instead of a second parser.
export function memberAgentPath(member) {
  const id = String(member?.targetId ?? "");
  if (id.startsWith("/")) return id;
  try {
    return resolveTarget(member)?.servingPath ?? null;
  } catch {
    return null;
  }
}

// Write fleet attribution coordinates to an agent's registry metadata
// (give-acp-members-fleet-attribution 1.1). Fire-and-forget: a registry write
// failure must not block fleet operations — degrade open like the plugin landing.
// Logged, never silent: "degrade open" hides the write, so the reason must
// survive in the platform log (a swallowed 500 is how fleet_post stayed null).
async function writeMemberFleetPost(fleet, member) {
  if (!member || !isAttributableTargetKind(member.targetKind)) return;
  const registryUrl = String(process.env.AGENT_SERVING_REGISTRY_URL || process.env.REGISTRY_URL || "").replace(/\/+$/, "");
  const token = String(process.env.AGENT_SERVING_REGISTRY_TOKEN || "");
  if (!registryUrl || !token) return;
  const agentPath = memberAgentPath(member);
  if (!agentPath) {
    console.warn(`[fleets] fleet_post skipped for member ${member.id}: no serving path for target '${member.targetId}'`);
    return;
  }
  const persona = member.targetId;
  try {
    await setAgentFleetPost({
      registryUrl, token,
      agentPath,
      fleetPost: { fleetId: fleet.id, memberId: member.id, persona },
    });
  } catch (err) {
    console.warn(`[fleets] fleet_post write failed for ${agentPath}: ${err?.message || err}`);
  }
}

async function clearMemberFleetPost(member) {
  if (!member || !isAttributableTargetKind(member.targetKind)) return;
  const registryUrl = String(process.env.AGENT_SERVING_REGISTRY_URL || process.env.REGISTRY_URL || "").replace(/\/+$/, "");
  const token = String(process.env.AGENT_SERVING_REGISTRY_TOKEN || "");
  if (!registryUrl || !token) return;
  const agentPath = memberAgentPath(member);
  if (!agentPath) return;
  try {
    await setAgentFleetPost({ registryUrl, token, agentPath, fleetPost: null });
  } catch (err) {
    console.warn(`[fleets] fleet_post clear failed for ${agentPath}: ${err?.message || err}`);
  }
}

// Team plugin landing (add-fleet-plugin-declaration 2.1). Called after a team is
// born from a template and after a state change: the row set is RECOMPUTED from
// every live team's declaration, so both add and remove land in one write. A
// failure here is logged and never fails the fleet action — the team exists
// either way, and the next landing reconciles the patch.
// 一个团队的生效插件视图（3.1）：唯一事实是补丁层 + 台账，二者都每次读现算；
// 声明来自来源模板的已装包，规则在 server/fleet-plugins.js（可注入、可测）。
export function fleetPluginsForView(fleet, ctx, dirs) {
  try {
    const effective = readFleetPluginRows(dirs);
    const declared = declaredPluginsForFleet({ fleet, getInstalledPack: dbModule.getInstalledPack });
    return composeFleetPluginView({
      fleetId: fleet?.id,
      declaredPlugins: declared.plugins,
      effective,
      roster: Array.isArray(ctx?.pluginBundles) ? ctx.pluginBundles : [],
    });
  } catch (err) {
    console.warn(`[fleets] plugin read face failed: ${err?.message || err}`);
    return [];
  }
}

function syncFleetPlugins(db, log = console) {
  try {
    const fleets = typeof db?.listFleets === "function" ? db.listFleets() : [];
    return materializeFleetPlugins({ fleets, getInstalledPack: dbModule.getInstalledPack, log });
  } catch (err) {
    log.warn(`[fleets] plugin landing failed: ${err?.message || err}`);
    return null;
  }
}
import { assessPersonalAgent } from "../../lib/personal-agent-readiness.js";
import { probeMandateVerdict } from "../../lib/mandate-verdict-probe.js";
import { fleetModelChoiceError, resolveModelChain, validateConfigDims, effortUnionFrom, validateConcurrencyWorkbench, parallelNeedsWorkbench, CONCURRENCY_HARD_MAX } from "../fleet-model.js";
import { buildConcurrencyView } from "../fleet-concurrency-view.js";
import { fetchWithTimeout } from "../../lib/fetch-with-timeout.js";
import {
  validateReportPayload,
  resolveAttribution,
  floodWindowMs,
  checkFlood,
  countRoundReports,
  buildLatestView,
  reportTimelineEntry,
} from "../fleet-reports.js";
import {
  validateEscalatePayload,
  validateResolution,
  renderDecisionSegment,
  buildExecuteNowPrompt,
  OPEN_QUEUE_LIMIT,
} from "../fleet-decisions.js";
import {
  normalizeDelegationPolicy,
  normalizeQuestion,
  routeForItem,
  SEVERITY_RANK,
} from "./fleets-db.js";
import { normalizeKnowledgeProfile, effectiveProfile } from "../knowledge-profile.js";
import { compareVersions } from "../pack-projection.js";
import { resolveReadPolicy, applyReadPolicy } from "../../lib/pack-memory.js";
import { memoryRefClientFor, memoryRefSlug } from "../memory-refs.js";
import * as engine from "../../task-engine.js";
import { exportFleetToTemplate, buildPromotionContent, normalizeFleetWorkspace, castWorkspaceUpdate } from "../fleet-template.js";
import { createConfigChangeProposal, runIterationCast, retryIterationCast } from "../fleet-iteration.js";
import { provisionFleetFromTemplate, upgradeFleetFromTemplate, importFleetFromTemplate } from "../fleet-provisioner.js";
import { captureTeamBuildSnapshot } from "../team-build-snapshot.js";
import { validateTeamBuildSnapshot } from "../../lib/team-build-snapshot.js";
import { fleetBindingHealth } from "../../lib/fleet-binding-health.js";
import * as dbModule from "../../db.js";
import { familyManagerCopilot } from "../family-manager.js";
import { resolveStore, storeToken, enrollFleet } from "../../lib/bench-store.js";
import { resolveInputPolicy } from "../fleet-input-policy.js";
import { facetRequest } from "../../gateway/facet-proxy.js";

const DENSE_CADENCE_MS = 10 * 60 * 1000; // design D7: <10min cadence needs confirmation
const KPI_SLOT_LIMIT = 8;

// Effective knowledge profile with the read axis resolved through the runtime
// chain (honor-pack-memory-read-policy): fleet override > pack manifest
// memory.read > cell default. The pack is the fleet's installed source
// template. Returns the profile shape the injector consumes (memory + read).
function effectiveKnowledgeProfileFor(db, { cellRaw, overrideRaw, fleetId }) {
  const cEff = normalizeKnowledgeProfile(cellRaw ?? null);
  const oEff = normalizeKnowledgeProfile(overrideRaw ?? null);
  const effective = fleetId
    ? effectiveProfile(cEff.ok ? cEff.profile : null, oEff.ok ? oEff.profile : null)
    : cEff;
  if (!effective.ok) return null;
  const packId = fleetId ? (db.getFleet?.(fleetId)?.sourceTemplate?.packId ?? null) : null;
  const packManifest = packId ? (dbModule.getInstalledPack(packId)?.manifest ?? null) : null;
  return applyReadPolicy(effective.profile, resolveReadPolicy({ fleetOverride: overrideRaw, packManifest, cellDefault: cellRaw }));
}

function resolveUserFactory(ctx) {
  return (req) =>
    req.user ?? (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });
}

function fleetId(_id) {
  return `fleet_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// 常务岗职责（DEPUTY_PROMPT）：加岗时就写进 cadence.promptTemplate——职责是
// 岗位声明的一部分，不是一个隐藏开关。措辞点明「越权会被服务端拒绝，然后
// 转主人」，因为闸在服务端，这段只影响模型行为、不构成授权。
//
// 2026-10-29 真机实证后的两处收紧：
//   ① 队列每项**已经带着**主人的同类判例（`precedents` 字段，服务端连人带
//      理由一起给）——旧措辞「按主人过往判例裁决」让一个岗把整轮时间花在
//      工作区和记忆里翻判例，8 分钟跑完一条都没裁。现在明写「就地用，
//      不要为此另做检索」。
//   ② 「找不到判例」不是不裁的理由。凭空要求判例会让代理把「无先例」当成
//      阻塞项而停摆；正确行为是照事实与策略自己裁，并在 evidence 里**如实
//      说明没有同类判例、理由是什么**（这一点真机里它其实做到了，值得固化）。
const DEPUTY_PROMPT =
  "你是本舰队的常务岗（决策代理）。每一轮：1) 用 decision_queue 读取待裁项——" +
  "每项已附来源岗位近期报数与主人同类判例（precedents），**就地使用，不要为此另做检索**；" +
  "2) 逐项裁决（decision_resolve，必须附 evidence；approve 必须选一个选项 value）：" +
  "有判例就引用它，没有就按事实与策略自己裁并在 evidence 里写明「无同类判例，理由如下」——" +
  "缺判例不是不裁的理由；3) 真正判不了的（超出授权、事实不足、需主人偏好）用 " +
  "decision_escalate_to_owner 附分析上报，不要硬裁；4) 问题单做归并与跟踪，不重复上报；" +
  "5) 裁决与进度写记忆，让主人可查证。一轮之内把队列处理完（每条要么裁、要么上报），" +
  "不要留到最后不了了之。绝不越出策略授权——被服务端拒绝就转主人，不要重试。";

function memberId(_id) {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// ── Target resolution ────────────────────────────────────────────────────────
//
// The single authority for "does this targetRef point at a live object".
// Creation-time validation and read-time vacancy derivation share it, so a
// post can never be BUILT dangling — 待补岗 only ever comes from the target
// being deleted afterwards (design: 对象模型).

// 逐岗生效章程的唯一读取处（enrich-fleet-template-member-config 3.2）。
//
// 为什么必须与 `catalogEntryPersona` 读同一个来源：那个函数把 `entry.memory.guidance`
// 拼进 persona 尾段（`dsh-profile.js`）。若这里另读一处（比如包的 `memory` 段），
// 就会出现「读面显示有章程、persona 里没有」——那正是本变更要消灭的那一族
// 「声明了但没生效」。同一个螺丝刀拧同一颗螺丝。
export function memoryCharterForTest(member, view) {
  return memoryCharterFor(member, view);
}

function memoryCharterFor(member, view) {
  if (!isPersonaBackedTargetKind(member.targetKind)) return null;
  // 岗位级记忆机制声明（us-tb-member-memory-choice）里的章程是第一手声明；
  // 旧行没有 member.memory 时仍回落读 agent 文档的 memory.guidance（同源）。
  const declared = member?.memory && typeof member.memory === "object" ? member.memory.guidance : null;
  if (typeof declared === "string" && declared.trim()) return declared.trim();
  const entries = view ? view.chatAgentEntries : catalog.getChatAgentEntries();
  const entry = entries.find((e) => e.id === member.targetId) || null;
  const g = entry && typeof entry.memory === "object" && entry.memory !== null ? entry.memory.guidance : null;
  const text = typeof g === "string" ? g.trim() : "";
  return text || null;
}

// `view` is a request-scoped catalog snapshot (catalog.mergedView): a roster
// read resolves one target per member, and resolving against the LIVE catalog
// re-merges it per member — 60 merges × ~30ms of blocked event loop on one
// request, which delayed every other request in the cell including the chat
// WebSocket handshake. One view per request keeps every member of that
// request on the same snapshot AND costs one merge.
function resolveTarget(member, view = null) {
  // 审计官是受约束的 persona：解析链与 persona 相同。少了这一支，它会落到下面的
  // a2a 兜底并要求 entry.mode==="a2a"——一个健康的审计官（目标是一个对话 preset）
  // 会被判 alive=false，在坞面上永远显示「待补岗」。
  if (isPersonaBackedTargetKind(member.targetKind)) {
    const entries = view ? view.chatAgentEntries : catalog.getChatAgentEntries();
    const entry = entries.find((e) => e.id === member.targetId) || null;
    // Empty targetId = provisioner conflict sentinel — no label, the vacant
    // badge and its reason carry the story.
    return { alive: !!entry, label: entry?.name ?? (member.targetId || null), clusterName: null };
  }
  if (member.targetKind === "cluster") {
    const cluster = getClusterDatabase().get(member.targetId);
    const alive = !!cluster && cluster.status !== "terminated";
    return { alive, label: cluster?.name ?? (member.targetId || null), clusterName: cluster?.name ?? null };
  }
  if (member.targetKind === "tool") {
    // Tool posts (add-tool-posts): alive = the server is routable at all
    // (operator stdio config or a registry entry); the tool name itself is
    // judged at run time, honestly, because MCP tool surfaces drift.
    const split = splitToolTarget(member.targetId);
    const alive = !!split && (resolveStdioServerConfig(split.server) != null || resolveServerEndpoint(split.server) != null);
    return { alive, label: member.targetId, clusterName: null };
  }
  if (member.targetKind === "bot") {
    // Bot posts (add-mixed-fleet-packs D4): the target is a bot id in the
    // bots store — pack bots and incumbent bots are indistinguishable here.
    // Existence is the only gate; enabled/connection state is the operator's
    // runtime story, read honestly like every other target.
    const bot = dbModule.getBot(member.targetId);
    return { alive: !!bot, label: bot?.name ?? (member.targetId || null), clusterName: null };
  }
  // 兜底分支只归 a2a（2026-11-10）。此前任何**未知**类型都会掉进这里当 a2a 解析，
  // 于是「加第六种类型」会重演审计官那串静默降级：岗位看着在、判活却按错的路走。
  // 现在未知类型直接判 dead——坏得很响，而不是悄悄按 a2a 处理。
  if (member.targetKind !== "a2a") {
    return { alive: false, label: member.targetId || null, clusterName: null, servingPath: null };
  }
  const entry = view ? view.agentEntry(member.targetId) : catalog.getAgentEntry(member.targetId);
  const alive = !!entry && entry.mode === "a2a";
  return {
    alive,
    label: entry?.name ?? (member.targetId || null),
    clusterName: null,
    // Serving face (fix-zhiyu-summon-serving-face 1.1): the registry agent
    // path a pack deployment joins on, parsed from the a2a entry's url. Only
    // pack deployments are room-summonable; an agents.json external a2a url
    // (or a malformed one) yields null — honestly excluded from summon plans.
    servingPath: alive ? servingPathFromEntryUrl(entry.url) : null,
  };
}

// Serving-path extraction (fix-zhiyu-summon-serving-face 1.1): catalog a2a
// entries carry the deployment join key inside their url
// (`${REGISTRY_URL}/agent<path>/`, registry-bridge mapAgent) — the same path a
// deployment minted at `/packs/<packId>/<agentId><suffix>` (lib/agent-serving).
// Anything not of that shape yields null, never a guess.
function servingPathFromEntryUrl(url) {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith("/agent/")) return null;
    return parsed.pathname.slice("/agent".length).replace(/\/+$/, "") || null;
  } catch {
    return null;
  }
}
// Shared for tests (same pattern as resolveFleetTarget).
export { servingPathFromEntryUrl };

// Shared with the server.js catalog-change hook (reconcileAllFleets) so the
// "vacant post stops firing" pass resolves targets exactly like the routes.
export const resolveFleetTarget = resolveTarget;

// fix-dispatch-to-parked-post (2026-11-14): a post whose target is gone still
// ACCEPTED dispatches, and every one of them failed at the executor with
// `Unknown agent preset: <targetId>` — the fleet layer's `paused` bit only
// stops cadence fires, not manual work. Measured on
// `fleet_1794064092202_yz64fb` (简报岗 → `policy-brief`, 336 rounds / 7 days,
// all failed; 6 manual retries 11-13T03:01 → 11-14T01:43). Refusing here is
// not a new capability: it is the same question `validateFleetDraft` already
// answers at the draft surface, asked on the lane that actually mints turns,
// with the SAME resolver so the two can never disagree.
//
// Tool posts are exempt on purpose: `add-tool-posts` decided tool liveness is
// judged at run time (MCP tool surfaces drift, and resolveFleetTarget's tool
// branch answers "is the SERVER routable", not "does this tool exist").
// Cluster posts never reach here (Guard 4 rejects them first).
//
// fix-handoff-to-dead-post: the predicate itself moved to
// `server/fleet-target-runnable.js` so the four OTHER entrances that mint turns
// (handoff edges, event wake, decision delivery, delegation) ask the same
// question instead of growing a second copy. This stays the dispatch face's
// name and default resolver, so nothing that already imports it changes.
export const dispatchTargetRunnable = (target, resolve = resolveFleetTarget) =>
  targetRunnable(target, resolve);

function invalidTargetMessage(kind, id) {
  if (!MEMBER_TARGET_KINDS.includes(kind)) {
    return `targetKind must be one of ${MEMBER_TARGET_KINDS.join(", ")}`;
  }
  if (kind === "persona") return `persona '${id}' is not in the catalog chat roster`; // persona-only: 专用文案，auditor 有自己的
  if (kind === "cluster") return `cluster '${id}' does not exist`;
  if (kind === "tool") {
    return splitToolTarget(id)
      ? `tool server '${splitToolTarget(id).server}' is not routable (no registry entry, no stdio config)`
      : `tool target '${id}' must be 'server::tool'`;
  }
  // 审计官是受约束的 persona：解析链与 persona 相同，差别在工具面。
  if (kind === "auditor") return `auditor persona '${id}' is not in the catalog chat roster`;
  if (kind === "bot") return `bot '${id}' has no instance in this cell's bots store`;
  return `market agent '${id}' is not an online a2a entry`;
}

// ── Cadence & KPI validation ────────────────────────────────────────────────

function normalizeCadence(cadence, { confirmed, targetKind } = {}) {
  if (cadence === undefined || cadence === null) return { ok: true, cadence: null };
  if (typeof cadence !== "object" || Array.isArray(cadence)) {
    return { ok: false, error: "cadence must be an object or null" };
  }
  const { cron: expr, tz, promptTemplate, enabled, turnTimeoutMs } = cadence;
  if (!expr || typeof expr !== "string") {
    return { ok: false, error: "cadence.cron is required" };
  }
  const invalid = cron.validateCron(expr, tz || null);
  if (invalid) return { ok: false, error: invalid };
  if (!promptTemplate || typeof promptTemplate !== "string") {
    return { ok: false, error: "cadence.promptTemplate is required when a cadence is set" };
  }
  // Unknown `{{…}}` dies every fire at prompt assembly; refuse it at the write
  // face (tool posts' prompt IS JSON arguments — never interpolated, exempt).
  if (targetKind !== "tool") {
    try {
      assertPromptPlaceholders(promptTemplate);
    } catch (err) {
      return { ok: false, error: `cadence.promptTemplate: ${err.message}` };
    }
  }
  if (tz !== undefined && tz !== null && typeof tz !== "string") {
    return { ok: false, error: "cadence.tz must be an IANA timezone string or null" };
  }
  // Per-post turn budget (fix-fleet-chain-operability D3): type-checked here,
  // clamped at read time (cron-runner resolveTurnBudgetMs) — the write face
  // must not silently drop the field (normalizeCadence used to rebuild the
  // object with only the known keys) nor judge the range twice.
  let outTurnTimeoutMs;
  if (turnTimeoutMs !== undefined) {
    if (turnTimeoutMs === null) {
      outTurnTimeoutMs = null;
    } else {
      const n = Number(turnTimeoutMs);
      if (!Number.isFinite(n) || n <= 0) {
        return { ok: false, error: "cadence.turnTimeoutMs must be a positive number of milliseconds or null" };
      }
      outTurnTimeoutMs = Math.round(n);
    }
  }
  // Dense-cadence guard (design D7): interval under 10 minutes requires an
  // explicit confirmation flag — the UI shows the cost warning first.
  const period = cronPeriodMs(expr, tz || null);
  if (period != null && period < DENSE_CADENCE_MS && confirmed !== true) {
    return { ok: false, error: "cadence fires more often than every 10 minutes — confirm the cost to proceed", code: "cadence_confirmation_required", periodMs: period };
  }
  const out = { cron: expr, tz: tz || null, promptTemplate, enabled: enabled !== false };
  if (outTurnTimeoutMs !== undefined) out.turnTimeoutMs = outTurnTimeoutMs;
  return { ok: true, cadence: out };
}

// Tool posts (add-tool-posts): the cadence prompt IS the tool's arguments —
// a JSON object, deterministically. Checked wherever a tool post's cadence is
// written (create/update/swap), after normalizeCadence's shape checks.
function toolCadenceError(targetKind, cadence) {
  if (targetKind !== "tool" || !cadence) return null;
  try {
    const parsed = JSON.parse(cadence.promptTemplate);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
  } catch {
    return "a tool post's cadence.promptTemplate must be a JSON object — it is the tool's arguments";
  }
  return null;
}

function normalizeKpiSlots(slots) {
  if (slots === undefined || slots === null) return { ok: true, kpiSlots: [] };
  if (!Array.isArray(slots)) return { ok: false, error: "kpiSlots must be an array" };
  if (slots.length > KPI_SLOT_LIMIT) {
    return { ok: false, error: `kpiSlots is capped at ${KPI_SLOT_LIMIT}` };
  }
  for (const s of slots) {
    if (!s || typeof s !== "object" || typeof s.key !== "string" || !s.key.trim() || typeof s.label !== "string" || !s.label.trim()) {
      return { ok: false, error: "each kpiSlot needs a key and a label" };
    }
  }
  return { ok: true, kpiSlots: slots };
}

// Cycle guard: reject a parent edge that would loop (A under its descendant).
function wouldCycle(db, member, newParentId) {
  if (!newParentId) return false;
  let cursor = newParentId;
  const seen = new Set();
  while (cursor) {
    if (cursor === member.id) return true;
    if (seen.has(cursor)) return true; // defensive: existing corruption must not spin
    seen.add(cursor);
    const node = db.getMember(cursor);
    cursor = node?.parentId ?? null;
  }
  return false;
}

// ── Derived read faces ───────────────────────────────────────────────────────

// `jobs` is the already-listed cron job set: a roster read lists the jobs
// once and indexes them per fleet, instead of re-listing every job for every
// fleet (21 fleets × the whole job table).
function taskIndexFor(fleetId, jobs = cron.listJobs()) {
  const map = new Map();
  for (const job of jobs) {
    if (job?.sourceTag?.fleetId === fleetId) map.set(job.sourceTag.memberId, job);
  }
  return map;
}

function memberView(db, fleet, member, tasks, { now = Date.now(), resolver = resolveTarget, model = null, budgets = null } = {}) {
  const target = resolver(member);
  const task = tasks.get(member.id) ?? null;
  // Report lane: latest with system trends (dual-window missing reads its
  // timestamp too); timeline preview is the first page — the drawer pages.
  const latest = db.latestReportFor(member.id);
  const previous = latest ? db.previousReport(member.id, latest.createdAt) : null;
  // Failure streak feeds the status derivation (fix-fleet-failure-visibility
  // D3): one pass gives the count, when it started and what the newest
  // failure was. Read BEFORE the derivation because it is an input to it.
  const streak = db.failureStreak(member.id);
  // Presence reads REAL rounds only (fix-fleet-turn-veracity D3): once the
  // turn stream holds any events, the plain latest row settles whether the
  // stream exists, and the newest REAL turn (skips excluded) is what may
  // advance presence — a skip-only history reads as never ran. The in-window
  // skip count doubles as the card badge's "第 k 次" below.
  const lastTurn = db.latestTurnFor(member.id);
  const skipWindowMs = member.cadence ? staleWindowMs(member.cadence.cron, member.cadence.tz) : null;
  const skippedRounds = db.skippedCount(member.id, skipWindowMs ? { sinceMs: now - skipWindowMs } : {});
  // Newest REAL turn (fleet-ops-canvas): skips never carry usage, so the
  // context-budget histogram reads this row, not the plain latest.
  const latestRealTurn = lastTurn ? db.latestRealTurnFor(member.id) : null;
  const derived = deriveMemberStatus({
    member,
    fleet,
    task,
    targetAlive: target.alive,
    latestReport: latest,
    now,
    failureStreak: streak.streak,
    failureSince: streak.since,
    lastFailureKind: streak.lastErrorKind,
    effectiveLastRunAt: lastTurn ? (latestRealTurn?.endedAt ?? null) : undefined,
    skippedRounds,
  });
  // Post model (add-fleet-post-model F1/F3): declared values verbatim plus the
  // advisory effective model — what this post's NEXT turn would run on, given
  // the chain and the roster as of this read. Advisory because the roster at
  // turn time may have drifted again.
  const resolution = resolveModelChain({
    model: member.model ?? null,
    fallbackModel: member.fallbackModel ?? null,
    fleetDefault: fleet?.defaultModel ?? null,
    cellDefault: model?.cellDefault ?? null,
    roster: model?.roster ?? null,
  });
  // Failure diagnosis (fleet-failure-actionable): compute it from the SAME
  // last turn the inspector's timeline uses, so the card's inline reason and
  // the drawer's diagnosis cannot disagree. Null when the last turn did not fail.
  const diagnosis = lastTurn && lastTurn.status === "failed" ? diagnoseFailure(lastTurn, { budgets, member }) : null;
  const notificationView = member.notification ? memberNotificationView({ fleet, member }) : null;
  return {
    id: member.id,
    fleetId: member.fleetId,
    title: member.title,
    // 模板 ref（merge-member-status-into-linked-console 5.2）：运行域团队块带出该列，
    // 供 FACET 按 ref 对齐；旧行（无模板来源）为 null，回落到标题对齐。
    ref: member.ref ?? null,
    parentId: member.parentId,
    target: { kind: member.targetKind, id: member.targetId, label: target.label, servingPath: target.servingPath ?? null },
    kpiSlots: member.kpiSlots,
    cadence: member.cadence,
    model: member.model ?? null,
    fallbackModel: member.fallbackModel ?? null,
    // Config dimensions (add-agent-config-dims): declared values verbatim.
    // `effort` here is the DECLARED level; the effective level is resolved at
    // turn time (against the landed model) and recorded on the turn event.
    effort: member.effort ?? null,
    contextBudget: member.contextBudget ?? null,
    // Turn carrier (add-fleet-carrier): the CONFIGURED placement (null = auto)
    // — the actual body lands on the turn events' carrier column.
    carrier: member.carrier ?? null,
    // Execution harness (honor-declared-execution-harness 4.1): `harness` is
    // the DECLARED value; `hostedHarness`/`actualHarness` are the runtime fact,
    // from the same helper the turn gate reads (server/cron-runner.js). Declared
    // ≠ actual (declared not hosted) => actual null, UI red-flags.
    ...harnessReadFace(member.harness),
    // 并行份数与工作台（fleet-run-concurrency 3.1）：声明值、来源、天花板、生效值
    // 与压顶原因并列。四数缺一不可——只给 effective，读者分不出「上限就是 2」与
    // 「上限 4 但此刻只剩 2」，而两者的处置正好相反。
    concurrency: buildConcurrencyView(member, fleet, { records: engine.allRecords?.() ?? [] }),
      packId: member.packId ?? null,
    // 输入策略（add-input-request-cards D8）：本岗位声明的原文 + 生效值（与
    // 舰队层逐字段合并后的结果）。两者并存，前端不必自己再算继承。
    inputPolicy: member.inputPolicy ?? null,
    effectiveInputPolicy: resolveInputPolicy({ member: member.inputPolicy, fleet: fleet?.inputPolicy }),
    // 播报音色（add-room-voice-and-catalog）：本岗位声明的 `{model, voice}` 原文，
    // null = 未声明。房间侧据此把音色带进座席，无需直连岗位库。
    voice: member.voice ?? null,
    // 逐岗知库权限（team-builder us-tb-member-knowledge-role）：岗位声明的
    // `{audience, permissions}` 原文，null = 未声明。
    knowledge: member.knowledge ?? null,
    // 逐岗记忆机制 + 章程（team-builder us-tb-member-memory-choice）：岗位声明
    // 的 `{store, read, write, guidance}` 原文，null = 未声明。
    memory: member.memory ?? null,
    memoryMechanism: memberMemoryView({ fleet, member }).effective,
    // 逐岗消息通知机制（team-builder us-tb-member-notify-choice）：岗位声明的
    // `{channel, tier, routes}` 原文 + 归一化生效值 + 本部署渠道可用性；
    // null = 未声明（不猜默认渠道）。
    notification: member.notification ?? null,
    notificationMechanism: notificationView?.effective ?? null,
    notificationChannelAvailable: notificationView ? notificationView.channelAvailable : null,
    // 逐岗记忆章程（enrich-fleet-template-member-config 3.2）：**读的是真正生效的
    // 那一份**——与 `catalogEntryPersona` 注入 persona 的是同一个 `memory.guidance`。
    // 未声明时报 null（前端显示「未声明章程」），MUST NOT 用包根处理策略冒充：
    // 包根策略描述「这个包怎么处理记忆」，不是「这个岗记什么」，两者混淆会让
    // 一个没写章程的岗看起来像写了。
    memoryCharter: memoryCharterFor(member, resolver.view ?? null),
    // Latest real turn's usage (fleet-ops-canvas): the config bar's context
    // budget histogram buckets by this over the declared budget. null = the
    // newest real round reported none (用量字段缺失 ≠ 未超预算).
    latestTurnUsage: latestRealTurn?.usage ?? null,
    effectiveModel: resolution.effective,
    modelNotice: resolution.notices.length ? resolution.notices.join("; ") : null,
    sortKey: member.sortKey,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
    taskId: task?.id ?? null,
    status: derived.status,
    statusReason: derived.reason,
    evidence: derived.evidence,
    // Downtime loss, top-level for the post card (P2, 2026-10-26): `missed -->
    // 0` means a platform restart covered one or more of this post's triggers.
    // `catchUpPending` says a make-up round is in flight right now, so a
    // returning owner reads "already being made up", not "still broken".
    missedRounds: derived.evidence.missedRounds ?? 0,
    lastMissedAt: derived.evidence.lastMissedAt ?? null,
    catchUpPending: derived.evidence.catchUpPending === true,
    // Failure attribution, top-level for the card (fix-fleet-failure-visibility):
    // the streak is what downgraded the status — the card says so in the same
    // breath as the colour, never a bare red dot.
    failureStreak: derived.evidence.failureStreak ?? 0,
    failingSince: derived.evidence.failingSince ?? null,
    lastErrorKind: derived.evidence.lastErrorKind ?? null,
    // In-window skip count (fix-fleet-turn-veracity): the post card's
    // 「本轮未执行（第 k 次）」 badge reads this; sustained skips show up in
    // `status` (missing with the count named), not here.
    skippedRounds: derived.evidence.skippedRounds ?? 0,
    // Bot sidecar (fleet-ops-canvas, agent-fleet-core): target kind `bot`
    // posts carry the channel's runtime story as a read-only object —
    // enabled from the bot row, inbound/outbound/error as best-effort
    // timestamps (columns absent → null, never fabricated).
    ...(member.targetKind === "bot"
      ? {
          bot: (() => {
            const bot = dbModule.getBot(member.targetId);
            const activity = dbModule.botActivitySummary(member.targetId) ?? {};
            return {
              type: bot?.type ?? member.targetId,
              enabled: bot ? !!bot.enabled : false,
              lastInboundAt: activity?.lastInboundAt ?? null,
              lastOutboundAt: activity?.lastOutboundAt ?? null,
              lastError: activity?.lastError ?? null,
            };
          })(),
        }
      : {}),
    latestReport: buildLatestView({ report: latest, previous, kpiSlots: member.kpiSlots }),
    reportTimeline: db.listReports(member.id, { limit: 5 }).map(reportTimelineEntry),
    lastTurn: lastTurn
      ? {
          status: lastTurn.status,
          errorKind: lastTurn.errorKind,
          error: lastTurn.error,
          startedAt: lastTurn.startedAt,
          endedAt: lastTurn.endedAt,
          sessionId: lastTurn.sessionId,
          // Timeout/degrade attribution (fix-fleet-turn-attribution): the
          // card renders stalled-vs-budget and the degraded hop verbatim.
          detail: lastTurn.detail ?? null,
        }
      : null,
    consecutiveFailures: lastTurn ? db.consecutiveFailures(member.id) : 0,
    diagnosis,
  };
}

// Pack versions in this repo are either semver ("1.0.0") or the market's
// monotonic integer counter ("3"; installed_packs.version is an INTEGER
// column). Compare numerically when both sides are integers, otherwise defer
// to the house semver comparator. A mixed/unparsable pair returns null, which
// every caller treats as "not newer" — never offer or perform a downgrade.
function comparePackVersions(a, b) {
  const asInt = (v) => (typeof v === "number" ? v : /^\d+$/.test(String(v ?? "").trim()) ? Number(v) : null);
  const ia = asInt(a);
  const ib = asInt(b);
  if (ia !== null && ib !== null) return ia === ib ? 0 : ia < ib ? -1 : 1;
  return compareVersions(a, b);
}

// The template-newer notice (D7): notice only — never a migration, never a
// mutation of the live fleet. "Newer" is strictly `installed > live`, not
// `!==`: a downgrade install must not be presented as an update (that would
// offer a rollback of the live fleet).
function templateNotice(fleet) {
  if (!fleet.sourceTemplate?.packId) return null;
  const installed = dbModule.getInstalledPack(fleet.sourceTemplate.packId);
  if (!installed?.version) return null;
  const cmp = comparePackVersions(installed.version, fleet.sourceTemplate.version);
  return {
    packId: fleet.sourceTemplate.packId,
    instantiatedVersion: fleet.sourceTemplate.version ?? null,
    latestVersion: installed.version,
    updateAvailable: cmp !== null && cmp > 0,
  };
}

// add-agent-builder-workspace 7.2 (D7 回链): the source blueprint id, read from
// the casting provenance of the pack the fleet was instantiated from. Read-only
// projection — absent (null) when the fleet has no template origin or the pack
// carries no _casting. Both the cockpit read face (what the page fetches) and
// the bare detail route expose it; keeping ONE helper means neither can drift.
function sourceBlueprintId(fleet) {
  const packId = fleet?.sourceTemplate?.packId;
  if (!packId) return null;
  try {
    const installed = dbModule.getInstalledPack(packId);
    const cast = installed?.manifest?._casting;
    return typeof cast?.blueprintId === "string" ? cast.blueprintId : null;
  } catch {
    return null;
  }
}

// One timeline row (drawer): value snapshot, blockers, the source-session
// jump link, and the self/derived provenance badge.
// ── Console publication (add-pack-console D5) ───────────────────────────────
// A share link has to be a readable address, and it must never be a name the
// owner chose: user-chosen slugs invite squatting and impersonation of another
// team. So the server derives one from the team name and disambiguates against
// the unique index; the owner can publish or unpublish, not pick.
const CONSOLE_SLUG_MAX = 40;

function consoleSlugBase(name) {
  // Unicode letters/digits stay: this is a Chinese-first product and 电商团队
  // must be able to read its own link. NFKD folds Latin accents, the URL layer
  // percent-encodes the rest, and the unique index handles collisions.
  return Array.from(
    String(name ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, ""),
  )
    .slice(0, CONSOLE_SLUG_MAX)
    .join("");
}

// Deterministic candidate ladder: "<base>", "<base>-<id tail>", ... — the tail
// comes from the fleet id, so two teams with the same name never fight over one
// address and the result is stable across retries.
function deriveConsoleSlug(db, fleet) {
  const base = consoleSlugBase(fleet.name) || "team";
  const tail = String(fleet.id).replace(/[^a-z0-9]/gi, "").slice(-4).toLowerCase() || "team";
  const candidates = [base, `${base}-${tail}`];
  for (let i = 2; i <= 5; i++) candidates.push(`${base}-${tail}-${i}`);
  for (const candidate of candidates) {
    const owner = typeof db.getFleetByConsoleSlug === "function" ? db.getFleetByConsoleSlug(candidate) : null;
    if (!owner || owner.id === fleet.id) return candidate;
  }
  return `${base}-${tail}-${Date.now().toString(36)}`;
}

// ── Route registration ───────────────────────────────────────────────────────

// `mount`/`guard` exist for the runner lane (add-fleet-bridge-endpoint-for-agent-runner
// 2.1): the SAME router is registered a second time under `/api/runner-fleet/fleets`,
// where a bearer-authenticated runner pod reaches it. Mounting one implementation
// twice is deliberate — a second copy of the report/decision handlers is exactly
// the drift this repo keeps paying for. The guard narrows that second mount to the
// bridge paths, because the router also carries owner-facing routes (create/patch
// fleet, members, cadence) that a runner token must never reach.
// 额度报表 → 诊断要的证据（各模型占用率）。读不到返回 null，诊断据此报「未取得」。
function budgetRowsFor(ctx) {
  try {
    return (ctx?.modelBudget?.report?.({ sinceDays: 30 })?.models ?? []).map((m) => ({
      model: m.model, tier: m.tier, used: m.used, limit: m.limit,
      pct: m.utilization == null ? 0 : m.utilization * 100,
    }));
  } catch {
    return null;
  }
}

// 失败分组 + 备选模型缺口（fleet-failure-diagnosis）。纯派生：复用既有回合读面，
// 不新增查询口径。窗口与 budgetPressure 一致（24h）。
function failureGroupsFor(db, fleetId, members, { windowMs = 24 * 3600_000, now = Date.now() } = {}) {
  let turns;
  try {
    turns = db.listFleetTurnEvents(fleetId, { status: "failed", limit: 500 }).filter((t) => (t.startedAt ?? 0) >= now - windowMs);
  } catch {
    return null;
  }
  const groups = groupFailures(turns);
  if (!groups) return null;
  const byId = Object.fromEntries((members ?? []).map((m) => [m.id, m]));
  const gap = fallbackGap(turns, byId);
  return { ...groups, fallbackGap: gap ? { members: gap.members, missingFallback: gap.missingFallback } : null };
}

// 可修复项（fleet-failure-diagnosis 收口）：把窗口内的失败诊断喂给既有修复脑
// （lib/fleet-ops-manager.js），产出一条「改哪个岗的哪个字段」的建议。
//
// 只读：本函数不写任何东西，也不开新的写路径——建议最终仍走 fleet_draft →
// 人批 → fleet_apply。设成只读是有意的：一个能自己改岗位配置的诊断会在
// 误判时把系统改坏，而人批的成本只是点一下。
//
// `roster` 是修复脑做 budget/model_upstream 决策的唯一依据：没它，这两类
// （约占失败 64%）永远只回「证据不足」。由调用方给出「候选模型 id → 额度余量」，
// 本函数不自己猜额度；给不出时传空数组，修复脑如实缺席而不是瞎建议。
function repairsFor(db, fleetId, members, { windowMs = 24 * 3600_000, now = Date.now(), roster = [] } = {}) {
  let turns;
  try {
    turns = db.listFleetTurnEvents(fleetId, { status: "failed", limit: 500 }).filter((t) => (t.startedAt ?? 0) >= now - windowMs);
  } catch {
    return null;
  }
  if (!turns.length) return null;
  const byId = Object.fromEntries((members ?? []).map((m) => [m.id, m]));
  // 每个岗取它最近一条失败回合的诊断——同一岗 500 条同类失败只需一条建议。
  const seen = new Set();
  const diagnoses = [];
  for (const t of turns) {
    if (seen.has(t.memberId)) continue;
    seen.add(t.memberId);
    const d = diagnoseFailure(t, { budgets: null, member: byId[t.memberId] ?? null });
    if (!d?.covered) continue;
    diagnoses.push({ ref: t.memberId, errorKind: d.kind, evidence: d.evidence });
  }
  if (!diagnoses.length) return null;
  let draft;
  try {
    draft = repairDraft({ diagnoses, liveRows: members ?? [], modelRoster: roster });
  } catch (e) {
    return { ok: false, reason: `repair derivation failed: ${e?.message || e}` };
  }
  if (!draft.ok) return { ok: false, reason: draft.reason, missingEvidence: draft.missingEvidence ?? [] };
  if (draft.noRepairNeeded) return null;
  const updates = (draft.diff?.updates ?? []).map((u) => ({
    memberId: u.ref,
    title: byId[u.ref]?.title ?? null,
    before: { cadence: u.before?.cadence ?? null, model: u.before?.model ?? null, fallbackModel: u.before?.fallbackModel ?? null },
    after: { cadence: u.after?.cadence ?? null, model: u.after?.model ?? null, fallbackModel: u.after?.fallbackModel ?? null },
  }));
  return updates.length ? { ok: true, updates } : null;
}

// Whose inventory does the owner overview present? (surface-facet-org-in-owner-
// overview 4.3.) A hosted cell is single-owner: the cell is the tenant, and the
// gateway/admin callers that sample or probe it authenticate with their own
// mailbox. Reading the supply-domain org (and the cell DB) for that caller
// returned THEIR personal teams — measured 2026-12-08: an operator identity read
// facet as themselves and the board froze at their 4 teams while the tenant had
// 88 cell fleets + 5 org teams. The tenant is the inventory owner; self-hosted
// (no cellUserEmail) keeps the caller's identity.
export function ownerInventoryEmail(ctx, user) {
  const cellOwner = String(ctx?.cellUserEmail || "").trim();
  return cellOwner || String(user?.email || "").trim();
}

// Two-domain owner inventory (unified-owner-inventory / surface-facet-org-in-owner-
// overview 2.1): the overview lists the union of this cell's fleets and the supply
// domain's self-held teams. Same-source rows (owner + source pack) merge into one;
// facet-only teams surface as not-deployed; an unreachable facet never shrinks the
// row set — it is a named degraded source, not an empty one.
export function mergeOwnerOverview({ cellFleets = [], facetFleets = [], facetStatus = "ok" }) {
  const facetByPack = new Map(); // one facet row per packId (its newest wins via caller order)
  for (const f of facetFleets) {
    if (f?.sourcePackId && !facetByPack.has(f.sourcePackId)) facetByPack.set(f.sourcePackId, f);
  }
  const claimed = new Set();
  const rows = cellFleets.map((fleet) => {
    const packId = fleet.sourcePackId ?? null;
    const facet = packId ? facetByPack.get(packId) : null;
    if (facet) claimed.add(facet.id);
    return {
      ...fleet,
      origin: facet ? "both" : "cell",
      deployment: fleet.state === "active" ? "running" : "paused",
      facetFleetId: facet?.id ?? null,
      cellFleetId: fleet.id,
    };
  });
  for (const f of facetFleets) {
    if (claimed.has(f.id)) continue;
    rows.push({
      id: f.id,
      name: f.name ?? null,
      state: f.state ?? "draft",
      origin: "facet",
      // Only organized, not cast into this run domain: never "在跑".
      deployment: "not-deployed",
      sourcePackId: f.sourcePackId ?? null,
      facetFleetId: f.id,
      cellFleetId: null,
      counts: { onDuty: 0, paused: 0, missing: 0, vacancy: 0, passive: 0, failing: 0, total: 0 },
      bindings: null,
      formation: { members: [], edges: [], truncated: false },
      openDecisions: 0,
      openDecisionTop: [],
      stream: [],
    });
  }
  return {
    fleets: rows,
    sources: { cell: "ok", facet: facetStatus },
  };
}

// Supply-domain org read (surface-facet-org-in-owner-overview 2.1/2.2). One
// authenticated GET onto facet's own fleet list (`x-facet-token` + `x-facet-user`,
// the same channel the promote write uses). Fails closed to a named status — never
// throws — so the overview degrades instead of 500ing. Caller applies the TTL cache.
function fetchFacetOrg(ownerEmail) {
  const base = String(process.env.FACET_BASE_URL || "").replace(/\/+$/, "");
  if (!base) return Promise.resolve({ status: "unconfigured", fleets: [] });
  return facetRequest({
    base,
    token: process.env.FACET_INTERNAL_TOKEN || "",
    user: { email: ownerEmail, groups: [] },
    path: "/api/fleets",
    method: "GET",
    timeoutMs: 8_000,
  })
    .then((upstream) => {
      if (!upstream.ok) throw new Error(`facet HTTP ${upstream.status}`);
      return upstream.json().catch(() => null);
    })
    .then((body) => ({ status: "ok", fleets: Array.isArray(body?.fleets) ? body.fleets : [] }))
    .catch((e) => ({ status: "unreachable", fleets: [], reason: redactDetail(e?.message || e) }));
}

export function createFleetRoutes(app, ctx = null, { mount = "/api/fleets", guard = null } = {}) {
  const resolveUser = resolveUserFactory(ctx);
  // Tests inject a fake universe through ctx; production always resolves
  // against the live catalog/clusters store.
  const targetResolver = ctx?.fleetTargetResolver ?? resolveTarget;
  // 逐岗通知渠道可用性：测试/宿主可注入 ctx.channelAvailability，否则读
  // notification-channels 真实运行态（与投递前置条件同一来源）。
  const memberNotifyAvailability = () =>
    (typeof ctx?.channelAvailability === "function" ? ctx.channelAvailability() : getDeploymentChannelAvailability());
  const router = Router();

  // 建队/改队即落构建快照（team-builder us-tb-build-snapshot-prefetch）：失败不
  // 阻断业务动作，但记日志，不静默丢掉。
  function recordBuildSnapshot(fleetId, trigger = "change") {
    try {
      return captureTeamBuildSnapshot({ db: getFleetDatabase(), fleetId, trigger });
    } catch (err) {
      console.warn(`[fleets] build snapshot failed: ${err?.message || err}`);
      return null;
    }
  }

  // Supply-domain org read cache (unified-owner-inventory 2.2): the cell reporter
  // samples /overview on a timer. Cache successes for 30s; failures bypass the
  // cache so recovery is immediate once the facet recovers.
  const FACET_ORG_TTL_MS = 30_000;
  const facetOrgCache = new Map(); // ownerEmail -> { at, value }
  async function fetchCachedFacetOrg(ownerEmail) {
    const hit = facetOrgCache.get(ownerEmail);
    const now = Date.now();
    if (hit && now - hit.at < FACET_ORG_TTL_MS) return hit.value;
    const value = await fetchFacetOrg(ownerEmail);
    if (value.status === "ok") facetOrgCache.set(ownerEmail, { at: now, value });
    return value;
  }

  // Fleet access log (add-fleet-row-update-audit): one line for every
  // non-read /api/fleets request — during the 2026-10-24 reset window the
  // verdict "zero PATCHes" rested on inference precisely because nothing
  // recorded method lines. Read methods stay silent (log volume).
  router.use((req, _res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      console.log(`[fleet-access] ${req.method} ${req.baseUrl}${req.path} ${resolveUser(req)?.email ?? "anon"}`);
    }
    next();
  });

  // Audit attribution (add-fleet-row-update-audit): every fleet-row write
  // Cross-domain service writes (facet-agui-run-and-review): FACET acts for the
  // logged-in owner over the shared FACET_INTERNAL_TOKEN. The token alone can
  // name any owner, so it is narrowed to an explicit verb allowlist AND the
  // caller must state the owner (x-facet-owner); requireOwnedFleet then still
  // enforces fleet.ownerEmail === that owner. Nothing wider than answer /
  // start / pause / archive / dissolve — no execute-now, no dispatch, no member edits.
  const SERVICE_WRITE_MATCHERS = [
    (req) => req.method === "POST" && /^\/[^/]+\/decisions\/[^/]+\/(approve|reject|reopen|amend)$/.test(req.path),
    (req) => req.method === "POST" && /^\/[^/]+\/start$/.test(req.path),
    // Workspace restore (us-yz-workspace-lifecycle): archived → paused/active
    // over the same controlled service channel the facet already uses for
    // archive/delete. Owner match is still enforced by requireFleetOperator.
    (req) => req.method === "POST" && /^\/[^/]+\/restore$/.test(req.path),
    (req) =>
      req.method === "PATCH" &&
      /^\/[^/]+$/.test(req.path) &&
      ["active", "paused", "archived"].includes(req.body?.state) &&
      Object.keys(req.body ?? {}).every((k) => k === "state"),
    // Linked-fleet deletion reaches the run domain over the same service channel
    // (propagate-linked-fleet-deletion 4.3): the facet's DELETE /:id must resolve
    // the owner like the other controlled writes. Owner match is still enforced
    // by requireOwnedFleet; member/credential subroutes are NOT admitted here.
    (req) => req.method === "DELETE" && /^\/[^/]+$/.test(req.path),
  ];
  const serviceOwnerFor = (req) => {
    if (req.__facetServiceOwner !== undefined) return req.__facetServiceOwner;
    let owner = null;
    const expected = String(process.env.FACET_INTERNAL_TOKEN || "");
    const got = String(req.headers["x-facet-token"] || "");
    if (expected && got && got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
      const named = String(req.headers["x-facet-owner"] || "").trim();
      if (named && SERVICE_WRITE_MATCHERS.some((m) => m(req))) owner = named;
    }
    req.__facetServiceOwner = owner;
    return owner;
  };

  // from this router stamps who and through which route. A cross-domain service
  // write is attributed to the owner it names (`facet-owner:<email>`).
  const auditMeta = (req, via) => {
    const svc = serviceOwnerFor(req);
    return { actor: svc ? `facet-owner:${svc}` : (resolveUser(req)?.email ?? null), via };
  };

  // Idempotent service writes (3.3): a repeated request with the same
  // x-facet-idempotency-key replays the first response instead of applying the
  // transition twice. Bounded FIFO. Only the service path is cached.
  const serviceWriteIdem = new Map();
  router.use((req, res, next) => {
    if (!serviceOwnerFor(req)) return next();
    const key = String(req.headers["x-facet-idempotency-key"] || "").trim();
    if (!key) return next();
    const hit = serviceWriteIdem.get(key);
    if (hit) return res.status(hit.status).json(hit.body);
    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode < 500) {
        serviceWriteIdem.set(key, { status: res.statusCode, body });
        if (serviceWriteIdem.size > 1000) serviceWriteIdem.delete(serviceWriteIdem.keys().next().value);
      }
      return origJson(body);
    };
    next();
  });

  // ── Post-model helpers (add-fleet-post-model) ─────────────────────────────
  //
  // Roster source for both faces is ctx.dshModels — the same in-memory list
  // getAvailableModels() serves (deduped for display; membership tests don't
  // care). Null (tests without a runtime) degrades every roster gate open.
  const modelRoster = () => (Array.isArray(ctx?.dshModels) ? ctx.dshModels.map((m) => m.id) : null);
  const modelCtx = () => ({ roster: modelRoster(), cellDefault: ctx?.bootModel?.id ?? null });

  // 修复脑的候选模型册：可用模型 × 额度余量（fleet-ops-manager 的 budget /
  // model_upstream 分支只有靠它才能落一条建议）。
  //
  // 惰性读 ctx.modelBudget：本路由工厂在 boot 早期建好（server.js 的
  // createFleetRoutes 先于 ctx.modelBudget 的挂载），工厂里抓引用会永远是
  // undefined —— 闭包读同一 ctx 对象则能看到后挂的属性。
  //
  // degrade 诚实：任何一环缺（无模型册 / 额度引擎未起 / report 抛错）都返回
  // 空册，修复脑据此回「证据不足」，而不是拿假余量编一条修复。
  const repairRoster = () => {
    const ids = modelRoster();
    if (!ids || !ids.length) return [];
    let rows = [];
    try {
      rows = ctx?.modelBudget?.report?.({ sinceDays: 1 })?.models ?? [];
    } catch {
      return []; // 额度读面抖动 → 不猜
    }
    // 同一模型多档（single/daily/monthly）：取最紧的那档作为余量，因为撞任何
    // 一档都会失败。
    const tightest = new Map();
    for (const r of rows) {
      if (!r || typeof r.model !== "string" || r.utilization == null) continue;
      const remainingPct = Math.max(0, Math.min(100, (1 - r.utilization) * 100));
      const prev = tightest.get(r.model);
      if (prev == null || remainingPct < prev) tightest.set(r.model, remainingPct);
    }
    return ids.map((id) => ({ id, budgetRemainingPct: tightest.get(id) ?? 100 }));
  };

  // In-flight fleet turns (fix-parked-preset-attribution D1): the run ledger's
  // open turns name the post each turn executes, whatever its target kind. This
  // is the signal that survives persona parking — a parked round mounts its
  // persona on the SESSION and deliberately leaves the runtime's deployment
  // default alone, so attribution MUST NOT read `ctx.currentPreset` for it.
  // Absent ledger (tests, desktop without fleet runs) → empty, and attribution
  // falls back to the running-task scan exactly as before.
  const openTurns = () => {
    try {
      return ctx?.fleetTurnLedger?.openTurns?.() ?? [];
    } catch {
      return []; // degrade open: attribution must never fail on a ledger hiccup
    }
  };

  // 回合令牌 → 在飞回合（attribute-turn-by-session）。与 openTurns 同样 degrade open：
  // 台账抖动只会让调用落回既有优先级，绝不能让归属解析本身抛。
  const turnByToken = (token) => {
    try {
      return ctx?.fleetTurnLedger?.lookupByToken?.(token) ?? null;
    } catch {
      return null;
    }
  };

  // A per-request target resolver: a roster read resolves one target per
  // member across every fleet, and the default resolver re-merges the catalog
  // each time (~30ms × 60 members ≈ 1.8s of blocked event loop — long enough
  // to delay the chat WebSocket handshake in the same cell, measured at
  // 1.2s→3.9s). One view per request means one merge. A test-injected
  // resolver ignores the second argument, so it passes straight through.
  const rosterResolver = () => {
    const view = targetResolver === resolveTarget ? catalog.mergedView() : null;
    // The view is exposed on the resolver so `memberView` can read the same
    // snapshot for the per-post memory charter WITHOUT a second merge (a
    // per-member merge is exactly the cost this helper exists to avoid —
    // 60 posts × ~30ms of blocked loop, measured).
    const resolve = (m) => targetResolver(m, view);
    resolve.view = view;
    return resolve;
  };

  // Write gate, evaluated against the RESULTING row (not the patch alone):
  // the fallback⇒primary constraint and the persona-only rule must hold after
  // the write, so a patch that only clears `model` while a fallback hangs on
  // is caught here, not by a later turn.
  const memberModelWriteError = ({ existing = null, targetKind, body }) => {
    const model = body?.model !== undefined ? body.model : (existing?.model ?? null);
    const fallbackModel = body?.fallbackModel !== undefined ? body.fallbackModel : (existing?.fallbackModel ?? null);
    for (const v of [model, fallbackModel]) {
      if (v != null && typeof v !== "string") return "model fields must be a model id string or null";
    }
    // 审计官能声明自己的模型：设计上它必须可与专家用不同模型，否则两者同向走偏，
    // 复核退化成复述（反例注入只解决「看什么」，解决不了「同一个脑子」）。
    if (!isPersonaBackedTargetKind(targetKind) && (model != null || fallbackModel != null)) {
      return "only persona posts declare a model — a2a posts take theirs from the service deployment config, cluster posts from their member posts, tool posts run no LLM at all";
    }
    if (fallbackModel != null && model == null) {
      return "fallbackModel requires model — clear the fallback before clearing (or omitting) the primary";
    }
    const roster = modelRoster();
    for (const [label, value] of [["model", model], ["fallbackModel", fallbackModel]]) {
      if (value == null) continue;
      const err = fleetModelChoiceError({ model: value, roster });
      if (err) return `${label}: ${err}`;
    }
    return null;
  };

  const requireOwnedFleet = (req, res) => {
    const svc = serviceOwnerFor(req);
    const user = svc ? { email: svc, groups: [] } : resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const fleet = getFleetDatabase().getFleet(req.params.id);
    if (!fleet) {
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    if (fleet.ownerEmail !== user.email) {
      res.status(403).json({ error: "Not your fleet" });
      return null;
    }
    return { user, fleet };
  };

  // ── Workspace member roles (yizuo us-yz-member-roles) ─────────────────────
  //
  // A team workspace's human collaborators carry one of two roles:
  //   · viewer   — may read the workspace but never trigger a run or change
  //                the roster (403 + workspace_viewer_read_only, state stays);
  //   · operator — may trigger runs and edit composition, same as the owner.
  // The owner is implicit (ownerEmail); a cell admin keeps the existing cell
  // rule. Roles are read from the database on EVERY request so an assignment
  // or removal takes effect on the very next call — no cached policy.
  const WORKSPACE_ROLE_RANK = { viewer: 0, operator: 1 };
  const normalizeWorkspaceEmail = (email) => String(email ?? "").trim().toLowerCase();

  const workspaceMemberRoleFor = (db, fleet, email) => {
    if (!fleet) return null;
    const normalized = normalizeWorkspaceEmail(email);
    if (!normalized) return null;
    if (normalizeWorkspaceEmail(fleet.ownerEmail) === normalized) return "owner";
    try {
      return db.getFleetMemberRole?.(fleet.id, normalized)?.role ?? null;
    } catch {
      return null; // unreadable role table → fail closed (no role)
    }
  };

  const requireWorkspaceRole = (minRole) => (req, res) => {
    const svc = serviceOwnerFor(req);
    const user = svc ? { email: svc, groups: [] } : resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const db = getFleetDatabase();
    const fleet = db.getFleet(req.params.id);
    if (!fleet) {
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    const role = workspaceMemberRoleFor(db, fleet, user.email);
    const isAdmin = !svc && ctx?.isAdminUser?.(user) === true;
    if (role === "owner" || isAdmin) {
      return { user, fleet, role: role === "owner" ? "owner" : "admin", asAdmin: role !== "owner" };
    }
    if (!role) {
      res.status(403).json({ error: "Not your fleet" });
      return null;
    }
    if (WORKSPACE_ROLE_RANK[role] < WORKSPACE_ROLE_RANK[minRole]) {
      res.status(403).json({
        error: "viewer role is read-only — cannot trigger runs or change the team roster",
        code: "workspace_viewer_read_only",
        role,
        requiredRole: minRole,
      });
      return null;
    }
    return { user, fleet, role };
  };
  // Read face: owner, admin, operator and viewer.
  const requireWorkspaceReader = (req, res) => requireWorkspaceRole("viewer")(req, res);
  // Run triggers and roster/composition writes: owner, admin and operator;
  // viewer is refused 403 before any state is touched.
  const requireWorkspaceOperator = (req, res) => requireWorkspaceRole("operator")(req, res);
  // Role management itself belongs to the owner (or a cell admin) only — an
  // operator cannot promote itself or demote another member.
  const requireWorkspaceOwner = (req, res) => {
    const svc = serviceOwnerFor(req);
    const user = svc ? { email: svc, groups: [] } : resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const fleet = getFleetDatabase().getFleet(req.params.id);
    if (!fleet) {
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    const isOwner = normalizeWorkspaceEmail(fleet.ownerEmail) === normalizeWorkspaceEmail(user.email);
    const isAdmin = !svc && ctx?.isAdminUser?.(user) === true;
    if (!isOwner && !isAdmin) {
      res.status(403).json({
        error: "only the workspace owner may manage member roles",
        code: "workspace_owner_required",
      });
      return null;
    }
    return { user, fleet, asAdmin: !isOwner };
  };

  // us-yz-workspace-lifecycle: an archived workspace answers with an explicit
  // "已归档" notice on every member-facing read (never a bare 404) and points at
  // the restore door. Adding fields (rather than replacing the payload) keeps
  // archived history readable for inspection while the notice is unmistakable.
  const archivedNoticeFields = (fleet) =>
    fleet?.state === "archived"
      ? {
          archived: true,
          code: "workspace_archived",
          notice: `该 workspace 已归档（archived）：${fleet.name ?? fleet.id}`,
          restore: { method: "POST", path: `/api/fleets/${fleet.id}/restore` },
        }
      : {};

  // Same owner rule as requireOwnedFleet, for routes that carry the fleet id in
  // the query/body instead of the path (delegation/knowledge/readiness).
  const requireOwnedFleetId = (req, res, fleetId) => {
    const svc = serviceOwnerFor(req);
    const user = svc ? { email: svc, groups: [] } : resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const fleet = fleetId ? getFleetDatabase().getFleet(fleetId) : null;
    if (!fleet) {
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    if (fleet.ownerEmail !== user.email) {
      res.status(403).json({ error: "Not your fleet" });
      return null;
    }
    return { user, fleet };
  };

  // Cell-scoped delegation/knowledge are deployment-level policy: they bind
  // every fleet in the cell, so an ordinary logged-in user must not rewrite
  // them. Auth off the requester is the machine owner; auth on only the
  // administrator group or the cell owner may write.
  const requireCellOperator = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    if (!ctx?.authEnabled) return user;
    if (ctx?.isAdminUser?.(user)) return user;
    const claimant = String(user.email ?? "").trim().toLowerCase();
    const cellOwner = String(ctx?.cellUserEmail || ctx?.runtimeOwnerEmail || "").trim().toLowerCase();
    if (cellOwner && claimant === cellOwner) return user;
    res.status(403).json({
      error: "cell policy is deployment-level — only an administrator or the cell owner may change it",
      code: "NOT_CELL_OWNER",
    });
    return null;
  };

  const runReconcile = async (fleetId) => {
    try {
      return await reconcileFleet({
        fleetId,
        db: getFleetDatabase(),
        cronApi: cron,
        resolveTarget: targetResolver,
        rosterPresetId,
      });
    } catch (err) {
      console.error(`[fleets] reconcile failed for ${fleetId}:`, err.message);
      return { error: redactDetail(err.message) };
    }
  };

  // 迭代回调的默认运输（fleet-owner-iteration）：附体身份=当下决策 req 的
  // cookie 转交。安装/预检 = 同源 /api/packs*/validate；发布 = /api/packs 以
  // 操作者凭据上场 — 两门与人工 UI 上提交逐字节同缝；测试经 ctx 注入替身。
  const defaultInstallFn = () => ctx?.iterationsInstallFn ?? ((packId) => dbModule.getInstalledPack(packId));
  const defaultPublishFn = (req) =>
    ctx?.iterationsPublisher ??
    (async ({ packId, manifest }) => {
      const base = `${req.protocol || "http"}://${req.get("host") ?? "127.0.0.1"}`;
      // Outbound call discipline: loopback self-call rides the shared deadline
      // wrapper (default env bound) — a wedged packs route fails the
      // fire-and-forget publish instead of hanging the reconcile lane.
      const r = await fetchWithTimeout(`${base}/api/packs`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        },
        body: JSON.stringify({ packId, manifest }),
      });
      const body = await r.json().catch(() => ({}));
      return r.ok ? body : { error: body?.error ?? `HTTP ${r.status}` };
    });
  const defaultValidateFn = (req) =>
    ctx?.iterationsValidator ??
    (async ({ packId, manifest }) => {
      const base = `${req.protocol || "http"}://${req.get("host") ?? "127.0.0.1"}`;
      // Outbound call discipline: shared deadline wrapper (default env bound).
      const r = await fetchWithTimeout(`${base}/api/packs/validate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        },
        body: JSON.stringify({ packId, manifest }),
      });
      const body = await r.json().catch(() => ({}));
      return r.ok ? body : { valid: false, errors: [body?.error ?? `HTTP ${r.status}`] };
    });

  // ── Report lane (agent-fleet-report-lane) ─────────────────────────────────
  //
  // The report_status bridge. Attribution is SERVER-side (D3): the caller
  // never names a post — a running fleet cluster task attributes to its own
  // post (the fan-out rotates presets, which would otherwise misattribute),
  // else the live preset resolves the unique persona post holding it. The
  // in-cell fleet MCP child reaches this over loopback; a non-loopback caller
  // still passes the full auth gate and gets the same server-side attribution.
  router.post("/report", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const payload = validateReportPayload(req.body);
      if (!payload.ok) return res.status(400).json({ error: payload.error });

      const personaMembers = [];
      for (const f of db.listFleets()) {
        // Ghost-post guard (0030e1e8 family): a dissolved fleet's posts exit
        // attribution — a persona swapped into a walkthrough fleet's post must
        // not collide with its live post and wedge report/escalate with 409s.
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        rosterPresetId,
        // 2.2/2.3：bridge 自报的岗位坐标（值来自服务端写进该成员私有 patch 的 env）。
        // 三关校验在 resolveAttribution 里做：pair 存在 / fleetId 一致 / persona 归一一致；
        // 任一不过就当作没自报，继续走其余优先级（不给"随便指个 memberId 就认"开后门）。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
      });
      if (attribution.kind === "none" || attribution.kind === "ambiguous") {
      // A refused report is a fact about this turn, exactly like a flood-gate
      // refusal (fix-fleet-report-delivery 1.1/1.2). Without this the round
      // reads as "the post never reported" while the truth is "the server
      // refused to attribute it". Live 2026-11-10: the bet post called
      // report_status three times and got `this agent is not a member of any
      // fleet` every time; its turn detail came out null, so the ledger showed
      // nothing and the bet-line work only existed in a workspace file.
      // No memberId exists at this point, so key the stash by the live preset.
      try {
        ctx?.recordReportRejection?.(ctx?.currentPreset ?? null, {
          reason: attribution.kind === "ambiguous" ? "attribution_ambiguous" : "attribution_none",
          message: attribution.error,
          slots: Object.keys(payload.report.metrics ?? {}),
        });
      } catch { /* observation never fails the response */ }
        return res.status(409).json({ error: attribution.error });
      }
      const member = db.getMember(attribution.memberId);
      if (!member) return res.status(409).json({ error: "the attributed post no longer exists" });
      // Attribution fact (fix-parked-preset-attribution D3): the turn's event
      // row lands at the turn's END, so stash HOW this call was attributed and
      // let the recorder write it as detail.attribution. Observability only —
      // a stash failure never affects the report.
      try {
        ctx?.recordFleetAttribution?.(member.id, { source: attribution.kind, fleetId: member.fleetId, memberId: member.id });
      } catch { /* observation never fails the report */ }

      // Flood control (design D7): window = half the cadence period with a
      // 10-minute floor; at most 3 self reports per window. Derived (a2a)
      // rows never pass through this door, so they never count.
      //
      // The source session is resolved BEFORE the check because a round's FIRST
      // report is exempt (checkFlood's `roundReports === 0`). Without that, a
      // report filed from some other session (a stray probe, a platform chat)
      // can fill the window and reject this round's only honest report
      // wholesale — live 2026-11-09 the proposal post lost its three-slot
      // disclosure that way, and the ledger kept an empty `metrics:{}` row.
      const sessionId =
        attribution.task?.sessionId ?? chatHistory.currentSessionId?.() ?? null;
      const windowMs = floodWindowMs(member.cadence, cronPeriodMs);
      const now = Date.now();
      const since = now - windowMs;
      const recent = db.listReports(member.id, { limit: 3 });
      const inWindow = recent.filter((r) => r.createdAt > since && r.source === "self");
      // 「同一轮」以**本回合的起点**为界（fix-fleet-report-delivery 2.5）。
      // 旧法按 sessionId 计数，而 cron 岗的报数行全写在同一个平台会话名下
      // （platform-<uuid>，跨轮不变），于是 roundReports 一进窗口就恒等于上限、
      // 首条豁免永不生效——2026-11-13 turn 1631 的首条报数就是这样被拒的。
      // 回合起点来自 fleet-runs 的 handle（每轮一颗 turnId + startedAt）；
      // 拿不到起点时退回 session 计数，不退化成无限制。
      const roundStartedAt =
        attribution?.turn?.startedAt ?? attribution?.task?.startedAt ?? null;
      const roundReports = countRoundReports({ inWindow, roundStartedAt, sessionId });
      const flood = checkFlood({
        countSince: inWindow.length,
        roundReports,
        windowMs,
        now,
        oldestInWindowAt: inWindow.length ? inWindow[inWindow.length - 1].createdAt : null,
      });
      if (!flood.ok) {
        // The refusal is a fact about this turn (fix-fleet-report-delivery 1.1):
        // stash it so the turn row can say "the server refused the report"
        // instead of leaving an unexplained empty round.
        try {
          ctx?.recordReportRejection?.(member.id, {
            reason: "flood",
            windowResetsAt: flood.windowResetsAt,
            slots: Object.keys(payload.report.metrics ?? {}),
          });
        } catch { /* observation never fails the response */ }
        return res.status(429).json({ error: flood.error, windowResetsAt: flood.windowResetsAt });
      }

      const declared = new Set(member.kpiSlots.map((s) => s.key));
      const submitted = Object.keys(payload.report.metrics);
      // Selection-time model fallbacks (add-fleet-post-model D7): the turn
      // recorded them under this member; a report filed in that same turn
      // carries them as blockers so the owner sees WHY the post ran degraded.
      // One-shot — a report is the only consumer; no report leaves them in the
      // log only.
      const modelNotices =
        typeof ctx?.takeFleetModelNotices === "function" ? ctx.takeFleetModelNotices(member.id) : [];
      const report = db.appendReport({
        id: `r_${now}_${Math.random().toString(36).slice(2, 8)}`,
        fleetId: member.fleetId,
        memberId: member.id,
        sessionId,
        metrics: payload.report.metrics,
        resources: payload.report.resources,
        blockers: [...modelNotices.map(String), ...payload.report.blockers].slice(0, 20),
        summary: payload.report.summary,
        source: "self",
        createdAt: now,
        // object-lens-foundation: report_status carries the run identity only;
        // an a2a-derived/no-turn source honestly leaves this NULL.
        runId: attribution.turn?.runId ?? null,
        turnId: null,
      });
      res.status(201).json({
        ok: true,
        memberTitle: member.title,
        fleetName: db.getFleet(member.fleetId)?.name ?? member.fleetId,
        reportId: report.id,
        // fix-fleet-chain-operability D2: the declared keys, echoed so the
        // UNRECOGNIZED hint can point at the actual key face instead of
        // telling the post to "re-check" a declaration nothing exposes.
        declaredSlots: [...declared],
        slotsAccepted: submitted.filter((k) => declared.has(k)),
        slotsUnrecognized: submitted.filter((k) => !declared.has(k)),
        windowResetsAt: now + windowMs,
      });
    } catch (err) {
      console.error("[fleets] report error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Report timeline page for the detail drawer (owner-gated like the fleet).
  router.get("/:id/members/:mid/reports", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const beforeMs = req.query.before ? Number(req.query.before) : null;
      const limit = Math.min(Number(req.query.limit) || 20, 50);
      const rows = db.listReports(member.id, {
        ...(Number.isFinite(beforeMs) ? { beforeMs } : {}),
        limit: limit + 1,
      });
      const page = rows.slice(0, limit).map(reportTimelineEntry);
      res.json({
        reports: page,
        nextBefore: rows.length > limit ? page[page.length - 1].at : null,
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] reports timeline error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Turn result events (add-fleet-turn-events D6) ─────────────────────────

  // One timeline row: system facts only — no credentials, no session bodies.
  function turnTimelineEntry(event) {
    return {
      id: event.id,
      memberId: event.memberId,
      source: event.source,
      status: event.status,
      errorKind: event.errorKind,
      error: event.error,
      model: event.model,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      sessionId: event.sessionId,
      // Timeout/degrade/lane attribution (fix-fleet-turn-attribution): the
      // timeline carries the summary verbatim; legacy rows read null.
      detail: event.detail ?? null,
      // fleet-ops-canvas mini span: the client joins this to the trace store
      // for the tool waterfall — without it every non-live span lookup fell
      // through (live-found in production walkthrough 2026-10-27).
      traceTurnId: event.traceTurnId ?? null,
      // Estimated USD for this turn (add-fleet-cost-read-face): null when the
      // turn was never priced — the timeline must not draw a $0 it cannot prove.
      cost: event.cost ?? null,
    };
  }

  // Member turn timeline for the detail drawer — same cursor shape as the
  // report timeline (nextBefore = last row's id).
  router.get("/:id/members/:mid/turns", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const beforeId = req.query.before ? Number(req.query.before) : null;
      const limit = Math.min(Number(req.query.limit) || 20, 50);
      const rows = db.listTurnEvents(member.id, {
        ...(Number.isFinite(beforeId) ? { beforeId } : {}),
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      // 诊断（fleet-failure-diagnosis）：检查器读的是这条每岗路由，舰队级那条
      // 只服务执行时间线——两处必须同一口径，否则「API 有诊断、界面没诊断」。
      res.json({
        turns: page.map((t) => ({
          ...turnTimelineEntry(t),
          diagnosis: diagnoseFailure(t, { budgets: budgetRowsFor(ctx), member }),
        })),
        nextBefore: rows.length > limit ? page[page.length - 1].id : null,
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] turn timeline error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Fleet-wide filter (status/source) — the data source the architect pack's
  // read verbs and O3's both-sides dispatch events will consume.
  router.get("/:id/turns", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const status = req.query.status ?? null;
      const source = req.query.source ?? null;
      if (status && !["ok", "failed", "interrupted", "skipped"].includes(status)) {
        return res.status(400).json({ error: "status must be one of ok|failed|interrupted|skipped" });
      }
      if (source && !["cron", "manual", "delegation", "event"].includes(source)) {
        return res.status(400).json({ error: "source must be one of cron|manual|delegation" });
      }
      const limit = Math.min(Number(req.query.limit) || 50, 100);
      const db = getFleetDatabase();
      // 失败诊断（fleet-failure-diagnosis）：证据取既有额度报表与岗位声明，
      // 读不到时诊断如实标「未取得」，绝不伪造 0。
      const budgets = budgetRowsFor(ctx);
      const membersById = Object.fromEntries(db.listMembers(owned.fleet.id).map((m) => [m.id, m]));
      res.json({
        turns: db.listFleetTurnEvents(owned.fleet.id, { status, source, limit }).map((t) => ({
          ...turnTimelineEntry(t),
          diagnosis: diagnoseFailure(t, { budgets, member: membersById[t.memberId] ?? null }),
        })),
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] fleet turns error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Run records read face (yizuo us-yz-runs-and-usage-visible) ─────────────
  //
  // One place for "what did this team do, what did it spend": cells (execution
  // cells from the turn claims), turns (chronological), and usage (totals +
  // chronological timeline + per-role settlement slice). An empty workspace is
  // an explicit empty state — never fabricated zeros. Read scope matches the
  // rest of the fleet read faces (owner / admin / operator / viewer).
  router.get("/:id/run-records", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const requested = Number(req.query.limit);
      const limit = Math.min(
        Math.max(Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1000, 1),
        2000,
      );
      const rows = db.listFleetTurnsChronological(owned.fleet.id, { limit: limit + 1 });
      const truncated = rows.length > limit;
      const turns = truncated ? rows.slice(0, limit) : rows;
      // Claims: the existing per-run reader, one query per distinct run on the
      // page. A claim-table hiccup leaves cells "unavailable", never guessed.
      let claims = null;
      if (ctx?.turnClaims && typeof ctx.turnClaims.listByRun === "function") {
        try {
          claims = [];
          for (const runId of new Set(turns.map((t) => t.runId).filter(Boolean))) {
            claims.push(...(ctx.turnClaims.listByRun(runId) ?? []));
          }
        } catch {
          claims = null;
        }
      }
      res.json({
        ...buildFleetRunRecords({
          fleet: owned.fleet,
          turns,
          claims,
          members: db.listMembers(owned.fleet.id),
          now: Date.now(),
          truncated,
        }),
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] run records error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── 会话占用读面（rotate-cron-session-on-context-pressure 1.2）──────────────
  //
  // 按岗位给「当前会话离窗口还有多远」：每岗取**最新一条带读数的回合**（跳过无
  // usage 的 skipped/失败回合，那些不是「占比 0」而是「本轮没测到」），排序按占比
  // 降序，`?over=1` 只留判定超阈值的岗位。
  //
  // 判据与轮换闸同源：`over` 直接读回合 detail 里 `sessionPressure().overThreshold`
  // 那个裁决，路由**不自己再比一次阈值**。两处各比一次的话，「读面说该换了、闸没换」
  // 这种矛盾没有人能判——而它恰恰是本 change 2026-11-10 那次误判的形状。
  router.get("/:id/context-pressure", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const over = req.query.over === "1" || req.query.over === "true";
      const db = getFleetDatabase();
      const face = contextPressureFace(db.latestTurnContextByFleet(owned.fleet.id), { over });
      res.json({ fleetId: owned.fleet.id, ...face });
    } catch (err) {
      console.error("[fleets] context pressure error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Run read face (agent-fleet-runs, add-fleet-cockpit-v2) ─────────────────
  //
  // The execution instance behind the timeline: paged run list (filters:
  // status / root source / started-at window) and one run's ordered turn
  // detail — the chain (parentTurnId × edgeKind) reconstructs from the rows.
  // System facts only: ids, outcome, timing, usage; no credentials, no
  // session bodies. Owner scope identical to every other fleet read.

  const RUN_STATUSES = ["open", "ok", "failed", "partial"];
  const TURN_SOURCES = ["cron", "manual", "delegation", "event"];

  function runListEntry(run, memberTitles, costEntry = null) {
    return {
      runId: run.runId,
      rootSource: run.rootSource,
      rootMemberId: run.rootMemberId,
      rootMemberTitle: memberTitles.get(run.rootMemberId) ?? null,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      durationMs: run.endedAt != null ? run.endedAt - run.startedAt : null,
      status: run.status,
      turns: run.turns,
      okCount: run.okCount,
      failedCount: run.failedCount,
      usage: run.usage,
      // add-fleet-run-budget: a stopped run (owner cancel or budget ceiling)
      // says so — `status` stays the derived outcome, these two carry the WHY.
      stoppedAt: run.stoppedAt ?? null,
      stopReason: run.stopReason ?? null,
      // add-fleet-cost-read-face: estimated USD, summed from this run's own turn
      // rows at the price each turn ran under. `pricedTurns` is the sample size;
      // `usd` is null when nothing in the run was priced (never a fake 0).
      cost: costEntry,
    };
  }

  function runTurnEntry(event) {
    return {
      ...turnTimelineEntry(event),
      // Per-turn estimate as it was computed at turn time (add-fleet-cost-read-face).
      cost: event.cost ?? null,
      turnId: event.turnId,
      runId: event.runId,
      parentTurnId: event.parentTurnId,
      edgeKind: event.edgeKind,
      usage: event.usage,
      traceTurnId: event.traceTurnId,
    };
  }

  router.get("/:id/runs", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const status = req.query.status ?? null;
      const source = req.query.source ?? null;
      if (status && !RUN_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of ${RUN_STATUSES.join("|")}` });
      }
      if (source && !TURN_SOURCES.includes(source)) {
        return res.status(400).json({ error: `source must be one of ${TURN_SOURCES.join("|")}` });
      }
      const parseMs = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : null;
      };
      const since = parseMs(req.query.since);
      const until = parseMs(req.query.until);
      if ((req.query.since != null && since == null) || (req.query.until != null && until == null)) {
        return res.status(400).json({ error: "since/until must be epoch milliseconds" });
      }
      const limit = Math.min(Number(req.query.limit) || 50, 100);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const db = getFleetDatabase();
      const { total, runs } = db.listRuns(owned.fleet.id, { status, source, since, until, limit, offset });
      const memberTitles = new Map(db.listMembers(owned.fleet.id).map((m) => [m.id, m.title]));
      // One grouped query for the whole page — never one per run.
      const costs = db.runCosts(owned.fleet.id, { sinceMs: Number.isFinite(since) ? since : 0 });
      res.json({
        total,
        runs: runs.map((r) => runListEntry(r, memberTitles, costs.get(r.runId) ?? null)),
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] runs list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/runs/:runId", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const run = db.getRun(req.params.runId);
      if (!run || run.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Run not found" });
      }
      const memberTitles = new Map(db.listMembers(owned.fleet.id).map((m) => [m.id, m.title]));
      // 产出引用读面 (bind-decision-verdict-ref-and-turn-artifacts §3.3)：run 的
      // 每条回合按 turn_ref 从 claim 取 artifact_refs。显式区分三态——这里总是在
      // 遍历真实存在的 claim，故「取不到 claim」= 该回合无 claim（应标「无产出引用」
      // 之外的未知）；而 claim 存在但 artifact_refs 为 null 才是「本轮没有产出引用」，
      // 空数组是「已确认零产出」的同义诚实形状。payload 带 `artifactRefs: string[]|null`
      // 与 `artifactRefsState: "present"|"none"|"unknown"`，调用方不必猜 null 的含义。
      const claimsByTurn = new Map();
      try {
        for (const c of ctx?.turnClaims?.listByRun?.(run.runId) ?? []) {
          if (c.turn_id) claimsByTurn.set(c.turn_id, c);
        }
      } catch { /* a claim-table hiccup leaves every turn "unknown" */ }
      const artifactRefsFor = (event) => {
        const claim = event.turnId ? claimsByTurn.get(event.turnId) ?? null : null;
        // 「取不到」= 无 claim（unknown）；claim 存在但无引用（null 未记 / [] 确认零）=
        // 「本轮没有产出引用」（none）；只有非空数组才是 present。两者 MUST 可区分
        // (task 3.3)：null 与 [] 都读作「无产出引用」，但都不是「取不到」。
        if (!claim) return { artifactRefs: null, artifactRefsState: "unknown" };
        const list = Array.isArray(claim.artifact_refs) ? claim.artifact_refs : [];
        if (list.length === 0) return { artifactRefs: null, artifactRefsState: "none" };
        return { artifactRefs: list, artifactRefsState: "present" };
      };
      res.json({
        run: runListEntry(run, memberTitles, db.runCost(run.runId)),
        turns: db.listRunTurns(run.runId).map((e) => ({ ...runTurnEntry(e), ...artifactRefsFor(e) })),
        ...archivedNoticeFields(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] run detail error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // A run's workbench files (fleet-run-workbench §4.2): the read face the
  // console uses to inspect what a run wrote. The address is the one stamped on
  // the run's turns (`detail.workbench.cwd`); a run whose turns recorded none
  // answers honestly (no bench, not an empty bench). Files themselves are
  // served by /api/files?root=workbench&turn=<turnId> (that route owns the
  // byte-serving safety properties); this lists the tree so the console can
  // render it. Owner-gated by the same requireOwnedFleet as every run read.
  router.get("/:id/runs/:runId/workbench", async (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const run = db.getRun(req.params.runId);
      if (!run || run.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Run not found" });
      }
      // The FIRST turn of the run that recorded a workbench is authoritative —
      // every turn of one run shares one bench by design (D1: the address is
      // the run's, keyed on claimRef).
      const turn = (db.listRunTurns(run.runId) ?? []).find((e) => e?.detail?.workbench?.cwd);
      const wb = turn?.detail?.workbench ?? null;
      // The recorded per-run change list (measured at settlement, §3-rev): sent
      // verbatim so the console shows the same list the ledger holds, including
      // an ok:false "未取得 + 原因" shape rather than an empty success.
      const changes = turn?.detail?.workbenchChanges ?? null;
      // Promotion reading, rendered as the spec's operator copy (§: 非 git 工作台
      // 的产物必须走显式晋升 — "改动 N、晋升 0"). Null when the backend is git
      // (a commit IS the promotion) or nothing changed.
      const promoSrc = turn?.detail?.workbenchPromotion ?? null;
      const promotion = promoSrc ? { ...promoSrc, message: `改动 ${promoSrc.changed} 个文件、晋升 ${promoSrc.promoted} 个` } : null;
      if (!wb?.cwd) {
        return res.json({ workbench: null, changes, promotion, files: [], reason: "该运行未记录工作台（可能尚未结算，或部署未声明 auto）" });
      }
      // What the run WROTE is `changes.files` (its diff vs the workbench start),
      // NOT the whole worktree — a worktree is a full checkout of the repo (500+
      // files), so walking it buries the run's actual output and the cap would
      // list the repo, not the run. Only when no change list was recorded (an
      // in-flight turn before settlement) do we fall back to listing the tree,
      // and even then it is the honest "no measurement yet", not "these are the
      // changes". A recorded `ok:false` (未取得) is passed through untouched.
      let entries = [];
      if (!changes) {
        try {
          const walk = async (dir, rel) => {
            for (const d of await readdir(dir, { withFileTypes: true })) {
              const child = path.join(dir, d.name);
              const childRel = rel ? `${rel}/${d.name}` : d.name;
              if (d.isDirectory()) { await walk(child, childRel); continue; }
              if (!d.isFile()) continue;
              const st = await stat(child).catch(() => null);
              entries.push({ path: childRel, bytes: st?.size ?? null });
              if (entries.length >= 500) return; // shortcut: cap; raise if a bench routinely exceeds it
            }
          };
          await walk(wb.cwd, "");
        } catch (e) {
          // An unreadable/removed bench (past its retention window) is a fact,
          // not a 500 — say so. The recorded change list still answers.
          return res.json({ workbench: wb, changes, promotion, files: [], reason: `工作台目录不可读（可能已过保留期被回收）：${e?.message || e}` });
        }
      } else if (changes.ok && Array.isArray(changes.files)) {
        // The run's actual output is the change list — surface it as `files` so a
        // client need not know the two shapes differ.
        entries = changes.files;
      }
      res.json({ workbench: wb, changes, promotion, files: entries });
    } catch (err) {
      console.error("[fleets] run workbench error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Cancel a run (add-fleet-run-budget D3): the owner's stop switch. Stamps the
  // header, refuses all further ignition for this run (the ignition gate reads
  // the same header) and aborts the run's in-flight turns through the existing
  // abort registry, so they land as `interrupted` rather than running to
  // completion on work nobody wants any more. Idempotent: a second call
  // answers with the stored reason instead of rewinding the first one.
  router.post("/:id/runs/:runId/cancel", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const run = db.getRun(req.params.runId);
      if (!run || run.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Run not found" });
      }
      if (run.stoppedAt != null) {
        return res.json({ cancelled: true, alreadyStopped: true, run: runListEntry(run, new Map(), db.runCost(run.runId)), abortedTurns: 0 });
      }
      const reason = typeof req.body?.reason === "string" && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 200)
        : "cancelled by owner";
      const stopped = ctx?.fleetTurnLedger?.stopRun?.(run.runId, {
        reason,
        abortTurn: (sessionId, why) => {
          const abort = ctx?.taskTurnRegistry?.get?.(sessionId);
          if (typeof abort !== "function") return false;
          abort(why);
          return true;
        },
      }) ?? null;
      // Degrade open: without a ledger mount the header stamp still lands.
      const finalRun = stopped?.run ?? db.stopRun(run.runId, { reason });
      res.json({
        cancelled: true,
        alreadyStopped: false,
        run: runListEntry(finalRun ?? run, new Map(), db.runCost(run.runId)),
        abortedTurns: stopped?.abortedTurns ?? 0,
      });
    } catch (err) {
      console.error("[fleets] run cancel error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Design-mode draft lane (agent-fleet-architect v2, add-fleet-cockpit-v2) ─
  //
  // The cockpit's design mode rides the SAME validate/diff/estimate/apply
  // functions the architect tool bridge calls — two doors, one judgment. This
  // door is owner-gated per the fleet face (401 anonymous / 404 unknown /
  // 403 foreign, identical to every other fleet route) and scoped to the
  // design-mode subset: the orchestration section plus per-member cadence /
  // model / fallbackModel edits. Structural moves (add/remove posts, renames,
  // targets, fleet policy) stay on the architect lane — the subset guard
  // rejects them by name so the UI never offers what this door refuses.
  function cockpitDraftSubsetError(draft) {
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) return "draft must be an object";
    const allowedFleet = new Set(["orchestration"]);
    for (const k of Object.keys(draft.fleet ?? {})) {
      if (!allowedFleet.has(k)) return `fleet.${k} is outside the design-mode subset — the architect lane owns it`;
    }
    const allowedMember = new Set(["ref", "op", "cadence", "model", "fallbackModel"]);
    const members = Array.isArray(draft.members) ? draft.members : [];
    for (const [i, op] of members.entries()) {
      if (op?.op !== "update") {
        return `members[${i}].op '${op?.op ?? "?"}' is outside the design-mode subset — add/pause/resume/remove go through the architect lane`;
      }
      if (typeof op.ref !== "string" || !op.ref) return `members[${i}].ref is required`;
      for (const k of Object.keys(op)) {
        if (!allowedMember.has(k)) return `members[${i}].${k} is outside the design-mode subset`;
      }
    }
    return null;
  }

  const toCockpitDraft = (body, fleetId) => ({ ...(body ?? {}), mode: "edit", fleetId, fleet: { ...(body?.fleet ?? {}) } });

  router.post("/:id/orchestration/draft", (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const subset = cockpitDraftSubsetError(req.body);
      if (subset) return res.status(400).json({ error: subset });
      res.json(validateFleetDraft(getFleetDatabase(), toCockpitDraft(req.body, owned.fleet.id), { resolver: rosterResolver() }));
    } catch (err) {
      console.error("[fleets] orchestration draft error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/orchestration/apply", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const subset = cockpitDraftSubsetError(req.body);
      if (subset) return res.status(400).json({ error: subset });
      // Revalidation happens inside (drift fails honestly, same as the bridge).
      const out = await applyFleetDraft(getFleetDatabase(), toCockpitDraft(req.body, owned.fleet.id), {
        ownerEmail: owned.fleet.ownerEmail,
        resolver: rosterResolver(),
      });
      if (!out.ok) return res.status(409).json(out);
      // applyFleetDraft 内部已落一份构建快照；此处不再重复追加。
      res.json(out);
    } catch (err) {
      console.error("[fleets] orchestration apply error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Dispatch bridge (agent-fleet-orchestration O3) ────────────────────────
  //
  // A member turn's dispatch_post lands here: the running post (server-side
  // attribution, same seam as report/escalate) dispatches work to another
  // post of the SAME fleet. The task rides the existing delegation lane —
  // engine manual task with origin.fleet evidence (depth 1) and the
  // dispatcher's session as initiator, so the aggregator returns the summary
  // into the dispatcher's NEXT turn. Async by construction: never a wait.
  const dispatchBudgets = new Map(); // `${fleetId}:${memberId}` / fleetId → timestamps[]
  function dispatchCap(kind, fallback) {
    const n = Number(process.env[`FLEET_DISPATCH_${kind}_CAP`]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }
  function budgetTake(key, windowMs, cap) {
    const now = Date.now();
    const stamps = (dispatchBudgets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (stamps.length >= cap) {
      dispatchBudgets.set(key, stamps);
      return false;
    }
    stamps.push(now);
    dispatchBudgets.set(key, stamps);
    return true;
  }

  router.post("/dispatch", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const toRef = req.body?.to;
      const brief = req.body?.brief;
      if (typeof toRef !== "string" || !toRef) {
        return res.status(400).json({ error: "to (target post ref) is required" });
      }
      if (typeof brief !== "string" || !brief.trim()) {
        return res.status(400).json({ error: "brief is required" });
      }

      const personaMembers = [];
      for (const f of db.listFleets()) {
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        rosterPresetId,
        // 与 /report 同一条优先级（2026-11-13）：bridge 自报的岗位坐标先认，
        // 三关校验在 resolveAttribution 里做。派活是幕僚长的日常动作，它所在的
        // 08:30 正是多舰队 cadence 齐响的窗口，没有自报就只能靠"唯一在飞回合"，
        // 并发时被拒——那不是安全，是让派活时灵时不灵。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
      });
      if (attribution.kind === "none" || attribution.kind === "ambiguous") {
        return res.status(409).json({ error: attribution.error });
      }
      const from = db.getMember(attribution.memberId);
      if (!from) return res.status(409).json({ error: "the attributed post no longer exists" });
      const fleet = db.getFleet(from.fleetId);
      if (!fleet) return res.status(409).json({ error: "the dispatcher's fleet no longer exists" });

      // Guard 1: same fleet. Guard 2: no self-dispatch (attribution already
      // implies it, but the ref could be the caller's own post).
      // Addressing (fix-external-team-chat-lane B1): the caller is a persona
      // that reads a ROSTER — it types a title or a member id, not a database
      // id it cannot see. A title resolves within THIS fleet only; an
      // ambiguous title refuses and lists the candidates (never a guess).
      const resolved = resolveDispatchTarget(db, fleet.id, toRef);
      if (!resolved.ok) {
        return res.status(400).json({ error: resolved.error });
      }
      const target = resolved.member;
      if (target.id === from.id) {
        return res.status(400).json({ error: "a post cannot dispatch to itself" });
      }
      // Guard 3: the edge/mode permission.
      const allowed = dispatchAllowed({ members: db.listMembers(fleet.id), orchestration: fleet.orchestration }, from.id, target.id);
      if (!allowed.ok) return res.status(403).json({ error: allowed.error });
      // Guard 4: cluster posts have no manual lane (delegation targets
      // personas, a2a agents, and tool posts). Tool posts take their args as
      // the brief — it must BE the JSON arguments, deterministically.
      if (target.targetKind === "cluster") {
        return res.status(400).json({ error: `post '${target.title}' runs a cluster — the manual dispatch lane targets persona/a2a/tool posts` });
      }
      // Guard 6 (fix-dispatch-to-parked-post): the post must be RUNNABLE. The
      // fleet layer parks a post whose target disappeared, but `paused` only
      // stops cadence fires — a dispatch would still mint a turn that cannot
      // succeed, and record it as an ordinary failure. 409 (not 400): the
      // request is well-formed, the target is not there; the caller should
      // restaff, not retype.
      {
        // Use the resolver this route instance BOUND (ctx.fleetTargetResolver),
        // not the module default: tests inject a fake universe and the two must
        // be one resolver, or the guard answers a different question than the
        // rest of the route.
        const runnable = dispatchTargetRunnable(target, targetResolver);
        if (!runnable.ok) return res.status(409).json({ error: runnable.error });
      }
      let dispatchPrompt = null;
      if (target.targetKind === "tool") {
        try {
          const parsed = JSON.parse(brief);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
          dispatchPrompt = brief.trim();
        } catch {
          return res.status(400).json({ error: `post '${target.title}' is a tool post — the brief must be its JSON arguments (e.g. {"query":"…"})` });
        }
      } else {
        dispatchPrompt =
          `【集群派发】来自同集群岗位「${from.title}」的派发(回执将自动送回其下一回合):\n${brief.trim().slice(0, 4000)}` +
          // add-fleet-edge-context D1: the fleet view rides the assignment. The
          // template lives here, its rendering at the engine's one injection
          // seam — the brief leads, the background follows.
          // persona-only: 边目标才注入舰队视图；审计官不进工作图
          (target.targetKind === "persona" ? "\n\n{{fleetEdgeContext}}" : "");
      }
      // Guard 5: rate caps — per member per turn-proxy window, per fleet per hour.
      if (!budgetTake(`m:${from.id}`, 15 * 60_000, dispatchCap("PER_TURN", 3))) {
        return res.status(429).json({ error: "dispatch cap reached for this post (3 per ~15min) — batch the work into fewer briefs" });
      }
      if (!budgetTake(`f:${fleet.id}`, 60 * 60_000, dispatchCap("HOURLY", 30))) {
        return res.status(429).json({ error: "fleet dispatch cap reached for this hour (30) — tighten the edges" });
      }

      // Dispatch rides the delegation lane: initiator = the dispatcher's
      // session (the aggregator delivers the summary back there), origin.fleet
      // carries the target post + depth 1 for the turn contract. The chain
      // position (agent-fleet-runs) comes from the dispatcher's in-flight turn
      // — looked up by POST, since attribution above is post-level; a dispatch
      // from a non-fleet conversation finds none and the target starts a root
      // run, honestly.
      const prompt = dispatchPrompt;
      const upstream = ctx?.fleetTurnLedger?.lookupByMember?.(from.id) ?? null;
      const chain = ctx?.fleetTurnLedger?.chainFor?.(upstream, "dispatch") ?? null;
      // Who owns the receipt (fix-dispatch-delivery D1). `chatHistory.currentSessionId()`
      // is the runtime's ONE global session pointer — during a scheduled post turn
      // it happens to name the bound session while that turn runs, but nothing
      // guarantees it (a web turn can be the live one), and the aggregator would
      // deliver the dispatch receipt into the wrong conversation. Attribution
      // already knows where the call came from, so read the session off it: the
      // in-flight turn's mirror session, else the running task's, else the web
      // session (that branch is unchanged — a chat-lane caller IS the pointer).
      const initiator =
        (attribution.kind === "turn" ? attribution.turn?.sessionId : null) ??
        (attribution.kind === "job-sourceTag" || attribution.kind === "cluster-task" ? attribution.task?.sessionId : null) ??
        chatHistory.currentSessionId();
      // The same discipline fix-fanout-aggregation applied to fan-out: the
      // summary must be spoken by the DISPATCHING post. A scheduled dispatcher's
      // persona is its roster preset; a chat-lane caller is the live preset.
      const initiatorPreset =
        attribution.kind === "preset" ? (ctx?.currentPreset ?? null) : rosterPresetId(from.targetId);
      const task = engine.createManualTask({
        prompt,
        ...(target.targetKind === "a2a"
          ? { agent: target.targetId }
          : target.targetKind === "tool"
            ? { tool: target.targetId }
            : { persona: rosterPresetId(target.targetId) }),
        sessionTitle: `派发 · ${target.title}`,
        initiator,
        initiatorPreset,
        // One dispatch is one aggregation group (fix-fanout-aggregation D2):
        // without a key, a scheduled post's dispatches would merge with every
        // other dispatch the same session ever fired.
        initiatorGroup: `dispatch:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`,
        origin: { fleet: { fleetId: fleet.id, memberId: target.id, depth: 1, ...(chain ? { chain } : {}) } },
      });
      res.status(201).json({
        dispatched: true,
        taskId: task.id,
        to: { memberId: target.id, title: target.title, kind: target.targetKind },
        note: "async — the summary arrives in the dispatching post's next turn",
      });
    } catch (err) {
      console.error("[fleets] dispatch error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Cockpit aggregate + template lifecycle (agent-fleet-templates) ────────

  // Compact per-cell projection of every fleet the caller owns
  // (agent-fleet-cockpit-projection): ONE round-trip the gateway cell sampler
  // folds into cell_fleets events. Same read contracts as the list/cockpit
  // faces — the payload is a bounded VIEW, never raw cockpit trees (50 fleets
  // cap; decision snips ≤80 chars; report snips ≤120; slots ≤4).
  // Formation grid node cap (add-teams-hub-formation-board 1.2): beyond this
  // many posts a team's mini formation renders as a thumbnail (truncated:true)
  // instead of an unreadable hairball; the full formation lives in the cockpit.
  const FORMATION_NODE_CAP = 24;

  router.get("/overview", async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      // Hosted cells are single-owner: anyone but the cell owner (or an admin
      // probing the cell) gets nothing — the sampler carries the cell owner's
      // identity by construction.
      if (ctx?.authEnabled && ctx?.cellUserEmail && user.email !== ctx.cellUserEmail
          && !ctx?.isAdminUser?.(user)) {
        return res.status(403).json({ error: "Admin group or cell ownership required" });
      }
      const db = getFleetDatabase();
      // Both reads below answer for ONE owner (see ownerInventoryEmail): the
      // tenant of this cell, not whichever operator identity the gateway used.
      const inventoryOwner = ownerInventoryEmail(ctx, user);
      // Supply domain (unified-owner-inventory): a self-held org team that was
      // never cast into this cell still belongs to the owner's inventory. Never
      // let this read fail the whole overview — it degrades to a named source.
      const facetOrg = await fetchCachedFacetOrg(inventoryOwner);
      const clip = (s, n) =>
        typeof s === "string" ? (s.length > n ? s.slice(0, Math.max(0, n - 1)) + "…" : s) : (s ?? null);
      // One catalog merge + one job list for the whole projection: this route
      // walks every member of every fleet (the cell reporter samples it on a
      // timer), so a per-member merge dominated its cost.
      const resolveMember = rosterResolver();
      const jobs = cron.listJobs();
      const model = modelCtx();
      const fleets = db
        .listFleets({ ownerEmail: inventoryOwner });
      // The projection walks every member of every fleet; keep the sampled
      // ceiling but say so out loud (fix-fleets-overview-truncation). A silent
      // slice(0,50) made 51..N invisible to the anomaly judge while the header
      // still showed the full total.
      const totalFleets = fleets.length;
      const cellRows = fleets.slice(0, 50).map((fleet) => {
          db.expireOpenDecisions(fleet.id);
          const tasks = taskIndexFor(fleet.id, jobs);
          const members = db.listMembers(fleet.id).map((m) =>
            memberView(db, fleet, m, tasks, { resolver: resolveMember, model }),
          );
          const counts = { onDuty: 0, paused: 0, missing: 0, vacant: 0, passive: 0, failing: 0 };
          for (const v of members) {
            const k = v.status === "on_duty" ? "onDuty" : v.status;
            if (k in counts) counts[k] += 1;
          }
          // Decisions: open, severity first then closest to policy expiry —
          // the cockpit's ordering, verbatim.
          const policy = fleet.decisionPolicy ?? { expiryHours: 72 };
          const expiryMs = policy.expiryHours > 0 ? policy.expiryHours * 3600_000 : null;
          const decisions = db
            .listDecisions({ fleetId: fleet.id, state: "open" })
            .map((item) => ({
              ...item,
              memberTitle: members.find((m) => m.id === item.memberId)?.title ?? null,
              expiresAt: expiryMs ? item.submittedAt + expiryMs : null,
            }))
            .sort((a, b) => {
              const sev = { high: 0, normal: 1, low: 2 };
              if (sev[a.severity] !== sev[b.severity]) return sev[a.severity] - sev[b.severity];
              return (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity);
            });
          const stream = members.map((m) => {
            const latest = m.latestReport;
            const metrics = {};
            for (const s of (latest?.slots ?? []).slice(0, 4)) {
              metrics[s.key] = clip(String(s.value), 24);
            }
            return {
              title: m.title,
              status: m.status,
              reasonSnip: m.statusReason ? clip(m.statusReason, 80) : null,
              at: latest?.at ?? null,
              source: latest?.source ?? null,
              metrics,
              // The blocked-window signal (redesign-zhiyu-room-surfaces D2).
              // `buildLatestView` already carries it; without this line the
              // bridge could not tell a clean window from a failing one, and
              // the room drew both the same.
              blockers: Array.isArray(latest?.blockers) ? latest.blockers.slice(0, 5) : [],
              summarySnip: latest?.summary ? clip(latest.summary, 120) : null,
            };
          });
          return {
            id: fleet.id,
            name: clip(fleet.name, 60),
            state: fleet.state,
            // Same-source key for the two-domain merge (unified-owner-inventory):
            // the pack this fleet was cast from. Missing packId → never merged.
            sourcePackId: fleet.sourceTemplate?.packId ?? fleet.sourcePackId ?? null,
            counts: { ...counts, total: members.length },
            // Team duty cadence (us-yz-fleet-cadence-visible): same fold as the
            // roster list — the overview board reads next trigger + last round
            // outcome off this row instead of a per-team round-trip.
            cadence: buildFleetCadenceView({
              fleet,
              members,
              tasks,
              fleetStreak: db.fleetFailureStreak?.(fleet.id) ?? null,
            }),
            // Binding health (D8 ③): a template pack whose MCP reference bound to
            // nothing still installs and still reads green everywhere else —
            // surface the dead reference here so the fleet face can say WHICH one
            // is unbound instead of waiting for a post's turn to fail.
            bindings: fleetBindingHealth(fleet, dbModule.getInstalledPack(fleet.sourceTemplate?.packId)),
            // Formation summary (add-teams-hub-formation-board 1.1): the compact
            // node/edge view the hub's formation grid renders — member nodes
            // (id/title/kind/status) plus the DECLARED orchestration edges with
            // read-time supervisor expansion, the same source the cockpit
            // canvas draws. Never a second status computation. `truncated`
            // signals the node cap (1.2).
            formation: {
              members: members.map((m) => ({
                id: m.id,
                title: m.title,
                targetKind: m.target?.kind ?? m.targetKind ?? null,
                status: m.status,
                // Serving face (fix-zhiyu-summon-serving-face 1.1): a2a posts
                // carry their catalog ref + registry deployment path so the
                // gateway's room-summon plan can join real deployments; all
                // other posts report nulls. Keys are ALWAYS present — no
                // has-key dance for consumers. Read-only, owner-only surface,
                // same visibility as member pages' target.id.
                targetId: m.target?.kind === "a2a" ? m.target.id ?? null : null,
                servingPath: m.target?.servingPath ?? null,
                // 播报音色（add-room-voice-and-catalog）：岗位声明的 `{model, voice}`
                // 随编队流到房间的召唤计划，召唤时写进座席。未声明为 null。
                voice: m.voice ?? null,
              })),
              edges: (fleet.orchestration
                ? expandedEdges({ members, orchestration: fleet.orchestration })
                : []
              ).map((e) => ({ kind: e.kind, from: e.from ?? null, to: e.to ?? null, implicit: e.implicit === true })),
              truncated: members.length > FORMATION_NODE_CAP,
            },
            // Same shape as /api/fleets and owner/board (fix-fleets-overview-
            // truncation): a plain number, never an object. The top rows move
            // to their own field so one field no longer has two shapes.
            // Badge caliber (align-owner-decision-badge-caliber): owner-only,
            // same source as /api/fleets — deputy rows never inflate it.
            openDecisions: db.countOwnerOpenDecisions(fleet.id),
            // Count and deep link share one caliber: owner rows lead, the rest
            // are only a fallback when no owner item exists.
            openDecisionTop: (decisions.some((d) => d.route === "owner")
                ? decisions.filter((d) => d.route === "owner")
                : decisions
              ).slice(0, 3).map((d) => ({
                // object-lens-foundation: the stable address + the fields the
                // shared summary needs. Same decision, same projection in the
                // hub, the badge, the cockpit and the inbox.
                id: d.id,
                question: clip(d.question, 80),
                severity: d.severity,
                state: d.state,
                suggestedDeadline: d.suggestedDeadline,
                expiresAt: d.expiresAt,
                memberTitle: d.memberTitle,
              })),
            stream,
          };
        });
      // Two-domain merge (unified-owner-inventory): add facet-only teams,
      // merge same-source rows, annotate sources.
      const cellTotal = totalFleets;
      const facetTotal = facetOrg.fleets.length;
      const trueTotal = cellTotal + facetTotal;
      const merged = mergeOwnerOverview({
        cellFleets: cellRows,
        facetFleets: facetOrg.fleets,
        facetStatus: facetOrg.status,
      });
      const returnedMerged = merged.fleets.length;
      const cellTruncated = cellTotal > cellRows.length;
      res.json({
        v: 1,
        sampledAt: Date.now(),
        total: trueTotal,
        returned: returnedMerged,
        truncated: cellTruncated,
        fleets: merged.fleets,
        sources: merged.sources,
        owner: inventoryOwner,
      });
    } catch (err) {
      console.error("[fleets] overview error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Copilot focus for the teams hub (add-teams-hub-formation-board 3.1):
  // which installed pack carries the fleet architect? Resolved by AGENT ID
  // ("fleet-architect"), never by pack id/name — per-deployment minted ids
  // drift (§15.101), the agent id is the stable contract. No architect
  // installed → { copilot: null } and the dock opens unfocused (honest
  // degrade, never a pretend focus).
  router.get("/copilot", (_req, res) => {
    try {
      const packs = dbModule.listInstalledPacks();
      for (const p of packs) {
        const agents = Array.isArray(p.manifest?.agents) ? p.manifest.agents : [];
        if (agents.some((a) => a?.id === "fleet-architect")) {
          return res.json({ line: "fleets", copilot: { agentId: "fleet-architect", packId: p.packId ?? p.id ?? null } });
        }
      }
      return res.json({ line: "fleets", copilot: familyManagerCopilot(dbModule, "fleets") });
    } catch (err) {
      console.error("[fleets] copilot resolve error:", err.message);
      return res.json({ line: "fleets", copilot: null });
    }
  });

  // ── 主人经营坞总览 (fleet-owner-surface A/B/C) ────────────────────────────
  // 一屏读面: 集群清单+聚合状态+异常告警计数+花销(a)投影, 与 overview/cockpit
  // 契约同源重算 (不另造状态机)。仅自有组织的集群 (与 list 面同一 scope)。
  // Owner board short-TTL cache (cut-fleet-owner-board-cost 3.1/3.2): the board
  // is a dashboard read, not a strongly-consistent one. Repeated entries within
  // the window return the same projection instead of re-running every fleet's
  // spend/readiness query. `sampledAt` is the projection's compute time, so the
  // UI can say how fresh the data is. Keyed by owner email.
  const BOARD_TTL_MS = 30_000;
  const ownerBoardCache = new Map();
  router.get("/owner/board", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const now = Date.now();
      const cached = ownerBoardCache.get(user.email);
      if (cached && now - cached.sampledAt < BOARD_TTL_MS) {
        return res.json({ v: 1, sampledAt: cached.sampledAt, cached: true, fleets: cached.fleets });
      }
      const db = getFleetDatabase();
      // One catalog merge + one job list for the whole board (same roster
      // shape as the list route — this face walks every member too).
      const resolveMember = rosterResolver();
      const jobs = cron.listJobs();
      const model = modelCtx();
      const fleetRows = db.listFleets({ ownerEmail: user.email });
      // No N+1 (cut-fleet-owner-board-cost 2.1/2.2): the citable-precedent
      // count and the outbound level samples are fetched ONCE for all fleets.
      // levelSamples is global (main-db action_audit), so it never belonged in
      // the per-fleet loop; the precedent counts are one GROUP BY, capped per
      // fleet at the same 500 as before (same value as the old per-fleet read).
      const precedentCounts = db.citablePrecedentCounts({ fleetIds: fleetRows.map((f) => f.id), limit: 500 });
      const levelSamples = db.outboundLevelSamples();
      const fleets = fleetRows.map((fleet) => {
        db.expireOpenDecisions(fleet.id);
        const tasks = taskIndexFor(fleet.id, jobs);
        const members = db.listMembers(fleet.id).map((m) =>
          memberView(db, fleet, m, tasks, { resolver: resolveMember, model }),
        );
        const counts = { onDuty: 0, paused: 0, missing: 0, vacant: 0, passive: 0, failing: 0 };
        for (const v of members) {
          const k = v.status === "on_duty" ? "onDuty" : v.status;
          if (k in counts) counts[k] += 1;
        }
        const openDecisionRows = db.listDecisions({ fleetId: fleet.id, state: "open" });
        // Badge caliber (align-owner-decision-badge-caliber): 「等你 N」只计
        // route=owner 的 open 项——委托给常务岗的不算主人头上，与 /api/fleets、
        // /:id 同口径。深链仍取 owner 代表条目（取不到回退，保持既有韧性）。
        const openDecisions = db.countOwnerOpenDecisions(fleet.id);
        // Representative decision for the count badge's deep link (read-only).
        const topDecisionId = openDecisionRows.find((d) => d.route === "owner")?.id ?? openDecisionRows[0]?.id ?? null;
        const policy = fleet.decisionPolicy ?? { expiryHours: 72 };
        const lastActivity = Math.max(
          0,
          ...members.map((m) => m.latestReport?.at ?? 0),
        );
        return {
          id: fleet.id,
          name: fleet.name,
          state: fleet.state,
          sourceTemplate: fleet.sourceTemplate ?? null,
          counts: { ...counts, total: members.length },
          // Team duty cadence (us-yz-fleet-cadence-visible): same fold as the
          // roster list, so the owner board shows next trigger + last round.
          cadence: buildFleetCadenceView({
            fleet,
            members,
            tasks,
            fleetStreak: db.fleetFailureStreak?.(fleet.id) ?? null,
          }),
          // 告警入口的两个聚合 — 坞面行直达对应面 (decisions / failing)。
          openDecisions,
          topDecisionId,
          failing: counts.failing,
          decisionPolicy: policy,
          lastActivityAt: lastActivity || null,
          spend: db.spendProjection(fleet.id),
          // 个人代理就绪（2026-11-10）：主人每天真会看的是这一屏，配置坏了却只在
          // 设置里能发现，等于不会发现。这里只放两个数（是否可用 + 阻塞项数），
          // 明细仍在 readiness 端点与设置面，避免坞面行变重。
          personalAgent: (() => {
            try {
              const r = assessPersonalAgent({
                mandate: db.getFleetMandatePolicy(fleet.id),
                domainMap: db.getPersonalDomainMap(),
                hasAuditor: members.some((m) => m.targetKind === "auditor"),
                verdictTokenConfigured: Boolean(String(process.env.MANDATE_VERDICT_TOKEN ?? "").trim()),
                citablePrecedents: precedentCounts[fleet.id] ?? 0,
                levelSamples,
                consistency: {},
              });
              return { ready: r.ready, blocked: r.blocked, verdict: r.verdict };
            } catch {
              // 就绪判定失败不影响坞面：这一行是附加信息，缺失不冒充健康。
              return { ready: null, blocked: null, verdict: "readiness unavailable" };
            }
          })(),
        };
      });
      ownerBoardCache.set(user.email, { sampledAt: now, fleets });
      res.json({ v: 1, sampledAt: now, fleets });
    } catch (err) {
      console.error("[fleets] owner-board error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 花销读数(a) — 单集群的回合/token 事实投影 (fleet-owner-surface C)。
  router.get("/:id/spend", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      res.json({ fleetId: owned.fleet.id, ...db.spendProjection(owned.fleet.id) });
    } catch (err) {
      console.error("[fleets] spend error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Settleable usage by role + period (us-yz-usage-settleable) ────────────
  //
  // The bill-shaped projection over the permanent daily rollup: ask for one
  // role (member id / ref / title) and a period, get that role's usage total
  // plus its detail entry. `total` is computed from the exact `details` array
  // returned in the same response, so total === Σ details by construction.
  // No turns in the period is a 200 with zero totals and note「无记录」— never
  // an error and never a non-zero number. Read-only; owner or steward/admin.
  const resolveUsageRole = (db, fleetId, key) => {
    const members = db.listMembers(fleetId);
    const byId = members.find((m) => m.id === key) ?? null;
    if (byId) return { member: byId };
    const matches = members.filter((m) => (m.ref ?? null) === key || m.title === key);
    if (matches.length > 1) {
      return {
        error: `role '${key}' is ambiguous — matches posts ${matches
          .map((m) => `${m.id} (${m.title})`)
          .join(", ")}; pass the member id`,
      };
    }
    const member = matches[0] ?? null;
    if (!member) {
      return {
        member: null,
        role: { id: key, memberId: key, known: false, title: null, ref: null, targetKind: null, targetId: null },
      };
    }
    return { member };
  };

  const handleUsageSummary = (req, res, { detailView = false } = {}) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const q = req.query ?? {};
      const resolvedPeriod = resolveUsagePeriod({
        period: typeof q.period === "string" ? q.period : undefined,
        from: q.from ?? q.since ?? q.start,
        to: q.to ?? q.until ?? q.end,
        now: Date.now(),
      });
      if (!resolvedPeriod.ok) {
        return res.status(400).json({ ok: false, error: resolvedPeriod.error, code: "invalid_period" });
      }
      const db = getFleetDatabase();
      const fleetId = owned.fleet.id;
      const roleKey = [q.role, q.memberId, q.member].find((v) => typeof v === "string" && v.trim())?.trim() ?? null;
      let role = null;
      let memberFilter = null;
      if (roleKey) {
        const found = resolveUsageRole(db, fleetId, roleKey);
        if (found.error) {
          return res.status(400).json({ ok: false, error: found.error, code: "ambiguous_role" });
        }
        if (found.member) {
          const m = found.member;
          role = {
            id: m.id,
            memberId: m.id,
            known: true,
            title: m.title,
            ref: m.ref ?? null,
            targetKind: m.targetKind,
            targetId: m.targetId,
          };
          memberFilter = m.id;
        } else {
          role = found.role;
          memberFilter = roleKey;
        }
      }
      const rows = db.listUsageDaily({
        fleetId,
        memberId: memberFilter,
        fromDay: resolvedPeriod.period.fromDay,
        toDay: resolvedPeriod.period.toDay,
      });
      const detailQuery = new URLSearchParams();
      if (memberFilter) detailQuery.set("role", memberFilter);
      detailQuery.set("from", resolvedPeriod.period.fromDay);
      detailQuery.set("to", resolvedPeriod.period.toDay);
      const detailUrl = `/api/fleets/${encodeURIComponent(fleetId)}/usage/details?${detailQuery.toString()}`;
      const summary = buildUsageSummary({
        fleetId,
        role,
        period: resolvedPeriod.period,
        rows,
        detailUrl,
        now: Date.now(),
      });
      res.json(detailView ? { ...summary, detailView: true } : summary);
    } catch (err) {
      console.error("[fleets] usage settlement error:", err.message);
      res.status(500).json(publicError(err));
    }
  };

  router.get("/:id/usage", (req, res) => handleUsageSummary(req, res));
  router.get("/:id/usage/summary", (req, res) => handleUsageSummary(req, res));
  router.get("/:id/usage/settlement", (req, res) => handleUsageSummary(req, res));
  router.get("/:id/usage/details", (req, res) => handleUsageSummary(req, res, { detailView: true }));

  // ── 跨线成本聚合 (add-owner-cross-line-view 1.2, charter C1) ──────────────
  // 主人侧只读聚合：六账按线分组、各带口径与最近对账时间、互相不混加（schema
  // 层无总额槽）。每线独立 try/catch——任一线失败只降级该线分组。只读铁律：
  // 下方处理器零写入、零扣费、零结算路径（1.4 grep 核证）。
  router.get("/owner/cross-line-spend", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required" });
    const email = String(user.email || "").trim();
    const sampledAt = Date.now();
    const line = (id, calibre, fn) =>
      Promise.resolve()
        .then(fn)
        .then((metrics) => ({
          line: id,
          status: metrics === null ? "degraded" : "ok",
          ...(metrics === null
            ? { error: `${id} spend read failed` }
            : { metrics, reconciledAt: metrics.reconciledAt ?? sampledAt }),
          calibre,
        }))
        .catch((err) => ({
          line: id,
          status: "degraded",
          calibre,
          error: redactDetail(err?.message || err).slice(0, 200),
        }));

    // fleet — fleet_runs 事实投影（复用既有聚合，零新查询）。
    const fleetLine = line("fleet", "owner.fleet", async () => {
      const db = getFleetDatabase();
      const fleets = db.listFleets({ ownerEmail: email });
      const agg = { runs: 0, turns: 0, usageInput: null, usageOutput: null, costUsd: null, pricedTurns: 0 };
      for (const f of fleets) {
        const p = db.spendProjection(f.id);
        agg.runs += p.allTime?.runs ?? 0;
        agg.turns += p.allTime?.turns ?? 0;
        if (p.allTime?.usageInput != null) {
          agg.usageInput = (agg.usageInput ?? 0) + p.allTime.usageInput;
        }
        if (p.allTime?.usageOutput != null) {
          agg.usageOutput = (agg.usageOutput ?? 0) + p.allTime.usageOutput;
        }
        // Money (add-fleet-cost-read-face): only priced turns contribute, and the
        // total stays null until at least one fleet has a priced turn.
        if (p.allTime?.costUsd != null) agg.costUsd = (agg.costUsd ?? 0) + p.allTime.costUsd;
        agg.pricedTurns += p.allTime?.pricedTurns ?? 0;
      }
      return { ...agg, fleets: fleets.length };
    });

    // market — buyer 成交记（消费侧读数，进程内 market store 直读）。
    const marketLine = line("market", "owner.market", async () => {
      const market = ctx?.localPackMarket?.market;
      if (!market?.purchasesForBuyer) return null;
      const rows = market.purchasesForBuyer(email, { limit: 100 });
      const settled = rows.filter((r) => r.status === "settled");
      const usd = settled
        .map((r) => Number(r.amount_usd))
        .filter((n) => Number.isFinite(n))
        .reduce((a, b) => a + b, 0);
      return {
        purchases: rows.length,
        settled: settled.length,
        ...(settled.length ? { settled_usd: Number(usd.toFixed(2)) } : {}),
        latest_at: rows[0]?.created_at ?? null,
      };
    });

    // wanxing — facade ops 账代读（唯一平台凭据例外；真源在 facade pod）。
    const wanxingLine = line("wanxing", "owner.wanxing", async () => {
      const base = String(process.env.WANXING_FACADE_URL || "").replace(/\/+$/, "");
      const token = String(process.env.AGENT_SERVING_REGISTRY_TOKEN || "");
      if (!base || !token) return { available: false };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(`${base}/api/wanxing/v1/ops/usage`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: controller.signal,
        });
        if (!r.ok) throw new Error(`facade ops/usage → HTTP ${r.status}`);
        const j = await r.json();
        const mine = (j.byCaller ?? []).filter(
          (row) => String(row.email || "").toLowerCase() === email.toLowerCase(),
        );
        const turns = mine.reduce((a, b) => a + (b.turns ?? 0), 0);
        const minutes = mine.reduce((a, b) => a + (b.minutes ?? 0), 0);
        const usd = mine.reduce((a, b) => a + (b.usd ?? 0), 0);
        const pending = mine.reduce((a, b) => a + (b.pending ?? 0), 0);
        return {
          available: true,
          ...(mine.length
            ? { turns, minutes, usd: Number(usd.toFixed(2)), pending }
            : {}),
        };
      } finally {
        clearTimeout(timer);
      }
    });

    // lex / wire — 用户凭据直读（共享 helper，401 翻面语义同 board）。
    const lexLine = line("lex", "owner.lex", async () => {
      const out = await fetchLexUsageFor(email);
      if (out.status === "unconnected") return { unconnected: out.reason };
      if (out.status === "degraded") throw new Error(out.error || "lex usage read failed");
      return out.data ?? {};
    });

    const wireLine = line("wire", "owner.wire", async () => {
      const out = await fetchWireUsageFor(email);
      if (out.status === "unconnected") return { unconnected: out.reason };
      if (out.status === "degraded") throw new Error(out.error || "wire usage read failed");
      return out.data ?? {};
    });

    // balance — sub2api 余额快照（deployer 账户粒度，粗粒度归属）。
    const balanceLine = line("balance", "owner.balance", async () => {
      const snap = ctx?.localPackMarket?.billingSnapshots;
      if (!snap) return null;
      const rows = snap(email, { limit: 1 });
      const latest = rows[0] ?? null;
      return latest
        ? { balance_usd: latest.balanceUsd, sampledAt: latest.sampledAt }
        : { samples: 0 };
    });

    const [fleet, market, wanxing, lex, wire, balance] = await Promise.all([
      fleetLine,
      marketLine,
      wanxingLine,
      lexLine,
      wireLine,
      balanceLine,
    ]);
    res.json({ v: 1, sampledAt, lines: [fleet, market, wanxing, lex, wire, balance] });
  });

  // ── 迭代回路 (fleet-owner-iteration) ─────────────────────────────────────
  // 提议入口: 配置改动主张 → 决策车道（批准前零生效）。
  router.post("/:id/iterations/propose", (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const out = createConfigChangeProposal({
        db,
        fleet: owned.fleet,
        ownerEmail: owned.user.email,
        changeDoc: req.body ?? {},
      });
      if (!out.ok) return res.status(400).json({ error: out.error });
      res.status(201).json(out);
    } catch (err) {
      console.error("[fleets] propose error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/iterations", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      res.json({ iterations: getFleetDatabase().listIterations(owned.fleet.id) });
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  // 从失败环重试: 不重跑整链 (published = 幂等返回)。
  router.post("/:id/iterations/:itId/retry", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const out = await retryIterationCast({
        db: getFleetDatabase(),
        iterationId: req.params.itId,
        ownerEmail: owned.user.email,
        installFn: defaultInstallFn(),
        publishFn: defaultPublishFn(req),
        validateFn: defaultValidateFn(req),
        log: console,
      });
      if (!out.ok && !out.already) return res.status(out.error?.includes("not approved") ? 409 : 502).json({ error: out.error ?? "retry failed", iteration: out.iteration ?? null });
      res.json(out);
    } catch (err) {
      console.error("[fleets] iteration retry error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Digest 订阅 (fleet-owner-iteration) ──────────────────────────────────
  const DIGEST_KINDS = new Set(["daily", "weekly"]);
  router.post("/:id/digest-subscribe", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const cadence = String(req.body?.cadence ?? "");
      if (!DIGEST_KINDS.has(cadence)) return res.status(400).json({ error: "cadence must be daily|weekly" });
      const row = getFleetDatabase().upsertDigestSub({ id: `dg_${Math.random().toString(36).slice(2, 10)}`, fleetId: owned.fleet.id, ownerEmail: owned.user.email, cadence });
      res.status(201).json({ subscription: row });
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  router.delete("/:id/digest-subscribe/:cadence", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      getFleetDatabase().removeDigestSub(owned.fleet.id, owned.user.email, req.params.cadence);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  router.get("/owner/digest-subscriptions", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      const names = Object.fromEntries(db.listFleets({ ownerEmail: user.email }).map((f) => [f.id, f.name]));
      res.json({
        subscriptions: db.listDigestSubscriptions({ ownerEmail: user.email }).map((s) => ({ ...s, fleetName: names[s.fleetId] ?? null })),
      });
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  // One round-trip for the whole cockpit (design: no four-fetch flicker).
  // Every segment reuses the previous knives' read contracts verbatim —
  // statuses/evidence/latest from the detail face, decisions from the queue
  // face — plus the health rollup and the template-newer notice (D7).
  router.get("/:id/cockpit", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      db.expireOpenDecisions(owned.fleet.id);
      const resolveMember = rosterResolver();
      const tasks = taskIndexFor(owned.fleet.id);
      const model = modelCtx();
      const budgets = budgetRowsFor(ctx);
      // 角色行挂到每个岗位视图上（9.1）。**这个路由才是驾驶舱读的那个**
      // （前端 `loadDetail` 打的是 /cockpit，不是 /:id）——我第一次只挂在了
      // /:id 上，于是 API 有数据、界面永远显示「未声明」，浏览器验收才抓到。
      const roleByMember = new Map(db.listRoleStates(owned.fleet.id).map((r) => [r.memberId, r]));
      const members = db.listMembers(owned.fleet.id).map((m) => ({
        ...memberView(db, owned.fleet, m, tasks, { resolver: resolveMember, model, budgets }),
        role: roleByMember.get(m.id) ?? null,
      }));
      const statusCounts = {};
      for (const v of members) statusCounts[v.status] = (statusCounts[v.status] ?? 0) + 1;
      // Failure dimension: derived from the STATUS now (fix-fleet-failure-
      // visibility D5). The old "latest turn !== ok" reading missed the case
      // that matters most — a post that failed many rounds but happened to
      // succeed last — and let `normal` count downgraded posts.
      const failing = statusCounts.failing ?? 0;

      // Decisions: open, severity first then closest to policy expiry.
      const policy = owned.fleet.decisionPolicy ?? { expiryHours: 72 };
      const expiryMs = policy.expiryHours > 0 ? policy.expiryHours * 3600_000 : null;
      const decisions = db
        .listDecisions({ fleetId: owned.fleet.id, state: "open" })
        .map((item) => ({
          ...item,
          memberTitle: members.find((m) => m.id === item.memberId)?.title ?? null,
          expiresAt: expiryMs ? item.submittedAt + expiryMs : null,
        }))
        .sort((a, b) => {
          const sev = { high: 0, normal: 1, low: 2 };
          if (sev[a.severity] !== sev[b.severity]) return sev[a.severity] - sev[b.severity];
          return (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity);
        });

      // Daily stream: each post's latest report, missing posts first.
      const stream = members
        .map((m) => ({ memberId: m.id, title: m.title, status: m.status, latestReport: m.latestReport }))
        .sort((a, b) => {
          if (a.status === "missing" && b.status !== "missing") return -1;
          if (b.status === "missing" && a.status !== "missing") return 1;
          return (b.latestReport?.at ?? 0) - (a.latestReport?.at ?? 0);
        });

      res.json({
        fleet: owned.fleet,
        members,
        statusCounts,
        decisions,
        ...archivedNoticeFields(owned.fleet),
        // Badge caliber (align-owner-decision-badge-caliber): the count is the
        // owner-only one, never the full `decisions` length (deputy rows stay
        // visible in the cockpit's list, but they are not the owner's badge).
        openDecisions: db.countOwnerOpenDecisions(owned.fleet.id),
        stream,
        // Orchestration read view (agent-fleet-orchestration): declared
        // section + read-time mode expansion (implicit supervisor edges are
        // marked, never stored).
        orchestration: owned.fleet.orchestration
          ? {
              mode: owned.fleet.orchestration.mode ?? null,
              constraints: constraintsOf(owned.fleet.orchestration),
              edges: expandedEdges({ members, orchestration: owned.fleet.orchestration }),
            }
          : null,
        // Edge traffic (agent-fleet-runs): hops in the last 24h grouped by
        // (from post, to post, edge kind) with the outcome split — the canvas
        // weighs edges by it. Pre-v2 rows carry no chain and simply do not
        // appear (honest absence, not a zero).
        edgeTraffic: db.edgeTraffic(owned.fleet.id),
        // Version read face (harden-agent-runtime-spine 3.5): attempts grouped
        // by the configuration that produced them. Each row carries its own
        // denominator and sample sizes; `unnamed` holds the attempts with no
        // fingerprint rather than folding them into a version. Null when the
        // fleet has no attempt rows at all (distinct from "no versions").
        versions: (() => {
          try {
            return db.fingerprintGroups?.({ fleetId: owned.fleet.id, sinceMs: Date.now() - 30 * 24 * 3600_000 }) ?? [];
          } catch {
            return null;
          }
        })(),
        health: {
          onDuty: statusCounts.on_duty ?? 0,
          paused: statusCounts.paused ?? 0,
          missing: statusCounts.missing ?? 0,
          vacant: statusCounts.vacant ?? 0,
          passive: statusCounts.passive ?? 0,
          failing,
          total: members.length,
          // Budget pressure (fix-fleet-failure-visibility D6): several posts
          // failing on `budget` in the last day is the deployment being out of
          // quota, not a bad post. Null when nothing failed on it — the read
          // face shows a banner only for a real condition, never a zero state.
          budgetPressure: db.budgetPressure(owned.fleet.id),
          // 失败分组（fleet-failure-diagnosis）：四组之和恒等于窗口内失败总数；
          // 零失败时为 null —— 「没有失败」与「四组都是 0」不是同一件事。
          failureGroups: failureGroupsFor(db, owned.fleet.id, members),
          // 可修复项：诊断驱动的结构修复建议（只读，落地仍走 fleet_apply 审批）。
          repairs: repairsFor(db, owned.fleet.id, members, { roster: repairRoster() }),
        },
        template: templateNotice(owned.fleet),
        // 7.2 回链: the page's detail pane fetches THIS route (cockpit), so the
        // source-blueprint projection must ride it too — not only the bare
        // /:id detail (caught by the production walkthrough, 2026-11-03).
        blueprintId: sourceBlueprintId(owned.fleet),
      });
    } catch (err) {
      console.error("[fleets] cockpit error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Team console (add-pack-console) ─────────────────────────────────────────
  // The team's own face: the pack's `console` declaration selects which blocks
  // this fleet shows, on which surface. ONE view model serves both hosts (the
  // platform page and the facet share page) — the share cut happens HERE, in
  // the response, not in the client.
  //
  // Two addresses, one handler: the owner page knows the fleet id; a share page
  // knows only the published slug (handing out ids would let a visitor probe
  // other teams by id). Authority:
  //   · `surface=platform` is owner (or admin) only;
  //   · `surface=share` is anonymous only for a PUBLISHED fleet, and an
  //     unpublished one answers exactly like a missing one (404) — a guess
  //     cannot even confirm that the team exists.
  const serveConsole = (req, res, fleet) => {
    try {
      const surface = req.query?.surface === "share" ? "share" : "platform";
      const db = getFleetDatabase();
      if (!fleet) return res.status(404).json({ error: "Fleet not found" });

      if (surface === "platform") {
        const user = resolveUser(req);
        if (!user) return res.status(401).json({ error: "Authentication required" });
        if (fleet.ownerEmail !== user.email && !ctx?.isAdminUser?.(user)) {
          return res.status(403).json({ error: "Not your fleet" });
        }
      } else {
        const slug = typeof req.query?.slug === "string" ? req.query.slug.trim() : "";
        if (!fleet.consoleSlug || !slug || slug !== fleet.consoleSlug) {
          return res.status(404).json({ error: "Not published" });
        }
      }

      // The declaration rides the pack the fleet was instantiated from. A fleet
      // with no template lineage has no console: an honest empty block list.
      const templatePackId = fleet.sourceTemplate?.packId ?? null;
      const installed = templatePackId ? dbModule.getInstalledPack(templatePackId) : null;
      // console 是默认 surface spec；owner 接受覆盖后读面呈现覆盖面并标注已覆盖，
      // 无覆盖时 section 与变更前逐字节一致（flexible-surface-composition）。
      const override = templatePackId ? surfaceCandidateStore().activeConsoleSection(templatePackId) : null;
      const section = override ?? installed?.manifest?.console ?? null;
      // The declared contract (acceptance/monitoring) rides the SAME installed
      // manifest reading as `console`. Passed even when `section` is null: a
      // pack can declare acceptance without declaring console blocks, and the
      // console still owes the owner its declared acceptance standard.
      const installedManifest = installed?.manifest ?? null;
      if (!section && !installedManifest) {
        return res.json({
          v: 1,
          fleet: { id: fleet.id, name: fleet.name, state: fleet.state, published: Boolean(fleet.consoleSlug) },
          surface,
          headline: null,
          blocks: [],
          sampledAt: Date.now(),
          ...archivedNoticeFields(fleet),
        });
      }

      const view = buildConsoleViewModel({
        section,
        surface,
        db,
        fleet,
        tasks: taskIndexFor(fleet.id),
        model: modelCtx(),
        memberView,
        installedManifest,
      });
      // Publication state rides the view so the owner page can render its
      // publish/unpublish control without a second round-trip.
      view.fleet.published = Boolean(fleet.consoleSlug);
      view.fleet.slug = fleet.consoleSlug ?? null;
      if (override) view.surfaceState = "overridden"; // 「已覆盖」；默认面不新增键
      Object.assign(view, archivedNoticeFields(fleet));
      res.json(view);
    } catch (err) {
      console.error("[fleets] console error:", err.message);
      res.status(500).json(publicError(err));
    }
  };

  router.get("/:id/console", (req, res) => serveConsole(req, res, getFleetDatabase().getFleet(req.params.id)));

  // Read-only run-fact readout for the supply domain (facet-fleet-run-readout).
  // A service channel (x-facet-token, timing-safe — same credential and shape as
  // /api/trial-exec): the facet asks "for this owner's fleet landed from pack X,
  // what does its console say", and gets the SAME ConsoleViewModel its own
  // /console returns. STRICTLY read-only: resolves by (owner, packId), builds a
  // console view, never writes/dispatches. No surface=share path, no mutation.
  router.get("/run-readout", (req, res) => {
    const expected = String(process.env.FACET_INTERNAL_TOKEN || "");
    const got = String(req.headers["x-facet-token"] || "");
    if (!expected || !got || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
      return res.status(401).json({ error: "run-readout is a service channel (x-facet-token required)", code: "run_readout_unauthorized" });
    }
    const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
    const ownerEmail = typeof req.query?.owner === "string" ? req.query.owner.trim() : "";
    if (!packId || !ownerEmail) return res.status(400).json({ error: "packId and owner are required", code: "run_readout_params" });
    try {
      const db = getFleetDatabase();
      // us-yz-workspace-lifecycle: an archived linked workspace must answer an
      // explicit "已归档" view (not the 404 "no fleet" that reads as never
      // deployed). A live template row still wins when both exist.
      const fleet =
        db.findFleetByTemplate(packId, ownerEmail) ??
        db.findFleetByTemplate(packId, ownerEmail, { includeArchived: true });
      if (!fleet) return res.status(404).json({ error: "no fleet for this owner+pack", code: "run_readout_no_fleet" });
      // Archived linked workspace: answer the explicit archived notice right
      // away — the readout must never degrade into a 404 ("never deployed") or
      // require live pack metadata just to say 已归档.
      if (fleet.state === "archived") {
        return res.json({
          v: 1,
          fleet: {
            id: fleet.id,
            name: fleet.name,
            state: fleet.state,
            published: Boolean(fleet.consoleSlug),
            slug: fleet.consoleSlug ?? null,
          },
          surface: "platform",
          headline: null,
          blocks: [],
          sampledAt: Date.now(),
          ...archivedNoticeFields(fleet),
        });
      }
      const templatePackId = fleet.sourceTemplate?.packId ?? null;
      const installed = templatePackId ? dbModule.getInstalledPack(templatePackId) : null;
      const override = templatePackId ? surfaceCandidateStore().activeConsoleSection(templatePackId) : null;
      const section = override ?? installed?.manifest?.console ?? null;
      const installedManifest = installed?.manifest ?? null;
      if (!section && !installedManifest) {
        return res.json({
          v: 1,
          fleet: { id: fleet.id, name: fleet.name, state: fleet.state, published: Boolean(fleet.consoleSlug) },
          surface: "platform",
          headline: null,
          blocks: [],
          sampledAt: Date.now(),
          ...archivedNoticeFields(fleet),
        });
      }
      const view = buildConsoleViewModel({
        section,
        surface: "platform",
        db,
        fleet,
        tasks: taskIndexFor(fleet.id),
        model: modelCtx(),
        memberView,
        installedManifest,
      });
      view.fleet.published = Boolean(fleet.consoleSlug);
      view.fleet.slug = fleet.consoleSlug ?? null;
      if (override) view.surfaceState = "overridden";
      Object.assign(view, archivedNoticeFields(fleet));
      res.json(view);
    } catch (err) {
      console.error("[fleets] run-readout error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Publish / unpublish (owner or admin). Publishing requires the fleet to
  // actually carry a console declaration — a slug for a team with no declared
  // blocks would be a link to an empty page.
  router.post("/:id/console/publish", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const templatePackId = owned.fleet.sourceTemplate?.packId ?? null;
      const installed = templatePackId ? dbModule.getInstalledPack(templatePackId) : null;
      if (!installed?.manifest?.console) {
        return res.status(400).json({ error: "This team declares no console" });
      }
      const slug = owned.fleet.consoleSlug ?? deriveConsoleSlug(db, owned.fleet);
      db.updateFleet(owned.fleet.id, { consoleSlug: slug, consolePublishedAt: owned.fleet.consolePublishedAt ?? Date.now() });
      res.json({ slug, publishedAt: owned.fleet.consolePublishedAt ?? Date.now() });
    } catch (err) {
      console.error("[fleets] console publish error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/console/unpublish", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      getFleetDatabase().updateFleet(owned.fleet.id, { consoleSlug: null, consolePublishedAt: null });
      res.json({ slug: null });
    } catch (err) {
      console.error("[fleets] console unpublish error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/by-slug/:slug/console", (req, res) => {
    const db = getFleetDatabase();
    const fleet = typeof db.getFleetByConsoleSlug === "function" ? db.getFleetByConsoleSlug(req.params.slug) : null;
    serveConsole(req, res, fleet);
  });

  // The owner's instantiated fleet for one pack, plus its console handle
  // (reach-pack-console 2.1). The market detail page needs "does MY copy of
  // this pack have a team, and is its console published?" to render the
  // four-state board entry — the market PackRecord does not carry fleet state
  // (that lives in this cell), and the plain list route does not project
  // sourceTemplate/slug, so this one read answers it without widening that
  // hot list. Owner-scoped: another user's fleet for the same pack is not mine
  // to see. `null` (200) = no live fleet for this pack, which the page reads as
  // "需先建队" — distinct from an unreachable endpoint.
  router.get("/console-handle", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
      if (!packId) return res.status(400).json({ error: "packId is required" });
      const db = getFleetDatabase();
      const fleet = typeof db.findFleetByTemplate === "function"
        ? db.findFleetByTemplate(packId, user.email) ??
          db.findFleetByTemplate(packId, user.email, { includeArchived: true })
        : null;
      if (!fleet) return res.json(null);
      return res.json({
        fleetId: fleet.id,
        state: fleet.state,
        consoleSlug: fleet.consoleSlug ?? null,
        ...archivedNoticeFields(fleet),
      });
    } catch (err) {
      console.error("[fleets] console-handle error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Instantiate a fleet from an installed pack's template section. Install
  // never auto-runs: the fleet is born all-paused with a 待启动 banner.
  const templateDeps = (db, auditMetaValue = null) => ({
    db,
    // Actor/via threaded into fleet_members writes so template-created and
    // upgraded posts land in the team audit trail under the real operator.
    ...(auditMetaValue ? { auditMeta: auditMetaValue } : {}),
    // Harness availability gate (carry-member-harness 3.1): provisioned/upgraded
    // posts only take a declared harness this host actually executes.
    getHarness,
    catalogAgentIds: () => new Set(catalog.getChatAgentEntries().map((e) => e.id)),
    resolveExisting: ({ kind, id }) => {
      if (kind === "persona") return !!catalog.getChatAgentEntries().some((e) => e.id === id); // persona-only: 蓝图目标类型不含 auditor
      if (kind === "a2a") {
        const entry = catalog.getAgentEntry(id);
        return !!entry && entry.mode === "a2a";
      }
      // tool/bot resolve through resolveTarget semantics — the same
      // authority the member read face uses (mixed-fleet D4).
      if (kind === "tool" || kind === "bot") {
        return resolveTarget({ targetKind: kind, targetId: id }).alive;
      }
      const cluster = getClusterDatabase().get(id);
      return !!cluster && cluster.status !== "terminated";
    },
    reconcile: (fleetId) =>
      reconcileFleet({ fleetId, db, cronApi: cron, resolveTarget: targetResolver, rosterPresetId }),
  });

  // ── 团队构建快照（team-builder us-tb-build-snapshot-prefetch）──────────────
  // 按团队 id 读取最近一份（或 ?revision=N 指定历史版本）构建快照；校验结果
  // 随读返回，缺字段/外部未声明服务会点名。
  router.get("/:id/build-snapshot", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      let revision = null;
      if (req.query.revision !== undefined && req.query.revision !== "") {
        revision = Number(req.query.revision);
        if (!Number.isInteger(revision) || revision < 1) {
          return res.status(400).json({ error: "revision must be a positive integer" });
        }
      }
      const snapshot = db.getBuildSnapshot(owned.fleet.id, revision !== null ? { revision } : {});
      if (!snapshot) {
        return res.status(404).json({ error: "No build snapshot recorded for this fleet", code: "build_snapshot_missing" });
      }
      res.json({ snapshot, validation: validateTeamBuildSnapshot(snapshot) });
    } catch (err) {
      console.error("[fleets] build-snapshot read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/build-snapshots", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      res.json({ snapshots: getFleetDatabase().listBuildSnapshots(owned.fleet.id) });
    } catch (err) {
      console.error("[fleets] build-snapshots read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── 团队交互轨迹（team-builder us-tb-interaction-trace-store）──────────────
  // 结构化留存（消息 / 工具调用 / 结果 / 判定）按 session 或时间范围回放；
  // 导出为 JSONL：保留期外排除、应脱敏字段脱敏、无权限者拒并记审计。
  const traceRetention = () => {
    const days = resolveInteractionTraceRetentionDays(process.env[INTERACTION_TRACE_RETENTION_ENV]);
    const cutoffMs = interactionTraceRetentionCutoff({ now: Date.now(), retentionDays: days });
    return { days, cutoffMs };
  };

  router.get("/:id/interaction-traces", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const parsed = parseInteractionTraceFilters(req.query ?? {});
      if (!parsed.ok) return res.status(400).json({ error: parsed.errors.join("; "), errors: parsed.errors });
      const { days, cutoffMs } = traceRetention();
      const rows = getFleetDatabase().listInteractionTraces({
        fleetId: owned.fleet.id,
        sessionId: parsed.filters.session,
        memberId: parsed.filters.member,
        from: parsed.filters.from,
        to: parsed.filters.to,
        verdict: parsed.filters.verdict,
        source: parsed.filters.source,
        limit: parsed.filters.limit,
        retentionCutoffMs: cutoffMs,
      });
      const records = rows.map(maskInteractionTraceForExport);
      res.json({
        ok: true,
        records,
        count: records.length,
        filters: parsed.filters,
        retention: { days, cutoff: new Date(cutoffMs).toISOString() },
      });
    } catch (err) {
      console.error("[fleets] interaction traces read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/interaction-traces", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const out = createExplicitInteractionTrace({
        db: getFleetDatabase(),
        fleet: owned.fleet,
        body: req.body ?? {},
      });
      if (!out.ok) {
        return res.status(out.status ?? 400).json({ error: out.errors.map((e) => e.error).join("; "), errors: out.errors });
      }
      res.status(201).json({ ok: true, record: maskInteractionTraceForExport(out.record) });
    } catch (err) {
      console.error("[fleets] interaction trace write error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  const handleInteractionTraceExport = (req, res) => {
    try {
      const db = getFleetDatabase();
      const fleet = db.getFleet(req.params.id);
      if (!fleet) return res.status(404).json({ error: "Fleet not found" });
      const rawInput = req.method === "POST" ? req.body ?? {} : req.query ?? {};
      const actorMemberId = String(
        rawInput.actorMemberId ?? req.query?.actorMemberId ?? req.headers["x-fleet-member-id"] ?? "",
      ).trim() || null;
      const user = resolveUser(req);
      const member = actorMemberId ? db.getMember(actorMemberId) : null;
      const auth = authorizeInteractionTraceExport({ fleet, user, member });
      if (!auth.allowed) {
        const audit = db.appendInteractionTraceExportAudit({
          fleetId: fleet.id,
          actor: auth.actor,
          actorKind: auth.actorKind,
          memberId: auth.memberId ?? actorMemberId,
          status: "denied",
          reason: auth.reason,
          filters: {
            session: rawInput.session ?? rawInput.sessionId ?? null,
            member: rawInput.member ?? rawInput.memberId ?? null,
            from: rawInput.from ?? null,
            to: rawInput.to ?? null,
          },
        });
        return res.status(auth.status).json({
          error: auth.status === 401 ? "Authentication required" : "INTERACTION_TRACE_EXPORT_DENIED",
          code: "interaction_trace_export_denied",
          reason: auth.reason,
          auditId: audit.id,
        });
      }
      if (rawInput.format !== undefined && rawInput.format !== "jsonl") {
        return res.status(400).json({ error: "format must be jsonl" });
      }
      const parsed = parseInteractionTraceFilters(rawInput);
      if (!parsed.ok) return res.status(400).json({ error: parsed.errors.join("; "), errors: parsed.errors });
      const { days, cutoffMs } = traceRetention();
      const rows = db.listInteractionTraces({
        fleetId: fleet.id,
        sessionId: parsed.filters.session,
        memberId: parsed.filters.member,
        from: parsed.filters.from,
        to: parsed.filters.to,
        verdict: parsed.filters.verdict,
        source: parsed.filters.source,
        limit: parsed.filters.limit,
        retentionCutoffMs: cutoffMs,
      });
      const records = rows.map(maskInteractionTraceForExport);
      const jsonl = serializeInteractionTraceJsonl(records);
      const bytes = Buffer.byteLength(jsonl, "utf8");
      const audit = db.appendInteractionTraceExportAudit({
        fleetId: fleet.id,
        actor: auth.actor,
        actorKind: auth.actorKind,
        memberId: auth.memberId,
        status: "allowed",
        reason: auth.reason,
        filters: parsed.filters,
        recordCount: records.length,
        bytes,
      });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      res.status(200);
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="interaction-traces-${fleet.id}-${stamp}.jsonl"`,
      );
      res.setHeader("x-trace-export-id", audit.id);
      res.setHeader("x-trace-count", String(records.length));
      res.setHeader("x-trace-retention-days", String(days));
      return res.send(jsonl);
    } catch (err) {
      console.error("[fleets] interaction trace export error:", err.message);
      res.status(500).json(publicError(err));
    }
  };

  router.get("/:id/interaction-traces/export", handleInteractionTraceExport);
  router.post("/:id/interaction-traces/export", handleInteractionTraceExport);

  router.get("/:id/interaction-traces/export-audit", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const audits = getFleetDatabase().listInteractionTraceExportAudits(owned.fleet.id, { limit: req.query?.limit });
      res.json({ ok: true, audits });
    } catch (err) {
      console.error("[fleets] interaction trace export audit read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/interaction-traces/:traceId", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const record = getFleetDatabase().getInteractionTrace(req.params.traceId, { fleetId: owned.fleet.id });
      if (!record) return res.status(404).json({ error: "Interaction trace not found" });
      res.json({ ok: true, record: maskInteractionTraceForExport(record) });
    } catch (err) {
      console.error("[fleets] interaction trace read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/from-template", async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const packId = req.body?.packId;
      if (typeof packId !== "string" || !packId.trim()) {
        return res.status(400).json({ error: "packId is required" });
      }
      const installed = dbModule.getInstalledPack(packId);
      if (!installed) return res.status(400).json({ error: `pack '${packId}' is not installed here` });
      if (!installed.manifest?.fleet) {
        return res.status(400).json({ error: `pack '${packId}' carries no fleet template` });
      }

      const db = getFleetDatabase();
      // 跨域铸队带 workspace（land-fleet-workspace-on-run-domain 3.1）：供给域
      // 铸队请求体携带本域舰队行；落库到运行域舰队，两宿主同源。未携带
      // （undefined）= 别的调用者，回落模板声明；null = 显式无共享盘。
      let workspaceOverride;
      if (req.body?.workspace !== undefined) {
        workspaceOverride = normalizeFleetWorkspace(req.body.workspace);
        if (workspaceOverride === undefined) {
          return res.status(400).json({ error: "workspace must be {root: string, members?: string[]} or null" });
        }
      }
      const out = await provisionFleetFromTemplate({
        packId,
        version: installed.version ?? null,
        manifest: installed.manifest,
        ownerEmail: user.email,
        // 参数槽（agent-fleet-templates delta）：向导提供的值；必填缺失/
        // 类型不符 → params-invalid 422 指名缺失槽，零实化痕迹。
        params: req.body?.params && typeof req.body.params === "object" && !Array.isArray(req.body.params) ? req.body.params : null,
        workspace: workspaceOverride,
        deps: templateDeps(db, auditMeta(req, "POST /api/fleets/from-template")),
      });
      if (!out.ok) {
        // params-invalid 是 422 口径（参数不合 ≠ 请求畸形），其余与既往一致。
        if (out.code === "params-invalid") {
          return res.status(422).json({ error: out.error, code: "params-invalid", errors: out.errors ?? [] });
        }
        return res.status(400).json({
          error: out.error,
          ...(out.code ? { code: out.code } : {}),
          ...(out.exceeding ? { exceeding: out.exceeding } : {}),
        });
      }
      // Re-cast convergence (land-fleet-workspace-shared-agent-declaration): the
      // provisioner's dedup anchor answers `deduped: true` with the existing row
      // and never reads the body again, so a body-carried `workspace` used to
      // stop at this door — the supply domain said "/srv/new" (or cleared the
      // disk) and the run domain answered 200 with the OLD root, still being
      // written by the members' turns. The declaration MUST NOT stay in one
      // host's store (openspec:shared-agent-workspace「舰队级共享盘声明在运行域
      // 同形可读」), so a SUPPLIED override converges the existing row here. An
      // absent one (undefined) writes nothing: a re-install stays byte-identical
      // to the pre-change path. `workspaceSynced` reports what actually happened,
      // so a client can never read "unchanged" as "applied".
      if (out.deduped && workspaceOverride !== undefined) {
        const plan = castWorkspaceUpdate(out.fleet?.workspace ?? null, workspaceOverride);
        if (plan.write && out.fleet?.id) {
          out.fleet = db.updateFleet(out.fleet.id, { workspace: plan.workspace }, auditMeta(req, "POST /api/fleets/from-template workspace sync"));
          out.workspaceSynced = true;
        } else {
          out.workspaceSynced = false;
        }
      }
      // Team plugins land with the team (2.1): recomputed from every live
      // declaration, so a re-provision of an existing team is also a repair.
      syncFleetPlugins(db);

      // 编队后写回岗位坐标（give-acp-members-fleet-attribution 1.1）：每个
      // existing-persona 成员的 fleet_post 写进 agent registry metadata，runner
      // spawn 时读它注入 x-fleet-* 头。失败不阻断编队（记日志）。
      for (const m of db.listMembers(out.fleet.id)) {
        writeMemberFleetPost(out.fleet, m);
      }

      // 知验台自动登记（add-pack-bench-ability）: a pack that names a domain
      // gets its fleet enrolled with the deployment credential — the operator
      // approved the domains once, not each fleet. The returned one-time token
      // is stored as the fleet's bench credential (the existing per-fleet row
      // the MCP patch reads). Absence is reported, never fabricated.
      const benchDecl = installed.manifest?.bench;
      if (benchDecl?.domain) {
        try {
          const store = resolveStore(benchDecl.store?.home ?? "platform", { env: process.env });
          const token = store ? storeToken(store, process.env) : null;
          if (!store || !token) {
            out.bench = { status: "awaiting-store-binding" };
          } else {
            const enrolled = await enrollFleet(store, token, {
              fleetRef: out.fleet.id,
              domain: benchDecl.domain,
            });
            if (enrolled.ok && enrolled.token) {
              db.setFleetCredential({ fleetId: out.fleet.id, kind: "bench", token: enrolled.token });
              out.bench = { status: "enrolled", domain: benchDecl.domain };
            } else {
              out.bench = { status: enrolled.status, reason: enrolled.reason };
            }
          }
        } catch (err) {
          out.bench = { status: "unreachable", reason: err.message };
        }
      }

      res.status(out.deduped ? 200 : 201).json(out);
    } catch (err) {
      console.error("[fleets] from-template error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Explicit owner-initiated template upgrade (upgrade-fleet-template). A
  // newer installed version is MERGED into the live fleet; merely showing the
  // cockpit's "new version" notice never writes. Owner-scoped.
  router.post("/:id/upgrade-template", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      const packId = fleet.sourceTemplate?.packId;
      if (!packId) return res.status(409).json({ error: "fleet has no template origin to upgrade from" });
      const installed = dbModule.getInstalledPack(packId);
      if (!installed) return res.status(400).json({ error: `pack '${packId}' is not installed here` });
      if (!installed.manifest?.fleet) {
        return res.status(400).json({ error: `pack '${packId}' carries no fleet template` });
      }
      // Strict update-only guard. The cockpit offers the action only when the
      // installed version is strictly newer; the route must enforce the same
      // rule, or a downgrade install would let Upgrade roll the live fleet
      // back. Unparsable versions are refused (cannot prove forward motion).
      const cmp = comparePackVersions(installed.version, fleet.sourceTemplate?.version);
      if (cmp === null || cmp <= 0) {
        return res.status(409).json({
          error: `installed template version ${installed.version ?? "(none)"} is not newer than the live fleet's ${fleet.sourceTemplate?.version ?? "(none)"}`,
          code: "template-not-newer",
        });
      }
      const out = await upgradeFleetFromTemplate({
        existingFleet: fleet,
        version: installed.version ?? null,
        manifest: installed.manifest,
        params: req.body?.params && typeof req.body.params === "object" && !Array.isArray(req.body.params) ? req.body.params : null,
        deps: templateDeps(getFleetDatabase(), auditMeta(req, "POST /api/fleets/:id/upgrade-template")),
      });
      if (!out.ok) {
        if (out.code === "params-invalid") {
          return res.status(422).json({ error: out.error, code: "params-invalid", errors: out.errors ?? [] });
        }
        return res.status(400).json({
          error: out.error,
          ...(out.code ? { code: out.code } : {}),
          ...(out.exceeding ? { exceeding: out.exceeding } : {}),
        });
      }
      syncFleetPlugins(getFleetDatabase());
      res.status(200).json(out);
    } catch (err) {
      console.error("[fleets] upgrade-template error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Confirm-start (3.2): the owner reviewed the structure — flip the fleet to
  // active and re-enable every member's cadence (vacant posts park again via
  // reconcile; member-level pauses chosen before start are not a thing here —
  // everything was born paused).
  router.post("/:id/start", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      if (owned.fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived" });
      }
      db.updateFleet(owned.fleet.id, { state: "active" }, auditMeta(req, "POST /api/fleets/:id/start"));
      for (const m of db.listMembers(owned.fleet.id)) {
        if (m.cadence && m.cadence.enabled === false) {
          db.updateMember(m.id, { cadence: { ...m.cadence, enabled: true } }, auditMeta(req, "POST /api/fleets/:id/start"));
        }
      }
      const reconcile = await runReconcile(owned.fleet.id);
      recordBuildSnapshot(owned.fleet.id, "change");
      res.json({ fleet: db.getFleet(owned.fleet.id), reconcile });
    } catch (err) {
      console.error("[fleets] start error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Export (3.3): whitelist-only manifest — skeleton/slots/cadence survive;
  // reports, decisions, sessions, owner, credentials never do.
  router.get("/:id/export", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const members = db.listMembers(owned.fleet.id);
      const declared = declaredPluginsForFleet({ fleet: owned.fleet, getInstalledPack: dbModule.getInstalledPack });
      // 整体编制导出（us-yz-workspace-export A1）：来源 pack 的模板段用来
      // 判出哪些岗位的角色预设出自该包，导出的成员随之带上 packId 依赖
      // （目标环境没装这个包时，导入预检才能逐项点名）。
      const sourcePackId = owned.fleet.sourceTemplate?.packId ?? null;
      const sourcePack = sourcePackId
        ? { packId: sourcePackId, manifest: dbModule.getInstalledPack(sourcePackId)?.manifest ?? null }
        : null;
      const manifest = exportFleetToTemplate(owned.fleet, members, { plugins: declared.plugins, sourcePack });
      res.setHeader("content-disposition", `attachment; filename="fleet-${owned.fleet.id}.json"`);
      res.json(manifest);
    } catch (err) {
      console.error("[fleets] export error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Import (us-yz-workspace-export A2): take an exported team artifact and
  // reproduce the team in the caller's workspace. Same template parser as
  // instantiation; missing member dependencies (source pack not installed,
  // declared model absent from the target roster) refuse the WHOLE import and
  // itemize every gap at once. Landed paused at birth like any instantiation.
  router.post("/import", async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const body = req.body ?? {};
      let workspaceOverride;
      if (body.workspace !== undefined) {
        workspaceOverride = normalizeFleetWorkspace(body.workspace);
        if (workspaceOverride === undefined) {
          return res.status(400).json({ error: "workspace must be {root: string, members?: string[]} or null" });
        }
      }
      const db = getFleetDatabase();
      const out = await importFleetFromTemplate({
        manifest: body.manifest ?? body.template ?? body,
        ownerEmail: user.email,
        name: typeof body.name === "string" ? body.name : null,
        workspace: workspaceOverride,
        deps: {
          ...templateDeps(db, auditMeta(req, "POST /api/fleets/import")),
          getInstalledPack: (packId) => dbModule.getInstalledPack(packId),
          modelRoster: modelRoster(),
        },
      });
      if (!out.ok) {
        if (out.code === "dependencies-missing") {
          return res.status(422).json({
            error: out.error,
            code: out.code,
            missing: out.missing,
            missingPacks: out.missing.filter((m) => m.kind === "pack").map((m) => m.packId),
            missingModels: out.missing.filter((m) => m.kind === "model").map((m) => m.model),
          });
        }
        return res.status(400).json({
          error: out.error,
          ...(out.code ? { code: out.code } : {}),
          ...(out.errors ? { errors: out.errors } : {}),
          ...(out.exceeding ? { exceeding: out.exceeding } : {}),
        });
      }
      syncFleetPlugins(db);
      for (const m of db.listMembers(out.fleet.id)) writeMemberFleetPost(out.fleet, m);
      res.status(201).json(out);
    } catch (err) {
      console.error("[fleets] import error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Decision lane (agent-fleet-decision-lane) ─────────────────────────────
  //
  // The escalate bridge (twin of /report): the in-cell fleet MCP child files
  // an approval request from the post the CURRENT turn runs under. The
  // question text, options and severity come from the caller; expiry NEVER
  // does — that is fleet policy (suggestedDeadline is display-only).

  router.post("/escalate", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const payload = validateEscalatePayload(req.body);
      if (!payload.ok) return res.status(400).json({ error: payload.error });

      const personaMembers = [];
      for (const f of db.listFleets()) {
        // Ghost-post guard (0030e1e8 family): a dissolved fleet's posts exit
        // attribution — a persona swapped into a walkthrough fleet's post must
        // not collide with its live post and wedge report/escalate with 409s.
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        // 自报身份是第一优先级（fix-deputy-attribution-self-report）：委托是逐舰队的，
        // 九支舰队的常务节奏会重叠，「此刻只有一个舰队回合在飞」从来不是这些路由成立的前提。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
        rosterPresetId,
      });
      if (attribution.kind === "none" || attribution.kind === "ambiguous") {
        return res.status(409).json({ error: attribution.error });
      }
      const member = db.getMember(attribution.memberId);
      if (!member) return res.status(409).json({ error: "the attributed post no longer exists" });
      const fleet = db.getFleet(member.fleetId);

      // Flood (design D5): per-post daily cap from the fleet policy, and the
      // fleet-wide open queue cap — a flooded queue must not paralyze the
      // owner's entry point.
      const now = Date.now();
      db.expireOpenDecisions(fleet.id, { now });
      const dayStart = new Date(now);
      dayStart.setHours(0, 0, 0, 0);
      // 防洪口径改为升级流水（add-deputy-decision-delegate）：归并不落新行，
      // 但每次 escalate 都是一次升级事件——上限必须把归并也算进去，否则重复
      // 升级绕开防洪。
      const dailyCount = db.countEscalationsByMemberSince(member.id, dayStart.getTime());
      const cap = fleet.decisionPolicy?.dailyCapPerMember ?? 10;
      if (dailyCount >= cap) {
        return res.status(429).json({ error: `daily escalation limit reached (${cap}/day for this post)`, dailyRemaining: 0 });
      }
      const openCount = db.countOpenDecisions(fleet.id);
      if (openCount >= OPEN_QUEUE_LIMIT) {
        return res.status(429).json({ error: `the fleet's open decision queue is full (${OPEN_QUEUE_LIMIT}) — resolve pending items first` });
      }

      const sessionId =
        attribution.task?.sessionId ?? chatHistory.currentSessionId?.() ?? null;

      // 归并检查 (design D5)：同岗位近 7 天的相似 open 项——topicKey 精确命中
      // 或问题归一化文本相同。归并 = 既有项升级次数 +1（审计流水记 merged），
      // 不落新行。不跨岗位、不改问题文本与过期基准。
      const dedupeWindowStart = now - 7 * 86_400_000;
      const similar = db.findSimilarOpenDecision({
        memberId: member.id,
        topicKey: payload.item.topicKey,
        question: payload.item.question,
        sinceMs: dedupeWindowStart,
      });
      if (similar) {
        const mergedItem = db.mergeDecisionEscalation(similar.id, { now, sessionId });
        db.recordEscalation({
          id: `e_${now}_${Math.random().toString(36).slice(2, 8)}`,
          fleetId: fleet.id,
          memberId: member.id,
          decisionId: similar.id,
          merged: 1,
          sourceSessionId: sessionId,
          now,
        });
        return res.status(200).json({
          ok: true,
          merged: true,
          itemId: mergedItem?.id ?? similar.id,
          escalations: mergedItem?.escalations ?? (similar.escalations ?? 0) + 1,
          memberTitle: member.title,
          note: "an open item for this topic already exists — this escalation was merged into it",
        });
      }

      // 委托路由 (design D2/D3)：escalate 时按当次生效策略同步打 route——
      // 规则先行（确定性、可解释），deputy 不参与路由。
      const delegationPolicy = db.getFleetDelegationPolicy(fleet.id);
      // domain 先算，因为它决定路由口径（widen-deputy-to-personal-domains 5.1）：
      //   · 未落域或 ops 域 → 既有类别路由（含三类硬锁 owner）
      //   · 个人事务域 → 按委托状是否真的授予了东西决定，不查 ops 的类别表。
      //     「不可委托」在个人域用额度表达，不按类别——spend 恰恰是最常被委托的。
      const domain = domainFor(db.getPersonalDomainMap(), payload.item.source ?? null);
      const route =
        domain && domain !== "ops"
          ? agentMayHandle(db.getFleetMandatePolicy(fleet.id), domain)
            ? "deputy"
            : "owner"
          : routeForItem(
              { category: payload.item.category, itemType: payload.item.itemType, severity: payload.item.severity },
              delegationPolicy,
            );

      // 个人事务域 (widen-deputy-to-personal-domains 1.4)：来源命中映射则落域，
      // 否则 domain=null——即既有舰队内部车道，category 词汇原样不动。
      // 映射只决定「进哪个域」，能自主到哪一步仍由委托状决定。

      const item = db.appendDecision({
        id: `d_${now}_${Math.random().toString(36).slice(2, 8)}`,
        fleetId: fleet.id,
        memberId: member.id,
        question: payload.item.question,
        options: payload.item.options,
        severity: payload.item.severity,
        suggestedDeadline: payload.item.suggestedDeadline,
        recommendation: payload.item.recommendation,
        sourceSessionId: sessionId,
        submittedAt: now,
        route,
        // object-lens-foundation: the attribution seam already knows the run
        // and turn (turn-token / turn paths); a non-turn path stays NULL.
        runId: attribution.turn?.runId ?? null,
        turnId: attribution.turn?.turnId ?? null,
        category: payload.item.category,
        topicKey: payload.item.topicKey,
        domain,
      });
      db.recordEscalation({
        id: `e_${now}_${Math.random().toString(36).slice(2, 8)}`,
        fleetId: fleet.id,
        memberId: member.id,
        decisionId: item.id,
        merged: 0,
        sourceSessionId: sessionId,
        now,
      });
      // Best-effort out-of-band ping seam (WeChat envelope et al.): mounted
      // by the deployment when a provider exists; absent = in-app badge only.
      try {
        ctx?.fleetDecisionNotifier?.(fleet, item, member);
      } catch { /* best-effort by contract */ }
      // Fleet working memory (add-zhiyu-team-memory): the decision opening is
      // a team fact. Fire-and-forget; capture never surfaces into the path.
      try {
        ctx?.captureFleetFact?.(fleet.id, member.id, "decision-opened", item.question, `严重度 ${item.severity}${route ? `，路由 ${route}` : ""}`);
      } catch { /* capture never surfaces */ }
      res.status(201).json({
        ok: true,
        itemId: item.id,
        memberTitle: member.title,
        queuePosition: openCount + 1,
        dailyRemaining: cap - dailyCount - 1,
        route,
      });
    } catch (err) {
      console.error("[fleets] escalate error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Deputy bridge (add-deputy-decision-delegate) ──────────────────────────
  //
  // 常务岗的工具面（fleet MCP → bridge）：身份归因与 escalate 同构
  // （currentPreset → 岗位），服务端强制授权在这里逐项执行——**闸在代码不在
  // 提示词**。所有路由都要求：归因成功、归因岗位 = 舰队策略的 deputyMemberId。

  // 校验归因岗位是否为本舰队委托策略的 deputy。返回 { fleet, deputy, policy }
  // 或 { error }。
  /**
   * 本舰队的审计官岗位（若有）。验证者坐标取自它的岗，不是请求体——一个自报
   * 的 grader 坐标会让独立性图退回成一句声明。
   */
  function findAuditorMember(db, fleetId) {
    return db.listMembers(fleetId).find((m) => m.targetKind === "auditor") ?? null;
  }

  /**
   * 风险档 (agent-decided-learning-loop D3/5.4)。决策条目本身不声明 risk——
   * 它声明 category / itemType。映射只有两条，其余一律「可回退」：
   *
   *   category ∈ 锁死集 且已被使用者解锁  → publish（高影响，且现在可委托）
   *   锁死集但未解锁                      → 不可委托，走不到代理裁决，无意义
   *   detail.risk 显式声明                → 原样采用（destructive/publish 才算）
   *
   * 传 policy 而不是读全局：解锁状态是**这一次**策略的事实，反事实要不要生成
   * 取决于那一次裁决时该类到底解锁了没有。
   */
  function isNonDowngradableRisk(item, policy) {
    const declared = typeof item?.detail?.risk === "string" ? item.detail.risk : null;
    if (declared) return NON_DOWNGRADABLE.includes(declared);
    const cat = item?.category ?? (item?.itemType === "config-change" ? "config-change" : null);
    return Boolean(cat) && (policy?.unlocked ?? []).includes(cat);
  }

  /**
   * 反事实：一句话写清「如果当时反着判，最坏会怎样」。由裁决方在已有证据上产，
   * 不额外起一次生成调用（它已经在同一轮的取证里）。
   */
  function counterfactualLine(kind, item, choice) {
    const picked = item.options?.find((o) => o.value === choice)?.label ?? choice ?? null;
    return kind === "reject"
      ? `反事实：若本次批准，${String(item.question).slice(0, 80)} 会立即生效且对外可见；驳回是可逆的，批准不是。`
      : `反事实：若本次驳回，代价是「${String(picked ?? "该选项").slice(0, 60)}」延后一轮的等待成本；批准之后要走回滚。`;
  }

  function deputyGuard({ db, attribution }) {
    if (attribution.kind === "none" || attribution.kind === "ambiguous") {
      return { error: attribution.error || "deputy identity could not be attributed", status: 409 };
    }
    const deputy = db.getMember(attribution.memberId);
    if (!deputy) return { error: "the attributed post no longer exists", status: 409 };
    const fleet = db.getFleet(deputy.fleetId);
    if (!fleet) return { error: "the deputy's fleet no longer exists", status: 409 };
    const policy = db.getFleetDelegationPolicy(fleet.id);
    if (!policy.enabled || policy.deputyMemberId !== deputy.id) {
      return { error: "this post is not the fleet's delegated deputy", status: 403 };
    }
    return { fleet, deputy, policy };
  }

  // 审计官归属闸（2026-11-10）：与 deputyGuard 同形。调用方必须被归因为某个岗位，
  // 且那个岗位的承载类型是 auditor —— 审计官的结论由它自己的回合提交，不是主人代发。
  function auditorGuard({ db, attribution }) {
    if (attribution.kind === "none" || attribution.kind === "ambiguous") {
      return { error: attribution.error || "auditor identity could not be attributed", status: 409 };
    }
    const auditor = db.getMember(attribution.memberId);
    if (!auditor) return { error: "the attributed post no longer exists", status: 409 };
    if (auditor.targetKind !== "auditor") {
      return { error: "this post is not an auditor post", status: 403 };
    }
    const fleet = db.getFleet(auditor.fleetId);
    if (!fleet) return { error: "the auditor's fleet no longer exists", status: 409 };
    return { fleet, auditor };
  }

  // 审计官提交结论（桥面，供 auditor_submit_verdict 工具调用）。
  // 与上面 owner 直调的 /:id/decisions/:itemId/auditor 并存：那条是主人在控制台
  // 手动记录结论，这条是审计官从自己回合里提交。
  router.post("/auditor/verdict", (req, res) => {
    try {
      const db = getFleetDatabase();
      const personaMembers = [];
      for (const f of db.listFleets()) {
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        // 自报身份是第一优先级（fix-deputy-attribution-self-report）：委托是逐舰队的，
        // 九支舰队的常务节奏会重叠，「此刻只有一个舰队回合在飞」从来不是这些路由成立的前提。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
        rosterPresetId,
      });
      const guard = auditorGuard({ db, attribution });
      if (guard.error) return res.status(guard.status).json({ error: guard.error });
      const { fleet } = guard;

      const { itemId, verdict, note } = req.body ?? {};
      if (!isVerdict(verdict)) {
        return res.status(400).json({ error: `verdict must be one of ${Object.values(AUDITOR_VERDICTS).join("|")}` });
      }
      const item = db.getDecision(itemId);
      if (!item || item.fleetId !== fleet.id) return res.status(404).json({ error: "Decision not found" });
      if (item.state !== "open") return res.status(409).json({ error: `already ${item.state}` });
      const reason = typeof note === "string" ? note.slice(0, 2000) : null;
      if (verdict === AUDITOR_VERDICTS.DISSENT && !reason) {
        return res.status(400).json({ error: "a dissent must carry its reason" });
      }
      const patch = { auditorVerdict: verdict, auditorNote: reason };
      if (verdict === AUDITOR_VERDICTS.BLOCK) patch.route = "owner";
      // 验证者坐标 (agent-decided-learning-loop 4.2)。审计官的工具面由服务端派生
      // （lib/auditor-tool-face.js），它看不到提案者的推荐结论 ⇒ `blind: true` 是
      // 结构事实，不是自报。模型取服务端观测值：自报的模型会让「换个模型复核」
      // 变成一句声明，而独立性图比较的正是这两列。
      const auditor = guard.auditor ?? findAuditorMember(db, fleet.id);
      const auditorModel = auditor ? ctx?.fleetTurnLedger?.observedModelFor?.(auditor.id) ?? null : null;
      const previousDetail = item.detail ?? {};
      patch.detail = {
        ...previousDetail,
        chain: {
          ...(previousDetail.chain ?? {}),
          grader: auditor ? agentCoord(fleet.id, auditor.id) : null,
          graderModel: auditorModel ?? null,
        },
      };
      const updated = db.transitionDecision(itemId, "open", patch);
      if (!updated) return res.status(409).json({ error: "first resolution wins" });
      res.json({ ok: true, item: updated });
    } catch (err) {
      console.error("[fleets] auditor verdict (bridge) error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 策略里的「裁决所用模型」落到常务岗这个岗位的 model 字段上——策略是声明，
  // 岗位 model 才是回合实际解析链的第一跳（fleetModelFor → resolveModelChain）。
  // 不这样做 policy.model 就是一只没接线的旋钮：存了、看得见、不影响任何行为。
  // 声明为空则清掉岗位 model，回到继承（舰队默认 → cell 默认）。
  function applyDeputyModel(db, fleetId, policy, meta = null) {
    const deputyId = policy?.deputyMemberId;
    if (!deputyId) return null;
    const member = db.getMember(deputyId);
    if (!member || member.fleetId !== fleetId) return null;
    const next = typeof policy.model === "string" && policy.model ? policy.model : null;
    if ((member.model ?? null) === next) return member;
    db.updateMember(deputyId, { model: next }, meta);
    return db.getMember(deputyId);
  }

  // Deputy 队列：route=deputy 的 open 项 + 每项的来源岗位上下文（标题/状态/
  // 近期报数摘要）与同类判例（按**等级**取，不按签字人身份取——
  // agent-decided-learning-loop 3.1）。
  router.post("/deputy/queue", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const personaMembers = [];
      for (const f of db.listFleets()) {
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        // 自报身份是第一优先级（fix-deputy-attribution-self-report）：委托是逐舰队的，
        // 九支舰队的常务节奏会重叠，「此刻只有一个舰队回合在飞」从来不是这些路由成立的前提。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
        rosterPresetId,
      });
      const guard = deputyGuard({ db, attribution });
      // Auditor read lane (openspec: add-personal-staff-fleet 3b.2, policy in
      // lib/agent-authorization.js). The tool-face whitelist always allowed an
      // auditor to hold `decision_queue`, but this guard refused it with 403 —
      // two口径 disagreeing about the same post. Reading a queue is not acting
      // on it: `decision_resolve` keeps its own deputy-only guard regardless.
      //
      // Configurable because the opposite reading is defensible (an auditor that
      // sees pending decisions could be lobbied by its own fleet), so an
      // operator turns it off with one key instead of a code change.
      let effective = guard;
      if (guard.error && guard.status === 403 && auditorMayReadDeputyQueue(dbModule)) {
        const auditor = auditorGuard({ db, attribution });
        if (!auditor.error) effective = { fleet: auditor.fleet, policy: db.getFleetDelegationPolicy(auditor.fleet.id), auditor: true };
      }
      if (effective.error) return res.status(effective.status).json({ error: effective.error });
      const { fleet, policy } = effective;
      db.expireOpenDecisions(fleet.id, { now: Date.now() });
      const items = db.listDecisions({ fleetId: fleet.id, state: "open", route: ["deputy", "deputy-triage"] });
      const memberOf = (id) => db.getMember(id);
      const queue = items.map((item) => {
        const m = memberOf(item.memberId);
        const recent = m ? db.listReports(m.id, { limit: 1 }) : [];
        // 判例：同一岗位/同类别过往的**可引用等级**裁决。等级集合见
        // citationGrades（两个主人级 + 两个 agent 独立级）。`agent-self` 永不
        // 出现：代理给自己背书回喂后会越来越同意自己，而记录看起来像独立判断
        // ——这正是原先 deputy-ruled 不可引用的理由，换成坐标后仍然成立。
        const precedents = db
          .listCitablePrecedents({ fleetId: fleet.id, memberId: item.memberId, limit: 3 })
          .map((d) => ({
            id: d.id,
            question: d.question,
            resolution: d.resolution,
            resolvedAt: d.resolvedAt,
            grade: d.precedentGrade,
          }));
        return {
          id: item.id,
          question: item.question,
          options: item.options,
          severity: item.severity,
          category: item.category,
          submittedAt: item.submittedAt,
          escalations: item.escalations ?? 0,
          member: m ? { id: m.id, title: m.title, status: m.status ?? null } : { id: item.memberId, title: null },
          recentReport: recent[0]?.summary?.slice(0, 300) ?? null,
          // `detail` rides the queue as of 2026-11-10: the submitter's own
          // evidence (steps, tool, attributed cause) is what makes a ruling
          // reviewable, and operator annotations land here too. Omitting it
          // meant the deputy could only rule on the headline question — the
          // same "write point ≠ read face" gap this project keeps fixing.
          detail: item.detail ?? null,
          precedents,
          // 处置方式（fix-triage-lane-has-no-consumer）：分诊档只做归并/跟踪/上报，
          // 不产出裁决。标在每条上，代理就不必靠试错分辨——此前它拿分诊项去
          // decision_resolve，撞 403 后按纪律退避重试，白烧回合预算。
          disposition: item.route === "deputy-triage" ? "triage" : "rule",
        };
      });
      res.json({
        fleet: { id: fleet.id, name: fleet.name },
        policy: { maxSeverity: policy.maxSeverity, dailyBudget: policy.dailyBudget, routes: policy.routes },
        queue,
        ruleCount: queue.filter((q) => q.disposition === "rule").length,
        triageCount: queue.filter((q) => q.disposition === "triage").length,
      });
    } catch (err) {
      console.error("[fleets] deputy queue error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Deputy 裁决：approve/reject + 依据。强制授权逐项校验——顺序：deputy 身份
  // → 条目 route=deputy → 类别硬闸 → severity 上限 → 日预算。裁决落
  // resolved_by=deputy + 模型 + 依据，走既有 approved/rejected 管线送达。
  router.post("/deputy/resolve", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const personaMembers = [];
      for (const f of db.listFleets()) {
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        // 自报身份是第一优先级（fix-deputy-attribution-self-report）：委托是逐舰队的，
        // 九支舰队的常务节奏会重叠，「此刻只有一个舰队回合在飞」从来不是这些路由成立的前提。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
        rosterPresetId,
      });
      const guard = deputyGuard({ db, attribution });
      if (guard.error) return res.status(guard.status).json({ error: guard.error });
      const { fleet, deputy, policy } = guard;

      const { itemId, kind, choice, note, evidence, verdictRef } = req.body ?? {};
      if (!["approve", "reject"].includes(kind)) {
        return res.status(400).json({ error: "kind must be approve or reject (amend is owner-only)" });
      }
      const item = db.getDecision(itemId);
      if (!item || item.fleetId !== fleet.id) return res.status(404).json({ error: "Decision not found" });
      if (item.state !== "open") return res.status(409).json({ error: `already ${item.state}` });
      if (item.route === "deputy-triage") {
        // 分诊档不可裁决（fix-triage-lane-has-no-consumer）。话术要指向那条真出口：
        // 复用「beyond delegation mandate」会让模型以为是自己越权，接着换参数重试。
        return res.status(409).json({
          error:
            "this item is on the triage lane (deputy-triage) — it is for merging/tracking, not for a ruling. " +
            "Use decision_escalate_to_owner to hand it to the owner with your analysis.",
          code: "TRIAGE_NOT_RULABLE",
        });
      }
      if (item.route !== "deputy") {
        return res.status(403).json({ error: "beyond delegation mandate — this item is routed to the owner" });
      }
      const category = item.category ?? "routine-ops";
      const route = policy.routes[category] ?? policy.routes.default;
      if (route !== "deputy") {
        return res.status(403).json({ error: `beyond delegation mandate — category '${category}' is routed to ${route}` });
      }
      if ((SEVERITY_RANK[item.severity] ?? 1) > (SEVERITY_RANK[policy.maxSeverity] ?? 1)) {
        return res.status(403).json({ error: `beyond delegation mandate — severity ${item.severity} exceeds the policy cap (${policy.maxSeverity})` });
      }
      const dayStart = new Date(Date.now());
      dayStart.setHours(0, 0, 0, 0);
      const ruled = db
        .listDecisions({ fleetId: fleet.id })
        .filter(
          (d) =>
            // Both the coordinate form and the historical literal count as an
            // agent ruling — a budget that silently stopped counting after the
            // shape change would read as "the daily cap was never reached".
            isAgentRuling(d.resolvedBy) &&
            (d.resolvedAt ?? 0) > dayStart.getTime() &&
            // 分诊不消耗裁决预算（fix-triage-lane-has-no-consumer）。上面那道闸
            // 已经让分诊项无法被裁，这里再排一次是把不变量写在读处，而不是靠
            // 另一处的写闸兜着——数据被带外改过时预算口径不会跟着漂。
            d.route !== "deputy-triage",
        ).length;
      if (ruled >= policy.dailyBudget) {
        return res.status(429).json({ error: `deputy daily ruling budget reached (${policy.dailyBudget}/day) — remaining items roll to the owner` });
      }
      const resolution = validateResolution(kind, { choice, note }, item);
      if (!resolution.ok) return res.status(400).json({ error: resolution.error });
      resolution.resolution.by = `deputy:${deputy.title ?? deputy.id}`;
      resolution.resolution.at = Date.now();

      // 裁决所用模型 SHALL 由服务端取（spec「裁决携带身份与依据」）：读本回合
      // 子进程自己发出的 request/header，而不是请求体自报，也不是声明的
      // 模型链（后者会 out-of-band 漂移）。取不到就如实留空，不猜。
      const rulingModel = ctx?.fleetTurnLedger?.observedModelFor?.(deputy.id) ?? null;

      // 签名链 (agent-decided-learning-loop 4.1)：席位是坐标不是角色词。
      // `resolved_by = "deputy"` 说的是「图上哪个位置」，不是「哪个岗」——两支舰队的
      // 常务岗在记录里本来分不开，而独立性图比较的正是坐标。
      const deciderCoord = agentCoord(fleet.id, deputy.id) ?? "deputy";
      // 提案者是**这条事项**来自哪个岗位。它是服务端已持有的事实（条目自己的
      // member_id），不是请求体自报——自报的坐标会让图变成一句声明。
      const proposerCoord = item.memberId ? agentCoord(fleet.id, item.memberId) : null;
      // 验证者：本条目已有的审计官结论（若有）。审计官坐标来自它在舰队里的岗，
      // 不是请求体。
      const graderMember = item.auditorVerdict ? findAuditorMember(db, fleet.id) : null;
      const graderCoord = graderMember ? agentCoord(fleet.id, graderMember.id) : null;
      const graderModel = graderMember
        ? ctx?.fleetTurnLedger?.observedModelFor?.(graderMember.id) ?? null
        : null;

      const ruled_ = classifyRuling({
        proposer: proposerCoord,
        decider: deciderCoord,
        grader: graderCoord,
        deciderModel: rulingModel,
        graderModel,
        // Blindness rides the VERDICT (agent-decided-learning-loop 5.2): the
        // auditor's tool face is server-derived and carries no decision
        // queue / no proposer recommendation (lib/auditor-tool-face.js), so a
        // verdict it actually submitted was produced without sight of the
        // recommendation — that is what makes it a check rather than an echo.
        // A grader seat with no verdict has done nothing yet, so it stays
        // non-blind and the ruling lands at `-unverified`.
        blind: Boolean(item.auditorVerdict),
      });

      // 授权口径 (agent-decided-learning-loop 5.3)：**裁决动作仍由上面六道闸授权**，
      // 独立性这里不拦裁决——它决定的是等级与能否被引用。两者分开是刻意的：
      // 危险从来不是「agent 做了裁决」，而是「agent 的裁决成为它自己下一次的依据」。
      // 所以一个自裁仍然会落库（它是事实），只是落成 agent-self、不进判例集。
      // 把独立性写成裁决的前置闸会顺手干掉「岗位上报自己的事项、常务岗裁决」
      // 这条每天都在走的正常链路。

      const updated = db.transitionDecision(itemId, "open", {
        state: kind === "reject" ? "rejected" : "approved",
        resolution: resolution.resolution,
        resolvedAt: Date.now(),
        resolvedBy: deciderCoord,
        resolvedByModel: rulingModel ? String(rulingModel).slice(0, 120) : null,
        // 携带判定引用而非自由文本 (bind-decision-verdict-ref-and-turn-artifacts §1)。
        // 带 `verdictRef` 时存可解析 JSON（结论标识 + 尺子 digest + 结局 + 说明）；
        // 不带时逐字节存原文本——常务岗凭判例/事实自裁的既有行为零变化。
        rulingEvidence: buildRulingEvidence({ verdictRef, evidence }),
        // 等级由图判定，不看代理自报、也不看主体身份字样。
        precedentGrade: ruled_.grade,
        // 撤销窗 (5.4)：使用者解锁的高影响类别由代理裁决时，生效即可撤销一段
        // 时间。未解锁的类别永远路由 owner、走不到这里；能到这里而没解锁，说明
        // 策略在裁决后变了——那种情况按「不可撤销」处理，宁可少给一个窗口也不
        // 假装可回退。窗口长度来自策略本身，不是常量。
        ...(policy.unlocked?.includes(item.category) && Number.isFinite(policy.revokeWindowMinutes)
          ? { revocableUntil: Date.now() + policy.revokeWindowMinutes * 60_000 }
          : {}),
        // 整条链落 detail（4.1/4.3）：省略与空值可区分——counterfactual 只在
        // 不可降级档出现，其余档位这个键根本不写。
        detail: {
          ...(item.detail ?? {}),
          chain: {
            proposer: proposerCoord,
            decider: deciderCoord,
            grader: graderCoord,
            deciderModel: rulingModel ?? null,
            graderModel: graderModel ?? null,
            independence: ruled_.independence,
          },
          ...(isNonDowngradableRisk(item, policy)
            ? { counterfactual: counterfactualLine(kind, item, choice) }
            : {}),
        },
      });
      if (!updated) return res.status(409).json({ error: "first resolution wins — another decision just landed" });
      // 记忆镜像 (design D7 写侧)：代理裁决即时进主人记忆 reference 层——
      // 主人能在记忆里查证"常务岗判了什么、依据是什么"。fire-and-forget，
      // 失败降级不影响裁决本身（裁决已落审计）。
      try {
        const ownerEmail = fleet.ownerEmail ?? fleet.owner_email ?? null;
        if (ownerEmail) {
          const cli = await memoryRefClientFor(process.env, ownerEmail).catch(() => null);
          if (cli) {
            const label = item.options.find((o) => o.value === choice)?.label ?? choice ?? "";
            cli.writeReference({
              title: `常务岗裁决 · ${updated.memberId} · ${kind === "reject" ? "驳回" : "批准"}`,
              summary: `${String(item.question).slice(0, 120)} → ${kind === "reject" ? "驳回" : label}${evidence ? `（依据：${String(evidence).slice(0, 120)}）` : ""}`,
              source_ref: `decision:${fleet.id}:${item.id}`,
              slug: memoryRefSlug(`deputy-ruling-${item.id}`),
              tier: "draft",
            }).catch((e) => console.warn(`[fleet-memory] deputy ruling mirror failed (degrade open): ${e?.message || e}`));
          }
        }
      } catch (e) {
        console.warn(`[fleet-memory] deputy ruling mirror failed (degrade open): ${e?.message || e}`);
      }
      res.json({ ok: true, decision: updated });
    } catch (err) {
      console.error("[fleets] deputy resolve error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Deputy 上报：判不了的条目转路由 owner 并携带分析——强判比不判糟。
  router.post("/deputy/escalate-to-owner", async (req, res) => {
    try {
      const db = getFleetDatabase();
      const personaMembers = [];
      for (const f of db.listFleets()) {
        if (f.state === "archived") continue;
        for (const m of db.listMembers(f.id)) {
          if (isAttributableTargetKind(m.targetKind)) personaMembers.push(m);
        }
      }
      const attribution = resolveAttribution({
        currentPreset: ctx?.currentPreset ?? null,
        runningTasks: cron.listJobs(),
        openTurns: openTurns(),
        personaMembers,
        // 自报身份是第一优先级（fix-deputy-attribution-self-report）：委托是逐舰队的，
        // 九支舰队的常务节奏会重叠，「此刻只有一个舰队回合在飞」从来不是这些路由成立的前提。
        selfIdentity: req.body?.selfIdentity ?? null,
        turnToken: req.body?.turnToken ?? null,
        turnByToken,
        rosterPresetId,
      });
      const guard = deputyGuard({ db, attribution });
      if (guard.error) return res.status(guard.status).json({ error: guard.error });
      const { fleet } = guard;
      const { itemId, analysis } = req.body ?? {};
      const item = db.getDecision(itemId);
      if (!item || item.fleetId !== fleet.id) return res.status(404).json({ error: "Decision not found" });
      // 分诊档（deputy-triage）的**唯一出口**就是上报（fix-triage-lane-has-no-consumer 后续）：
      // 它不可裁决，所以「归并/跟踪/上报」里的上报必须对它开放，否则分诊档成了一个
      // 只能看、不能处置的车道。实测 2026-11-13 17:25 本体建设舰队那一轮：模型正确识别
      // 了 TRIAGE ONLY、没有硬裁，但两次 escalate 都被这条闸拒（话术是
      // 「only open deputy-routed items can be escalated」），只能退回报数——两单原地不动。
      if (item.state !== "open" || (item.route !== "deputy" && item.route !== "deputy-triage")) {
        return res.status(409).json({ error: "only open deputy-routed or triage items can be escalated to the owner" });
      }
      const detail = {
        ...(item.detail ?? {}),
        deputyAnalysis: {
          at: Date.now(),
          analysis: typeof analysis === "string" ? analysis.slice(0, 2000) : null,
        },
      };
      const updated = db.transitionDecision(itemId, "open", { detail });
      if (!updated) return res.status(409).json({ error: "concurrent change — reload and retry" });
      const routed = db.setDecisionRoute(itemId, "owner");
      res.json({ ok: true, decision: routed ?? updated });
    } catch (err) {
      console.error("[fleets] deputy escalate-to-owner error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 存量 triage (design D5 / 角标口径迁移)：发布委托功能时对既有 open 项做
  // 一次性重路由——按当次策略给每项算 route，并把同岗位同主题的重复项归并
  // 到最早一条。幂等：第二次调用不再产生变化（已归并的项 escalations>0 且
  // 状态不变，已路由的项 route 相同）。
  //
  // 返回 {scanned, rerouted, merged}。
  router.post("/:id/decisions/triage", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const fleet = owned.fleet;
      const policy = db.getFleetDelegationPolicy(fleet.id);
      const open = db.listDecisions({ fleetId: fleet.id, state: "open" });
      let rerouted = 0;
      let merged = 0;
      const seen = new Map(); // `${memberId}::${topic}` -> 最早条目
      // 按提交时间升序：最早的条目是归并的落点。
      for (const item of [...open].sort((a, b) => (a.submittedAt ?? 0) - (b.submittedAt ?? 0))) {
        const route = routeForItem(
          { category: item.category, itemType: item.itemType, severity: item.severity },
          policy,
        );
        if (route !== item.route) {
          db.setDecisionRoute(item.id, route);
          rerouted += 1;
        }
        // 归并键：优先提交方声明的 topicKey，否则问题归一化文本。
        const key = `${item.memberId}::${item.topicKey ?? normalizeQuestion(item.question) ?? item.id}`;
        const first = seen.get(key);
        if (!first) {
          seen.set(key, item.id);
          continue;
        }
        const mergedItem = db.mergeDecisionEscalation(first, { now: Date.now() });
        if (mergedItem) {
          db.transitionDecision(item.id, "open", {
            state: "expired",
            resolution: { kind: "dedup", note: `merged into ${first}`, by: null, at: Date.now() },
          });
          merged += 1;
        }
      }
      res.json({ scanned: open.length, rerouted, merged, policy });
    } catch (err) {
      console.error("[fleets] decision triage error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 主人收回委托：route=deputy 的 open 条目转回 owner（design：主人可随时
  // 收回；deputy 队列随之移除）。
  // 就绪检查（2026-11-10）：七个开关分散在三处，配错的表现是「代理很安静」——
  // 和「没配好」一模一样。这个端点把「安静」拆成一句可读结论 + 每条修法。
  // 只读，不改任何状态。
  router.get("/personal-agent/readiness", async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      const fleetId = req.query.fleetId ? String(req.query.fleetId) : null;
      if (fleetId && !requireOwnedFleetId(req, res, fleetId)) return;
      const mandate = fleetId ? db.getFleetMandatePolicy(fleetId) : db.getCellMandatePolicy();

      const fleets = fleetId ? [{ id: fleetId }] : db.listFleets({ ownerEmail: user.email }).filter((f) => f.state !== "archived");
      const hasAuditor = fleets.some((f) =>
        (db.listMembers?.(f.id) ?? []).some((m) => m.targetKind === "auditor"),
      );

      const consistency = {};
      for (const d of Object.keys(mandate?.domains ?? {})) {
        consistency[d] = fleetId ? db.decisionConsistency({ fleetId, domain: d }) : db.decisionConsistency({ domain: d, ownerEmail: user.email });
      }
      const precedents = fleets.reduce(
        (n, f) => n + (db.listCitablePrecedents?.({ fleetId: f.id, limit: 500 }) ?? []).length,
        0,
      );

      // 裁决通道真探一次（fix-disclosure-gate-reachability D4）：凭据非空 ≠ 通道能答。
      // 2.5s 超时、失败一律 false —— 体检不能自己变成慢接口，也不能把「没探到」读成「通」。
      const verdict = await probeMandateVerdict({
        url: process.env.MANDATE_VERDICT_URL,
        token: process.env.MANDATE_VERDICT_TOKEN,
        owner: user.email,
      });

      const result = assessPersonalAgent({
        mandate,
        domainMap: db.getPersonalDomainMap(),
        hasAuditor,
        verdictTokenConfigured: Boolean(String(process.env.MANDATE_VERDICT_TOKEN ?? "").trim()),
        verdictReachable: verdict.reachable === true,
        citablePrecedents: precedents,
        levelSamples: db.outboundLevelSamples(),
        consistency,
      });
      res.json(result);
    } catch (err) {
      console.error("[fleets] personal agent readiness error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 判例候选 (widen-deputy-to-personal-domains 4.x)。候选**永不直接生效**：
  // 提议只落候选，只有主人能批准。被拒的候选连同理由保留下来，审计官上下文
  // 会读到它——否则同一条候选会被反复提上来，白烧人一次审阅。
  router.get("/:id/precedent-candidates", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const status = typeof req.query.status === "string" ? req.query.status : null;
      res.json({
        candidates: db.listPrecedentCandidates({ fleetId: owned.fleet.id, status }),
        approved: db.listApprovedPrecedentRules({ fleetId: owned.fleet.id }),
        rejections: db.listPrecedentRejections({ fleetId: owned.fleet.id }),
      });
    } catch (err) {
      console.error("[fleets] precedent candidates read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/precedent-candidates", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const checked = validateRule(req.body?.ruleText);
      if (!checked.ok) return res.status(400).json({ error: checked.error });
      const domain = typeof req.body?.domain === "string" ? req.body.domain : null;
      const result = db.proposePrecedentCandidate({
        fleetId: owned.fleet.id,
        domain,
        ruleText: checked.rule,
        sourceDecisionId: typeof req.body?.sourceDecisionId === "string" ? req.body.sourceDecisionId : null,
      });
      if (!result.ok) {
        // 重复不是错误——把既有那条（含拒绝理由）交回去，代理才知道别再提。
        return res.status(result.code === "duplicate" ? 200 : 400).json({
          ok: false,
          code: result.code ?? "invalid",
          existing: result.existing ?? null,
          error: result.error ?? "this rule was already proposed",
        });
      }
      res.json({ ok: true, candidate: result.candidate });
    } catch (err) {
      console.error("[fleets] precedent propose error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/precedent-candidates/:candidateId/:op", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const { candidateId, op } = req.params;
      if (op !== "approve" && op !== "reject") {
        return res.status(400).json({ error: "op must be approve or reject" });
      }
      const db = getFleetDatabase();
      const existing = db.getPrecedentCandidate(candidateId);
      if (!existing || existing.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "candidate not found" });
      }
      const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 1000) : null;
      if (op === "reject" && !reason) {
        return res.status(400).json({ error: "a rejection must carry its reason" });
      }
      const result = db.decidePrecedentCandidate(candidateId, {
        approve: op === "approve",
        by: owned.user?.email ?? "owner",
        reason,
      });
      if (!result.ok) return res.status(409).json({ error: result.error });
      res.json({ ok: true, candidate: result.candidate });
    } catch (err) {
      console.error("[fleets] precedent decide error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 审计官结论 (widen-deputy-to-personal-domains 3.4)。三态里只有 block 改变
  // 终局：条目不执行、转路由主人并保持 open。dissent 是「有异议但放行」——
  // 动作照原模式走，异议留痕。agree 什么都不改。
  //
  // 归属校验与 deputy 同款：调用方必须是被归因为本舰队审计官的那个岗位。
  router.post("/:id/decisions/:itemId/auditor", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const { itemId } = req.params;
      const verdict = req.body?.verdict;
      if (!isVerdict(verdict)) {
        return res.status(400).json({ error: `verdict must be one of ${Object.values(AUDITOR_VERDICTS).join("|")}` });
      }
      const item = db.getDecision(itemId);
      if (!item || item.fleetId !== owned.fleet.id) return res.status(404).json({ error: "Decision not found" });
      if (item.state !== "open") return res.status(409).json({ error: `already ${item.state}` });
      const note = typeof req.body?.note === "string" ? req.body.note.slice(0, 2000) : null;
      if (verdict === AUDITOR_VERDICTS.DISSENT && !note) {
        return res.status(400).json({ error: "a dissent must carry its reason" });
      }

      const patch = { auditorVerdict: verdict, auditorNote: note };
      if (verdict === AUDITOR_VERDICTS.BLOCK) {
        // 阻断即改变终局：回主人队列，保持 open。
        patch.route = "owner";
      }
      const updated = db.transitionDecision(itemId, "open", patch);
      if (!updated) return res.status(409).json({ error: "first resolution wins" });
      res.json({ ok: true, item: updated });
    } catch (err) {
      console.error("[fleets] auditor verdict error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/decisions/:itemId/recall", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const item = db.getDecision(req.params.itemId);
      if (!item || item.fleetId !== owned.fleet.id) return res.status(404).json({ error: "Decision not found" });
      if (item.state !== "open" || item.route !== "deputy") {
        return res.status(409).json({ error: "only open deputy-routed items can be recalled" });
      }
      const updated = db.setDecisionRoute(item.id, "owner");
      res.json({ decision: updated });
    } catch (err) {
      console.error("[fleets] decision recall error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 撤销窗内撤销 (agent-decided-learning-loop 5.4)。这是「已生效之后取消」，
  // 与上面的 recall（裁决**之前**把条目从常务岗手里拿回来）不是一件事，所以
  // 独立端点、独立语义。
  //
  // 三条不变量：
  //   · 原裁决记录不改写——撤销是**另一条**事实（revoked_at），不是回滚历史；
  //   · 未到期才可撤，过期如实拒绝（不假装还能撤）；
  //   · 只认「被裁决过」的条目：open 的没有可撤的结论，delivered 的已执行。
  router.post("/:id/decisions/:itemId/revoke", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const item = db.getDecision(req.params.itemId);
      if (!item || item.fleetId !== owned.fleet.id) return res.status(404).json({ error: "Decision not found" });
      if (item.revokedAt) return res.status(409).json({ error: "already revoked", revokedAt: item.revokedAt });
      if (!item.revocableUntil) {
        return res.status(409).json({
          error: "this ruling is not revocable — only rulings on a user-unlocked category carry a revoke window",
          code: "NOT_REVOCABLE",
        });
      }
      const now = Date.now();
      if (item.revocableUntil <= now) {
        return res.status(409).json({ error: "revoke window closed — the ruling is now final", code: "WINDOW_CLOSED" });
      }
      if (item.state !== "approved" && item.state !== "rejected") {
        return res.status(409).json({ error: `only a landed ruling can be revoked (state: ${item.state})` });
      }
      const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 2000) : null;
      const updated = db.transitionDecision(item.id, item.state, {
        revokedAt: now,
        // 撤销不是把状态改回 open（那会让条目重新进入队列、看起来像没发生）。
        // 保持原终局，另标 revoked；下游读面按 revokedAt 判定「这条不再作数」。
        detail: { ...(item.detail ?? {}), revocation: { at: now, by: resolveUser(req)?.email ?? null, reason } },
      });
      if (!updated) return res.status(409).json({ error: "concurrent change — reload and retry" });
      try {
        ctx?.broadcast?.({ type: "decision_revoked", fleetId: owned.fleet.id, decisionId: item.id, at: now });
      } catch {
        /* broadcast is best-effort; the row is the fact */
      }
      res.json({ decision: updated });
    } catch (err) {
      console.error("[fleets] decision revoke error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 委托策略设置面 (design：cell 默认 + 舰队覆写)。读 = 生效合并结果（+
  // cell 默认与覆写原文）；写 = 各自一路。高风险类别（config-change/hr/spend）
  // 的委托路由 SHALL 被归一化硬闸覆盖——写进来也会被归一成 owner。
  router.get("/delegation-policy", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      const cellDefault = db.getCellSetting("delegationPolicy");
      const fleetId = req.query.fleetId ? String(req.query.fleetId) : null;
      if (fleetId && !requireOwnedFleetId(req, res, fleetId)) return;
      const override = fleetId ? db.getFleetDelegationPolicyRaw(fleetId) : null;
      const effective = fleetId ? db.getFleetDelegationPolicy(fleetId) : normalizeDelegationPolicy(cellDefault, null);
      // Mandate view of the same blob (add-personal-mandate 2.4): the legacy
      // fields above are unchanged; `mandate` adds the per-domain dimensions.
      // Unconfigured domains resolve to `advise` with zero quota.
      const mandate = fleetId ? db.getFleetMandatePolicy(fleetId) : db.getCellMandatePolicy();
      // 放量所需的证据面（6.2）：每域的一致率与样本量。没有这个数字，主人
      // 只能凭感觉决定要不要升到「先做后报」。
      const consistencyByDomain = {};
      for (const d of Object.keys(mandate.domains ?? {})) {
        consistencyByDomain[d] = fleetId
          ? db.decisionConsistency({ fleetId, domain: d })
          : db.decisionConsistency({ domain: d, ownerEmail: user.email });
      }
      res.json({
        cellDefault: cellDefault ?? null,
        override,
        effective,
        mandate,
        domainMap: db.getPersonalDomainMap(),
        consistency: consistencyByDomain,
        // 层级样本（5.1/6.4）：放量按层级判，界面必须能说清「缺哪一层」。
        levelSamples: db.outboundLevelSamples(),
      });
    } catch (err) {
      console.error("[fleets] delegation policy read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.put("/delegation-policy", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      // 授权边界的写入口只认真人 (agent-decided-learning-loop 5.4)。
      // 这条策略决定「代理能替主人决定什么」——让代理自己改它，就是把
      // 「谁授权谁」交回给被授权者。内部桥接身份（fleet-bridge 等）在别的
      // 路由上是被信任的，但本路由不在 FLEET_BRIDGE_PATHS 里，且这里再挡一次：
      // 两份防护是刻意的，因为这条一旦漏，别的都白做。
      if (user.internal) {
        return res.status(403).json({
          error: "delegation policy is the user's own trust decision — an agent cannot widen its own authority",
          code: "SELF_GRANT_FORBIDDEN",
        });
      }
      const db = getFleetDatabase();
      const body = req.body ?? {};
      // 归一化即硬闸：routes 里的 config-change/hr/spend 会被强制归一为 owner
      // （normalizeRoutes），无需在此逐项拒绝。
      const scope = body.scope === "fleet" && body.fleetId ? "fleet" : "cell";
      // Only a fleet-scoped write may name a fleet; a cell-scoped body that
      // happens to carry fleetId must not read/write that fleet (a response
      // built from an unvalidated body.fleetId was an unauthorized read).
      const scopeFleetId = scope === "fleet" ? String(body.fleetId) : null;
      if (scopeFleetId && !requireOwnedFleetId(req, res, scopeFleetId)) return;
      if (!scopeFleetId && !requireCellOperator(req, res)) return;
      if (body.domainMap !== undefined) {
        // 事项接入开关（widen-deputy-to-personal-domains 6.1）。未知名/未知域由
        // 归一化整条拒绝——半截配置看起来像「开了但没生效」。
        const written = db.setPersonalDomainMap(body.domainMap);
        if (written === null) {
          return res.status(400).json({ error: "invalid domain map: unknown source or domain" });
        }
        return res.json({ ok: true, scope, domainMap: written });
      }
      if (body.mandate !== undefined) {
        // Mandate write path (add-personal-mandate): the value is the RAW
        // declaration. Unknown domain names are rejected here rather than
        // stored-and-ignored, and a null is a 400 rather than a silent reset.
        if (body.mandate === null) return res.status(400).json({ error: "mandate must be an object (omit it to leave unchanged)" });
        const written = scopeFleetId
          ? db.setFleetMandatePolicy(scopeFleetId, body.mandate)
          : db.setCellMandatePolicy(body.mandate);
        if (written === null) {
          return res.status(400).json({ error: "invalid mandate: unknown domain or malformed policy" });
        }
        if (scopeFleetId) applyDeputyModel(db, scopeFleetId, db.getFleetDelegationPolicy(scopeFleetId));
        const effectiveMandate = scopeFleetId ? db.getFleetMandatePolicy(scopeFleetId) : db.getCellMandatePolicy();
        return res.json({ ok: true, scope, mandate: effectiveMandate });
      }
      // 解锁必须带撤销窗 (5.4)：规格是 SHALL，所以在这里拒绝而不是靠归一化
      // 静默降级——一次「看起来解锁了、其实没解锁」的写入比直接报错更难查。
      const nextUnlocked = Array.isArray(body.policy?.unlocked) ? body.policy.unlocked.filter((c) => LOCKED_BY_DEFAULT_CATEGORIES.includes(c)) : [];
      if (nextUnlocked.length > 0) {
        const win = body.policy?.revokeWindowMinutes;
        if (!Number.isFinite(win) || win < REVOKE_WINDOW_MIN || win > REVOKE_WINDOW_MAX) {
          return res.status(400).json({
            error: `unlocking ${nextUnlocked.join(", ")} requires a revoke window of ${REVOKE_WINDOW_MIN}–${REVOKE_WINDOW_MAX} minutes — an irreversible action with no undo is exactly what the window exists to prevent`,
            code: "UNLOCK_REQUIRES_REVOKE_WINDOW",
          });
        }
      }
      if (scopeFleetId) {
        db.setFleetDelegationPolicy(scopeFleetId, body.policy ?? null);
        // 裁决所用模型是声明，真正的生效点是常务岗岗位的 model——
        // 策略写入即同步（写空 = 回到继承链）。
        applyDeputyModel(db, scopeFleetId, db.getFleetDelegationPolicy(scopeFleetId));
      } else {
        db.setCellSetting("delegationPolicy", body.policy ?? null);
      }
      const effective = scopeFleetId
        ? db.getFleetDelegationPolicy(scopeFleetId)
        : normalizeDelegationPolicy(db.getCellSetting("delegationPolicy"), null);
      res.json({ ok: true, scope, effective });
    } catch (err) {
      console.error("[fleets] delegation policy write error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Knowledge profile (add-member-knowledge-profile)：与 delegation-policy
  // 同款两层读写面。归一化即硬闸（normalizeKnowledgeProfile），集合引用经
  // resolveCollection 指名校验（不可见集合写不进去）。写入即失效 per-member
  // patch 缓存——文档集增删对成员下一回合即时生效，无需重铸部署。
  // Collection visibility: the SAME library DB the library MCP child serves,
  // imported directly — a collection exists here = visible to this owner.
  const dbCollectionVisible = (id) => {
    try {
      return Boolean(dbModule.getCollection?.(id));
    } catch {
      return false;
    }
  };
  const invalidateMemberPatchCache = () => ctx?.invalidateMemberPatchCache?.();
  router.get("/knowledge-profile", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      const cellDefault = db.getCellKnowledgeProfile();
      const fleetId = req.query.fleetId ? String(req.query.fleetId) : null;
      if (fleetId && !requireOwnedFleetId(req, res, fleetId)) return;
      const override = fleetId ? db.getFleetKnowledgeProfileRaw(fleetId) : null;
      const effective = effectiveKnowledgeProfileFor(db, { cellRaw: cellDefault, overrideRaw: override, fleetId });
      res.json({ cellDefault: cellDefault ?? null, override, effective });
    } catch (err) {
      console.error("[fleets] knowledge profile read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.put("/knowledge-profile", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      const body = req.body ?? {};
      const scope = body.scope === "fleet" && body.fleetId ? "fleet" : "cell";
      const scopeFleetId = scope === "fleet" ? String(body.fleetId) : null;
      if (scopeFleetId && !requireOwnedFleetId(req, res, scopeFleetId)) return;
      if (!scopeFleetId && !requireCellOperator(req, res)) return;
      const verdict = normalizeKnowledgeProfile(body.profile ?? null, {
        resolveCollection: (id) => (dbCollectionVisible(id) ? true : "collection not visible in this deployment"),
      });
      if (!verdict.ok) return res.status(400).json({ error: "invalid_profile", errors: verdict.errors });
      if (scopeFleetId) {
        db.setFleetKnowledgeProfile(scopeFleetId, body.profile ?? null);
      } else {
        db.setCellKnowledgeProfile(body.profile ?? null);
      }
      // 即时生效的另一半：per-member patch 缓存失效，下一回合重 compose。
      invalidateMemberPatchCache?.();
      const effective2 = effectiveKnowledgeProfileFor(db, {
        cellRaw: db.getCellKnowledgeProfile(),
        overrideRaw: scopeFleetId ? db.getFleetKnowledgeProfileRaw(scopeFleetId) ?? null : null,
        fleetId: scopeFleetId,
      });
      res.json({ ok: true, scope, effective: effective2 });
    } catch (err) {
      console.error("[fleets] knowledge profile write error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 常务岗设立：两种形态——指定既有 persona 岗位，或（不传 memberId 而传
  // targetId）新建一个专属常务岗。两种都设策略 deputyMemberId + 挂巡逻节奏
  // 与职责提示。已存在 cadence 的岗位 SHALL NOT 被静默改写（显式传 cadence
  // 才覆盖）。
  router.post("/:id/deputy", async (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      // 新建路径：没有 memberId 但有 targetId（一个 persona 预设 id）。
      if (!req.body?.memberId && typeof req.body?.targetId === "string" && req.body.targetId) {
        if (owned.fleet.state === "archived") {
          return res.status(409).json({ error: "This fleet is archived — no new posts" });
        }
        const targetId = req.body.targetId;
        if (!targetResolver({ targetKind: "persona", targetId }).alive) {
          return res.status(400).json({ error: invalidTargetMessage("persona", targetId) });
        }
        if (db.findPostByTarget("persona", targetId)) {
          return res.status(409).json({ error: "that persona already holds a post — designate it with memberId instead" });
        }
        // 注意：本路由下方声明了 const memberId（请求体字段），会遮蔽模块级
        // 的 memberId() 造号函数——这里直接内联同一造号模式。
        const created = db.createMember({
          id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          fleetId: owned.fleet.id,
          title: typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 40) : "常务",
          targetKind: "persona",
          targetId,
          cadence: {
            cron: "0 * * * *",
            tz: req.body?.tz ?? "Asia/Shanghai",
            enabled: true,
            promptTemplate: DEPUTY_PROMPT,
            ...(req.body?.cadence ?? {}),
          },
        }, auditMeta(req, "POST /api/fleets/:id/deputy"));
        const policy = db.getFleetDelegationPolicy(owned.fleet.id);
        db.setFleetDelegationPolicy(owned.fleet.id, { ...policy, enabled: true, deputyMemberId: created.id });
        applyDeputyModel(db, owned.fleet.id, db.getFleetDelegationPolicy(owned.fleet.id));
        const reconcile = await reconcileFleet({
          fleetId: owned.fleet.id,
          db,
          cronApi: cron,
          resolveTarget: targetResolver,
          rosterPresetId,
        });
        recordBuildSnapshot(owned.fleet.id, "change");
        return res.status(201).json({
          fleet: db.getFleet(owned.fleet.id),
          member: db.getMember(created.id),
          delegationPolicy: db.getFleetDelegationPolicy(owned.fleet.id),
          reconcile,
        });
      }
      const memberId = req.body?.memberId;
      const member = memberId ? db.getMember(memberId) : null;
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found in this fleet" });
      }
      // persona-only: 常务岗必须是 persona；审计官是另一个岗位，不得兼任
      if (member.targetKind !== "persona") {
        return res.status(400).json({ error: "the deputy must be a persona post" });
      }
      const cadence = req.body?.cadence ?? member.cadence ?? null;
      // 提示词三级：显式传值 > 显式 resetPrompt（升到当前版本的 DEPUTY_PROMPT）
      // > 岗位既有值 > 当前版本。resetPrompt 是存量岗位的升级通道——没有它，
      // 服务端改了职责提示词，已建成的常务岗永远拿不到（它的 cadence 是副本），
      // 只能改库；而「重新指定一次」按旧值兜底，形同没刷。
      const promptTemplate =
        typeof req.body?.promptTemplate === "string" && req.body.promptTemplate.trim()
          ? req.body.promptTemplate.trim()
          : req.body?.resetPrompt === true
            ? DEPUTY_PROMPT
            : member.cadence?.promptTemplate ?? DEPUTY_PROMPT;
      if (cadence && typeof cadence.cron === "string" && cadence.cron.trim()) {
        db.updateMember(member.id, { cadence: { ...cadence, promptTemplate } }, auditMeta(req, "POST /api/fleets/:id/deputy"));
      }
      const policy = db.getFleetDelegationPolicy(owned.fleet.id);
      db.setFleetDelegationPolicy(owned.fleet.id, { ...policy, enabled: true, deputyMemberId: member.id });
      applyDeputyModel(db, owned.fleet.id, db.getFleetDelegationPolicy(owned.fleet.id));
      const reconcile = await reconcileFleet({
        fleetId: owned.fleet.id,
        db,
        cronApi: cron,
        resolveTarget: targetResolver,
        rosterPresetId,
      });
      recordBuildSnapshot(owned.fleet.id, "change");
      res.json({
        fleet: db.getFleet(owned.fleet.id),
        member: db.getMember(member.id),
        delegationPolicy: db.getFleetDelegationPolicy(owned.fleet.id),
        reconcile,
      });
    } catch (err) {
      console.error("[fleets] designate deputy error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Owner queue: lazy expiry sweep first, then the list. `state=open` (the
  // default) is the to-do view; `all` keeps history (expired stay listed).
  router.get("/:id/decisions", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      db.expireOpenDecisions(owned.fleet.id);
      const state = req.query.state === "all" ? null : "open";
      const members = new Map(db.listMembers(owned.fleet.id).map((m) => [m.id, m]));
      const items = db.listDecisions({ fleetId: owned.fleet.id, state }).map((item) => {
        const member = members.get(item.memberId) ?? null;
        // A room-promoted item has no post behind it (memberId is a `room:`
        // provenance key), so name its source instead of "member gone".
        const roomSourced = item.detail?.source === "zhiyu";
        return {
          ...item,
          memberTitle: member?.title ?? (roomSourced ? "房间结论" : null),
          memberDeleted: !member,
          pendingDelivery:
            (item.state === "approved" || item.state === "rejected") &&
            item.deliveredAt == null &&
            item.revokedAt == null &&
            !!member,
        };
      });
      res.json({
        decisions: items,
        // 角标口径统一 (openspec: owner-inbox)：标题/按钮读到的未决数只计
        // route=owner——委托给常务岗的不算主人头上，与入口徽标同源。
        openCount: db.countOwnerOpenDecisions(owned.fleet.id),
        // 委托分视 (add-deputy-decision-delegate)：主人视图与常务岗视图各自
        // 计数——角标口径是 route=owner，deputy 队列另计。
        ownerOpenCount: db.countOwnerOpenDecisions(owned.fleet.id),
        deputyOpenCount: db.countDeputyOpenDecisions(owned.fleet.id),
        decisionPolicy: owned.fleet.decisionPolicy,
        delegationPolicy: db.getFleetDelegationPolicy(owned.fleet.id),
      });
    } catch (err) {
      console.error("[fleets] decisions list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── 使用情况自迭代（team-builder us-tb-self-iteration-usage）───────────────
  // 周期读真实使用台账（回合成败 / 工具调用 / 采纳与驳回 / 成本），产出带证据
  // 的优化建议单进拍板队列；未批准前团队配置零变化。下一次周期自动复验已落地
  // 的建议（改善 / 未见改善 / 证据不足）；数据不足或台账缺失时如实报
  // 「证据不足，不提案」，不凑建议单。
  router.get("/:id/usage-iterations", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const limit = Number(req.query?.limit) || 20;
      res.json({
        schema: "team-usage-iteration/v1",
        iterations: db.listUsageIterations(owned.fleet.id, { limit }),
      });
    } catch (err) {
      console.error("[fleets] usage iterations list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/usage-iterations/run", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const body = req.body ?? {};
      const now = Number.isFinite(body.now) ? body.now : Date.now();
      const windowMs =
        Number.isFinite(body.windowMs) && body.windowMs > 0 ? body.windowMs : undefined;
      const out = runUsageIterationCycle({
        db,
        fleet: owned.fleet,
        now,
        windowMs,
        thresholds: body.thresholds && typeof body.thresholds === "object" ? body.thresholds : {},
        cycleKey: typeof body.cycleKey === "string" && body.cycleKey ? body.cycleKey : null,
        actor: owned.user?.email ?? null,
      });
      res.json(out);
    } catch (err) {
      console.error("[fleets] usage iteration run error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Cadence read contract (enable-wire-content-fleet D3): the fleet's posts
  // with their cadence and target ref — the facts an external content system
  // needs to refuse a refresh schedule equivalent to a post it cannot see.
  // Rhythm and target ONLY: no KPI slots, reports, decisions or credentials.
  // Passive posts answer cron/tz null (the caller reads that as "not in the
  // equivalence comparison").
  router.get("/:id/cadence", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const posts = db.listMembers(owned.fleet.id).map((m) => ({
        ref: m.id,
        title: m.title,
        cron: m.cadence?.cron ?? null,
        tz: m.cadence?.tz ?? null,
        targetRef: { kind: m.targetKind, id: m.targetId },
      }));
      res.json({ fleetId: owned.fleet.id, fleetName: owned.fleet.name, posts });
    } catch (err) {
      console.error("[fleets] cadence read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Room conclusion → pending decision item (bridge-room-conclusions-to-team-
  // decisions). The zhiyu gateway has already checked the room binding and the
  // caller's authority; this is the fleet lane's ONE write face, so the item
  // lands in the same queue the owner approves from. Idempotent by source_ref:
  // a repeat of `zhiyu:<roomId>/<seq>` returns the existing item, never a
  // second one. The item is OPEN (pending the owner) — nothing executes here.
  router.post("/:id/decisions/from-room", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const { fleet } = owned;
      const body = req.body ?? {};
      const sourceRef = String(body.sourceRef ?? "").trim();
      const match = /^zhiyu:([^/]+)\/(\d+)$/.exec(sourceRef);
      if (!match) return res.status(400).json({ error: "sourceRef must be zhiyu:<roomId>/<seq>" });
      const detail = body.detail && typeof body.detail === "object" ? body.detail : {};
      if (detail.source !== "zhiyu") {
        return res.status(400).json({ error: "detail.source must be 'zhiyu'" });
      }
      // Reuse the escalation validator rather than inventing a second one.
      const payload = validateEscalatePayload({
        question: body.question,
        options: body.options,
        severity: body.severity,
      });
      if (!payload.ok) return res.status(400).json({ error: payload.error });

      const existing = db.getDecisionBySourceRef(fleet.id, sourceRef);
      if (existing) return res.status(200).json({ ok: true, created: false, decision: existing });

      const now = Date.now();
      let item;
      try {
        item = db.appendDecision({
          id: `d_${now}_${Math.random().toString(36).slice(2, 8)}`,
          fleetId: fleet.id,
          // No post raised this; the room is the provenance, kept in detail.
          memberId: `room:${match[1]}`,
          ...payload.item,
          sourceRef,
          submittedAt: now,
          route: "owner",
          detail: {
            source: "zhiyu",
            roomId: String(detail.roomId ?? match[1]),
            seq: Number(detail.seq ?? match[2]),
            participants: Array.isArray(detail.participants) ? detail.participants : [],
            by: detail.by ?? null,
          },
        });
      } catch (err) {
        // A concurrent duplicate lost the source_ref unique index — return the
        // winner instead of failing the caller's retry.
        if (/UNIQUE/i.test(String(err?.message || ""))) {
          const winner = db.getDecisionBySourceRef(fleet.id, sourceRef);
          if (winner) return res.status(200).json({ ok: true, created: false, decision: winner });
        }
        throw err;
      }
      res.status(201).json({ ok: true, created: true, decision: item });
    } catch (err) {
      console.error("[fleets] from-room decision error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // approve | reject | amend | reopen | execute-now — one handler, the state
  // machine's gatekeeping all in one place. Optimistic transitions make a
  // concurrent second resolution read as a conflict (first resolution wins).
  router.post("/:id/decisions/:itemId/:op", async (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const { fleet } = owned;
      const { itemId, op } = req.params;
      const now = Date.now();
      db.expireOpenDecisions(fleet.id, { now });

      const item = db.getDecision(itemId);
      if (!item || item.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Decision not found" });
      }
      const member = db.getMember(item.memberId) ?? null;

      if (op === "reopen") {
        if (item.state !== "expired") {
          return res.status(409).json({ error: `only expired items can be reopened (state: ${item.state})` });
        }
        const reopened = db.transitionDecision(itemId, "expired", { state: "open", resolution: null, submittedAt: now });
        if (!reopened) return res.status(409).json({ error: "concurrent change — reload and retry" });
        return res.json({ decision: reopened });
      }

      if (op === "execute-now") {
        if (item.state !== "approved") {
          return res.status(409).json({ error: `only approved items can execute now (state: ${item.state})` });
        }
        // Delivery vehicle: the post's materialized task if it has a cadence
        // (prompt override carries the decision segment), else a manual task
        // for persona/a2a posts. A passive CLUSTER post has neither lane —
        // honest refusal; delivery rides its next delegated turn instead.
        const task = taskIndexFor(fleet.id).get(item.memberId) ?? null;
        // fix-handoff-to-dead-post: both delivery vehicles below mint a turn
        // (cadence-prompt override, or a manual task), and a parked post still
        // has its cadence task — `paused` only stops the schedule. Refuse here,
        // before either vehicle, so the owner's ruling does not ride a turn that
        // cannot run. Same predicate as the dispatch guard.
        if (member) {
          // Same predicate AND same resolver as every other aliveness read in
          // this route instance (targetResolver), so the delivery guard cannot
          // disagree with the dispatch guard.
          const runnable = dispatchTargetRunnable({ title: member.title, targetKind: member.targetKind, targetId: member.targetId }, targetResolver);
          if (!runnable.ok) return res.status(409).json({ error: runnable.error });
        }

        const deliverable = db.listDecisions({ fleetId: fleet.id, pendingDeliveryFor: item.memberId });
        // 拍板送达即落记忆名份（add-unified-memory-and-outputs 4.2）：交付物是
        // 「做过什么」的最强信号，进 owner 记忆的 reference 页（草稿层，fire-and-forget）。
        {
          const ownerEmail = fleet.ownerEmail ?? fleet.owner_email ?? null;
          const seg = renderDecisionSegment(deliverable);
          if (ownerEmail && seg) {
            const cli = await memoryRefClientFor(process.env, ownerEmail).catch(() => null);
            if (cli) {
              const refId = `deliv-${fleet.id}-${item.memberId}-${item.id}`;
              cli.writeReference({
                title: `拍板送达 · ${member?.title ?? item.memberTitle ?? item.memberId}`,
                summary: String(seg).replace(/\s+/g, " ").slice(0, 200),
                source_ref: `deliverable:${fleet.id}:${item.memberId}:${item.id}`,
                slug: memoryRefSlug(refId),
                tier: "draft",
              }).catch((e) => console.warn(`[fleet-memory] deliverable mirror failed (degrade open): ${e?.message || e}`));
            }
          }
        }
        if (task) {
          // Decision delivery must not cost the turn its context
          // (fix-decision-delivery-context). The old splice REPLACED
          // {{fleetContext}} with the decision digest, so the engine's own
          // injection saw no placeholder and skipped rendering entirely — the
          // highest-stakes turn of all (the owner forcing a ruling) ran with
          // less context than an ordinary round.
          //
          // When a renderer is mounted, KEEP the placeholder: the seam expands
          // it, and buildFleetContext's own decisionDigest provider already
          // renders this post's undelivered rulings — so appending the digest
          // here as well would print it twice. Without a renderer there is
          // nothing to expand, so the digest must ride the appended prompt or
          // the turn would run without the ruling at all.
          const keepsPlaceholder = cron.keepFleetContextPlaceholder?.(task.prompt) === true;
          const base = keepsPlaceholder
            ? `${task.prompt}\n\n主人已在拍板队列作出裁定，请在本回合执行/知悉（裁定原文见上文注入段）。`
            : `${task.prompt ?? ""}\n\n${buildExecuteNowPrompt(deliverable)}`;
          engine.setPromptOverride(task.id, base);
          engine.setDeliveryMode(task.id, "manual-delivery");
          const r = await cron.runJobNow(task.id);
          if (r?.ok === true || r?.already === true) {
            return res.json({
              executing: true,
              alreadyRunning: r?.already === true,
              taskId: task.id,
              note: r?.already === true ? "a turn is already in flight — delivery rides it" : null,
            });
          }
          return res.status(409).json({ error: r?.error ?? "could not start the turn" });
        }
        // persona-only: 拍板送达的手动回合；审计官落到下面那条 409（无手动车道），响的失败
        if (member && member.targetKind === "persona") {
          const manual = engine.createManualTask({
            prompt: `${buildExecuteNowPrompt(deliverable)}\n\n{{fleetContext}}`,
            persona: rosterPresetId(member.targetId),
            sessionTitle: `拍板送达 · ${member.title}`,
            origin: { fleet: { fleetId: fleet.id, memberId: member.id } },
            humanPriority: true,
          });
          engine.setDeliveryMode(manual.id, "manual-delivery");
          return res.json({ executing: true, taskId: manual.id, manual: true });
        }
        if (member && member.targetKind === "a2a") {
          const manual = engine.createManualTask({
            prompt: buildExecuteNowPrompt(deliverable),
            agent: member.targetId,
            sessionTitle: `拍板送达 · ${member.title}`,
            origin: { fleet: { fleetId: fleet.id, memberId: member.id } },
            humanPriority: true,
          });
          engine.setDeliveryMode(manual.id, "manual-delivery");
          return res.json({ executing: true, taskId: manual.id, manual: true });
        }
        if (member && member.targetKind === "tool") {
          // Tool posts: the delivery must BE the arguments — a JSON body, not
          // prose. Decision text is prose by nature, so require an explicit
          // args object on the op.
          const args = req.body?.args;
          if (!args || typeof args !== "object" || Array.isArray(args)) {
            return res.status(400).json({ error: "a tool post's execute-now needs `args` — the tool's JSON arguments (decision prose is not executable)" });
          }
          const manual = engine.createManualTask({
            prompt: JSON.stringify(args),
            tool: member.targetId,
            sessionTitle: `拍板送达 · ${member.title}`,
            origin: { fleet: { fleetId: fleet.id, memberId: member.id } },
            humanPriority: true,
          });
          engine.setDeliveryMode(manual.id, "manual-delivery");
          return res.json({ executing: true, taskId: manual.id, manual: true });
        }
        return res.status(409).json({
          error: "this post has no cadence task and no manual lane (passive cluster post) — delivery will ride its next delegated turn",
        });
      }

      if (!["approve", "reject", "amend"].includes(op)) {
        return res.status(400).json({ error: `unknown decision op '${op}'` });
      }
      if (item.state === "expired") {
        return res.status(409).json({ error: "this item expired — reopen it before deciding" });
      }
      if (item.state !== "open") {
        return res.status(409).json({ error: `already ${item.state === "delivered" ? "delivered" : `resolved (${item.state})`}` });
      }
      // A type with no approval callback must never silently "approve": the
      // state would move and the queue would drop the item while nothing
      // happens (fix-steward-proposal-consequence-and-action). Recognised
      // approvable types keep their callbacks below; everything else refuses.
      if (op === "approve" && item.itemType && !["decision", "config-change", "carrier-change", "usage-iteration"].includes(item.itemType)) {
        return res.status(400).json({ error: "此条目不可直接批准（没有对应的落地动作），请前往对应页面处理或选择「忽略」。" });
      }
      const resolution = validateResolution(op, req.body ?? {}, item);
      if (!resolution.ok) return res.status(400).json({ error: resolution.error });
      resolution.resolution.by = owned.user.email;
      resolution.resolution.at = now;

      // 判例等级（fix-precedent-grade-derivation）：**服务端能推就推，声明只作覆盖**。
      //
      // 原先这里只在调用方声明 `sourceKind` 时才判得出可引用等级，而管理面从不发
      // 这个字段 ⇒ 主人每一次亲手裁决都落成 deputy-ruled ⇒ 判例集永远为空 ⇒
      // 常务岗只能「无同类判例」自裁（2026-11-13 实测：全库 346 条一律 deputy-ruled，
      // 含两条主人亲裁）。不变式不能挂在「调用方记得发一个字段」上。
      //
      // 显式声明仍然优先（不采信「我这是主人原话」的自报，等级由本函数算）；
      // 没声明时用该项的推荐值与本次选择值推导，二者都是服务端自己写下的东西。
      const declaredSource =
        req.body?.sourceKind === "agent-draft" ? "agent-draft" : req.body?.sourceKind === "owner-direct" ? "owner-direct" : null;
      const precedentGrade = declaredSource
        ? classifyProvenance({
            resolvedBy: "owner",
            sourceKind: declaredSource,
            amended: req.body?.amended === true ? true : req.body?.amended === false ? false : undefined,
          })
        : deriveOwnerGrade({ recommendation: item.recommendation, resolution: resolution.resolution });
      const updated = db.transitionDecision(itemId, "open", {
        state: op === "reject" ? "rejected" : "approved",
        resolution: resolution.resolution,
        resolvedAt: now,
        resolvedBy: "owner",
        precedentGrade,
        // 人拍板无判定的诚实形状 (bind-decision-verdict-ref-and-turn-artifacts §2)。
        // 主人可带 verdictRef 依据某条评测结论裁定；多数情况没有——此时存结构化
        // 「无判定引用」标记，读面据此显式区分「无判定引用」与「有判定引用但未落」，
        // MUST NOT 读成判定失败或空依据。说明文本取 note（主人裁定的批注）。
        rulingEvidence: buildRulingEvidence({
          verdictRef: req.body?.verdictRef ?? null,
          evidence: resolution.resolution?.note ?? null,
          // 无 verdictRef 时仍写标记——「人直接裁定、无评测结论」本身就是要留痕的事实。
          noVerdictMarker: true,
        }),
      });
      if (!updated) {
        return res.status(409).json({ error: "first resolution wins — another decision just landed" });
      }
      // 迭代回路回调 (fleet-owner-iteration): approved 的 config-change 拍板项
      // 触发铸版链——结论先行落审计, 链在后台写轴迭代行, 链路失败不翻盘。
      // 结果随响应附在 iteration 键下 (additive, 既有响应语义逐字节)。
      // Carrier-change approval callback (add-agent-self-iteration): member-
      // level placement via the SAME updateMember face a human PATCH uses —
      // resolution/fail-open semantics unchanged. No cast chain (the config-
      // change lane's template chain is for pack structure).
      if (op === "approve" && (updated.itemType === "carrier-change" || item?.itemType === "carrier-change")) {
        try {
          const changes = updated.detail?.changes ?? item?.detail?.changes ?? null;
          const memberId = changes?.memberId;
          const carrier = changes?.carrier;
          if (memberId && (carrier === null || CARRIERS.includes(carrier))) {
            const member = db.getMember(memberId);
            if (member && member.fleetId === owned.fleet.id) {
              db.updateMember(memberId, { carrier: carrier ?? null }, auditMeta(req, "POST /api/fleets/:id/decisions"));
              try {
                ctx?.captureFleetFact?.(owned.fleet.id, memberId, "decision-resolved", updated.question, `承载提议已批准：carrier=${carrier ?? "auto"}（裁决者 ${owned.user.email}）`);
              } catch { /* capture never surfaces */ }
            }
          }
        } catch (e) {
          console.warn(`[fleets] carrier-change approval failed (decision kept): ${e?.message || e}`);
        }
      }
      let usageIteration = null;
      if (updated.itemType === "usage-iteration" || item?.itemType === "usage-iteration") {
        try {
          if (op === "reject") {
            usageIteration = rejectUsageIterationProposal({
              db,
              fleet: owned.fleet,
              decision: updated,
              actor: owned.user.email,
            });
          } else {
            usageIteration = applyUsageIterationProposal({
              db,
              fleet: owned.fleet,
              decision: updated,
              actor: owned.user.email,
              now,
            });
            if (!usageIteration.ok) {
              console.warn(`[fleets] usage-iteration approval failed (decision kept): ${usageIteration.error}`);
            }
          }
        } catch (e) {
          console.warn(`[fleets] usage-iteration callback failed (decision kept): ${e?.message || e}`);
          usageIteration = { ok: false, error: e?.message || String(e) };
        }
      }
      let iteration = null;
      if (op === "approve" && (updated.itemType === "config-change" || item?.itemType === "config-change")) {
        try {
          const fleet = owned.fleet;
          const it = (db.listIterations(fleet.id) ?? []).find((x) => x.decisionId === updated.id) ?? null;
          if (it) {
            iteration = await runIterationCast({
              db,
              iteration: it,
              ownerEmail: owned.user.email,
              installFn: defaultInstallFn(),
              publishFn: defaultPublishFn(req),
              validateFn: defaultValidateFn(req),
              log: console,
            });
          }
        } catch (e) {
          console.warn(`[fleets] iteration cast callback failed (decision kept): ${e?.message || e}`);
        }
      }
      // Fleet working memory (add-zhiyu-team-memory): the ruling is a team
      // fact — the digest lets every member see what the owner decided.
      try {
        ctx?.captureFleetFact?.(owned.fleet.id, updated.memberId, "decision-resolved", updated.question, `${op === "reject" ? "驳回" : "批准"}：${String(resolution.resolution?.detail ?? resolution.resolution?.choice ?? "").slice(0, 200)}（裁决者 ${owned.user.email}）`);
      } catch { /* capture never surfaces */ }
      res.json({
        decision: updated,
        ...(iteration ? { iteration } : {}),
        ...(usageIteration ? { usageIteration } : {}),
      });
    } catch (err) {
      console.error("[fleets] decision op error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Fleet CRUD ────────────────────────────────────────────────────────────

  router.get("/", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const db = getFleetDatabase();
      // One request, one snapshot of everything the roster read touches:
      // the catalog (merged once — see rosterResolver), the cron job list, and
      // the model roster. Previously each of the 60 members re-merged the
      // catalog and re-listed every cron job, so one roster read blocked the
      // cell's event loop for ~2.8s — long enough to delay the chat WebSocket
      // handshake that carries the transcript.
      const resolveMember = rosterResolver();
      const jobs = cron.listJobs();
      const model = modelCtx();
      // close-out-trial-fleets 4.1：残留读面 `?trialResidue=1` 只列仍在跑的试跑舰队
      //（state=active 且名字以「·试跑」结尾）；干净时回空数组，不报错。
      const trialResidue = req.query?.trialResidue === "1";
      // us-yz-workspace-lifecycle A1: archived workspaces leave the default
      // list. `?includeArchived=1` / `?state=archived` opt back in for the
      // archived group and for the restore flow.
      const stateQuery =
        typeof req.query?.state === "string" && FLEET_STATES.includes(req.query.state)
          ? req.query.state
          : null;
      const includeArchived =
        req.query?.includeArchived === "1" ||
        req.query?.includeArchived === "true" ||
        stateQuery === "archived";
      const fleets = db
        .listFleets({ ownerEmail: user.email })
        .filter((fleet) =>
          stateQuery ? fleet.state === stateQuery : includeArchived || fleet.state !== "archived",
        )
        .filter(
          (fleet) =>
            !trialResidue ||
            (fleet.state === "active" && String(fleet.name ?? "").endsWith("·试跑")),
        )
        .map((fleet) => {
          const members = db.listMembers(fleet.id);
          const tasks = taskIndexFor(fleet.id, jobs);
          const counts = {};
          const memberViews = [];
          for (const m of members) {
            const view = memberView(db, fleet, m, tasks, { resolver: resolveMember, model });
            memberViews.push(view);
            counts[view.status] = (counts[view.status] ?? 0) + 1;
          }
          return {
            id: fleet.id,
            name: fleet.name,
            state: fleet.state,
            memberCount: members.length,
            statusCounts: counts,
            // Team duty cadence at a glance (us-yz-fleet-cadence-visible): next
            // trigger time + newest round outcome (success/failed/running) +
            // consecutive-failure mark with its latest reason. Folded from the
            // member views this list already computed — no extra roster read.
            cadence: buildFleetCadenceView({
              fleet,
              members: memberViews,
              tasks,
              fleetStreak: db.fleetFailureStreak?.(fleet.id) ?? null,
            }),
            // Row-level quick-edit fields (agent-teams-management D4): the
            // three inline-editable fields ride the list so the management
            // view never needs a per-row detail round-trip. Absent = null.
            defaultModel: fleet.defaultModel ?? null,
            effort: fleet.effort ?? null,
            contextBudget: fleet.contextBudget ?? null,
            // Fleet-level shared disk (openspec:shared-agent-workspace「舰队级共享盘
            // 声明在运行域同形可读」): the list is a read face too, so the
            // declaration rides it verbatim — `root` as declared, `members` not
            // dropped, and nothing invented (`tenant`/`unit` are composition-time
            // derivations, not part of the declaration). Undeclared = `null`, so a
            // host reading only the list can never mistake "no declaration" for
            // "an empty one". Detail/getFleet already carried it; omitting it here
            // made the declaration vanish on the surface most hosts read first.
            workspace: fleet.workspace ?? null,
            // Spend projection mirrors owner/board (same source of truth).
            spend: db.spendProjection(fleet.id),
            // The pending-decision count the nav badge reads (add-fleet-decision-lane
            // 刀3): the badge is derived from this list, so the number has to
            // ride here — a badge computed from a field the list never carried
            // is a badge that can never appear.
            // 角标口径 (add-deputy-decision-delegate)：「等你 N 件」只计
            // route=owner——委托给常务岗的不再算主人头上。
            openDecisions: db.countOwnerOpenDecisions(fleet.id),
            topDecisionId:
              db.listDecisions({ fleetId: fleet.id, state: "open" }).find((d) => d.route === "owner")?.id ?? null,
            deputyOpen: db.countDeputyOpenDecisions(fleet.id),
            createdAt: fleet.createdAt,
            updatedAt: fleet.updatedAt,
          };
        });
      res.json({ fleets });
    } catch (err) {
      console.error("[fleets] list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── 批量动作（agent-teams-management D3）：逐条执行既有单团队语义、逐条回执 ──
  // pause/resume/archive share the PATCH /:id state semantics verbatim
  // (FLEET_STATES gate, archived-is-terminal 409 → per-item error). Any single
  // failure MUST NOT stop the rest; a shape-valid request answers 200 with
  // per-item results — partial failure is a business result, not a request
  // error. Foreign/unknown ids answer "not found" (probing teaches nothing).
  const FLEET_BATCH_MAX = Number(process.env.FLEET_BATCH_MAX || 50);
  const FLEET_BATCH_ACTIONS = { pause: "paused", resume: "active", archive: "archived" };

  router.post("/batch", async (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const action = req.body?.action;
      const ids = req.body?.ids;
      if (!FLEET_BATCH_ACTIONS[action]) {
        return res.status(400).json({ error: `action must be one of ${Object.keys(FLEET_BATCH_ACTIONS).join(", ")}` });
      }
      if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string" && id.trim())) {
        return res.status(400).json({ error: "ids must be a non-empty array of fleet ids" });
      }
      // Dedupe preserving order — a repeated id executes once.
      const unique = [...new Set(ids)];
      if (unique.length > FLEET_BATCH_MAX) {
        return res.status(400).json({
          error: `batch limited to ${FLEET_BATCH_MAX} fleets per call (got ${unique.length})`,
          code: "batch_limit_exceeded",
        });
      }
      const db = getFleetDatabase();
      const targetState = FLEET_BATCH_ACTIONS[action];
      const results = [];
      for (const id of unique) {
        const fleet = db.getFleet(id);
        if (!fleet || fleet.ownerEmail !== user.email) {
          results.push({ id, ok: false, error: "not found" });
          continue;
        }
        if (fleet.state === "archived") {
          results.push({ id, ok: false, error: "This fleet is archived — archived is terminal" });
          continue;
        }
        try {
          db.updateFleet(fleet.id, { state: targetState }, auditMeta(req, `POST /api/fleets/batch ${action}`));
          await runReconcile(fleet.id);
          results.push({ id, ok: true, state: targetState });
        } catch (err) {
          results.push({ id, ok: false, error: redactDetail(err.message || "internal error") });
        }
      }
      // One recompute after the whole batch: a bulk archive must not recompute
      // per item (N writes) nor leave the intermediate states on disk.
      if (results.some((r) => r.ok) && targetState !== "active") syncFleetPlugins(db);
      const summary = {
        ok: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
      };
      res.json({ action, results, summary });
    } catch (err) {
      console.error("[fleets] batch error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/", (req, res) => {
    try {
      const user = resolveUser(req);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const name = req.body?.name;
      if (!name || typeof name !== "string" || !name.trim()) {
        return res.status(400).json({ error: "Fleet name is required" });
      }
      // Fleet-level shared disk (openspec:shared-agent-workspace「舰队级共享盘
      // 声明在运行域同形可读」): creating a fleet is a WRITE face for the same
      // declaration PATCH /:id accepts — before this, a body-carried `workspace`
      // was dropped here while the caller got a 201, so a fleet read back `null`
      // and the declaration never reached the run domain at all. Same shape gate
      // as PATCH (`normalizeFleetWorkspace`): a malformed one is refused, not
      // silently half-stored. Absent = null (undeclared is not `{}`).
      let workspace = null;
      if (req.body?.workspace !== undefined) {
        workspace = normalizeFleetWorkspace(req.body.workspace);
        if (workspace === undefined) {
          return res.status(400).json({ error: "workspace must be {root: string, members?: string[]} or null" });
        }
      }
      const fleet = getFleetDatabase().createFleet({
        id: fleetId(),
        name: name.trim().slice(0, 120),
        ownerEmail: user.email,
        workspace,
      });
      recordBuildSnapshot(fleet.id, "create");
      res.status(201).json({ fleet });
    } catch (err) {
      console.error("[fleets] create error:", err.message);
      res.status(500).json(publicError(err));
    }
  });


  // ── Instance → Studio-draft promotion (add-supply-studio-migration 3.4, D7) ──
  // One-way fork of the RUNNING instance's configuration state (installed pack
  // manifest segments verbatim, boundary named from the live fleet) into a
  // facet-hosted Studio draft, via the facet internal channel. 单向闸门（3.5）：
  // 只创建草稿——蓝图 API 没有任何回写 fleet 的路径，Studio 编辑永不触碰运行态。
  // v1 fork 范围如实划定：preset/配置/skills；记忆与会话历史不在 fork 内
  // （响应与确认界面显式列出 excluded）。
  router.post("/:id/promote", async (req, res) => {
    const owned = requireOwnedFleet(req, res);
    if (!owned) return;
    const { fleet, user } = owned;
    const packId = fleet.sourceTemplate?.packId;
    if (!packId) {
      return res.status(409).json({
        error: "this fleet has no pack origin to fork — promotion forks the installed configuration state",
        code: "promote_no_origin",
      });
    }
    // The draft forks the RUNNING instance, not the pack template (fix-fleet-
    // promotion-forks-running-state): the tuned member rows + fleet orchestration
    // are the only param-free truth. An uninstalled pack no longer blocks the
    // fork — skills/mcpServers simply come up empty while the team still forks.
    const db = getFleetDatabase();
    const members = db.listMembers(fleet.id);
    if (members.length === 0) {
      return res.status(409).json({
        error: "this fleet has no members to fork — nothing running to promote",
        code: "promote_no_running_state",
      });
    }
    let installedManifest = null;
    let installedVersion = null;
    try {
      const installed = dbModule.getInstalledPack(packId);
      installedManifest = installed?.manifest ?? null;
      installedVersion = installed?.version ?? null;
    } catch {
      installedManifest = null;
    }
    const content = buildPromotionContent({
      fleet,
      members,
      installedManifest,
      installedVersion,
      promotedBy: user.email,
    });
    const base = (process.env.FACET_BASE_URL || "").replace(/\/+$/, "");
    if (!base) {
      return res.status(503).json({ error: "supply-domain channel is not configured (FACET_BASE_URL)", code: "promote_channel_unconfigured" });
    }
    let upstream;
    try {
      upstream = await facetRequest({
        base,
        token: process.env.FACET_INTERNAL_TOKEN || "",
        user: { email: user.email, groups: user.groups ?? [] },
        path: "/api/blueprints",
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ name: content.boundary.name, content }),
      });
    } catch (e) {
      return res.status(502).json({ error: `supply-domain unreachable: ${redactDetail(e?.message || e)}`, code: "promote_channel_failed" });
    }
    const body = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      return res.status(upstream.status ?? 502).json({
        error: body?.error ?? `promotion failed (HTTP ${upstream.status})`,
        code: "promote_rejected",
        upstream: body ?? undefined,
      });
    }
    res.json({
      promoted: {
        studioDocId: body?.blueprint?.id ?? null,
        forkScope: "preset/config/skills",
        excluded: ["记忆", "会话历史"],
      },
    });
  });

  // Fleet credentials (fleet-scoped-bench-credentials 1.2/D2). The token is
  // write-only from the API's point of view: the list returns a tail
  // fingerprint, never the value, because the only consumer of the value is
  // the patch assembler inside this process.
  const CREDENTIAL_KINDS = new Set(["bench"]);
  const requireOwnedFleetForCredentials = requireOwnedFleet;

  router.get("/:id/credentials", (req, res) => {
    try {
      const owned = requireOwnedFleetForCredentials(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const isAdmin = ctx?.isAdminUser?.(owned.user) ?? false;
      res.json({
        // Tenant isolation: only this owner fleet's credentials.
        credentials: db.listFleetCredentials({ ownerEmail: owned.user.email }),
        // Orphan rows are reported, not hidden: a credential whose fleet is
        // gone is the ghost shape, and the operator surface is where it should
        // become visible (the gate points at the same rows).
        ...(isAdmin
          ? { orphaned: db.listOrphanFleetCredentials() }
          : { orphanedOmitted: "requires-admin" }),
      });
    } catch (err) {
      console.error("[fleets] credential list failed:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.put("/:id/credentials/:kind", async (req, res) => {
    try {
      const owned = requireOwnedFleetForCredentials(req, res);
      if (!owned) return;
      const kind = String(req.params.kind || "").trim();
      if (!CREDENTIAL_KINDS.has(kind)) {
        return res.status(400).json({ error: `Unknown credential kind: ${kind || "(empty)"}` });
      }
      const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
      if (!token) return res.status(400).json({ error: "token is required" });
      const db = getFleetDatabase();
      const result = db.setFleetCredential({ fleetId: req.params.id, kind, token });
      if (!result.ok) {
        // unknown_fleet can only happen for a fleet deleted between the owner
        // check and the write; the store refuses it either way (no ghost rows).
        return res.status(409).json({ error: `Credential not written: ${result.reason}` });
      }
      // A credential change is an effective-profile change: the next patch
      // write re-resolves it, the member patches are invalidated so the next
      // worker turn recomposes, and a busy child gets the value at the round
      // boundary (HMR never delivers credentials — 2026-10-24 production).
      try {
        ctx.invalidateMemberPatchCache?.();
      } catch (e) {
        console.warn(`[fleets] member patch cache invalidation failed: ${e?.message || e}`);
      }
      const user = owned.user;
      ctx
        .dshUpdateMcp?.(ctx.runtimeMcpOverlay ?? null, user?.groups ?? null, user?.email ?? null)
        ?.catch((e) => console.warn(`[fleets] profile update failed: ${e.message}`));
      res.json({
        fleetId: result.row.fleetId,
        kind: result.row.kind,
        tokenTail: String(result.row.token).slice(-4),
        updatedAt: result.row.updatedAt,
      });
    } catch (err) {
      console.error("[fleets] credential write failed:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.delete("/:id/credentials/:kind", (req, res) => {
    try {
      const owned = requireOwnedFleetForCredentials(req, res);
      if (!owned) return;
      const kind = String(req.params.kind || "").trim();
      if (!CREDENTIAL_KINDS.has(kind)) {
        return res.status(400).json({ error: `Unknown credential kind: ${kind || "(empty)"}` });
      }
      const result = getFleetDatabase().deleteFleetCredential(req.params.id, kind);
      ctx.invalidateMemberPatchCache?.();
      ctx
        .dshUpdateMcp?.(ctx.runtimeMcpOverlay ?? null, owned.user?.groups ?? null, owned.user?.email ?? null)
        ?.catch((e) => console.warn(`[fleets] profile update failed: ${e.message}`));
      res.json({ deleted: result.deleted });
    } catch (err) {
      console.error("[fleets] credential delete failed:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Team action audit trail (us-yz-audit-trail) ───────────────────────────
  //
  // Read face for roster/role/cadence changes: who changed what, when, and
  // the before/after values. Records are appended at the fleets-db seam on
  // every member mutation, so the latest entry always reconciles with the
  // current member row (A2). Default order is chronological (seq ASC); pass
  // ?order=desc for newest-first. `latest` and `latestMatchesCurrent` are
  // computed against the live member rows so a mismatch is visible, never
  // papered over.
  const handleFleetAuditTrail = (req, res, { memberId = null } = {}) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const q = req.query ?? {};
      const numberOrNull = (v) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
      const filters = {
        memberId: memberId ?? (typeof q.memberId === "string" && q.memberId ? q.memberId : null),
        field: typeof q.field === "string" && q.field ? q.field : null,
        category: typeof q.category === "string" && q.category ? q.category : null,
        action: typeof q.action === "string" && q.action ? q.action : null,
        actor: typeof q.actor === "string" && q.actor ? q.actor : null,
        since: numberOrNull(q.since),
        until: numberOrNull(q.until),
        limit: q.limit,
        order: q.order === "desc" ? "desc" : "asc",
      };
      const audits = db.listFleetAuditTrail(owned.fleet.id, filters);
      const latest = db.getLatestFleetAudit(owned.fleet.id);
      const members = db.listMembers(owned.fleet.id);
      let latestMatchesCurrent = null;
      if (latest && latest.entityType === "member") {
        const current = members.find((m) => m.id === latest.entityId) ?? null;
        if (latest.field === "member") {
          latestMatchesCurrent = latest.action === "member.delete"
            ? current === null
            : Boolean(current) && JSON.stringify(current) === JSON.stringify(latest.after);
        } else {
          const currentValue = current ? (current[latest.field] ?? null) : null;
          latestMatchesCurrent = JSON.stringify(currentValue) === JSON.stringify(latest.after);
        }
      }
      res.json({
        ok: true,
        fleetId: owned.fleet.id,
        order: filters.order,
        count: audits.length,
        audits,
        trail: audits,
        events: audits,
        latest,
        latestMatchesCurrent,
        current: { fleet: owned.fleet, members },
      });
    } catch (err) {
      console.error("[fleets] audit trail read error:", err.message);
      res.status(500).json(publicError(err));
    }
  };

  router.get("/:id/audit-trail", (req, res) => handleFleetAuditTrail(req, res));
  router.get("/:id/audit", (req, res) => handleFleetAuditTrail(req, res));
  router.get("/:id/audit-log", (req, res) => handleFleetAuditTrail(req, res));
  router.get("/:id/members/:mid/audit-trail", (req, res) => handleFleetAuditTrail(req, res, { memberId: req.params.mid }));
  router.get("/:id/members/:mid/audit", (req, res) => handleFleetAuditTrail(req, res, { memberId: req.params.mid }));

  // ── Workspace member roles (yizuo us-yz-member-roles) ─────────────────────
  //
  // GET lists the implicit owner plus assigned viewer/operator roles (any
  // workspace member may read). PUT assigns/reassigns one email; DELETE revokes
  // it. Both writes are owner (or cell admin) only — an operator cannot change
  // roles, and the owner's implicit role cannot be reassigned. Every gate read
  // hits the table per request, so a change applies on the very next call.
  router.get("/:id/member-roles", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const roles = db.listFleetMemberRoles(owned.fleet.id);
      res.json({
        ok: true,
        fleetId: owned.fleet.id,
        owner: { email: owned.fleet.ownerEmail, role: "owner" },
        roles,
        members: roles,
        viewerCount: roles.filter((r) => r.role === "viewer").length,
        operatorCount: roles.filter((r) => r.role === "operator").length,
      });
    } catch (err) {
      console.error("[fleets] member roles read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.put("/:id/member-roles/:email", (req, res) => {
    try {
      const owned = requireWorkspaceOwner(req, res);
      if (!owned) return;
      const email = normalizeWorkspaceEmail(req.params.email);
      if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "email must be a valid address", code: "workspace_role_email_invalid" });
      }
      if (email === normalizeWorkspaceEmail(owned.fleet.ownerEmail)) {
        return res.status(400).json({
          error: "the workspace owner's role is implicit and cannot be reassigned",
          code: "workspace_role_owner_implicit",
        });
      }
      const role = req.body?.role;
      if (!WORKSPACE_MEMBER_ROLES.includes(role)) {
        return res.status(400).json({
          error: `role must be one of ${WORKSPACE_MEMBER_ROLES.join(", ")}`,
          code: "workspace_role_invalid",
        });
      }
      const out = getFleetDatabase().setFleetMemberRole({
        fleetId: owned.fleet.id,
        email,
        role,
        assignedBy: owned.user.email,
      });
      if (!out.ok) return res.status(400).json({ error: out.error });
      res.json({ ok: true, fleetId: owned.fleet.id, memberRole: out.memberRole });
    } catch (err) {
      console.error("[fleets] member role assign error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.delete("/:id/member-roles/:email", (req, res) => {
    try {
      const owned = requireWorkspaceOwner(req, res);
      if (!owned) return;
      const out = getFleetDatabase().removeFleetMemberRole(owned.fleet.id, req.params.email);
      if (!out.removed) return res.status(404).json({ error: "Member role not found" });
      res.json({ ok: true, fleetId: owned.fleet.id, removed: normalizeWorkspaceEmail(req.params.email) });
    } catch (err) {
      console.error("[fleets] member role remove error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id", (req, res) => {
    try {
      const owned = requireWorkspaceReader(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const members = db.listMembers(owned.fleet.id);
      const tasks = taskIndexFor(owned.fleet.id);
      const resolveMember = rosterResolver();
      const model = modelCtx();
      const budgets = budgetRowsFor(ctx);
      // 角色行按 memberId 索引后挂到每个岗的视图上（9.1）：前端不必自己做 join，
      // 也避免「列表里有 roleStates、面板上却读不到」这种两处不一致。
      const roleByMember = new Map(db.listRoleStates(owned.fleet.id).map((r) => [r.memberId, r]));
      const views = members.map((m) => ({
        ...memberView(db, owned.fleet, m, tasks, { resolver: resolveMember, model, budgets }),
        role: roleByMember.get(m.id) ?? null,
      }));
      const statusCounts = {};
      for (const v of views) statusCounts[v.status] = (statusCounts[v.status] ?? 0) + 1;
      db.expireOpenDecisions(owned.fleet.id);
      res.json({
        fleet: owned.fleet,
        members: views,
        statusCounts,
        ...archivedNoticeFields(owned.fleet),
        // 同一口径 (openspec: owner-inbox)：舰队详情页的拍板按钮与抽屉标题
        // 都读这个数，必须与入口徽标一致；deputy 的数在 deputyOpenCount。
        openDecisions: db.countOwnerOpenDecisions(owned.fleet.id),
        decisionPolicy: owned.fleet.decisionPolicy,
        // add-agent-builder-workspace 7.2（D7 回链）：来源蓝图 id 从已装包的
        // 铸造追溯读出——只读投影，非新数据形状；无来源包时缺席。
        blueprintId: sourceBlueprintId(owned.fleet),
        // 生效插件（add-fleet-plugin-declaration 3.1/3.2）：从补丁层实时派生，
        // 不落库（D5）——补丁行改了，下一次读就是新值。`source` 区分「团队声明」
        // 与「部署默认启用」；声明了但不在生效集合里的（例如未供给）不显示。
        plugins: fleetPluginsForView(owned.fleet, ctx),
        // 角色状态（establish-agent-role-and-fitness-plane 5.1）：一架一岗一行，
        // 没建过角色行的岗不出现（不是空对象）——「没有角色」与「角色器官为空」
        // 必须可区分。读面无副作用，不自动建行。
        roleStates: db.listRoleStates(owned.fleet.id),
        // Workspace 成员角色（yizuo us-yz-member-roles）：owner 隐式 + 已分配
        // 的 viewer/operator 行；myRole 是本次请求者的生效角色（读面可据此
        // 隐藏只读成员不能用的按钮，写面的拒绝仍以路由闸为准）。
        memberRoles: db.listFleetMemberRoles(owned.fleet.id),
        myRole: owned.role ?? "owner",
      });
    } catch (err) {
      console.error("[fleets] detail error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // us-yz-workspace-lifecycle A2: restore an archived workspace. This is the
  // one door out of `archived` (PATCH stays terminal for existing callers and
  // the batch guard). Nothing is recreated — archive kept every row; flipping
  // state back and reconciling brings the team, roster and run history back in
  // place. Default target is `paused` (safe: no cadence resumes behind the
  // owner's back); body { state: "active" } restores directly to active.
  router.post("/:id/restore", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state !== "archived") {
        return res.status(409).json({
          error: "Workspace is not archived",
          code: "workspace_not_archived",
          fleet: { id: fleet.id, name: fleet.name, state: fleet.state },
        });
      }
      const requested = req.body?.state;
      if (requested !== undefined && !["active", "paused"].includes(requested)) {
        return res.status(400).json({ error: "state must be active or paused" });
      }
      const targetState = requested ?? "paused";
      const db = getFleetDatabase();
      const updated = db.updateFleet(
        fleet.id,
        { state: targetState },
        auditMeta(req, `POST /api/fleets/${fleet.id}/restore`),
      );
      syncFleetPlugins(db);
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.json({
        ok: true,
        restored: true,
        previousState: "archived",
        fleet: updated,
        memberCount: db.listMembers(fleet.id).length,
        reconcile,
      });
    } catch (err) {
      console.error("[fleets] restore error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.patch("/:id", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      const { name, state, defaultModel, effort, contextBudget } = req.body ?? {};
      const updates = {};

      if (name !== undefined) {
        if (!name || typeof name !== "string" || !name.trim()) {
          return res.status(400).json({ error: "Fleet name must be a non-empty string" });
        }
        updates.name = name.trim().slice(0, 120);
      }
      if (defaultModel !== undefined) {
        if (defaultModel !== null) {
          const err = fleetModelChoiceError({ model: defaultModel, roster: modelRoster() });
          if (err) return res.status(400).json({ error: `defaultModel: ${err}` });
        }
        updates.defaultModel = defaultModel;
      }
      if (state !== undefined) {
        if (!FLEET_STATES.includes(state)) {
          return res.status(400).json({ error: `state must be one of ${FLEET_STATES.join(", ")}` });
        }
        if (fleet.state === "archived") {
          return res.status(409).json({ error: "This fleet is archived — archived is terminal" });
        }
        updates.state = state;
      }
      // internal (meta-fleet flag): admin-only — a meta-team reservation lane
      // is a cell-level control, not an owner-level one.
      if (req.body?.internal !== undefined) {
        if (!ctx?.isAdminUser?.(owned.user)) {
          return res.status(403).json({ error: "Only an administrator may mark a fleet as internal" });
        }
        updates.internal = Boolean(req.body.internal);
      }
      if (req.body?.orchestration !== undefined) {
        const orch = req.body.orchestration;
        // Full graph validation against the live member set — edges reference
        // posts, so the section lands after the posts exist (create-time
        // fleets have no members: mode/constraints pass, edges cannot).
        const check = validateOrchestration({ members: getFleetDatabase().listMembers(fleet.id), orchestration: orch });
        if (!check.ok) {
          return res.status(400).json({ error: "orchestration: " + check.errors[0].error, errors: check.errors });
        }
        updates.orchestration = orch;
        // 交叉闸（fleet-run-concurrency 2.5）的舰队门：把 constraints.workbench 从
        // auto 改回 off 会让已有 concurrency>1 的岗位变成非法生效态。同一条闸必须
        // 覆盖这扇门——否则「先配并行、再撤隔离」绕过了建岗与 PATCH 两道闸。
        const newWb = orch?.constraints?.workbench ?? null;
        const newConc = orch?.constraints?.concurrency ?? null;
        const violators = getFleetDatabase()
          .listMembers(fleet.id)
          .filter((m) => {
            const c = (m.concurrency ?? null) ?? newConc ?? 1;
            const w = (m.workbench ?? null) ?? newWb ?? "off";
            return parallelNeedsWorkbench({ concurrency: c, workbench: w });
          });
        if (violators.length) {
          const names = violators.slice(0, 5).map((m) => `'${m.title}'`).join(", ");
          return res.status(400).json({
            error: `this orchestration change leaves ${violators.length} post(s) parallel without isolation (${names}${violators.length > 5 ? ", …" : ""}) — 并行运行必须各自独占工作台`,
            code: "fleet_parallel_needs_workbench",
          });
        }
      }

      // Config dimensions at fleet level (add-agent-config-dims D4): the fleet
      // default an undeclared post inherits. Same shape gate as the post PATCH.
      const dims = validateConfigDims({ effort, contextBudget }, effortUnionFrom(ctx?.dshModels));
      if (dims.error) return res.status(400).json({ error: dims.error });
      if (effort !== undefined) updates.effort = dims.effort;
      if (contextBudget !== undefined) updates.contextBudget = dims.contextBudget;

      // 输入策略（add-input-request-cards D8）：null 清空 = 恢复继承。
      if (req.body?.inputPolicy !== undefined) {
        updates.inputPolicy = req.body.inputPolicy;
      }

      // Fleet-level shared workspace (land-fleet-workspace-on-run-domain):
      // same shape as the facet's {root, members?}; null clears.
      if (req.body?.workspace !== undefined) {
        const ws = normalizeFleetWorkspace(req.body.workspace);
        if (ws === undefined) return res.status(400).json({ error: "workspace must be {root: string, members?: string[]} or null" });
        updates.workspace = ws;
      }

      const updated = getFleetDatabase().updateFleet(fleet.id, updates, auditMeta(req, `PATCH /api/fleets/${fleet.id}`));
      if (updates.state !== undefined) syncFleetPlugins(getFleetDatabase());
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.json({ fleet: updated, reconcile });
    } catch (err) {
      console.error("[fleets] patch error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Dissolve: archive + delete the materialized tasks, keep every history row.
  router.delete("/:id", async (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const { fleet } = owned;
      for (const job of cron.listJobs()) {
        if (job?.sourceTag?.fleetId === fleet.id) {
          await cron.removeJob(job.id);
        }
      }
      const updated = getFleetDatabase().updateFleet(fleet.id, { state: "archived" }, auditMeta(req, `DELETE /api/fleets/${fleet.id}`));
      // Two removal paths, both needed after the archive (union of f8e595991 on
      // the ship line and a4f71a2e8 on main — neither is a superset):
      //
      // 1) Reconcile carries the pack memory policy release
      //    (add-pack-memory-declaration 4.2): it only fires on an archived fleet
      //    whose pack has no other live team. Without this call the dissolve path
      //    archived the fleet and stopped — the policy root `d-<pack>` kept its
      //    document until some unrelated catalog change happened to sweep every
      //    fleet, which in a quiet cell may never come. Safe on an archived fleet:
      //    reconcileFleet never (re)materializes tasks for one ("archive is
      //    stop-and-keep") and the release itself degrades open.
      // 2) syncFleetPlugins recomputes the plugin rows: archive is terminal, the
      //    fleet now declares nothing, so a recompute is the whole plugin removal
      //    path (no separate delete-the-row code to drift). It filters archived
      //    fleets out itself and does NOT touch the memory policy root above.
      const reconcile = await runReconcile(fleet.id);
      syncFleetPlugins(getFleetDatabase());
      // 解编时清除所有成员的岗位坐标（give-acp-members-fleet-attribution 1.2）。
      for (const m of getFleetDatabase().listMembers(fleet.id)) {
        clearMemberFleetPost(m);
      }
      res.json({ fleet: updated, dissolved: true, reconcile });
    } catch (err) {
      console.error("[fleets] delete error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // ── Members ────────────────────────────────────────────────────────────────

  // ── Team RBAC（team-builder us-tb-rbac-by-preference）──────────────────────
  // 建队期按四层交集编译的每岗权限：查看、裁决（落决策记录）、撤销（下一
  // 次调用即时生效，不登出/不换令牌）、决策记录读面。

  router.get("/:id/members/:mid/rbac", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      res.json({ ok: true, rbac: member.rbac ?? null });
    } catch (err) {
      console.error("[fleets] member rbac read error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/members/:mid/rbac/authorize", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const action = typeof req.body?.action === "string" ? req.body.action.trim() : "";
      const resource = typeof req.body?.resource === "string" ? req.body.resource.trim() : "";
      if (!action || !resource) {
        return res.status(400).json({ error: "action and resource are required" });
      }
      const principal = {
        kind: "agent",
        id: member.id,
        teamId: owned.fleet.id,
        roleId: member.ref ?? member.id,
        ownerId: owned.fleet.ownerEmail,
      };
      const extraCtx =
        req.body?.context && typeof req.body.context === "object" && !Array.isArray(req.body.context)
          ? req.body.context
          : {};
      const context = {
        args:
          extraCtx.args !== undefined
            ? extraCtx.args
            : req.body?.args && typeof req.body.args === "object"
              ? req.body.args
              : {},
        resource: extraCtx.resource !== undefined ? extraCtx.resource : { id: resource },
        principal: extraCtx.principal ?? principal,
        env: extraCtx.env && typeof extraCtx.env === "object" ? extraCtx.env : {},
        meta: {
          channel: typeof req.body?.channel === "string" ? req.body.channel : "team-rbac-api",
          ...(extraCtx.meta && typeof extraCtx.meta === "object" ? extraCtx.meta : {}),
        },
      };
      const out = evaluateTeamMemberCall({
        principal,
        memberRbac: member.rbac ?? null,
        action,
        resource,
        channel: typeof req.body?.channel === "string" ? req.body.channel : "team-rbac-api",
        requestId: typeof req.body?.requestId === "string" ? req.body.requestId : null,
        context,
      });
      const record = db.appendRbacDecision({ fleetId: owned.fleet.id, memberId: member.id, record: out.record });
      if (!out.allowed) {
        return res.status(403).json({
          ok: false,
          error: "RBAC_DENIED",
          allowed: false,
          verdict: out.verdict,
          reason: out.reason,
          record,
        });
      }
      return res.json({
        ok: true,
        allowed: true,
        verdict: out.verdict,
        reason: out.reason,
        record,
      });
    } catch (err) {
      console.error("[fleets] member rbac authorize error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.delete("/:id/members/:mid/rbac", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const action = typeof req.body?.action === "string" ? req.body.action.trim() : "";
      const resource = typeof req.body?.resource === "string" ? req.body.resource.trim() : "";
      if (!action || !resource) {
        return res.status(400).json({ error: "action and resource are required" });
      }
      if (!member.rbac) return res.status(404).json({ error: "该岗位没有 RBAC 声明" });
      const revoked = revokeTeamPermission(member.rbac, { action, resource });
      if (!revoked.ok) return res.status(404).json({ error: revoked.error });
      const updated = db.updateMember(member.id, { rbac: revoked.rbac }, auditMeta(req, "DELETE /api/fleets/:id/members/:mid/rbac"));
      recordBuildSnapshot(owned.fleet.id, "change");
      return res.json({ ok: true, removed: revoked.removed, rbac: updated?.rbac ?? revoked.rbac });
    } catch (err) {
      console.error("[fleets] member rbac revoke error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/members/:mid/rbac/decisions", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const decisions = db.listRbacDecisions(owned.fleet.id, member.id, { limit: req.query?.limit });
      res.json({ ok: true, decisions });
    } catch (err) {
      console.error("[fleets] member rbac decisions error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // 逐岗记忆机制（us-tb-member-memory-choice A1）：查看生效机制、执行一次
  // 记忆访问裁决（拒绝也落决策记录）、回查该岗位的决策记录。
  router.get("/:id/members/:mid/memory", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      res.json({ ok: true, memberId: member.id, ...memberMemoryView({ fleet: owned.fleet, member }) });
    } catch (err) {
      console.error("[fleets] member memory view error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/members/:mid/memory/access", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const action = typeof req.body?.action === "string" ? req.body.action.trim() : "read";
      const target = req.body?.targetNamespace ?? req.body?.namespace ?? null;
      if (!target || typeof target !== "string") {
        return res.status(400).json({ error: "targetNamespace is required" });
      }
      const result = evaluateAndRecordMemberMemoryAccess({
        db,
        fleet: owned.fleet,
        member,
        action,
        targetNamespace: target,
      });
      res.status(result.allowed ? 200 : 403).json({ ok: result.allowed, ...result });
    } catch (err) {
      console.error("[fleets] member memory access error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.get("/:id/members/:mid/memory/decisions", (req, res) => {
    try {
      const owned = requireOwnedFleet(req, res);
      if (!owned) return;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== owned.fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const decisions = db.listMemoryDecisions(owned.fleet.id, member.id, { limit: req.query?.limit });
      res.json({ ok: true, decisions });
    } catch (err) {
      console.error("[fleets] member memory decisions error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/members", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived — members can no longer be added" });
      }
      const db = getFleetDatabase();

      const title = req.body?.title;
      if (!title || typeof title !== "string" || !title.trim()) {
        return res.status(400).json({ error: "Member title is required" });
      }
      const targetKind = req.body?.targetKind;
      const targetId = req.body?.targetId;
      if (!targetId || typeof targetId !== "string") {
        return res.status(400).json({ error: "targetId is required" });
      }
      if (!MEMBER_TARGET_KINDS.includes(targetKind)) {
        return res.status(400).json({ error: `targetKind must be one of ${MEMBER_TARGET_KINDS.join(", ")}` });
      }
      if (!targetResolver({ targetKind, targetId }).alive) {
        return res.status(400).json({ error: invalidTargetMessage(targetKind, targetId) });
      }
      // Unique post (design D8): persona/cluster globally hold one post; a2a
      // and tool targets are exempt (external execution / stateless calls
      // carry no attribution ambiguity).
      if (targetKind !== "a2a" && targetKind !== "tool") {
        const existing = db.findPostByTarget(targetKind, targetId);
        if (existing) {
          return res.status(409).json({
            error: `already on duty: post '${existing.member.title}' in fleet '${existing.fleet?.name ?? existing.member.fleetId}'`,
            existing: { fleetId: existing.member.fleetId, memberId: existing.member.id, title: existing.member.title },
          });
        }
      }
      const cad = normalizeCadence(req.body?.cadence, { confirmed: req.body?.confirmed, targetKind });
      const cadToolErr = toolCadenceError(targetKind, cad.cadence);
      if (cadToolErr) return res.status(400).json({ error: cadToolErr });
      if (!cad.ok) {
        return res.status(cad.code ? 400 : 400).json({ error: cad.error, ...(cad.code ? { code: cad.code } : {}) });
      }
      const kpi = normalizeKpiSlots(req.body?.kpiSlots);
      if (!kpi.ok) return res.status(400).json({ error: kpi.error });

      const modelErr = memberModelWriteError({ targetKind, body: req.body });
      if (modelErr) return res.status(400).json({ error: modelErr });

      // Config dimensions on create (fix-member-config-complete D1): the same
      // four fields PATCH accepts, behind the same gates. A create that reads a
      // field and then drops it is a silent lie — either it lands or it is
      // refused before the row exists.
      const { effort, contextBudget, carrier, packId, concurrency, workbench } = req.body ?? {};
      const dims = validateConfigDims({ effort, contextBudget }, effortUnionFrom(ctx?.dshModels));
      if (dims.error) return res.status(400).json({ error: dims.error });
      // 并行份数与工作台（fleet-run-concurrency 2.4 的建岗面）：与 PATCH 同一条闸，
      // 建岗读了这个字段却不落地就是一句静默的谎。
      const concDims = validateConcurrencyWorkbench({ concurrency, workbench }, { ceiling: CONCURRENCY_HARD_MAX });
      if (concDims.error) return res.status(400).json({ error: concDims.error });
      {
        const effConc = concDims.concurrency ?? fleet?.orchestration?.constraints?.concurrency ?? 1;
        const effWb = concDims.workbench ?? fleet?.orchestration?.constraints?.workbench ?? "off";
        if (parallelNeedsWorkbench({ concurrency: effConc, workbench: effWb })) {
          return res.status(400).json({
            error: `concurrency ${effConc} with workbench 'off' — 并行运行必须各自独占工作台（把 workbench 设为 "auto"，或在舰队 constraints 里声明）`,
            code: "member_parallel_needs_workbench",
          });
        }
      }
      if (carrier !== undefined && carrier !== null && !CARRIERS.includes(carrier)) {
        return res.status(400).json({ error: `carrier must be one of ${CARRIERS.join("|")} or null` });
      }
      if (packId !== undefined && packId !== null && (typeof packId !== "string" || !packId.trim() || packId.length > 64)) {
        return res.status(400).json({ error: "packId must be a non-empty string (≤64 chars) or null" });
      }

      // 审计官准入 (widen-deputy-to-personal-domains 3.2)：没有委托状就没有
      // 可审的东西；工具面按白名单在保存时拒绝，而不是调用时过滤——保存时
      // 拒绝是响亮的，调用时过滤是沉默的。
      if (targetKind === "auditor") {
        if (!auditorAllowedFor(db.getFleetMandatePolicy(fleet.id))) {
          return res.status(400).json({ error: "auditor requires a configured mandate — configure one domain first" });
        }
        const face = validateAuditorToolFace(req.body?.toolFace);
        if (!face.ok) return res.status(400).json({ error: face.error, rejected: face.rejected });
      }

      const parentId = req.body?.parentId ?? null;
      if (parentId) {
        const parent = db.getMember(parentId);
        if (!parent || parent.fleetId !== fleet.id) {
          return res.status(400).json({ error: "parentId must reference a member of the same fleet" });
        }
      }

      // 逐岗知库权限（us-tb-member-knowledge-role A2）：形状闸 + 不得超出团队
      // 授权（fleet.knowledgeGrants），超出的条目逐条点名，不静默截断。
      let knowledge = null;
      if (req.body?.knowledge !== undefined) {
        const checked = normalizeMemberKnowledge(req.body.knowledge, "knowledge");
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_knowledge_invalid" });
        }
        if (checked.knowledge) {
          const exceeds = checkMemberKnowledgeAgainstGrants(checked.knowledge, fleet?.knowledgeGrants ?? null);
          if (!exceeds.ok) {
            return res.status(400).json({
              error: exceeds.error,
              code: "team_knowledge_exceeds_team_grant",
              exceeding: exceeds.exceeding,
            });
          }
        }
        knowledge = checked.knowledge;
      }

      // 逐岗记忆机制 + 章程（us-tb-member-memory-choice A2）：形状闸（未知
      // store/scope/authority 拒收）+ 不得超出团队授权（fleet.memoryGrants），
      // 越出时指名字段 fail-closed，不静默降级成默认记忆机制。
      let memory = null;
      if (req.body?.memory !== undefined) {
        // 指名岗位与字段（A2 fail-closed）：未知 store/scope/authority 也要说清是哪一岗。
        const checked = normalizeMemberMemory(req.body.memory, `member '${title.trim().slice(0, 120)}' memory`);
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_memory_invalid" });
        }
        if (checked.memory) {
          const exceeds = checkMemberMemoryAgainstGrants(checked.memory, fleet?.memoryGrants ?? null, {
            memberRef: title.trim(),
          });
          if (!exceeds.ok) {
            return res.status(400).json({
              error: exceeds.error,
              code: "team_memory_exceeds_team_grant",
              exceeding: exceeds.exceeding,
            });
          }
        }
        memory = checked.memory;
      }

      // 逐岗消息通知机制（us-tb-member-notify-choice A2）：形状闸（未知渠道/
      // 档位/收件人拒收）+ 部署渠道可用性如实报告（不可用即拒，不静默改道）。
      let notification = null;
      if (req.body?.notification !== undefined) {
        const checked = normalizeMemberNotification(
          req.body.notification,
          `member '${title.trim().slice(0, 120)}' notification`,
        );
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_notification_invalid" });
        }
        if (checked.notification) {
          const available = checkMemberNotificationChannelAvailable(checked.notification, memberNotifyAvailability(), {
            memberRef: title.trim().slice(0, 120),
          });
          if (!available.ok) {
            return res.status(400).json({
              error: available.error,
              code: "fleet_member_notification_channel_unavailable",
              channel: available.channel,
            });
          }
        }
        notification = checked.notification;
      }

      const member = db.createMember({
        id: memberId(),
        fleetId: fleet.id,
        title: title.trim().slice(0, 120),
        parentId,
        targetKind,
        targetId,
        kpiSlots: kpi.kpiSlots,
        cadence: cad.cadence,
        model: req.body?.model ?? null,
        fallbackModel: req.body?.fallbackModel ?? null,
        effort: dims.effort,
        contextBudget: dims.contextBudget,
        carrier: carrier ?? null,
        packId: packId == null ? null : packId.trim(),
        concurrency: concDims.concurrency,
        workbench: concDims.workbench,
        knowledge,
        memory,
        notification,
      }, auditMeta(req, "POST /api/fleets/:id/members"));
      if (knowledge !== null) invalidateMemberPatchCache?.();
      if (memory !== null) invalidateMemberPatchCache?.();
      if (notification !== null) invalidateMemberPatchCache?.();
      const reconcile = await runReconcile(fleet.id);
      writeMemberFleetPost(fleet, member);
      const tasks = taskIndexFor(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.status(201).json({ member: memberView(db, fleet, member, tasks, { resolver: targetResolver, model: modelCtx() }), reconcile });
    } catch (err) {
      console.error("[fleets] member create error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.patch("/:id/members/:mid", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }

      const updates = {};
      const { title, parentId, cadence, kpiSlots, model, fallbackModel, effort, contextBudget, carrier, packId, concurrency, workbench } = req.body ?? {};

      if (title !== undefined) {
        if (!title || typeof title !== "string" || !title.trim()) {
          return res.status(400).json({ error: "Member title must be a non-empty string" });
        }
        updates.title = title.trim().slice(0, 120);
      }
      if (kpiSlots !== undefined) {
        const kpi = normalizeKpiSlots(kpiSlots);
        if (!kpi.ok) return res.status(400).json({ error: kpi.error });
        updates.kpiSlots = kpi.kpiSlots;
      }
      if (parentId !== undefined) {
        if (parentId !== null) {
          if (typeof parentId !== "string") {
            return res.status(400).json({ error: "parentId must be a member id or null" });
          }
          const parent = db.getMember(parentId);
          if (!parent || parent.fleetId !== fleet.id) {
            return res.status(400).json({ error: "parentId must reference a member of the same fleet" });
          }
          if (parentId === member.id || wouldCycle(db, member, parentId)) {
            return res.status(400).json({ error: "parent must not form a cycle in the org tree" });
          }
        }
        updates.parentId = parentId;
      }
      if (cadence !== undefined) {
        if (fleet.state === "archived") {
          return res.status(409).json({ error: "This fleet is archived — cadence edits are closed" });
        }
        const cad = normalizeCadence(cadence, { confirmed: req.body?.confirmed, targetKind: member.targetKind });
        if (!cad.ok) {
          return res.status(400).json({ error: cad.error, ...(cad.code ? { code: cad.code } : {}) });
        }
        const cadToolErr = toolCadenceError(member.targetKind, cad.cadence);
        if (cadToolErr) return res.status(400).json({ error: cadToolErr });
        updates.cadence = cad.cadence;
      }
      if (model !== undefined || fallbackModel !== undefined) {
        const modelErr = memberModelWriteError({ existing: member, targetKind: member.targetKind, body: { model, fallbackModel } });
        if (modelErr) return res.status(400).json({ error: modelErr });
        if (model !== undefined) updates.model = model;
        if (fallbackModel !== undefined) updates.fallbackModel = fallbackModel;
      }

      // Config dimensions (add-agent-config-dims D5): the SAME shape gates as
      // the model — an effort must be a level SOME known model declares (the
      // union, since the effective model may change later), a budget must be a
      // sane positive integer. null/"" clears a declaration.
      const dims = validateConfigDims({ effort, contextBudget }, effortUnionFrom(ctx?.dshModels));
      if (dims.error) return res.status(400).json({ error: dims.error });
      if (effort !== undefined) updates.effort = dims.effort;
      if (contextBudget !== undefined) updates.contextBudget = dims.contextBudget;
      if (carrier !== undefined) {
        if (carrier !== null && !CARRIERS.includes(carrier)) {
          return res.status(400).json({ error: `carrier must be one of ${CARRIERS.join("|")} or null` });
        }
        updates.carrier = carrier ?? null;
      }

      // 并行份数与工作台（fleet-run-concurrency 2.4）：与 effort/contextBudget 同一
      // 纪律——值域一个闸，交叉判定看**生效值**。岗位未写 workbench 而舰队层写了
      // auto 是合法的，所以交叉闸必须先按 member → fleet constraints → 部署符号
      // 解析，再判「并行是否各自独占一桌」。
      const concDims = validateConcurrencyWorkbench({ concurrency, workbench }, { ceiling: CONCURRENCY_HARD_MAX });
      if (concDims.error) return res.status(400).json({ error: concDims.error });
      if (concurrency !== undefined) updates.concurrency = concDims.concurrency;
      if (workbench !== undefined) updates.workbench = concDims.workbench;
      if (concurrency !== undefined || workbench !== undefined) {
        // Effective values after this patch: the incoming declaration wins where
        // present, else the live row, else the fleet constraints, else the default.
        const effConc = (concurrency !== undefined ? concDims.concurrency : member.concurrency ?? null)
          ?? fleet?.orchestration?.constraints?.concurrency ?? 1;
        const effWb = (workbench !== undefined ? concDims.workbench : member.workbench ?? null)
          ?? fleet?.orchestration?.constraints?.workbench ?? "off";
        if (parallelNeedsWorkbench({ concurrency: effConc, workbench: effWb })) {
          return res.status(400).json({
            error: `concurrency ${effConc} with workbench 'off' — 并行运行必须各自独占工作台（把 workbench 设为 "auto"，或在舰队 constraints 里声明）`,
            code: "member_parallel_needs_workbench",
          });
        }
      }

      // Runner disambiguation (add-runner-packid-disambiguation): the optional
      // pack binding — cross-pack same-key agent keys resolve through it;
      // null clears the binding (the agent key alone decides).
      if (packId !== undefined) {
        if (packId !== null && (typeof packId !== "string" || !packId.trim() || packId.length > 64)) {
          return res.status(400).json({ error: "packId must be a non-empty string (≤64 chars) or null" });
        }
        updates.packId = packId === null ? null : packId.trim();
      }

      // 输入策略（add-input-request-cards D8）：岗位层覆盖舰队层；null 清空。
      if (req.body?.inputPolicy !== undefined) {
        updates.inputPolicy = req.body.inputPolicy;
      }

      // 播报音色（add-room-voice-and-catalog）：`{model, voice}` 目录条目引用；
      // null 清空 = 沿用部署默认。写面以目录校验——录一个目录外的音色，上游会
      // 静默换回默认音还回 200，那正是这条闸要挡的形状。
      if (req.body?.voice !== undefined) {
        const voice = req.body.voice;
        if (voice === null) {
          updates.voice = null;
        } else {
          const model = typeof voice?.model === "string" ? voice.model.trim() : "";
          const name = typeof voice?.voice === "string" ? voice.voice.trim() : "";
          const entry = voiceCatalog.entryFor({ model, voice: name });
          if (!entry) {
            const opts = voiceCatalog.get().entries.map((e) => `${e.model}/${e.voice} (${e.label})`).join(", ");
            return res.status(400).json({ error: `unknown voice pair "${model}/${name}"; select one of: ${opts}`, code: "voice_not_in_catalog" });
          }
          updates.voice = { model: entry.model, voice: entry.voice };
        }
      }

      // Execution harness (unify-harness-capability-domain D5): null clears;
      // an id must resolve to a catalog execute facet. Placement stays carrier.
      if (req.body?.harness !== undefined) {
        const harness = req.body.harness;
        if (harness === null) {
          updates.harness = null;
        } else if (typeof harness !== "string" || !harness.trim() || harness.length > 64) {
          return res.status(400).json({ error: "harness must be a harness id (non-empty string, ≤64 chars) or null", code: "harness_invalid" });
        } else {
          const rec = getHarness(harness);
          if (!rec || !rec.execute) {
            return res.status(400).json({ error: `harness '${harness}' is not an execute-capable harness in the catalog`, code: "harness_not_executable" });
          }
          updates.harness = rec.id;
        }
      }

      // 逐岗知库权限（us-tb-member-knowledge-role A2）：写面同一套闸——形状 +
      // 不得超出团队授权；null 清空声明。超出的条目逐条点名，不静默截断。
      if (req.body?.knowledge !== undefined) {
        const checked = normalizeMemberKnowledge(req.body.knowledge, "knowledge");
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_knowledge_invalid" });
        }
        if (checked.knowledge) {
          const exceeds = checkMemberKnowledgeAgainstGrants(checked.knowledge, fleet?.knowledgeGrants ?? null, {
            memberRef: member.ref ?? member.id,
          });
          if (!exceeds.ok) {
            return res.status(400).json({
              error: exceeds.error,
              code: "team_knowledge_exceeds_team_grant",
              exceeding: exceeds.exceeding,
            });
          }
        }
        updates.knowledge = checked.knowledge;
      }

      // 逐岗记忆机制 + 章程（us-tb-member-memory-choice A2）：写面同一套闸；
      // null 清空声明，越出团队授权逐字段点名，不静默降级。
      if (req.body?.memory !== undefined) {
        // 指名岗位与字段（A2 fail-closed）：未知 store/scope/authority 也要说清是哪一岗。
        const memberRef = member.ref ?? member.title ?? member.id;
        const checked = normalizeMemberMemory(req.body.memory, `member '${memberRef}' memory`);
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_memory_invalid" });
        }
        if (checked.memory) {
          const exceeds = checkMemberMemoryAgainstGrants(checked.memory, fleet?.memoryGrants ?? null, {
            memberRef,
          });
          if (!exceeds.ok) {
            return res.status(400).json({
              error: exceeds.error,
              code: "team_memory_exceeds_team_grant",
              exceeding: exceeds.exceeding,
            });
          }
        }
        updates.memory = checked.memory;
      }

      // 逐岗消息通知机制（us-tb-member-notify-choice A2）：写面同一套闸——形状
      // 校验 + 部署渠道可用性如实报告；null 清空声明，不静默改走默认渠道。
      if (req.body?.notification !== undefined) {
        const memberRef = member.ref ?? member.title ?? member.id;
        const checked = normalizeMemberNotification(
          req.body.notification,
          `member '${memberRef}' notification`,
        );
        if (!checked.ok) {
          return res.status(400).json({ error: checked.error, code: "fleet_member_notification_invalid" });
        }
        if (checked.notification) {
          const available = checkMemberNotificationChannelAvailable(checked.notification, memberNotifyAvailability(), {
            memberRef,
          });
          if (!available.ok) {
            return res.status(400).json({
              error: available.error,
              code: "fleet_member_notification_channel_unavailable",
              channel: available.channel,
            });
          }
        }
        updates.notification = checked.notification;
      }

      const updated = db.updateMember(member.id, updates, auditMeta(req, "PATCH /api/fleets/:id/members/:mid"));
      if (Object.hasOwn(updates, "knowledge")) invalidateMemberPatchCache?.();
      if (Object.hasOwn(updates, "memory")) invalidateMemberPatchCache?.();
      if (Object.hasOwn(updates, "notification")) invalidateMemberPatchCache?.();
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      const tasks = taskIndexFor(fleet.id);
      res.json({ member: memberView(db, fleet, updated, tasks, { resolver: targetResolver, model: modelCtx() }), reconcile });
    } catch (err) {
      console.error("[fleets] member patch error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  // Restaff (换防, ADR-0031): swap the incumbent targetRef in place — the
  // post identity, tree position, KPI slots, and report history are untouched.
  // Default keeps the dedicated session's conversation; freshSession clears
  // it for a clean handover.
  router.post("/:id/members/:mid/swap", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived — restaffing is closed" });
      }
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      const targetKind = req.body?.targetKind;
      const targetId = req.body?.targetId;
      if (!targetId || typeof targetId !== "string") {
        return res.status(400).json({ error: "targetId is required" });
      }
      if (!MEMBER_TARGET_KINDS.includes(targetKind)) {
        return res.status(400).json({ error: `targetKind must be one of ${MEMBER_TARGET_KINDS.join(", ")}` });
      }
      if (!targetResolver({ targetKind, targetId }).alive) {
        return res.status(400).json({ error: invalidTargetMessage(targetKind, targetId) });
      }
      if (targetKind !== "a2a" && targetKind !== "tool") {
        const existing = db.findPostByTarget(targetKind, targetId, { excludeMemberId: member.id });
        if (existing) {
          return res.status(409).json({
            error: `already on duty: post '${existing.member.title}' in fleet '${existing.fleet?.name ?? existing.member.fleetId}'`,
            existing: { fleetId: existing.member.fleetId, memberId: existing.member.id, title: existing.member.title },
          });
        }
      }
      // Post model belongs to persona posts only (add-fleet-post-model F1):
      // restaffing to an a2a/cluster target with a model declared would leave
      // a dead declaration on a post whose model is owned elsewhere — refuse.
      // 审计官与 persona 同权：换防到 auditor 不该要求先清模型（它可以有自己的模型）。
      if (!isPersonaBackedTargetKind(targetKind) && (member.model || member.fallbackModel)) {
        return res.status(400).json({ error: "this post declares a model — clear it before restaffing to a non-persona target" });
      }

      // 清史重开: clear the dedicated session's conversation before the new
      // incumbent takes over. Report history lives elsewhere (刀2) and is
      // never touched. A session with a turn in flight cannot be cleared —
      // the swap is refused rather than half-applied.
      //
      // fix-fleet-round-discipline D6: the dsh-side delete inside
      // deleteSession is best-effort (old runtimes have no session/delete RPC
      // and the failure is swallowed) — acceptable BY CONTRACT now: the
      // guarantee lives in the round rotation (cron-runner D4), which gives
      // this post's next round a fresh child conversation id regardless of
      // whether the child-side delete landed, so the new incumbent can never
      // inherit the old one's child-side state (production 2026-10-25: the
      // swap cleared only the mirror; the child resumed its 2.36MB session).
      // 换防交接锚 (add-fleet-memory-anchors D2): the swap fact lands BEFORE
      // the history wipe — "清史改为交接后清" — so the page can carry the
      // outgoing incarnation's last-turn anchor (身体换了，记忆跟着走). The
      // wipe semantics below are unchanged.
      let outgoingAnchor = "";
      try {
        const last = db.listTurnEvents?.(member.id, { limit: 1 })?.[0] ?? null;
        if (last) {
          outgoingAnchor = ` 离任锚：末次回合 turn_id=${last.turnId ?? "-"} status=${last.status} model=${last.model ?? "-"} carrier=${last.carrier ?? "-"}`;
        }
      } catch { /* anchor is best-effort */ }
      try {
        ctx?.captureFleetFact?.(fleet.id, member.id, "swap", `岗位「${member.title}」换防`, `新在岗者 ${String(targetId).slice(0, 80)}${req.body?.freshSession === true ? "（清史重开——对话史清空，记忆与报数史照旧）" : ""}${outgoingAnchor}`);
      } catch { /* capture never surfaces */ }

      if (req.body?.freshSession === true) {
        const task = taskIndexFor(fleet.id).get(member.id);
        if (task?.sessionId) {
          try {
            await chatHistory.deleteSession(task.sessionId);
          } catch (err) {
            if (err?.code === "active") {
              return res.status(409).json({ error: "The post's session has a turn in flight — retry the swap after it settles" });
            }
            // not_found (or a best-effort dsh hiccup) = nothing to clear.
          }
        }
      }

      const updated = db.updateMember(member.id, { targetKind, targetId }, auditMeta(req, "POST /api/fleets/:id/members/:mid/swap"));
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      // 换防后重算坐标（give-acp-members-fleet-attribution 1.2）：旧 target 的
      // fleet_post 清空，新 target 的写入。旧成员若不再属于任何舰队则清空。
      {
        const oldTargetId = member.targetId;
        if (oldTargetId && oldTargetId !== targetId && isAttributableTargetKind(member.targetKind)) {
          clearMemberFleetPost({ ...member, targetId: oldTargetId });
        }
        writeMemberFleetPost(fleet, updated);
      }
      const tasks = taskIndexFor(fleet.id);
      const view = memberView(db, fleet, updated, tasks, { resolver: targetResolver, model: modelCtx() });
      res.json({ member: view, reconcile });
    } catch (err) {
      console.error("[fleets] swap error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.delete("/:id/members/:mid", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived — its history rows are frozen" });
      }
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      // Children are re-parented to the removed post's parent (the tree edge
      // must never dangle); the reconcile pass then removes the task.
      const children = db.listMembers(fleet.id).filter((m) => m.parentId === member.id);
      for (const child of children) {
        db.updateMember(child.id, { parentId: member.parentId ?? null }, auditMeta(req, `DELETE /api/fleets/${fleet.id}/members/${req.params.mid}`));
      }
      // Orchestration edges must not dangle either: any edge touching the
      // removed post drops with it (explicit-by-declaration, gone-by-removal).
      if (fleet.orchestration?.edges?.length) {
        const kept = fleet.orchestration.edges.filter(
          (e) => (e.from ?? null) !== member.id && e.to !== member.id,
        );
        if (kept.length !== fleet.orchestration.edges.length) {
          db.updateFleet(fleet.id, { orchestration: { ...fleet.orchestration, edges: kept } }, auditMeta(req, `DELETE /api/fleets/${fleet.id}/members/${req.params.mid}`));
        }
      }
      db.deleteMember(member.id, auditMeta(req, `DELETE /api/fleets/${fleet.id}/members/${req.params.mid}`));
      clearMemberFleetPost(member);
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.json({ removed: member.id, reparented: children.map((c) => c.id), reconcile });
    } catch (err) {
      console.error("[fleets] member delete error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/members/:mid/pause", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived — cadence writes are closed" });
      }
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      if (!member.cadence) {
        return res.status(400).json({ error: "A passive post has no cadence to pause" });
      }
      const updated = db.updateMember(member.id, { cadence: { ...member.cadence, enabled: false } }, auditMeta(req, "POST /api/fleets/:id/members/:mid/pause"));
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.json({ member: { id: updated.id, cadence: updated.cadence }, reconcile });
    } catch (err) {
      console.error("[fleets] member pause error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  router.post("/:id/members/:mid/resume", async (req, res) => {
    try {
      const owned = requireWorkspaceOperator(req, res);
      if (!owned) return;
      const { fleet } = owned;
      if (fleet.state === "archived") {
        return res.status(409).json({ error: "This fleet is archived — cadence writes are closed" });
      }
      const db = getFleetDatabase();
      const member = db.getMember(req.params.mid);
      if (!member || member.fleetId !== fleet.id) {
        return res.status(404).json({ error: "Member not found" });
      }
      if (!member.cadence) {
        return res.status(400).json({ error: "A passive post has no cadence to resume" });
      }
      const updated = db.updateMember(member.id, { cadence: { ...member.cadence, enabled: true } }, auditMeta(req, "POST /api/fleets/:id/members/:mid/resume"));
      const reconcile = await runReconcile(fleet.id);
      recordBuildSnapshot(fleet.id, "change");
      res.json({ member: { id: updated.id, cadence: updated.cadence }, reconcile });
    } catch (err) {
      console.error("[fleets] member resume error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  if (typeof guard === "function") app.use(mount, guard, router);
  else app.use(mount, router);
}
