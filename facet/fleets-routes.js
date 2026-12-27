// Facet fleet organization API (facet-owns-its-fleets 2.x).
//
// Everything here reads and writes the facet's OWN store (fleet-db.js →
// FACET_DATA_ROOT/fleets.db). There is deliberately no outbound call: the
// facet-platform spec's independence requirement means the fleet list and a
// team's organization detail must answer with 壹座 entirely down (task 2.1's
// check greps this file for a cross-domain URL).
//
// Boundaries kept here:
//   · organization only — no dispatch, no runner, no turn. The console view
//     model always carries `executor: null` and its posts are `no_executor`
//     ("no executor attached"), never a runtime status (spec: 只管不跑).
//   · `origin` is retired: the platform-mirrored read-only copy had no writer,
//     so the dimension is gone (sync-fleet-organization 4.1 option 1). Every
//     fleet is a facet-authoritative organization whose run-domain-owned
//     dimensions are FORWARDED to the run domain or refused honestly.
//   · the shared console view model is the same wire shape the 壹座 console
//     serves, so the same TeamConsole/ConsoleBody renderers mount unchanged.

import path from "node:path";
import { Router } from "express";
import { createFleetDatabase, staleSourceOf, mergeStructure, parentChainHasCycle, FLEET_STATES } from "./fleets-db.js";
import { tideDbPath } from "./tide-overview-routes.js";
import { normalizeFleetWorkspace, parseFleetTemplate } from "../server/fleet-template.js";
import { EDGE_KINDS } from "../server/fleet-orchestration.js";
import { validateSelections } from "./run-bridge-client.js";
import {
  listWaves,
  getWaveLedger,
  listWaveClusters,
  listWaveClaims,
  listReviews,
  listOpenEscalations,
  configureWaveLedgerDb,
} from "../lib/wave-ledger.js";
import { authorityOf, deploymentOf } from "./fleet-authority.js";

const CONSOLE_SLUG_MAX = 40;
// Edge kinds the facet can actually express (facet-fleet-staffing D4): the edge
// table has only kind/from/to. trigger/fanout/event need cron/targets/external
// sources — execution config that belongs to the run domain, so the facet
// refuses them honestly instead of faking a row.
const FACET_EDGE_KINDS = ["handoff", "dispatch"];

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// Same derivation discipline as the platform's console slug: derived from the
// team name (never user-typed), NFKD-folded, Chinese kept readable.
function slugBase(name) {
  return Array.from(
    String(name ?? "")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, ""),
  )
    .slice(0, CONSOLE_SLUG_MAX)
    .join("");
}

function deriveConsoleSlug(db, fleet) {
  const base = slugBase(fleet.name) || "team";
  const tail = String(fleet.id).replace(/[^a-z0-9]/gi, "").slice(-4).toLowerCase() || "team";
  for (const candidate of [base, `${base}-${tail}`]) {
    const owner = db.getFleetByConsoleSlug(candidate);
    if (!owner || owner.id === fleet.id) return candidate;
  }
  return `${base}-${tail}-${Date.now().toString(36)}`;
}

// ── Console view model ──────────────────────────────────────────────────────
// The organization projection of the shared ConsoleViewModel. Blocks are built
// from the pack's declared console.blocks (installedManifest.console.blocks),
// mirroring the platform's buildConsoleViewModel. Run-domain blocks (kpi,
// spend, stream, wave) are returned absent with reason; the overlayRunBlocks
// pass will replace them with run-domain data when linked.
export function buildFleetConsoleView({ db, fleet, surface, registry = null }) {
  const now = Date.now();
  const members = db.listMembers(fleet.id);
  const edges = db.listEdges(fleet.id);
  // The owner's approval queue is an owner-side surface; a share page renders
  // organization only.
  const decisions = surface === "share" ? [] : db.listDecisions({ fleetId: fleet.id, state: "open" });

  // Load the installed manifest to read declared console blocks.
  let installedManifest = null;
  if (registry && fleet.sourcePackId && fleet.sourcePackVersion) {
    try {
      const row = registry.getVersion?.(fleet.sourcePackId, fleet.sourcePackVersion);
      installedManifest = row?.manifest ?? null;
    } catch {
      // Registry read failed — fall back to no manifest (blocks will be absent).
      installedManifest = null;
    }
  }

  // Determine declared blocks from manifest (mirror platform: section.blocks).
  const declaredBlocks = Array.isArray(installedManifest?.console?.blocks)
    ? installedManifest.console.blocks
    : [];

  // Build member view objects (simplified for facet — no runtime data).
  const memberViews = members.map((m) => {
    const kind = m.targetKind ?? null;
    const isA2a = typeof kind === "string" && kind.includes("a2a");
    return {
      id: m.id,
      title: m.title,
      // 模板 ref（merge-member-status-into-linked-console 5.2）：本域组织行对运行域的稳定对齐键。
      ref: m.ref ?? null,
      parentId: m.parentId,
      target: { kind, id: m.targetId ?? null },
      kpiSlots: m.kpiSlots ?? [],
      cadence: m.cadence ?? null,
      status: isA2a ? "unknown" : "no_executor",
      statusReason: isA2a ? "a2a_health_unavailable" : "no_executor_attached",
      latestReport: null,
      missedRounds: 0,
      skippedRounds: 0,
      origin: m.origin ?? "source",
      sourceRemoved: !!m.sourceRemoved,
    };
  });

  const statusCounts = {};
  for (const m of memberViews) statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;

  // Build a single block by ID.
  function buildBlock(blockId) {
    switch (blockId) {
      case "team": {
        if (!members.length) return { block: "team", state: "absent", absentReason: "no_members" };
        return {
          block: "team",
          state: "ready",
          data: {
            fleet: { id: fleet.id, name: fleet.name, state: fleet.state },
            statusCounts,
            members: memberViews.map((m) => ({
              id: m.id,
              title: m.title,
              ref: m.ref ?? null,
              parentId: m.parentId,
              targetKind: m.target.kind,
              status: m.status,
              statusReason: m.statusReason,
              kpiSlots: m.kpiSlots,
              cadence: m.cadence,
              latestReportAt: null,
              missedRounds: 0,
              skippedRounds: 0,
              origin: m.origin,
              sourceRemoved: m.sourceRemoved,
            })),
            sampledAt: now,
          },
        };
      }
      case "orchestration": {
        if (!edges.length) return { block: "orchestration", state: "absent", absentReason: "not_declared" };
        return {
          block: "orchestration",
          state: "ready",
          data: {
            declared: { edges: edges.map((e) => ({ kind: e.kind, from: e.from, to: e.to })) },
            expanded: edges.map((e) => ({ kind: e.kind, from: e.from, to: e.to })),
            sampledAt: now,
          },
        };
      }
      case "decisions": {
        if (!decisions.length) return { block: "decisions", state: "absent", absentReason: "no_open_decisions" };
        return {
          block: "decisions",
          state: "ready",
          data: {
            open: decisions.length,
            items: decisions.map((d) => ({
              id: d.id,
              severity: d.severity,
              memberId: d.memberId,
              memberTitle: members.find((m) => m.id === d.memberId)?.title ?? null,
              summary: d.question,
              options: Array.isArray(d.options) ? d.options : [],
              submittedAt: d.submittedAt,
              expiresAt: null,
            })),
            sampledAt: now,
          },
        };
      }
      // Run-domain blocks: absent with honest reason; overlayRunBlocks will replace.
      case "kpi":
        return { block: "kpi", state: "absent", absentReason: "no_reported_kpis" };
      case "spend":
        return { block: "spend", state: "absent", absentReason: "no_run_records" };
      case "stream":
        return { block: "stream", state: "absent", absentReason: "no_reports" };
      case "wave":
        return buildWaveBlock({ fleet, now });
      default:
        return { block: blockId, state: "absent", absentReason: "unknown_block" };
    }
  }

function parseJsonArray(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

  // Wave lane comes from the wave ledger scoped to THIS fleet. A global
  // "first open wave" would cross-talk between fleets (bind-wave-ledger-to-fleet
  // exists precisely because that bug shipped once).
  function buildWaveBlock({ fleet: f, now: sampledAt }) {
    try {
      const ids = listWaves({ fleetId: f.id });
      if (!ids.length) return { block: "wave", state: "absent", absentReason: "not_declared" };
      const ledger = getWaveLedger(ids[0]);
      if (!ledger || ledger.status !== "open") {
        return { block: "wave", state: "absent", absentReason: "not_declared" };
      }
      const claims = listWaveClaims(ledger.waveId);
      const activeByCluster = {};
      for (const c of claims) {
        if (c.status === "active") activeByCluster[c.cluster_id] = { agent: c.agent, role: c.role, branch: c.branch ?? null };
      }
      const blocked = listReviews(ledger.waveId).filter((r) => r.verdict === "block");
      const esRaw = listOpenEscalations(ledger.waveId);
      return {
        block: "wave",
        state: "ready",
        data: {
          waveId: ledger.waveId,
          status: ledger.status,
          capacity: ledger.capacity,
          wipLimit: ledger.wipLimit,
          openEscalations: esRaw.length,
          blockingEscalations: esRaw.filter((e) => e.on_escalation === "block-until-human").length,
          clusters: listWaveClusters(ledger.waveId).map((c) => ({
            clusterId: c.cluster_id,
            changeIds: parseJsonArray(c.change_ids),
            sharedFiles: parseJsonArray(c.shared_files),
            width: c.width,
            status: c.status,
            holder: activeByCluster[c.cluster_id]?.agent ?? null,
            holderRole: activeByCluster[c.cluster_id]?.role ?? null,
          })),
          escalations: esRaw.map((e) => ({
            id: e.id,
            category: e.category,
            severity: e.severity,
            clusterId: e.cluster_id ?? null,
            onEscalation: e.on_escalation,
            createdAt: e.created_at,
          })),
          blocked: { count: blocked.length, reasons: blocked.flatMap((r) => r.reasons).slice(0, 20) },
          sampledAt,
        },
      };
    } catch {
      // Unreadable ledger is its own honest state — never a silent empty lane.
      return { block: "wave", state: "absent", absentReason: "declaration_unreadable" };
    }
  }

  // Assemble blocks per declared order, filtered by surface (mirror platform).
  const blocks = [];
  for (const entry of declaredBlocks) {
    const blockId = entry.block;
    const surfaces = Array.isArray(entry.surfaces) && entry.surfaces.length ? entry.surfaces : ["platform", "share"];
    if (!surfaces.includes(surface)) continue; // server-side cut
    blocks.push(buildBlock(blockId));
  }

  // If no console declared, fall back to facet-owned blocks (backward compat).
  if (!declaredBlocks.length) {
    blocks.push(buildBlock("team"));
    blocks.push(buildBlock("orchestration"));
    blocks.push(buildBlock("decisions"));
    blocks.push(buildBlock("kpi"));
    blocks.push(buildBlock("spend"));
  }

  // Derive headline from manifest (mirror platform's resolveHeadline).
  let headline = null;
  if (typeof installedManifest?.console?.headline === "string") {
    const h = installedManifest.console.headline;
    const dot = h.indexOf(".");
    if (dot > 0 && dot < h.length - 1) {
      const blockId = h.slice(0, dot);
      const field = h.slice(dot + 1);
      const block = blocks.find((b) => b.block === blockId && b.state === "ready");
      if (block) {
        const value = field.split(".").reduce((acc, key) => (acc && typeof acc === "object" ? acc[key] : undefined), block.data);
        headline = { block: blockId, field, value: value === undefined ? null : value };
      } else {
        headline = { block: blockId, field, value: null };
      }
    }
  }

  return {
    v: 1,
    fleet: {
      id: fleet.id,
      name: fleet.name,
      state: fleet.state,
      origin: fleet.origin,
      published: Boolean(fleet.consoleSlug),
      slug: fleet.consoleSlug ?? null,
      ...(fleet.workspace ? { workspace: fleet.workspace } : {}),
    },
    surface,
    // Explicit "no executor attached" — the renderer MUST NOT read this as a
    // runtime state (spec: 未接入执行方 is its own state).
    executor: null,
    headline,
    // sync-fleet-organization 6.1: every org block is authored in this domain;
    // run-domain blocks are overlaid later and carry "run-domain" instead.
    blocks: blocks.map((b) => ({ ...b, authority: "local" })),
    sampledAt: now,
  };
}

// Overlay the run domain's runtime blocks onto the locally-built org view
// (facet-fleet-run-readout). The facet keeps its own organization blocks (team,
// orchestration); the RUN blocks (decisions, kpi, spend, stream) come from the
// run domain's console for the SAME (owner, pack) fleet. Honest failure: if the
// run domain is unreachable/unconfigured or has no such fleet, the run blocks
// carry an explicit absentReason — never a 0, never "running". Read-only.
// wave rides the shared TIDE ledger (the same account as board dispatch and
// `tide status`), so it is not a run-domain block — overlaying it with the run
// domain's absence state hid real waves.
const RUN_OWNED_BLOCKS = new Set(["decisions", "kpi", "spend", "stream"]);
// team is MERGED, not replaced (merge-member-status-into-linked-console):
// organization fields stay local, runtime fields come from the run domain.
const MERGED_BLOCKS = new Set(["team"]);
const RUN_ABSENT_REASON = {
  unconfigured: "run_domain_unconfigured",
  no_fleet: "no_run_domain_fleet",
  unreachable: "run_domain_unreachable",
  archived: "workspace_archived",
};

// us-yz-workspace-lifecycle: an archived workspace answers with an explicit
// "已归档" notice (never a bare 404) and names the restore door.
const archivedNoticeFields = (fleet) =>
  fleet?.state === "archived"
    ? {
        archived: true,
        code: "workspace_archived",
        notice: `该 workspace 已归档（archived）：${fleet.name ?? fleet.id}`,
        restore: { method: "POST", path: `/api/fleets/${fleet.id}/restore` },
      }
    : {};

const normTitle = (s) => String(s ?? "").trim().toLowerCase();

// Align a local post with a run-domain member. Order (task 2.1/2.2/5.2): a
// shared template `ref` is the stable identity and wins; a unique title is the
// fallback; a duplicated title is disambiguated by the parent's title; a post
// left over is honestly "unaligned" — never guessed onto the wrong person.
export function alignMember(local, runMembers, localById) {
  if (local?.ref) {
    const byRef = runMembers.filter((m) => m.ref && m.ref === local.ref);
    if (byRef.length === 1) return { member: byRef[0], by: "ref" };
  }
  const title = normTitle(local.title);
  const hits = runMembers.filter((m) => normTitle(m.title) === title);
  if (hits.length === 1) return { member: hits[0], by: "title" };
  if (hits.length > 1) {
    const parentTitle = normTitle(localById?.get(local.parentId)?.title);
    if (parentTitle) {
      const scoped = hits.filter((m) => normTitle(runMembers.find((x) => x.id === m.parentId)?.title) === parentTitle);
      if (scoped.length === 1) return { member: scoped[0], by: "title+parent" };
    }
  }
  return { member: null, by: "unaligned" };
}

// Merge the run domain's team block into the local one. The run domain owns the
// runtime fields (status and its evidence); the local host owns everything
// organizational.
export function mergeTeamBlock({ localTeam, runTeam }) {
  const localMembers = localTeam?.data?.members ?? [];
  const runMembers = runTeam?.data?.members ?? [];
  const localById = new Map(localMembers.map((m) => [m.id, m]));
  const used = new Set();
  const members = localMembers.map((m) => {
    const { member, by } = alignMember(m, runMembers, localById);
    if (member) used.add(member.id);
    return {
      ...m,
      ...(member
        ? {
            status: member.status,
            statusReason: member.statusReason ?? null,
            latestReportAt: member.latestReportAt ?? null,
            missedRounds: member.missedRounds ?? 0,
            skippedRounds: member.skippedRounds ?? 0,
            // Role state is a run-domain fact (expose-role-state-to-facet 2.1):
            // null = never established; roleReadable=false = could not read.
            roleState: member.roleState ?? null,
            roleReadable: true,
          }
        : {
            status: "run_unreadable",
            statusReason: "member_unaligned",
            roleState: null,
            roleReadable: false,
            roleUnreadableReason: "member_unaligned",
          }),
      alignment: member ? { by } : { by: "unaligned", reason: "no_title_match" },
    };
  });
  // Posts the run domain has that the local host does not: report them, do not
  // silently drop (the owner must see the roster diverged).
  for (const rm of runMembers) {
    if (used.has(rm.id)) continue;
    members.push({ ...rm, roleReadable: true, alignment: { by: "run_only", reason: "not_in_local_org" } });
  }
  const statusCounts = {};
  for (const m of members) statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;
  return {
    block: "team",
    state: "ready",
    data: {
      fleet: runTeam?.data?.fleet ?? localTeam?.data?.fleet ?? null,
      statusCounts,
      members,
      executorAttached: true,
      sampledAt: runTeam?.data?.sampledAt ?? null,
    },
  };
}
export async function overlayRunBlocks({ view, fleet, runClient }) {  // Share surface stays organization-only (a visitor sees no run facts).
  if (!runClient || view.surface === "share") return view;
  const res = await runClient.read({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
  if (res?.ok && res.view?.blocks) {
    const runById = new Map(res.view.blocks.map((b) => [b.block, b]));
    view.blocks = view.blocks.map((b) => {
      if (RUN_OWNED_BLOCKS.has(b.block) && runById.has(b.block)) return { ...runById.get(b.block), authority: "run-domain" };
      if (MERGED_BLOCKS.has(b.block)) {
        const runTeam = runById.get(b.block);
        if (runTeam?.state === "ready") {
          return { ...mergeTeamBlock({ localTeam: b, runTeam }), authority: "local" };
        }
        // res.ok but the run team block is missing or not ready: the linked
        // post's role state still cannot be read (expose-role-state-to-facet
        // 4.3). Mark every local member role-unreadable instead of passing the
        // local row through — the frontend gate `roleReadable === undefined`
        // would otherwise render "no role was established" rather than
        // "role unreadable".
        //
        // merge-member-status-into-linked-console 5.4: the same fact applies to
        // the runtime status. A linked post's status is a run-domain fact; when
        // the run team block is absent we cannot read it, so the local
        // "no_executor_attached" must not pass for a run answer — it reads as
        // "nothing is assigned" instead of "runtime unreadable"
        // (2026-12-08 prod: flt_mxd51qu9fbqroh, linked + run team gone, five
        // posts showed no_executor while the run domain was unreadable).
        if (b.state === "ready") {
          const reason = runTeam?.absentReason ? `run_team_${runTeam.absentReason}` : "run_team_unreadable";
          const linked = Boolean(fleet.sourcePackId);
          const members = (b.data?.members ?? []).map((m) => ({
            ...m,
            ...(linked ? { status: "run_unreadable", statusReason: reason } : {}),
            roleState: null,
            roleReadable: false,
            roleUnreadableReason: reason,
          }));
          const statusCounts = {};
          for (const m of members) statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;
          return { ...b, data: { ...b.data, members, statusCounts } };
        }
        return b;
      }
      return b;
    });
    // A run block the local view lacks (e.g. stream) still rides through.
    for (const b of res.view.blocks) {
      if (RUN_OWNED_BLOCKS.has(b.block) && !view.blocks.some((x) => x.block === b.block)) view.blocks.push({ ...b, authority: "run-domain" });
    }
    view.runDomain = {
      linked: true,
      state: runById.get("team")?.data?.fleet?.state ?? res.view.fleet?.state ?? null,
      ...(res.view.fleet?.state === "archived"
        ? {
            archived: true,
            code: "workspace_archived",
            notice: res.view.notice ?? `该 workspace 已归档（archived）：${fleet.name ?? fleet.id}`,
          }
        : {}),
    };
    if (res.view.fleet?.state === "archived") {
      Object.assign(view, archivedNoticeFields({ ...fleet, state: "archived" }));
    }
    return view;
  }
  // Honest absence: mark every run-owned block absent with the reason class.
  const reason = RUN_ABSENT_REASON[res?.reason] ?? "run_domain_unreachable";
  // A fleet that declares a source pack IS linked; the run domain merely could
  // not be read. Distinguish that from a manual team with no executor — and
  // never let the local `state` pass for a run fact.
  const linkedCandidate = Boolean(fleet.sourcePackId);
  view.blocks = view.blocks.map((b) => {
    if (RUN_OWNED_BLOCKS.has(b.block)) return { block: b.block, state: "absent", absentReason: reason, authority: "run-domain", ...(linkedCandidate ? { notDeployed: true } : {}) };
    if (MERGED_BLOCKS.has(b.block) && b.state === "ready") {
      const members = (b.data?.members ?? []).map((m) => ({
        ...m,
        status: linkedCandidate ? "run_unreadable" : m.status === "unknown" ? "unknown" : "no_executor",
        statusReason: linkedCandidate ? reason : m.status === "unknown" ? m.statusReason : "no_executor_attached",
        alignment: { by: "unaligned", reason: linkedCandidate ? reason : "no_executor_attached" },
        // Never let an unreadable run domain look like "no role was established".
        ...(linkedCandidate ? { roleState: null, roleReadable: false, roleUnreadableReason: reason } : {}),
      }));
      const statusCounts = {};
      for (const m of members) statusCounts[m.status] = (statusCounts[m.status] ?? 0) + 1;
      return { ...b, data: { ...b.data, members, statusCounts, executorAttached: false } };
    }
    return b;
  });
  view.runDomain = { linked: false, state: null, reason, linkedCandidate };
  return view;
}

// Resolve the source blueprint id of a fleet's pack (facet-fleet-source-tracking
// D4 back-link): read the pack's latest manifest `_casting.blueprintId`. Returns
// null when there is no pack, no registry, or the pack was not cast from a
// blueprint — the caller then falls back to the studio home (never a fake link).
function sourceBlueprintIdOf({ registry, fleet }) {
  if (!registry || !fleet?.sourcePackId) return null;
  try {
    const pack = registry.packRowPublic?.(fleet.sourcePackId);
    if (!pack) return null;
    const v = fleet.sourcePackVersion;
    const row = Number.isFinite(v) ? registry.getVersion?.(fleet.sourcePackId, v) : null;
    const manifest = row?.manifest ?? pack.manifest ?? null;
    const id = manifest?._casting?.blueprintId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

// Latest published version of a fleet's source pack, or null when unknown.
// Read once per fleetDetail so drift is visible on the plain GET, not only on a
// from-pack response — the owner must see "your source moved ahead" whenever
// they open the team, not only when they re-deploy.
function latestPackVersionOf({ registry, fleet }) {
  if (!registry || !fleet?.sourcePackId) return null;
  try {
    if (!registry.packRowPublic?.(fleet.sourcePackId)) return null;
    const list = registry.versions?.(fleet.sourcePackId);
    const v = Array.isArray(list) && list.length ? list[0]?.version : null;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function fleetDetail({ db, fleet, registry = null }) {
  return {
    fleet,
    executor: null,
    members: db.listMembers(fleet.id),
    edges: db.listEdges(fleet.id),
    decisions: db.listDecisions({ fleetId: fleet.id }),
    sourceBlueprintId: sourceBlueprintIdOf({ registry, fleet }),
    staleSource: staleSourceOf({ fleetPackVersion: fleet.sourcePackVersion, latestPackVersion: latestPackVersionOf({ registry, fleet }) }),
  };
}

/**
 * Mount `/api/fleets*` on an express app.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req: any) => ({email: string, groups?: string[]} | null)} opts.resolveUser
 * @param {string} opts.dataRoot  FACET_DATA_ROOT (fleets.db lives here)
 * @param {object} [opts.fleetDb] test seam
 * @param {string[]} [opts.adminGroups]
 */
export function registerFleetRoutes(app, { resolveUser, dataRoot, fleetDb = null, adminGroups = [], registry = null, runClient = null }) {
  const dbFile = path.join(dataRoot, "fleets.db");
  const db = fleetDb ?? createFleetDatabase({ file: dbFile });
  // The wave/task ledger is the TIDE db — the same account tide CLI, board
  // dispatch and the CLI all use. It is NOT this fleets.db: pointing it here
  // made fleet-console wave reads see an empty table (split-brain, 2026-12-11;
  // this fourth configure site silently overrode the boot-time setting in
  // hosted mode because the ledger is process-global and last-write-wins).
  configureWaveLedgerDb(tideDbPath());
  const router = Router();

  const isAdmin = (user) => adminGroups.some((g) => (user?.groups ?? []).includes(g));
  const canSee = (user, fleet) => fleet && (fleet.ownerEmail === user.email || isAdmin(user));

  // 401 for anonymous, 404 for a fleet the caller may not see (existence is not
  // leaked), 403 never: "not yours" and "missing" look identical here.
  const ownFleet = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    const fleet = db.getFleet(req.params.id);
    if (!canSee(user, fleet)) {
      res.status(404).json({ error: "Fleet not found" });
      return null;
    }
    return { user, fleet };
  };

  // ── cross-domain organization authority (sync-fleet-organization) ──────────
  // A fleet carrying a source pack claims a run-domain counterpart; the run
  // domain owns members/edges/cadence/decisions/state. A write to one of those
  // dimensions must forward or be refused — never a local success that leaves
  // the running team unchanged.
  // A pack-derived fleet defers to the run domain only when a run client is
  // wired (production always is). Without one there is no run-domain authority
  // to defer to, so the facet's write is the real write.
  const linkedToRunDomain = (fleet) => Boolean(fleet?.sourcePackId && runClient);

  const rejectRunDomainOwned = (res, what) =>
    res.status(409).json({
      error: `${what}归运行域权威，请在平台（运行域）修改；谦面的组织只是本域镜像，改了不会影响正在跑的团队。`,
      code: "ORG_AUTHORITY_RUN_DOMAIN",
      authority: "run-domain",
    });

  // "deployed?" probe for the read face: a fleet with a source pack but no run-
  // domain counterpart must read "not-deployed", never "0 / running".
  async function probeDeployment(fleet) {
    if (!fleet?.sourcePackId) return { state: "standalone", reason: null };
    if (!runClient || typeof runClient.fetchRun !== "function") {
      return { state: "not-deployed", reason: "run_domain_unconfigured" };
    }
    const probe = await runClient.fetchRun({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    return deploymentOf(fleet, probe);
  }

  // Pair a freshly minted fleet with its run-domain counterpart by casting from
  // the same pack. Never throws; "not-deployed" is a fact, not an error.
  async function deploymentAfterCast(client, castArgs, _fleet) {
    if (!client || typeof client.castFromTemplate !== "function") {
      return { state: "not-deployed", reason: "run_domain_unconfigured" };
    }
    const cast = await client.castFromTemplate(castArgs);
    return cast.status === "linked" ? { state: "linked" } : { state: "not-deployed", reason: cast.code ?? cast.status };
  }

  // Forward a cadence change to the run domain's design-mode write face. The
  // run member is aligned by title (same template, different row ids). Anything
  // the design door cannot carry is refused by the caller, not silently lost.
  async function forwardCadence({ fleet, member, cadence, idempotencyKey = null }) {
    if (!runClient || typeof runClient.applyOrchestration !== "function") {
      return { ok: false, status: 409, body: { error: "运行域写通道不可用，节奏修改未生效", code: "ORG_AUTHORITY_RUN_DOMAIN", authority: "run-domain" } };
    }
    const read = await runClient.read({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
    if (read?.status !== "ok") {
      return { ok: false, status: read?.status === "unconfigured" ? 409 : 502, body: { error: "运行域不可达，节奏修改未生效", code: "run_domain_unreachable", detail: read?.status ?? null } };
    }
    const team = (read.view?.blocks ?? []).find((b) => b.block === "team");
    const runMembers = team?.data?.members ?? [];
    const localById = new Map(db.listMembers(fleet.id).map((m) => [m.id, m]));
    const { member: runMember } = alignMember(member, runMembers, localById);
    if (!runMember) {
      return { ok: false, status: 409, body: { error: `运行域里找不到对应岗位「${member.title}」，无法转发节奏修改`, code: "run_member_unaligned" } };
    }
    const draft = { mode: "edit", fleet: {}, members: [{ op: "update", ref: runMember.id, cadence }] };
    const out = await runClient.applyOrchestration({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId, draft, idempotencyKey });
    if (out.status === "ok") return { ok: true };
    if (out.status === "conflict") {
      return { ok: false, status: 409, body: { error: "运行域拒绝了这次修改（草案已漂移），本域未改", code: out.code ?? "run_domain_conflict", detail: out.error ?? null } };
    }
    return { ok: false, status: 502, body: { error: "运行域不可用，节奏修改未生效，本域未改", code: "run_domain_unreachable", detail: out.code ?? out.status } };
  }

  // ── read face ─────────────────────────────────────────────────────────────
  router.get("/", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const trialResidue = req.query?.trialResidue === "1";
    // us-yz-workspace-lifecycle A1: archived workspaces leave the default list;
    // ?includeArchived=1 / ?state=archived opt back in for the archived group.
    const stateQuery =
      typeof req.query?.state === "string" && FLEET_STATES.includes(req.query.state)
        ? req.query.state
        : null;
    const includeArchived =
      req.query?.includeArchived === "1" ||
      req.query?.includeArchived === "true" ||
      stateQuery === "archived";
    const fleets = (isAdmin(user) && req.query.all === "1" ? db.listFleets() : db.listFleets({ ownerEmail: user.email }))
      .filter((f) => (stateQuery ? f.state === stateQuery : includeArchived || f.state !== "archived"))
      .filter(f => !trialResidue || (f.state === "active" && String(f.name||"").endsWith("·试跑")));
    res.json({ fleets, executor: null });
  });

  // Share page address: the slug is the only key a visitor has. An
  // unpublished or unknown slug answers exactly the same 404.
  router.get("/by-slug/:slug/console", (req, res) => {
    const fleet = db.getFleetByConsoleSlug(String(req.params.slug ?? "").trim());
    if (!fleet || !fleet.consoleSlug) return res.status(404).json({ error: "Not published" });
    res.json(buildFleetConsoleView({ db, fleet, surface: "share", registry }));
  });

  router.get("/:id/console", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const fleet = db.getFleet(req.params.id);
    if (!canSee(user, fleet)) return res.status(404).json({ error: "Fleet not found" });
    if (req.query?.surface === "share" && !fleet.consoleSlug) return res.status(404).json({ error: "Not published" });
    const surface = req.query?.surface === "share" ? "share" : "platform";
    const view = buildFleetConsoleView({ db, fleet, surface, registry });
    try {
      const overlaid = await overlayRunBlocks({ view, fleet, runClient });
      res.json({ ...overlaid, ...archivedNoticeFields(fleet) });
    } catch (err) {
      // overlay degradation: the org view is still useful without run facts.
      // A client-method mismatch / network failure must reach the browser as a
      // structured absence, not as an unhandled rejection (which on Node 25
      // would kill the whole facet process — see unify-facet-run-domain-clients).
      console.error("[fleets] run overlay failed:", err?.message ?? err);
      res.json({ ...view, ...archivedNoticeFields(fleet), runDomain: { linked: false, reason: "overlay_unavailable" } });
    }
  });

  // Reverse lookup for the source document (facet-fleet-iteration-depth D5):
  // "which teams did I deploy from this pack/document". Owner-scoped, list only.
  router.get("/by-source", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
    if (!packId) return res.status(400).json({ error: "packId is required" });
    const fleets = db.listFleetsBySourcePack({ ownerEmail: user.email, packId });
    res.json({ fleets: fleets.map((f) => ({ id: f.id, name: f.name, state: f.state, sourcePackVersion: f.sourcePackVersion ?? null, consoleSlug: f.consoleSlug ?? null })) });
  });

  // The owner's fleet for one pack, as a single console handle. Mirrors the
  // 壹座 `/api/fleets/console-handle` semantics exactly (same query, same
  // response shape): the shared `fetchConsoleHandle` must work on BOTH hosts,
  // and 壹座 has no `/by-source` — a shared component may only use lookups the
  // two hosts both serve (facet-console-block-declaration).
  // `null` (200) = "no fleet for this pack yet", which the caller reads as
  // "需先建队" — distinct from an unreachable endpoint (non-2xx).
  router.get("/console-handle", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const packId = typeof req.query?.packId === "string" ? req.query.packId.trim() : "";
    if (!packId) return res.status(400).json({ error: "packId is required" });
    // listFleetsBySourcePack is newest-first (created_at DESC): the latest
    // fleet is the live one, same "latest wins" rule 壹座 applies.
    const fleets = db.listFleetsBySourcePack({ ownerEmail: user.email, packId });
    const fleet = fleets[0] ?? null;
    if (!fleet) return res.json(null);
    res.json({ fleetId: fleet.id, state: fleet.state, consoleSlug: fleet.consoleSlug ?? null });
  });

  router.get("/:id", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const fleet = db.getFleet(req.params.id);
    if (!canSee(user, fleet)) return res.status(404).json({ error: "Fleet not found" });
    res.json({
      ...fleetDetail({ db, fleet, registry }),
      deployment: await probeDeployment(fleet),
      authority: { members: authorityOf("members"), edges: authorityOf("edges"), cadence: authorityOf("cadence"), state: authorityOf("state"), decisions: authorityOf("decisions"), name: authorityOf("name") },
      ...archivedNoticeFields(fleet),
    });
  });

  // ── create ────────────────────────────────────────────────────────────────
  // A facet-created fleet is born with origin='facet' (writable) and, unless
  // asked otherwise, unpublished — a share link is an explicit act.
  // Shared landing of a fleet + its members + edges from a payload that speaks
  // the same shapes as the template (members[] with ref/title/parentRef/
  // cadence/kpiSlots/harness; edges[] with kind/from/to by ref). Used by both
  // POST / (owner-typed) and POST /from-pack (pack-derived) — one write path,
  // one idByRef discipline, no second format.
  // Build the member row objects + edge rows (with fresh ids, refs resolved to
  // those ids) from a template's members/orchestration. Shared by first landing
  // (createFleet + createMember/createEdge) and rebuild (replaceStructure) so
  // the two paths can never drift in shape.
  function buildStructure(members, orchestration) {
    const idByRef = new Map();
    const memberRows = [];
    for (const [i, m] of (Array.isArray(members) ? members : []).entries()) {
      if (!m || typeof m.title !== "string" || !m.title.trim()) continue;
      const id = newId("fm");
      if (typeof m.ref === "string" && m.ref) idByRef.set(m.ref, id);
      memberRows.push({
        id,
        ref: typeof m.ref === "string" && m.ref ? m.ref : null,
        title: m.title.trim(),
        // parentRef resolves within the same payload; a forward reference is
        // left null rather than guessed.
        parentId: null, // filled below once all ids are known
        _parentRef: typeof m.parentRef === "string" ? m.parentRef : null,
        cadence: m.cadence && typeof m.cadence === "object" ? m.cadence : null,
        kpiSlots: Array.isArray(m.kpiSlots) ? m.kpiSlots : [],
        harness: typeof m.harness === "string" && m.harness ? m.harness : null,
        // Declared target (facet-agui-run-and-review 5.1): a2a/existing-persona
        // etc. Kept so an external A2A member can be identified in the console.
        targetKind: typeof m.target?.kind === "string" ? m.target.kind : null,
        targetId: m.target?.presetId ?? m.target?.id ?? null,
        sortKey: i,
      });
    }
    for (const row of memberRows) { row.parentId = row._parentRef ? (idByRef.get(row._parentRef) ?? null) : null; delete row._parentRef; }
    const memberIds = new Set(memberRows.map((m) => m.id));
    const edgeSource = Array.isArray(orchestration?.edges) ? orchestration.edges : [];
    const edgeRows = [];
    for (const [i, e] of edgeSource.entries()) {
      if (!e || typeof e.kind !== "string" || !e.kind) continue;
      const from = idByRef.get(e.from) ?? e.from;
      const to = idByRef.get(e.to) ?? e.to;
      if (!memberIds.has(from) || !memberIds.has(to)) continue;
      edgeRows.push({ id: newId("fe"), kind: e.kind, from, to, sortKey: i });
    }
    return { memberRows, edgeRows };
  }

  function landFleet({ ownerEmail, name, members, edges, state = "paused", sourcePackId = null, sourcePackVersion = null, orchestration = null, workspace = null }) {
    // Same gate as the run domain: a blank root / non-string members / a
    // smuggled tenant+unit must not reach either store verbatim. undefined
    // means malformed — refuse the write instead of silently dropping it.
    const normalizedWorkspace = normalizeFleetWorkspace(workspace);
    if (normalizedWorkspace === undefined) return null;
    const fleet = db.createFleet({
      id: newId("flt"),
      name,
      ownerEmail,
      state,
      origin: "facet",
      sourcePackId,
      sourcePackVersion,
      // Shared workspace (openspec: shared-agent-workspace 4.1).
      workspace: normalizedWorkspace,
    });
    // Edges may arrive as `edges[]` (owner-typed POST /) or as
    // `orchestration.edges` (pack template) — normalise to the latter shape.
    const orch = orchestration && (Array.isArray(orchestration.edges) || orchestration.edges == null)
      ? orchestration
      : Array.isArray(edges)
        ? { edges }
        : null;
    const { memberRows, edgeRows } = buildStructure(members, orch);
    for (const m of memberRows) db.createMember({ ...m, fleetId: fleet.id });
    for (const e of edgeRows) db.createEdge({ ...e, fleetId: fleet.id });
    return db.getFleet(fleet.id);
  }

  // Merge a fleet's current structure with a new source version
  // (facet-fleet-iteration-depth). Reads the current rows, projects the new
  // template into ref-space rows, runs the pure mergeStructure, then resolves
  // ids + ref→id edges. dryRun=true computes the diff without writing.
  function mergeIntoFleet({ fleet, template, sourcePackVersion, dryRun }) {
    const oldMembers = db.listMembers(fleet.id).map((m) => ({ ...m })); // includes ref/parentId
    const idByRef = new Map();
    for (const m of oldMembers) if (m.ref) idByRef.set(m.ref, m.id);
    // memberId → ref, to express old edges in ref space
    const refById = new Map(oldMembers.filter((m) => m.ref).map((m) => [m.id, m.ref]));
    const oldEdges = db.listEdges(fleet.id).map((e) => ({ kind: e.kind, from: refById.get(e.from) ?? e.from, to: refById.get(e.to) ?? e.to }));
    const { memberRows, edgeRows } = buildStructure(template.members, template.orchestration ?? null);
    // New members in ref space (buildStructure kept ref on each row).
    const newMembers = memberRows.map((m) => ({ ref: m.ref, title: m.title, cadence: m.cadence, kpiSlots: m.kpiSlots, harness: m.harness }));
    // New edges still carry refs? buildStructure already rewrote refs→new ids.
    // Re-express them in ref space via the reverse of buildStructure's mapping.
    const newIdToRef = new Map(memberRows.filter((m) => m.ref).map((m) => [m.id, m.ref]));
    const newEdges = edgeRows.map((e) => ({ kind: e.kind, from: newIdToRef.get(e.from) ?? e.from, to: newIdToRef.get(e.to) ?? e.to }));

    const merged = mergeStructure({ oldMembers, oldEdges, newMembers, newEdges });

    // Resolve merged members: existing ids keep; new ones get fresh ids.
    const finalById = new Map();
    const membersToWrite = merged.members.map((m) => {
      const id = m.id ?? newId("fm");
      if (m.ref) finalById.set(m.ref, id);
      return {
        id,
        ref: m.ref ?? null,
        title: m.title,
        parentId: m.parentId ?? null,
        cadence: m.cadence ?? null,
        kpiSlots: m.kpiSlots ?? [],
        harness: m.harness ?? null,
        sourceRemoved: !!m.sourceRemoved,
        origin: m.origin === "owner" ? "owner" : "source",
        sortKey: m.sortKey,
      };
    });
    const memberIdSet = new Set(membersToWrite.map((m) => m.id));
    const edgesToWrite = [];
    for (const [i, e] of merged.edges.entries()) {
      const from = finalById.get(e.from) ?? e.from;
      const to = finalById.get(e.to) ?? e.to;
      if (!memberIdSet.has(from) || !memberIdSet.has(to)) continue;
      edgesToWrite.push({ id: newId("fe"), kind: e.kind, from, to, sortKey: i });
    }

    if (dryRun) return { diff: merged.diff };
    const fleet2 = db.replaceStructure(fleet.id, { members: membersToWrite, edges: edgesToWrite, sourcePackVersion });
    return { fleet: fleet2, diff: merged.diff };
  }

  router.post("/", (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name) return res.status(400).json({ error: "name is required" });
    const fleet = landFleet({
      ownerEmail: user.email,
      name,
      members: req.body?.members,
      edges: req.body?.edges,
      workspace: req.body?.workspace,
    });
    if (!fleet) return res.status(400).json({ error: "workspace must be {root, members?} with a non-empty root" });
    res.status(201).json(fleetDetail({ db, fleet, registry }));
  });

  // Land a fleet from a published team pack's fleet section (facet-fleet-
  // from-cast): the missing link between 铸造 and organization. Pure
  // organization — origin=facet, all paused, no executor. Idempotent by
  // (owner, packId). The template is validated by the SAME shared parser the
  // 壹座 provisioner uses, so the landed shape is identical across hosts.
  router.post("/from-pack", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    if (!registry) return res.status(501).json({ error: "pack registry unavailable in this deployment" });
    const packId = typeof req.body?.packId === "string" ? req.body.packId.trim() : "";
    if (!packId) return res.status(400).json({ error: "packId is required" });

    const existing = db.getFleetBySourcePack({ ownerEmail: user.email, packId });
    // Read the published manifest from the in-process registry (same accessor
    // studio.js uses). Missing pack or version => honest 404/400, never a stub.
    let manifest = null;
    let resolvedVersion = null;
    try {
      const pack = registry.packRowPublic?.(packId);
      if (!pack) return res.status(404).json({ error: `pack '${packId}' not found` });
      // Private packs are owner-scoped everywhere (openspec: pack-visibility):
      // a non-owner must not be able to cast a stranger's private pack (which
      // would leak its posts/KPI). Same not-found answer, so probing teaches
      // nothing.
      if (!registry.visibleTo?.(pack, user, { admin: isAdmin(user) })) {
        return res.status(404).json({ error: `pack '${packId}' not found` });
      }
      // Unlisted packs stay author-or-admin everywhere (pack-visibility posture,
      // same gate as gateway/packs.js versions route): casting a stranger's
      // unlisted pack would leak its posts/KPI.
      if (pack.unlisted && pack.author_email !== user.email && !isAdmin(user)) {
        return res.status(404).json({ error: `pack '${packId}' not found` });
      }
      const v = Number(req.body?.version);
      const versionList = registry.versions?.(packId);
      const latestVersion = Array.isArray(versionList) && versionList.length ? versionList[0]?.version : null;
      const version = Number.isFinite(v) ? v : latestVersion;
      resolvedVersion = Number.isFinite(version) ? version : null;
      const row = version == null ? null : registry.getVersion?.(packId, version);
      manifest = row?.manifest ?? (pack.manifest ?? null);
    } catch (err) {
      return res.status(502).json({ error: `registry read failed: ${err.message}` });
    }

    // Drift detection (facet-fleet-source-tracking D1): a fleet already exists
    // for this (owner, pack). A re-cast appends a NEW version to the SAME packId
    // — so "deduped" must not silently pretend the fleet is up to date. Compare
    // the fleet's recorded source version with the pack's latest and say so.
    if (existing) {
      const stale = staleSourceOf({ fleetPackVersion: existing.sourcePackVersion, latestPackVersion: resolvedVersion });
      // Explicit rebuild (D2): the owner chose to replace structure with the new
      // version. Rebuild only makes sense when there IS a newer version; without
      // one this is a no-op return (never a destructive surprise).
      if (req.body?.rebuild === true && stale) {
        if (!manifest) return res.status(404).json({ error: `pack '${packId}' has no published manifest` });
        if (!manifest.fleet) return res.status(400).json({ error: `pack '${packId}' carries no fleet template` });
        const parsed = parseFleetTemplate(manifest);
        if (!parsed.ok) return res.status(400).json({ error: `invalid fleet template: ${parsed.error}` });
        // reset:true = the old full replace (opt-in "align from scratch").
        if (req.body?.reset === true) {
          const { memberRows, edgeRows } = buildStructure(parsed.template.members, parsed.template.orchestration ?? null);
          const fleet = db.replaceStructure(existing.id, { members: memberRows, edges: edgeRows, sourcePackVersion: resolvedVersion });
          return res.status(200).json({ ...fleetDetail({ db, fleet, registry }), rebuilt: true, reset: true, staleSource: stale });
        }
        // Default: ref-aligned merge that keeps the owner's edits. dryRun only
        // computes the preview; no write.
        const dryRun = req.body?.dryRun === true;
        const out = mergeIntoFleet({ fleet: existing, template: parsed.template, sourcePackVersion: resolvedVersion, dryRun });
        if (dryRun) return res.status(200).json({ preview: out.diff, staleSource: stale });
        return res.status(200).json({ ...fleetDetail({ db, fleet: out.fleet, registry }), rebuilt: true, diff: out.diff, staleSource: stale });
      }
      return res.status(200).json({
        ...fleetDetail({ db, fleet: existing, registry }),
        deployment: await probeDeployment(existing),
        deduped: true,
        ...(stale ? { staleSource: stale } : {}),
      });
    }

    if (!manifest) return res.status(404).json({ error: `pack '${packId}' has no published manifest` });
    if (!manifest.fleet) return res.status(400).json({ error: `pack '${packId}' carries no fleet template` });

    // Validate with the shared parser BEFORE any write (zero residue on reject).
    const parsed = parseFleetTemplate(manifest);
    if (!parsed.ok) return res.status(400).json({ error: `invalid fleet template: ${parsed.error}` });
    const template = parsed.template;

    const fleet = landFleet({
      ownerEmail: user.email,
      name: template.name,
      members: template.members,
      edges: template.orchestration?.edges,
      orchestration: template.orchestration ?? null,
      sourcePackId: packId,
      sourcePackVersion: resolvedVersion,
      workspace: template.workspace ?? null,
    });
    // Cast a paired run-domain fleet from the SAME pack (idempotent by (owner,
    // pack)). Not deploying is a fact, not a failure: report it honestly in the
    // response and read face so "I minted a team" never reads as "it's running".
    const deployment = await deploymentAfterCast(
      runClient,
      { ownerEmail: user.email, packId, params: req.body?.params, version: resolvedVersion, workspace: fleet.workspace ?? null },
      fleet,
    );
    res.status(201).json({ ...fleetDetail({ db, fleet, registry }), deployment });
  });

  // us-yz-workspace-lifecycle A2: restore an archived workspace. Local fleets
  // flip back directly; linked fleets ask the run domain through its dedicated
  // restore door first (fail-closed: no local success if the run domain
  // refused), then mirror the state locally. Default target is `paused`.
  router.post("/:id/restore", async (req, res) => {
    const owned = ownFleet(req, res);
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
    if (fleet.sourcePackId && typeof runClient?.restore === "function") {
      const r = await runClient.restore({
        ownerEmail: fleet.ownerEmail,
        packId: fleet.sourcePackId,
        state: targetState,
        idempotencyKey: req.headers["x-facet-idempotency-key"] || null,
      });
      if (r?.status === "error" || (r?.status && r.status !== "ok" && r.status !== "unconfigured")) {
        return res.status(502).json({
          error: "run domain restore failed",
          code: "run_domain_restore_failed",
          detail: r?.error ?? r?.status ?? "unknown",
        });
      }
    }
    const next = db.updateFleet(fleet.id, { state: targetState });
    res.json({
      ok: true,
      restored: true,
      previousState: "archived",
      fleet: next,
      ...fleetDetail({ db, fleet: next, registry }),
      memberCount: db.listMembers(fleet.id).length,
    });
  });

  // ── write face ────────────────────────────────────────────────────────────
  router.patch("/:id", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;
    const updates = {};
    if (typeof req.body?.name === "string" && req.body.name.trim()) updates.name = req.body.name.trim();
    if (typeof req.body?.state === "string") updates.state = req.body.state;
    // State on a LINKED fleet reflects on the run domain (start/pause/archive
    // there), not only in the local row. Honest 502 on failure; a manual team
    // keeps the local-only behaviour.
    if (runClient && fleet.sourcePackId && FLEET_STATES.includes(req.body?.state)) {
      const r = await runClient.setState({
        ownerEmail: fleet.ownerEmail,
        packId: fleet.sourcePackId,
        state: req.body.state,
        idempotencyKey: req.headers["x-facet-idempotency-key"] || null,
      });
      if (r.status === "error") {
        return res.status(502).json({ error: "run domain state change failed", detail: r.error ?? r.status });
      }
    }
    // Shared workspace (4.1): set/replace with {root,members}, or clear with null.
    if (Object.hasOwn(req.body ?? {}, "workspace")) {
      const w = req.body.workspace;
      const normalized = normalizeFleetWorkspace(w);
      if (normalized === undefined) return res.status(400).json({ error: "workspace must be {root, members?} with a non-empty root" });
      updates.workspace = normalized;
    }
    // Publishing is part of the same row edit: an explicit act that derives the
    // share slug (mirrors the platform's publish gate without a second route).
    if (req.body?.published === true && !fleet.consoleSlug) {
      updates.consoleSlug = deriveConsoleSlug(db, fleet);
      updates.consolePublishedAt = Date.now();
    }
    if (req.body?.published === false) {
      updates.consoleSlug = null;
      updates.consolePublishedAt = null;
    }
    const next = db.updateFleet(fleet.id, updates);
    res.json(fleetDetail({ db, fleet: next, registry }));
  });

  router.delete("/:id", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;
    // Linked fleet deletion must reach the run domain: stop jobs, archive,
    // recycle. Manual fleets (no sourcePackId) remain local-only.
    if (fleet.sourcePackId && runClient?.deleteFleet) {
      const result = await runClient.deleteFleet({ ownerEmail: fleet.ownerEmail, packId: fleet.sourcePackId });
      // Fail-closed: only ok confirms the run domain cleared the fleet;
      // any other status refuses (no silent local delete).
      if (result.status !== "ok") {
        return res.status(409).json({
          error: "Linked fleet's run domain could not be reached — deletion not confirmed",
          code: "run_domain_unavailable",
          detail: result.status,
        });
      }
    }
    res.json(db.deleteFleet(owned.fleet.id));
  });

  // A post's declaration edits: cadence, KPI slots, execution harness (a
  // declaration string, any value accepted — the facet never validates an
  // executor), title.
  router.patch("/:id/members/:memberId", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const member = db.getMember(req.params.memberId);
    if (!member || member.fleetId !== owned.fleet.id) return res.status(404).json({ error: "Member not found" });
    const updates = {};
    if (typeof req.body?.title === "string" && req.body.title.trim()) updates.title = req.body.title.trim();
    if (Object.hasOwn(req.body ?? {}, "cadence")) {
      updates.cadence = req.body.cadence && typeof req.body.cadence === "object" ? req.body.cadence : null;
    }
    if (Array.isArray(req.body?.kpiSlots)) updates.kpiSlots = req.body.kpiSlots;
    if (Object.hasOwn(req.body ?? {}, "harness")) {
      updates.harness = typeof req.body.harness === "string" && req.body.harness ? req.body.harness : null;
    }
    // facet-fleet-staffing: reparent. null clears; a non-null value must name a
    // live post in THIS fleet (no dangling parent).
    if (Object.hasOwn(req.body ?? {}, "parentId")) {
      const pid = req.body.parentId;
      if (pid == null || pid === "") updates.parentId = null;
      else {
        const p = db.getMember(String(pid));
        if (!p || p.fleetId !== owned.fleet.id) return res.status(400).json({ error: "parentId names no post in this fleet" });
        if (parentChainHasCycle({ members: db.listMembers(owned.fleet.id), memberId: member.id, proposedParentId: String(pid) })) {
          return res.status(400).json({ error: "this parent would form a cycle (A→…→A)" });
        }
        updates.parentId = String(pid);
      }
    }
    if (Number.isFinite(req.body?.sortKey)) updates.sortKey = req.body.sortKey;
    // Forward cadence to the run domain when linked; other attributes are
    // run-domain-owned but the design door cannot carry them → honest reject.
    if (linkedToRunDomain(owned.fleet) && Object.keys(updates).length > 0) {
      const forwardable = Object.keys(updates).every((k) => k === "cadence");
      if (!forwardable) return rejectRunDomainOwned(res, "岗位属性/结构");
      const out = await forwardCadence({
        fleet: owned.fleet,
        member,
        cadence: updates.cadence,
        idempotencyKey: req.headers?.["x-facet-idempotency-key"] ?? null,
      });
      if (!out.ok) return res.status(out.status).json(out.body);
    }
    // Optimistic lock (facet-fleet-integrity D5): when the caller sends the
    // updatedAt it last saw, a mismatch means someone else changed this post —
    // refuse rather than silently overwrite.
    if (req.body?.expectUpdatedAt != null && Number(req.body.expectUpdatedAt) !== member.updatedAt) {
      return res.status(409).json({ error: "post changed since you loaded it", currentUpdatedAt: member.updatedAt });
    }
    res.json({ member: db.updateMember(member.id, updates) });
  });

  // Add a post (facet-fleet-staffing 2.1). origin='owner': a local instance
  // post, not part of any source template — the merge never touches it.
  router.post("/:id/members", (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    if (linkedToRunDomain(owned.fleet)) return rejectRunDomainOwned(res, "增删岗位");
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!title) return res.status(400).json({ error: "title is required" });
    const parentId = typeof req.body?.parentId === "string" && req.body.parentId ? req.body.parentId : null;
    if (parentId) {
      const p = db.getMember(parentId);
      if (!p || p.fleetId !== owned.fleet.id) return res.status(400).json({ error: "parentId names no post in this fleet" });
    }
    const existing = db.listMembers(owned.fleet.id);
    const member = db.createMember({
      id: newId("fm"),
      fleetId: owned.fleet.id,
      title,
      parentId,
      cadence: req.body?.cadence && typeof req.body.cadence === "object" ? req.body.cadence : null,
      kpiSlots: Array.isArray(req.body?.kpiSlots) ? req.body.kpiSlots : [],
      harness: typeof req.body?.harness === "string" && req.body.harness ? req.body.harness : null,
      origin: "owner",
      sortKey: existing.length ? Math.max(...existing.map((m) => m.sortKey ?? 0)) + 1 : 0,
    });
    res.status(201).json({ member });
  });

  // Delete a post and any edges referencing it (facet-fleet-staffing 2.2).
  router.delete("/:id/members/:memberId", (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    if (linkedToRunDomain(owned.fleet)) return rejectRunDomainOwned(res, "增删岗位");
    const member = db.getMember(req.params.memberId);
    if (!member || member.fleetId !== owned.fleet.id) return res.status(404).json({ error: "Member not found" });
    res.json(db.deleteMember(member.id));
  });

  // Add an orchestration edge (facet-fleet-staffing 2.3). Only the kinds the
  // facet can express; the rest are refused honestly (run-domain config).
  router.post("/:id/edges", (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    if (linkedToRunDomain(owned.fleet)) return rejectRunDomainOwned(res, "增删编排边");
    const kind = typeof req.body?.kind === "string" ? req.body.kind : "";
    if (!EDGE_KINDS.includes(kind)) return res.status(400).json({ error: `unknown edge kind '${kind}' (one of ${EDGE_KINDS.join("|")})` });
    if (!FACET_EDGE_KINDS.includes(kind)) {
      return res.status(400).json({
        error: `'${kind}' 类编排依赖调度/外部源，属运行域配置，需在平台设置；谦面只能声明 ${FACET_EDGE_KINDS.join(" / ")}。`,
        code: "EDGE_KIND_RUN_DOMAIN",
        supported: FACET_EDGE_KINDS,
      });
    }
    const from = typeof req.body?.from === "string" ? req.body.from : "";
    const to = typeof req.body?.to === "string" ? req.body.to : "";
    for (const [pos, id] of [["from", from], ["to", to]]) {
      const m = id ? db.getMember(id) : null;
      if (!m || m.fleetId !== owned.fleet.id) return res.status(400).json({ error: `${pos} names no post in this fleet` });
    }
    if (from === to) return res.status(400).json({ error: "from and to must differ" });
    const existing = db.listEdges(owned.fleet.id);
    // Dedupe (facet-fleet-integrity D4): same (kind, from, to) is idempotent —
    // return the existing edge instead of minting an identical second row.
    const dup = existing.find((e) => e.kind === kind && e.from === from && e.to === to);
    if (dup) return res.status(200).json({ edge: dup, deduped: true });
    const edge = db.createEdge({
      id: newId("fe"),
      fleetId: owned.fleet.id,
      kind,
      from,
      to,
      sortKey: existing.length,
    });
    res.status(201).json({ edge });
  });

  router.delete("/:id/edges/:edgeId", (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    if (linkedToRunDomain(owned.fleet)) return rejectRunDomainOwned(res, "增删编排边");
    const edge = db.listEdges(owned.fleet.id).find((e) => e.id === req.params.edgeId);
    if (!edge) return res.status(404).json({ error: "Edge not found" });
    res.json(db.deleteEdge(edge.id));
  });

  // Records the owner's ruling. Nothing is dispatched: the answer is a row,
  // and the executor (when one exists) reads it out of band.
  router.post("/:id/decisions/:decisionId/answer", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;
    // A LINKED fleet's decision lives in the run domain (the console block is a
    // readout), so the answer is forwarded there — facet never rules locally on
    // a run-domain decision. Anchored selections fold into the note.
    if (runClient && fleet.sourcePackId) {
      const sel = validateSelections(req.body?.selections);
      if (!sel.ok) return res.status(400).json({ error: sel.error });
      const op = ["approve", "reject", "reopen", "amend"].includes(req.body?.op)
        ? req.body.op
        : req.body?.choice != null && req.body.choice !== ""
          ? "approve"
          : "reject";
      const r = await runClient.answerDecision({
        ownerEmail: fleet.ownerEmail,
        packId: fleet.sourcePackId,
        decisionId: req.params.decisionId,
        op,
        choice: req.body?.choice,
        note: req.body?.note,
        selections: sel.selections,
        idempotencyKey: req.headers["x-facet-idempotency-key"] || req.body?.idempotencyKey || null,
      });
      if (r.status === "ok") return res.json({ decision: r.decision ?? null, forwarded: true, idempotent: r.idempotent === true });
      if (r.status === "error") return res.status(r.httpStatus === 400 ? 400 : 502).json({ error: r.error ?? "run domain rejected the answer" });
      // "unconfigured" / "no_run_domain_fleet": fall through to the local lane.
    }
    const item = db.getDecision(req.params.decisionId);
    if (!item || item.fleetId !== fleet.id) return res.status(404).json({ error: "Decision not found" });
    const choice = req.body?.choice;
    if (choice == null || choice === "") return res.status(400).json({ error: "choice is required" });
    const answered = db.answerDecision(item.id, {
      choice,
      note: typeof req.body?.note === "string" ? req.body.note : null,
      by: owned.user.email,
    });
    if (!answered) return res.status(409).json({ error: `only open decisions can be answered (state: ${db.getDecision(item.id)?.state})` });
    res.json({ decision: answered });
  });

  // Live run stream (facet-agui-run-and-review 2.1/2.2): proxy the run domain's
  // AG-UI-typed lifecycle SSE to the logged-in owner. Read-only. A manual team
  // or an unconfigured run domain answers honestly with 409.
  router.get("/:id/stream", async (req, res) => {
    const owned = ownFleet(req, res);
    if (!owned) return;
    const { fleet } = owned;
    if (!(runClient && fleet.sourcePackId)) {
      return res.status(409).json({ error: "no run domain linked", code: "no_run_domain_fleet" });
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
    const ctrl = new AbortController();
    const close = () => {
      ctrl.abort();
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };
    req.on("close", close);
    req.on("aborted", close);
    await runClient.openStream({
      ownerEmail: fleet.ownerEmail,
      packId: fleet.sourcePackId,
      signal: ctrl.signal,
      onFrame: (f) => {
        try {
          res.write(`data: ${JSON.stringify(f)}\n\n`);
        } catch {
          /* ignore */
        }
      },
      onError: (e) => {
        try {
          res.write(`event: error\ndata: ${JSON.stringify(e)}\n\n`);
        } catch {
          /* ignore */
        }
      },
    });
    close();
  });

  app.use("/api/fleets", router);
  return { db };
}
