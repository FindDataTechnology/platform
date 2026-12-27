// ── facet spec: Spec-Driven Harness layer CLI ────────────────────────────────
//
//   facet spec contract [--ledger|--static] [--blueprint <id>] [--strict]
//   facet spec capability list [--status <s>] [--kind <k>]
//   facet spec capability register --file <cap.json> [--tenant <id>]
//   facet spec capability reuse --capability <id> --change <id> --evidence <ref> [--outcome reused]
//   facet spec capability candidates [--status proposed|promoted|rejected] [--kind <kind>]
//   facet spec capability propose --file <candidate.json>
//   facet spec capability promote --id cand:<id> --file <patch.json>
//   facet spec capability reject --id cand:<id> --reason <text>
//   facet spec capability audit
//   facet spec memory writeback --file <candidate.json> [--no-auto-accept] [--auto-reject]
//   facet spec memory candidates [--status pending|accepted|rejected]
//   facet spec memory accept --id <candidateId>
//   facet spec memory reject --id <candidateId> [--reason <text>]
//   facet spec memory entries [--project <id>] [--scope <scope>] [--status active|superseded|expired|all] [--as-of <iso>]
//   facet spec memory feedback --entry <entryId> --outcome used|success|contradicted [--evidence <ref>]
//   facet spec memory review --entry <entryId> --decision keep|pin|unpin|expire [--note <text>]
//   facet spec memory reviews [--entry <entryId>] [--decision <d>] [--limit N]
//   facet spec memory review-queue [--priority high|normal|low] [--action review|expire] [--reason <r>] [--limit N]
//   facet spec memory review-batch --file <batch.json> [--apply] [--actor <who>] [--note <text>]
//   facet spec memory review-batches [--project <p>] [--apply] [--limit N]
//   facet spec memory transfer-export [--tenant <id>] [--project <p>] [--scope <s>] [--harness <h>] [--note <text>]
//   facet spec memory transfer-import --file <bundle.json> [--tenant <id>] [--project <p>] [--scope <s>] [--on-conflict skip|supersede] [--apply] [--actor <who>] [--note <text>]
//   facet spec memory transfer-runs [--tenant <id>] [--project <p>] [--scope <s>] [--apply] [--limit N]
//   facet spec memory conflicts [--tenant <id>] [--project <p>] [--scope <s>] [--status open|resolved|all] [--run <id>] [--limit N]
//   facet spec memory conflict --id <conflictId> [--tenant <id>]
//   facet spec memory conflict-resolve --id <conflictId> --action keep_target|accept_source|merge_evidence [--actor <who>] [--note <text>] [--tenant <id>]
//   facet spec memory lineage --id <entryId> [--tenant <id>]
//   facet spec memory lineages [--tenant <id>] [--project <p>] [--scope <s>] [--limit N]
//   facet spec memory lineage-diff --before <file> --after <file>
//   facet spec memory health
//   facet spec memory context [--tenant <t>] [--project <p>] [--scope <s>] [--harness <h>] [--as-of <iso>]
//                             [--role <r>] [--token-budget N] [--format json|md]
//   facet spec memory eval [--harnesses doubao-acp,doubao-cdp]
//   facet spec perspective [--scope all_tasks|task|change] [--target <id>] [--format json|md]
//   facet spec interaction list [--change <id>] [--narrative <id>] [--status open]
//   facet spec interaction post --file <interaction.json>
//   facet spec interaction ack --id <interactionId> [--by <agent>] [--status acked]
//   facet spec runtime assemble --file <assembly-input.json> [--tenant <id>] [--project <id>]
//   facet spec runtime list [--goal <text>] [--session-key <key>] [--limit N]
//   facet spec runtime show --id <assemblyId> [--verify]
//   facet spec runtime executions [--session-key <key>] [--task-id <id>] [--status <s>] [--limit N]
//   facet spec runtime execution --id <executionId>
//   facet spec runtime checkpoints [--session-key <key>] [--limit N]
//   facet spec runtime leases [--session-key <key>] [--limit N]
//   facet spec runtime turns [--session-key <key>] [--task-id <id>] [--limit N]
//
// Output: one JSON document per call (or markdown when --format md).
// PG-only: shared 5432 instance, FACET_NARRATIVE_DATABASE_URL / TIDE_PG_*.

import fs from "node:fs";
import { createHarnessLayerStore } from "../../lib/harness-layer-store.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import {
  renderMemoryContextMarkdown,
  summarizeBoardMemoryHealth,
} from "../../lib/harness-memory-contract.js";
import {
  projectPerspective,
  renderPerspectiveMarkdown,
} from "../../lib/perspective-ledger.js";
import { summarizeBoardContract } from "../../lib/harness-contract.js";
import { auditContractRepo } from "../../scripts/lib/harness-contract-repo.js";
import {
  buildRuntimeAssembly,
  verifyRuntimeAssembly,
  runtimeAssemblySummary,
} from "../../lib/capability-runtime.js";
import {
  buildMemoryReviewQueue,
  filterMemoryReviewQueue,
} from "../../lib/memory-review-queue.js";
import { MEMORY_TRANSFER_BUNDLE_SCHEMA } from "../../lib/memory-transfer.js";
import { summarizeMemoryConflicts } from "../../lib/memory-conflict.js";
import { diffMemoryLineages } from "../../lib/memory-lineage.js";

export const SPEC_USAGE = [
  "usage: facet spec <contract|capability|memory|perspective|interaction|runtime> [subcommand] [options]",
  "",
  "  contract [--ledger|--static] [--blueprint <id>] [--strict]",
  "  capability list [--status draft|ready|deprecated] [--kind <kind>]",
  "  capability register --file <cap.json>",
  "  capability reuse --capability <id> --change <id> --evidence <ref> [--outcome reused]",
  "  capability candidates [--status proposed|promoted|rejected] [--kind <kind>] [--project <p>]",
  "  capability propose --file <candidate.json>   (或 --kind --name --contract --evidence --source_ref)",
  "  capability promote --id <candidateId> --file <patch.json>   (需 contract/tests/sourceRefs)",
  "  capability reject --id <candidateId> --reason <text>",
  "  capability audit",
  "  memory writeback --file <candidate.json> [--no-auto-accept] [--auto-reject]",
  "  memory candidates [--status pending|accepted|rejected] [--project <id>] [--recommendation <r>]",
  "  memory audit [--tenant <id>] [--project <id>]",
  "  memory usage [--tenant <id>] [--entry <entryId>]",
  "  memory accept --id <candidateId>",
  "  memory reject --id <candidateId> [--reason <text>]",
  "  memory entries [--project <id>] [--scope <scope>] [--status active|superseded|expired|all] [--as-of <iso>]",
  "  memory feedback --entry <entryId> --outcome used|success|contradicted [--evidence <ref>]",
  "  memory review --entry <entryId> --decision keep|pin|unpin|expire [--note <text>] [--actor <who>] [--tenant <id>]",
  "  memory reviews [--tenant <id>] [--entry <entryId>] [--decision keep|pin|unpin|expire] [--batch <batchId>] [--limit N]",
  "  memory review-queue [--tenant <id>] [--project <p>] [--scope <s>] [--priority high|normal|low] [--action review|expire] [--reason <r>] [--limit N]",
  "  memory review-batch --file <batch.json> [--apply] [--actor <who>] [--note <text>] [--tenant <id>] [--project <p>]",
  "  memory review-batches [--tenant <id>] [--project <p>] [--apply] [--limit N]",
  "  memory transfer-export [--tenant <id>] [--project <p>] [--scope <s>] [--harness <h>] [--note <text>]",
  "  memory transfer-import --file <bundle.json> [--tenant <id>] [--project <p>] [--scope <s>] [--on-conflict skip|supersede] [--apply] [--actor <who>] [--note <text>]",
  "  memory transfer-runs [--tenant <id>] [--project <p>] [--scope <s>] [--apply] [--limit N]",
  "  memory conflicts [--tenant <id>] [--project <p>] [--scope <s>] [--status open|resolved|all] [--run <id>] [--limit N]",
  "  memory conflict --id <conflictId> [--tenant <id>]",
  "  memory conflict-resolve --id <conflictId> --action keep_target|accept_source|merge_evidence [--actor <who>] [--note <text>] [--tenant <id>]",
  "  memory lineage --id <entryId> [--tenant <id>]",
  "  memory lineages [--tenant <id>] [--project <p>] [--scope <s>] [--limit N]",
  "  memory lineage-diff --before <file> --after <file>   (纯离线对比，不连接 PG)",
  "  memory maintenance [--tenant <id>] [--project <id>] [--scope <scope>] [--apply] [--stale-days N] [--max-age-days N] [--max-contradictions N] [--min-confidence X]",
  "  memory maintenance-runs [--tenant <id>] [--project <id>] [--scope <scope>] [--limit N]",
  "  memory health [--tenant <id>]",
  "  memory context [--tenant <id>] [--project <id>] [--scope <scope>] [--harness <name>] [--role <role>] [--token-budget N] [--as-of <iso>] [--format json|md]",
  "  memory eval [--harnesses doubao-acp,doubao-cdp]",
  "  perspective [--scope all_tasks|task|change] [--target <id>] [--format json|md] [--limit N]",
  "  interaction list [--change <id>] [--narrative <id>] [--status open]",
  "  interaction post --file <interaction.json>",
  "  interaction ack --id <interactionId> [--by <agent>]",
  "  runtime assemble --file <assembly-input.json>   (capability 持久层 + memory 持久层 → 运行时沙箱装配)",
  "  runtime list [--goal <text>] [--session-key <key>] [--limit N]",
  "  runtime show --id <assemblyId> [--verify]",
  "  runtime executions [--session-key <key>] [--task-id <id>] [--status <s>] [--limit N]",
  "  runtime execution --id <executionId>",
  "  runtime checkpoints [--session-key <key>] [--limit N]",
  "  runtime leases [--session-key <key>] [--limit N]",
  "  runtime turns [--session-key <key>] [--task-id <id>] [--limit N]",
  "",
  "common options: --tenant <id>  --project <id>  --scope <scope>  --url <postgres-url>  --format json|md",
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "json", "static", "ledger", "strict", "no-auto-accept", "auto-reject", "all-projects", "all-scopes", "apply"]);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw Object.assign(new Error(`读取 JSON 文件失败 ${file}: ${err?.message ?? err}`), { code: "USAGE" });
  }
}

function csv(raw) {
  if (raw === undefined || raw === null) return undefined;
  return String(raw).split(",").map((s) => s.trim()).filter(Boolean);
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function fail(err) {
  process.stderr.write(`${JSON.stringify({ ok: false, error: { code: err?.code ?? "SPEC_CLI_FAILED", message: String(err?.message ?? err), ...(err?.details ? { details: err.details } : {}) } })}\n`);
}

async function withStore({ url = null, env = process.env }, fn) {
  let store = null;
  try {
    store = createHarnessLayerStore({ url, env });
    await store.ensureSchema();
    return await fn(store);
  } finally {
    try { await store?.close?.(); } catch { /* best-effort */ }
  }
}

async function cmdContract(flags, root) {
  let capabilities = null;
  let ledgerNote = null;
  if (!flags.static) {
    try {
      await withStore({ url: flags.url ?? null }, async (store) => {
        capabilities = await store.listCapabilities({ status: "ready", limit: 500 });
        ledgerNote = { checked: true, ready: capabilities.length };
      });
    } catch (err) {
      ledgerNote = { checked: false, note: String(err?.message ?? err) };
    }
  } else {
    ledgerNote = { checked: false, note: "static" };
  }
  const audit = auditContractRepo(root || process.env.FACET_WORKSPACE_ROOT || process.cwd(), {
    blueprintId: flags.blueprint ?? null,
    capabilities,
  });
  out({ ok: true, schema: "harness-layer-cli/1", contract: audit, board: summarizeBoardContract(audit), ledger: ledgerNote });
  return flags.strict && audit.summary.openGateFailures > 0 ? 1 : 0;
}

async function cmdCapability(flags, positional) {
  const sub = positional[0] ?? "list";
  if (sub === "audit") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      out({ ok: true, schema: "harness-layer-cli/1", audit: await store.capabilityAudit() });
      return 0;
    });
  }
  if (sub === "list") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const capabilities = await store.listCapabilities({ status: flags.status ?? null, kind: flags.kind ?? null, tenantId: flags.tenant ?? null, limit: Number(flags.limit ?? 200) });
      out({ ok: true, schema: "harness-layer-cli/1", capabilities, audit: await store.capabilityAudit() });
      return 0;
    });
  }
  if (sub === "register" || sub === "upsert") {
    let raw = flags.file ? readJsonFile(flags.file) : {};
    if (!raw || typeof raw !== "object") raw = {};
    for (const [key, value] of [
      ["id", flags.id], ["kind", flags.kind], ["name", flags.name], ["status", flags.status],
      ["contract", flags.contract], ["owner", flags.owner], ["version", flags.version],
    ]) if (value !== undefined) raw[key] = value;
    if (flags.tags !== undefined) raw.tags = csv(flags.tags);
    if (flags.source_refs !== undefined) raw.sourceRefs = csv(flags.source_refs);
    if (flags.tests !== undefined) raw.tests = csv(flags.tests);
    if (flags.tenant !== undefined) raw.tenantId = flags.tenant;
    return withStore({ url: flags.url ?? null }, async (store) => {
      const capability = await store.upsertCapability(raw);
      out({ ok: true, schema: "harness-layer-cli/1", capability });
      return 0;
    });
  }
  if (sub === "reuse") {
    const event = await withStore({ url: flags.url ?? null }, async (store) => store.recordCapabilityReuse({
      capabilityId: flags.capability ?? flags.id,
      changeId: flags.change,
      outcome: flags.outcome ?? "reused",
      evidenceRef: flags.evidence ?? flags.ref,
      actor: flags.actor ?? "cli",
      note: flags.note,
      tenantId: flags.tenant,
    }));
    out({ ok: true, schema: "harness-layer-cli/1", event });
    return 0;
  }
  if (sub === "candidates") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const scope = {
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
      };
      const candidates = await store.listCapabilityCandidates({
        ...scope,
        status: flags.status ?? null,
        kind: flags.kind ?? null,
        recommendation: flags.recommendation ?? null,
        limit: Number(flags.limit ?? 200),
      });
      const audit = await store.capabilityCandidateAudit(scope);
      out({ ok: true, schema: "harness-layer-cli/1", candidates, audit });
      return 0;
    });
  }
  if (sub === "candidate") {
    const id = flags.id ?? flags.candidate;
    if (!id) throw Object.assign(new Error("capability candidate 需要 --id <cand:id>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const candidate = await store.getCapabilityCandidate(id);
      if (!candidate) throw Object.assign(new Error(`能力候选不存在：${id}`), { code: "CAPABILITY_CANDIDATE_NOT_FOUND" });
      out({ ok: true, schema: "harness-layer-cli/1", candidate });
      return 0;
    });
  }
  if (sub === "propose") {
    let raw = flags.file ? readJsonFile(flags.file) : {};
    if (!raw || typeof raw !== "object") raw = {};
    for (const [key, value] of [
      ["kind", flags.kind], ["name", flags.name], ["contract", flags.contract],
      ["suggestedCapabilityId", flags.capability_id ?? flags.capability], ["evidenceRef", flags.evidence ?? flags.ref],
      ["sourceRef", flags.source_ref], ["sourceKind", flags.source_kind], ["projectId", flags.project],
      ["changeId", flags.change], ["taskId", flags.task], ["sessionId", flags.session],
    ]) if (value !== undefined) raw[key] = value;
    if (flags.tags !== undefined) raw.tags = csv(flags.tags);
    if (flags.source_refs !== undefined) raw.sourceRefs = csv(flags.source_refs);
    if (flags.tests !== undefined) raw.tests = csv(flags.tests);
    if (flags.evidence_refs !== undefined) raw.evidenceRefs = csv(flags.evidence_refs);
    if (flags.tenant !== undefined) raw.tenantId = flags.tenant;
    if (raw.proposedBy === undefined) raw.proposedBy = flags.actor ?? "cli";
    return withStore({ url: flags.url ?? null }, async (store) => {
      const proposed = await store.proposeCapabilityCandidate(raw);
      out({ ok: true, schema: "harness-layer-cli/1", ...proposed });
      return 0;
    });
  }
  if (sub === "promote") {
    const id = flags.id ?? flags.candidate;
    if (!id) throw Object.assign(new Error("capability promote 需要 --id <cand:id>"), { code: "USAGE" });
    let patch = flags.file ? readJsonFile(flags.file) : {};
    if (!patch || typeof patch !== "object") patch = {};
    for (const [key, value] of [
      ["capabilityId", flags.capability_id ?? flags.capability], ["kind", flags.kind], ["name", flags.name],
      ["contract", flags.contract], ["owner", flags.owner], ["version", flags.version],
    ]) if (value !== undefined) patch[key] = value;
    if (flags.tags !== undefined) patch.tags = csv(flags.tags);
    if (flags.source_refs !== undefined) patch.sourceRefs = csv(flags.source_refs);
    if (flags.tests !== undefined) patch.tests = csv(flags.tests);
    return withStore({ url: flags.url ?? null }, async (store) => {
      const promoted = await store.promoteCapabilityCandidate(id, patch, { actor: flags.actor ?? "cli" });
      out({ ok: true, schema: "harness-layer-cli/1", ...promoted });
      return 0;
    });
  }
  if (sub === "reject") {
    const id = flags.id ?? flags.candidate;
    if (!id) throw Object.assign(new Error("capability reject 需要 --id <cand:id>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const candidate = await store.rejectCapabilityCandidate(id, { reason: flags.reason ?? flags.note ?? "rejected", actor: flags.actor ?? "cli" });
      out({ ok: true, schema: "harness-layer-cli/1", candidate });
      return 0;
    });
  }
  throw Object.assign(new Error(`未知 capability 子命令：${sub}`), { code: "USAGE" });
}

async function cmdMemory(flags, positional) {
  const sub = positional[0] ?? "health";
  if (sub === "lineage-diff") {
    const beforeFile = flags.before ?? positional[1];
    const afterFile = flags.after ?? positional[2];
    if (!beforeFile || !afterFile) {
      throw Object.assign(new Error("memory lineage-diff 需要 --before <file> 与 --after <file>"), { code: "USAGE" });
    }
    const before = readJsonFile(beforeFile);
    const after = readJsonFile(afterFile);
    const diff = diffMemoryLineages(before, after, { now: Date.now() });
    out({ ok: true, schema: "harness-layer-cli/1", diff });
    return 0;
  }
  if (sub === "writeback" || sub === "propose") {
    let raw = flags.file ? readJsonFile(flags.file) : {};
    if (!raw || typeof raw !== "object") raw = {};
    for (const [key, value] of [
      ["tenantId", flags.tenant], ["projectId", flags.project], ["scope", flags.scope],
      ["kind", flags.kind], ["subject", flags.subject], ["title", flags.title], ["body", flags.body],
      ["confidence", flags.confidence !== undefined ? Number(flags.confidence) : undefined],
    ]) if (value !== undefined) raw[key] = value;
    if (flags.evidence_refs !== undefined || flags.evidence !== undefined) raw.evidenceRefs = csv(flags.evidence_refs ?? flags.evidence);
    if (flags.tags !== undefined) raw.tags = csv(flags.tags);
    const source = raw.source && typeof raw.source === "object" ? { ...raw.source } : {};
    for (const [key, value] of [
      ["harness", flags.harness], ["role", flags.role], ["agentId", flags.agent], ["changeId", flags.change],
      ["narrativeId", flags.narrative], ["taskId", flags.task], ["roundId", flags.round],
    ]) if (value !== undefined) source[key] = value;
    raw.source = source;
    const autoAccept = !flags["no-auto-accept"];
    let result;
    if (flags["auto-reject"]) {
      result = await withStore({ url: flags.url ?? null }, async (store) => {
        const pending = await store.writeMemoryCandidate(raw, { autoAccept: false, actor: flags.actor ?? "cli" });
        const rejected = await store.rejectMemoryCandidate(pending.candidate.candidateId, { reason: flags.reason ?? "cli auto-reject", actor: flags.actor ?? "cli" });
        return { ...rejected, duplicate: pending.duplicate };
      });
    } else {
      result = await withStore({ url: flags.url ?? null }, async (store) => store.writeMemoryCandidate(raw, { autoAccept, actor: flags.actor ?? "cli" }));
    }
    out({ ok: true, schema: "harness-layer-cli/1", ...result });
    return 0;
  }
  if (sub === "candidates") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const candidates = await store.listMemoryCandidates({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        kind: flags.kind ?? null,
        recommendation: flags.recommendation ?? null,
        status: flags.status ?? null,
        limit: Number(flags.limit ?? 200),
      });
      out({ ok: true, schema: "harness-layer-cli/1", candidates });
      return 0;
    });
  }
  if (sub === "audit") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const audit = await store.memoryPrecipitationAudit({ tenantId: flags.tenant ?? null, projectId: flags.project ?? null });
      out({ ok: true, schema: "harness-layer-cli/1", audit });
      return 0;
    });
  }
  if (sub === "usage" || sub === "usage-events") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const events = await store.listMemoryUsageEvents({
        tenantId: flags.tenant ?? null,
        entryId: flags.entry ?? flags.id ?? null,
        limit: Number(flags.limit ?? 200),
      });
      out({ ok: true, schema: "harness-layer-cli/1", events });
      return 0;
    });
  }
  if (sub === "accept" || sub === "reject") {
    const id = flags.id ?? positional[1] ?? flags.candidate;
    if (!id) throw Object.assign(new Error(`${sub} 需要 --id <candidateId>`), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = sub === "accept"
        ? await store.acceptMemoryCandidate(id, { actor: flags.actor ?? "cli" })
        : await store.rejectMemoryCandidate(id, { reason: flags.reason ?? "rejected", actor: flags.actor ?? "cli" });
      out({ ok: true, schema: "harness-layer-cli/1", ...result });
      return 0;
    });
  }
  if (sub === "entries") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const entries = await store.listMemoryEntries({
        tenantId: flags.tenant ?? "default",
        projectId: flags["all-projects"] ? null : (flags.project ?? "default"),
        scope: flags["all-scopes"] ? null : (flags.scope ?? null),
        kind: flags.kind ?? null,
        status: flags.status === "all" ? null : (flags.status ?? "active"),
        asOf: flags["as-of"] ?? flags.asOf ?? null,
        limit: Number(flags.limit ?? 200),
      });
      out({ ok: true, schema: "harness-layer-cli/1", entries });
      return 0;
    });
  }
  if (sub === "feedback") {
    const entryId = flags.entry ?? flags.id ?? positional[1];
    if (!entryId || !flags.outcome) throw Object.assign(new Error("feedback 需要 --entry <entryId> --outcome used|success|contradicted"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.recordMemoryFeedback({ entryId, outcome: flags.outcome, evidenceRef: flags.evidence ?? null, actor: flags.actor ?? "cli" });
      out({ ok: true, schema: "harness-layer-cli/1", ...result });
      return 0;
    });
  }
  if (sub === "review") {
    const entryId = flags.entry ?? flags.id ?? positional[1];
    const decision = flags.decision ?? flags.action ?? positional[2];
    if (!entryId || !decision) throw Object.assign(new Error("review 需要 --entry <entryId> --decision keep|pin|unpin|expire"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.reviewMemoryEntry({
        entryId,
        decision,
        tenantId: flags.tenant ?? null,
        actor: flags.actor ?? "cli",
        note: flags.note ?? flags.reason ?? "",
      });
      out({ ok: true, schema: "harness-layer-cli/1", ...result });
      return 0;
    });
  }
  if (sub === "reviews") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const [reviews, activeEntries] = await Promise.all([
        store.listMemoryReviews({
          tenantId: flags.tenant ?? null,
          entryId: flags.entry ?? null,
          decision: flags.decision ?? null,
          batchId: flags.batch ?? null,
          limit: Number(flags.limit ?? 50),
        }),
        store.listMemoryEntries({ tenantId: flags.tenant ?? null, status: "active", limit: 2000 }),
      ]);
      out({ ok: true, schema: "harness-layer-cli/1", pinned: activeEntries.filter((e) => e.pinned).length, reviews });
      return 0;
    });
  }
  if (sub === "review-queue") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const tenantId = flags.tenant ?? "default";
      const ts = Date.now();
      const plan = await store.planMemoryMaintenance({
        tenantId,
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        nowMs: ts,
      });
      const reviews = await store.listMemoryReviews({ tenantId, limit: 500 });
      const queue = buildMemoryReviewQueue({ actions: plan.actions, reviews, now: ts });
      const filtered = filterMemoryReviewQueue(queue, {
        priority: flags.priority ?? null,
        action: flags.action ?? null,
        reason: flags.reason ?? null,
        limit: flags.limit !== undefined ? Number(flags.limit) : 100,
      });
      out({ ok: true, schema: "harness-layer-cli/1", tenantId, queue: filtered });
      return 0;
    });
  }
  if (sub === "review-batch") {
    let raw = null;
    if (flags.file) raw = readJsonFile(flags.file);
    else if (flags.items) {
      try { raw = { items: JSON.parse(flags.items) }; } catch (err) {
        throw Object.assign(new Error(`--items 不是合法 JSON：${err?.message ?? err}`), { code: "USAGE" });
      }
    }
    if (Array.isArray(raw)) raw = { items: raw };
    raw = raw && typeof raw === "object" ? raw : {};
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.runMemoryReviewBatch({
        tenantId: flags.tenant ?? raw.tenantId ?? "default",
        projectId: flags.project ?? raw.projectId ?? "default",
        items: raw.items,
        actor: flags.actor ?? raw.actor ?? "cli",
        note: flags.note ?? raw.note ?? "",
        apply: flags.apply === true || raw.apply === true,
        batchId: flags["batch-id"] ?? raw.batchId ?? null,
      });
      out({ ok: true, schema: "harness-layer-cli/1", ...result });
      return 0;
    });
  }
  if (sub === "review-batches") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const tenantId = flags.tenant ?? "default";
      const batches = await store.listMemoryReviewBatches({
        tenantId,
        projectId: flags.project ?? null,
        apply: flags.apply === true ? true : null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", tenantId, batches });
      return 0;
    });
  }
  if (sub === "transfer-export") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const tenantId = flags.tenant ?? "default";
      const projectId = flags.project ?? "default";
      const scope = flags.scope ?? "project";
      const res = await store.exportMemoryTransfer({
        tenantId,
        projectId,
        scope,
        harness: flags.harness ?? "unknown",
        note: flags.note ?? "",
      });
      out({ ok: true, schema: "harness-layer-cli/1", tenantId, projectId, scope, bundle: res.bundle, entries: res.entries, exportedAt: res.exportedAt });
      return 0;
    });
  }
  if (sub === "transfer-import") {
    let raw = null;
    if (flags.file) raw = readJsonFile(flags.file);
    else if (flags.bundle) {
      try { raw = JSON.parse(flags.bundle); } catch (err) {
        throw Object.assign(new Error(`--bundle 不是合法 JSON：${err?.message ?? err}`), { code: "USAGE" });
      }
    }
    if (!raw || typeof raw !== "object") throw Object.assign(new Error("transfer-import 需要 --file <bundle.json> 或 --bundle '<json>'"), { code: "USAGE" });
    const bundle = raw.schema === MEMORY_TRANSFER_BUNDLE_SCHEMA ? raw : raw.bundle;
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.runMemoryTransferImport({
        tenantId: flags.tenant ?? raw.tenantId ?? "default",
        projectId: flags.project ?? raw.projectId ?? "default",
        scope: flags.scope ?? raw.scope ?? "project",
        bundle,
        onConflict: flags["on-conflict"] ?? raw.onConflict ?? "skip",
        apply: flags.apply === true || raw.apply === true,
        actor: flags.actor ?? raw.actor ?? "cli",
        note: flags.note ?? raw.note ?? "",
        runId: flags["run-id"] ?? raw.runId ?? null,
      });
      const { schema: runSchema, ...rest } = result;
      out({ ok: true, schema: "harness-layer-cli/1", runSchema, ...rest });
      return 0;
    });
  }
  if (sub === "transfer-runs") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const tenantId = flags.tenant ?? "default";
      const runs = await store.listMemoryTransferRuns({
        tenantId,
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        apply: flags.apply === true ? true : null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", tenantId, runs });
      return 0;
    });
  }
  if (sub === "conflicts") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const tenantId = flags.tenant ?? "default";
      const status = flags.status ?? "open";
      const conflicts = await store.listMemoryConflicts({
        tenantId,
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        runId: flags.run ?? flags["run-id"] ?? null,
        status,
        limit: Number(flags.limit ?? 100),
      });
      out({
        ok: true,
        schema: "harness-layer-cli/1",
        tenantId,
        status,
        count: conflicts.length,
        summary: summarizeMemoryConflicts(conflicts, { now: Date.now() }),
        conflicts,
      });
      return 0;
    });
  }
  if (sub === "conflict") {
    const id = flags.id ?? positional[1] ?? flags.conflict;
    if (!id) throw Object.assign(new Error("memory conflict 需要 --id <conflictId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const conflict = await store.getMemoryConflict(id, { tenantId: flags.tenant ?? null });
      if (!conflict) throw Object.assign(new Error(`记忆冲突不存在：${id}`), { code: "MEMORY_CONFLICT_NOT_FOUND" });
      out({ ok: true, schema: "harness-layer-cli/1", conflict });
      return 0;
    });
  }
  if (sub === "conflict-resolve") {
    const id = flags.id ?? positional[1] ?? flags.conflict;
    if (!id) throw Object.assign(new Error("memory conflict-resolve 需要 --id <conflictId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.resolveMemoryConflict(id, {
        tenantId: flags.tenant ?? "default",
        action: flags.action ?? flags.decision,
        actor: flags.actor ?? "cli",
        note: flags.note ?? "",
        nowMs: Date.now(),
      });
      const { schema: resolutionSchema, ...rest } = result;
      out({ ok: true, schema: "harness-layer-cli/1", resolutionSchema, ...rest });
      return 0;
    });
  }
  if (sub === "lineage") {
    const id = flags.id ?? positional[1] ?? flags.entry;
    if (!id) throw Object.assign(new Error("memory lineage 需要 --id <entryId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const lineage = await store.getMemoryLineage(id, { tenantId: flags.tenant ?? null });
      if (!lineage) throw Object.assign(new Error(`记忆条目不存在或不属于当前租户：${id}`), { code: "MEMORY_LINEAGE_ENTRY_NOT_FOUND" });
      out({ ok: true, schema: "harness-layer-cli/1", lineage });
      return 0;
    });
  }
  if (sub === "lineages") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.listMemoryLineages({
        tenantId: flags.tenant ?? "default",
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        limit: Number(flags.limit ?? 20),
      });
      const { schema: lineageListSchema, ...rest } = result;
      out({ ok: true, schema: "harness-layer-cli/1", lineageListSchema, ...rest });
      return 0;
    });
  }
  if (sub === "maintenance" || sub === "maintain") {
    const policy = {};
    for (const [key, flag] of [
      ["staleDays", "stale-days"],
      ["maxAgeDays", "max-age-days"],
      ["maxContradictions", "max-contradictions"],
      ["minConfidence", "min-confidence"],
    ]) {
      if (flags[flag] !== undefined) policy[key] = Number(flags[flag]);
    }
    return withStore({ url: flags.url ?? null }, async (store) => {
      const result = await store.runMemoryMaintenance({
        tenantId: flags.tenant ?? "default",
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        apply: flags.apply === true,
        actor: flags.actor ?? "cli",
        policy,
      });
      out({ ok: true, schema: "harness-layer-cli/1", ...result });
      return 0;
    });
  }
  if (sub === "maintenance-runs") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const runs = await store.listMemoryMaintenanceRuns({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        scope: flags.scope ?? null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", runs });
      return 0;
    });
  }
  if (sub === "health") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const health = await store.memoryHealth({ tenantId: flags.tenant ?? null, nowMs: Date.now() });
      out({ ok: true, schema: "harness-layer-cli/1", health, board: summarizeBoardMemoryHealth(health) });
      return 0;
    });
  }
  if (sub === "context" || sub === "context-pack") {
    let result;
    let narrativeStore = null;
    try {
      result = await withStore({ url: flags.url ?? null }, async (store) => {
        let narratives = [];
        if (flags["include-narratives"]) {
          try {
            narrativeStore = createWorkNarrativeStore({ url: flags.url ?? null, env: process.env });
            const list = await narrativeStore.listNarratives({ limit: 8 });
            narratives = list.map((n) => ({ narrativeId: n.narrativeId, title: n.title, kind: n.kind, status: n.status, phase: n.phase, summary: n.summary }));
          } catch { narratives = []; }
        }
        const pack = await store.memoryContextPack({
          tenantId: flags.tenant ?? "default",
          projectId: flags.project ?? "default",
          scope: flags.scope ?? "project",
          harness: flags.harness ?? "unknown",
          role: flags.role ?? null,
          tokenBudget: Number(flags["token-budget"] ?? flags.tokenBudget ?? 1800) || 1800,
          narratives,
          asOf: flags["as-of"] ?? flags.asOf ?? null,
        });
        return { ok: true, schema: "harness-layer-cli/1", pack };
      });
    } finally {
      try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
    }
    if (String(flags.format ?? "").toLowerCase() === "md" || String(flags.format ?? "").toLowerCase() === "markdown") {
      process.stdout.write(renderMemoryContextMarkdown(result.pack));
      return 0;
    }
    out(result);
    return 0;
  }
  if (sub === "eval") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const harnesses = csv(flags.harnesses) ?? ["doubao-acp", "doubao-cdp"];
      const evalRes = await store.memoryEvaluation({
        tenantId: flags.tenant ?? "default",
        projectId: flags.project ?? "default",
        scope: flags.scope ?? "project",
        role: flags.role ?? "agent",
        tokenBudget: Number(flags.token_budget ?? 1800) || 1800,
        harnesses,
      });
      out({ ok: true, schema: "harness-layer-cli/1", eval: evalRes });
      return 0;
    });
  }
  throw Object.assign(new Error(`未知 memory 子命令：${sub}`), { code: "USAGE" });
}

async function loadPerspectiveInputs({ store, narrativeStore, tenantId, projectId, scope, targetId, limit }) {
  const interactions = await store.listInteractions({ tenantId, projectId, limit: 500 });
  let narratives = [];
  const eventsByNarrative = {};
  if (narrativeStore) {
    try {
      const list = await narrativeStore.listNarratives({ limit: scope === "all_tasks" ? limit : 200 });
      let wanted = list;
      if (scope === "task") wanted = list.filter((n) => n.narrativeId === targetId);
      else if (scope === "change") {
        const id = String(targetId ?? "");
        wanted = list.filter((n) => n.narrativeId === id || n.narrativeId === `change:${id}` || (n.kind === "change" && n.subjectId === id));
      }
      narratives = wanted;
      for (const n of wanted) {
        try {
          eventsByNarrative[n.narrativeId] = await narrativeStore.listEvents(n.narrativeId, { limit: scope === "all_tasks" ? 80 : 300 });
        } catch {
          eventsByNarrative[n.narrativeId] = [];
        }
      }
    } catch { /* narratives unavailable */ }
  }
  return { interactions, narratives, eventsByNarrative };
}

async function cmdPerspective(flags) {
  const scope = flags.scope ?? "all_tasks";
  const targetId = flags.target ?? flags.targetId ?? null;
  const tenantId = flags.tenant ?? "default";
  const projectId = flags.project ?? "default";
  const limit = Number(flags.limit ?? 40) || 40;
  let narrativeStore = null;
  try {
    const result = await withStore({ url: flags.url ?? null }, async (store) => {
      try {
        narrativeStore = createWorkNarrativeStore({ url: flags.url ?? null, env: process.env });
        await narrativeStore.ensureSchema().catch(() => {});
      } catch {
        narrativeStore = null;
      }
      const inputs = await loadPerspectiveInputs({ store, narrativeStore, tenantId, projectId, scope, targetId, limit });
      const perspective = projectPerspective({ scope, targetId, ...inputs });
      return { ok: true, schema: "harness-layer-cli/1", perspective };
    });
    const fmt = String(flags.format ?? "").toLowerCase();
    if (fmt === "md" || fmt === "markdown") {
      process.stdout.write(renderPerspectiveMarkdown(result.perspective));
      return 0;
    }
    out(result);
    return 0;
  } finally {
    try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
  }
}

async function cmdInteraction(flags, positional) {
  const sub = positional[0] ?? "list";
  if (sub === "list") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const interactions = await store.listInteractions({
        tenantId: flags.tenant ?? "default",
        projectId: flags["all-projects"] ? null : (flags.project ?? null),
        narrativeId: flags.narrative ?? null,
        changeId: flags.change ?? null,
        status: flags.status ?? null,
        limit: Number(flags.limit ?? 200),
      });
      out({ ok: true, schema: "harness-layer-cli/1", interactions });
      return 0;
    });
  }
  if (sub === "post" || sub === "create") {
    let raw = flags.file ? readJsonFile(flags.file) : {};
    if (!raw || typeof raw !== "object") raw = {};
    for (const [key, value] of [
      ["narrativeId", flags.narrative], ["changeId", flags.change], ["taskId", flags.task],
      ["intent", flags.intent], ["summary", flags.summary], ["tenantId", flags.tenant], ["projectId", flags.project],
    ]) if (value !== undefined) raw[key] = value;
    if (flags.from_agent || flags["from-agent"]) raw.from = { agentId: flags.from_agent ?? flags["from-agent"], role: flags.from_role ?? flags["from-role"], harness: flags.from_harness ?? flags["from-harness"] };
    if (flags.to_agent || flags["to-agent"]) raw.to = { agentId: flags.to_agent ?? flags["to-agent"], role: flags.to_role ?? flags["to-role"], harness: flags.to_harness ?? flags["to-harness"] };
    if (flags.evidence !== undefined || flags.evidence_refs !== undefined) raw.evidenceRefs = csv(flags.evidence ?? flags.evidence_refs);
    if (flags.obligation_assignee || flags["obligation-assignee"]) raw.obligation = { assignee: flags.obligation_assignee ?? flags["obligation-assignee"] };
    return withStore({ url: flags.url ?? null }, async (store) => {
      const interaction = await store.createInteraction(raw);
      out({ ok: true, schema: "harness-layer-cli/1", interaction });
      return 0;
    });
  }
  if (sub === "ack") {
    const id = flags.id;
    if (!id) throw Object.assign(new Error("ack 需要 --id <interactionId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const interaction = await store.ackInteraction(id, { by: flags.by ?? "cli", status: flags.status ?? "acked" });
      out({ ok: true, schema: "harness-layer-cli/1", interaction });
      return 0;
    });
  }
  throw Object.assign(new Error(`未知 interaction 子命令：${sub}`), { code: "USAGE" });
}

async function cmdRuntime(flags, rest) {
  const sub = rest[0] ?? "list";
  if (sub === "assemble") {
    if (!flags.file) throw Object.assign(new Error("runtime assemble 需要 --file <assembly-input.json>"), { code: "USAGE" });
    const raw = readJsonFile(flags.file);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Object.assign(new Error("assembly input must be a JSON object"), { code: "USAGE" });
    const tenantId = String(flags.tenant ?? raw.tenantId ?? "default").trim() || "default";
    const projectId = String(flags.project ?? raw.projectId ?? "default").trim() || "default";
    return withStore({ url: flags.url ?? null }, async (store) => {
      let ledgerCapabilities = Array.isArray(raw.ledgerCapabilities) ? raw.ledgerCapabilities : null;
      if (!ledgerCapabilities && raw.useLedger !== false) {
        try { ledgerCapabilities = await store.listCapabilities({ tenantId, limit: 500 }); } catch { ledgerCapabilities = null; }
      }
      const assembly = buildRuntimeAssembly({
        goal: flags.goal ?? raw.goal,
        role: raw.role ?? null,
        capabilitySet: raw.capabilitySet ?? raw.capability_set ?? null,
        catalog: Array.isArray(raw.catalog) ? raw.catalog : null,
        memory: raw.memory ?? null,
        memoryPack: raw.memoryPack ?? raw.memory_pack ?? null,
        permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
        sandbox: raw.sandbox && typeof raw.sandbox === "object" ? raw.sandbox : {},
        session: raw.session && typeof raw.session === "object" ? raw.session : {},
        ledgerCapabilities,
        requireLedgerReady: raw.requireLedgerReady === true || raw.require_ledger_ready === true,
        checkpoint: raw.checkpoint && typeof raw.checkpoint === "object" ? raw.checkpoint : null,
        tenantId,
        projectId,
        taskId: raw.taskId ?? raw.task_id ?? null,
        changeId: raw.changeId ?? raw.change_id ?? null,
      });
      const saved = await store.saveRuntimeAssembly(assembly, { tenantId, projectId });
      out({ ok: true, schema: "harness-layer-cli/1", assembly: saved, summary: runtimeAssemblySummary(saved), verification: verifyRuntimeAssembly(saved) });
      return 0;
    });
  }
  if (sub === "list") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const rows = await store.listRuntimeAssemblies({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        goal: flags.goal ?? null,
        sessionKey: flags.sessionKey ?? flags["session-key"] ?? null,
        limit: Number(flags.limit ?? 50),
      });
      const assemblies = rows.map((row) => ({ ...runtimeAssemblySummary(row), tenantId: row.tenantId, projectId: row.projectId, createdAt: row.createdAt ?? null }));
      out({ ok: true, schema: "harness-layer-cli/1", count: assemblies.length, assemblies });
      return 0;
    });
  }
  if (sub === "show") {
    const id = flags.id;
    if (!id) throw Object.assign(new Error("runtime show 需要 --id <assemblyId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const assembly = await store.getRuntimeAssembly(id, { tenantId: flags.tenant ?? null, projectId: flags.project ?? null });
      if (!assembly) throw Object.assign(new Error(`runtime assembly 不存在：${id}`), { code: "RUNTIME_ASSEMBLY_NOT_FOUND" });
      out({ ok: true, schema: "harness-layer-cli/1", assembly, summary: runtimeAssemblySummary(assembly), verification: verifyRuntimeAssembly(assembly) });
      return 0;
    });
  }
  if (sub === "executions") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const executions = await store.listRuntimeExecutions({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        goal: flags.goal ?? null,
        sessionKey: flags.sessionKey ?? flags["session-key"] ?? null,
        taskId: flags.taskId ?? flags["task-id"] ?? null,
        status: flags.status ?? null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", count: executions.length, executions });
      return 0;
    });
  }
  if (sub === "execution") {
    const id = flags.id;
    if (!id) throw Object.assign(new Error("runtime execution 需要 --id <executionId>"), { code: "USAGE" });
    return withStore({ url: flags.url ?? null }, async (store) => {
      const execution = await store.getRuntimeExecution(id);
      if (!execution) throw Object.assign(new Error(`runtime execution 不存在：${id}`), { code: "RUNTIME_EXECUTION_NOT_FOUND" });
      out({ ok: true, schema: "harness-layer-cli/1", execution });
      return 0;
    });
  }
  if (sub === "checkpoints") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const checkpoints = await store.listRuntimeCheckpoints({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        sessionKey: flags.sessionKey ?? flags["session-key"] ?? null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", count: checkpoints.length, checkpoints });
      return 0;
    });
  }
  if (sub === "leases") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const leases = await store.listRuntimeLeases({
        tenantId: flags.tenant ?? null,
        sessionKey: flags.sessionKey ?? flags["session-key"] ?? null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", count: leases.length, leases });
      return 0;
    });
  }
  if (sub === "turns") {
    return withStore({ url: flags.url ?? null }, async (store) => {
      const turns = await store.listRuntimeTurns({
        tenantId: flags.tenant ?? null,
        projectId: flags.project ?? null,
        sessionKey: flags.sessionKey ?? flags["session-key"] ?? null,
        taskId: flags.taskId ?? flags["task-id"] ?? null,
        limit: Number(flags.limit ?? 50),
      });
      out({ ok: true, schema: "harness-layer-cli/1", count: turns.length, turns });
      return 0;
    });
  }
  throw Object.assign(new Error(`未知 runtime 子命令：${sub}`), { code: "USAGE" });
}

export async function specMain(argv = []) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    fail(err);
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    process.stdout.write(`${SPEC_USAGE}\n`);
    return flags.help ? 0 : 2;
  }
  try {
    const [group, ...rest] = positional;
    let code = 0;
    if (group === "contract") {
      const root = flags.root ?? process.env.FACET_WORKSPACE_ROOT ?? process.cwd();
      code = await cmdContract(flags, root);
    } else if (group === "capability") code = await cmdCapability(flags, rest);
    else if (group === "memory") code = await cmdMemory(flags, rest);
    else if (group === "perspective") code = await cmdPerspective(flags);
    else if (group === "interaction") code = await cmdInteraction(flags, rest);
    else if (group === "runtime") code = await cmdRuntime(flags, rest);
    else throw Object.assign(new Error(`未知 spec 子命令组：${group}`), { code: "USAGE" });
    return code;
  } catch (err) {
    fail(err);
    return err?.code === "USAGE" ? 2 : 1;
  }
}