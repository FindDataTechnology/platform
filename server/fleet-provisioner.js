// Fleet template provisioner (agent-fleet-templates).
//
// Pure orchestration over the existing single-writer surfaces — fleets-db,
// catalog, clusters store, reconcile — never a direct write into another
// module's storage. Contract (design D3/D4/D5 + unique-post fix):
//   dedup    : a live fleet from the same pack for the same owner returns as-is
//   upgrade  : the SAME pack at a NEW version merges in place — members are
//              anchored by their template ref (sourceRef), keep their ids,
//              only template-defined fields are rewritten; user-added posts are
//              preserved untouched (upgrade-fleet-template)
//   resolve  : per-post target resolution with per-post degradation — a missing
//              incumbent still gets its POST (vacant, listed in `missing`)
//   conflict : a persona/cluster target already on duty (any live fleet, or an
//              earlier post IN THIS BATCH) never gets a second post — the post
//              is born with an EMPTY targetId sentinel (staffable via swap,
//              listed in `conflicts` with the occupying fleet/post). a2a/tool/
//              bot are exempt (external execution / stateless calls / channel
//              signal sources carry no attribution ambiguity).
//   orchestration : the template's orchestration section lands as the fleet's
//              initial orchestration — refs rewritten to member ids, validated
//              and stored through the SAME write-face path (never a second
//              format); re-provisioning dedups before any write, so the
//              owner's later rewrites are never clobbered
//   paused   : the fleet is created all-paused; materialized tasks park too;
//              the owner starts it explicitly (install never auto-runs)
import { parseFleetTemplate, resolveFleetTemplateParams, MEMBER_RUNTIME_FIELDS } from "./fleet-template.js";
import { validateOrchestration } from "./fleet-orchestration.js";
// The pack's `process` axis becomes the pack memory root's policy (add-pack-
// memory-declaration 4.1). Landing a team must never depend on memory being
// reachable, so this call is degrade-open by construction and its outcome is
// reported rather than thrown.
import { landPackMemoryPolicy } from "./pack-memory-policy-landing.js";

// Template target kind → the live member (targetKind, targetId) pair. One
// mapping for resolution, conflict-exclusion and upgrade anchoring.
function targetFor(m) {
  switch (m.target.kind) {
    case "pack-preset":
      // The pack's own agent, materialized by the install chain — resolved
      // against the live catalog by preset id.
      return { targetKind: "persona", targetId: m.target.presetId };
    case "auditor":
      // 审计官（2026-11-10）：模板能声明它，落地就必须真是它。缺了这一支，
      // targetKind 会回落到 "persona"——模板里的审计官被静默建成普通 persona，
      // 岗位还在、名字还在，但「会唱反调」这件事没了，且没有任何报错。
      return { targetKind: "auditor", targetId: m.target.id };
    case "existing-persona":
      return { targetKind: "persona", targetId: m.target.id };
    case "existing-cluster":
      return { targetKind: "cluster", targetId: m.target.id };
    case "existing-a2a":
      return { targetKind: "a2a", targetId: m.target.id };
    case "tool":
      // Tool posts (add-tool-posts / mixed-fleet D4): the target IS the
      // "server::tool" name — routability is judged at resolution time,
      // honestly; a dead server still gets its post (vacant, in `missing`).
      return { targetKind: "tool", targetId: m.target.id };
    case "bot":
      // Bot targets (mixed-fleet D4): a pack bot or an incumbent bot id —
      // resolved against the bots store; a missing instance degrades the post.
      return { targetKind: "bot", targetId: m.target.id };
    default:
      return { targetKind: null, targetId: null };
  }
}

// Parse + resolve params (agent-fleet-templates delta): 参数槽由调用者提供；缺省
// 槽走默认值、必填槽缺失按 params-invalid 如实 422。无参数槽时逐字节同旧行为。
function parseTemplateInput(manifest, params) {
  let parsed = parseFleetTemplate(manifest);
  if (!parsed.ok) return { ok: false, error: `invalid fleet template: ${parsed.error}` };
  let template = parsed.template;
  if (template.params) {
    const resolved = resolveFleetTemplateParams(template, params ?? {});
    if (!resolved.ok) {
      return { ok: false, code: "params-invalid", error: "invalid template params", errors: resolved.errors };
    }
    // 结构闸后置：替换后的模板必须自己重新通过整条解析链。
    parsed = parseFleetTemplate({ ...manifest, fleet: resolved.resolved.template });
    if (!parsed.ok) return { ok: false, code: "params-invalid", error: `template params leave an invalid template: ${parsed.error}` };
    template = parsed.template;
  }
  return { ok: true, template };
}

// Per-post resolution + unique-post degradation, shared by fresh provisioning
// and in-place upgrades. `existingByRef` (upgrade only) maps a template ref to
// the post that already represents it, so that post's own target is excluded
// from the cross-fleet uniqueness check (it is not its own conflict).
function resolveTemplateMembers(template, deps, { existingByRef = new Map() } = {}) {
  const missing = [];
  const conflicts = [];
  const resolved = [];
  // Targets claimed by earlier posts of THIS batch — the cross-fleet check
  // below can't see them yet (this fleet doesn't exist), so intra-template
  // duplicates are caught here. Keyed kind:id (persona/cluster ids may
  // collide as strings). a2a never claims.
  const claimed = new Set();

  for (const m of template.members) {
    const { targetKind: kind, targetId: rawId } = targetFor(m);
    let targetKind = kind;
    let targetId = rawId;
    let degraded = false;
    let conflict = null;

    if (m.target.kind === "pack-preset") {
      if (!deps.catalogAgentIds().has(targetId)) degraded = true;
    } else if (m.target.kind === "auditor") {
      degraded = !deps.resolveExisting({ kind: "persona", id: targetId });
    } else if (m.target.kind === "existing-persona") {
      degraded = !deps.resolveExisting({ kind: "persona", id: targetId });
    } else if (m.target.kind === "existing-cluster") {
      degraded = !deps.resolveExisting({ kind: "cluster", id: targetId });
    } else if (m.target.kind === "existing-a2a") {
      degraded = !deps.resolveExisting({ kind: "a2a", id: targetId });
    } else if (m.target.kind === "tool") {
      degraded = !deps.resolveExisting({ kind: "tool", id: targetId });
    } else if (m.target.kind === "bot") {
      degraded = !deps.resolveExisting({ kind: "bot", id: targetId });
    }

    // Unique-post gate (fleet-core D8), same source as the 建岗/swap routes:
    // only LIVE targets can occupy — a degraded target is nobody's incumbent.
    // a2a/tool/bot are exempt (external execution / stateless calls / channel
    // signal sources carry no attribution ambiguity).
    if (!degraded && targetKind !== "a2a" && targetKind !== "tool" && targetKind !== "bot") {
      const key = `${targetKind}:${targetId}`;
      if (claimed.has(key)) {
        conflict = { occupiedBy: null, intraTemplate: true };
      } else {
        const existing = deps.db.findPostByTarget(targetKind, targetId, {
          excludeMemberId: existingByRef.get(m.ref)?.id ?? null,
        });
        if (existing) {
          conflict = {
            occupiedBy: {
              fleetId: existing.member.fleetId,
              fleetName: existing.fleet?.name ?? existing.member.fleetId,
              postTitle: existing.member.title,
            },
            intraTemplate: false,
          };
        }
      }
      if (conflict) {
        // Empty-string sentinel: the persona/cluster EXISTS so resolution
        // would succeed — vacancy must be structural. Every other write path
        // (建岗/swap) rejects empty targetIds, so only this path can mint one.
        targetId = "";
      } else {
        claimed.add(key);
      }
    }

    if (degraded) {
      // The post is still created (vacant by targetRef resolution) — the
      // structure is the template's value; the incumbent can be staffed later.
      missing.push({ ref: m.ref, title: m.title, kind: m.target.kind });
    } else if (conflict) {
      // Same degradation philosophy, different cause: the target is alive but
      // holds a post elsewhere. The post carries the template structure and
      // waits for 补岗; the incumbent keeps its single post.
      conflicts.push({ ref: m.ref, title: m.title, kind: m.target.kind, ...conflict });
    }
    resolved.push({
      member: m,
      targetKind: targetKind ?? "persona",
      targetId: targetId ?? m.target.id ?? m.ref,
    });
  }
  return { resolved, missing, conflicts };
}

// The runtime columns a template member may rewrite in place. Null means
// "undeclared = inherit", so an upgrade only overwrites a dimension the new
// template actually declares — a user's manual override survives when the
// template leaves it null.
function runtimeFieldsOf(member) {
  const out = {};
  for (const key of MEMBER_RUNTIME_FIELDS) {
    if (member[key] !== undefined && member[key] !== null) out[key] = member[key];
  }
  return out;
}

// deps: { db, resolveExisting({kind,id}) => boolean|object, rosterPresetId,
//         reconcile(fleetId), catalogAgentIds(): Set<string> }
export async function provisionFleetFromTemplate({
  packId,
  version,
  manifest,
  ownerEmail,
  deps,
  now = Date.now(),
  // 参数槽（agent-fleet-templates delta）：调用者提供 {name: value}；缺省槽
  // 走默认值、必填槽缺失按 params-invalid 如实 422（分类留在 error 字段，
  // 层路由转成口径）。无参数槽的模板 behavior 与落地前逐字节一致。
  params = null,
}) {
  const input = parseTemplateInput(manifest, params);
  if (!input.ok) return input;
  const template = input.template;

  // Dedup anchor (D5): same pack + same owner + still live.
  const existing = deps.db.findFleetByTemplate(packId, ownerEmail);
  if (existing) {
    // upgrade-fleet-template: a NEW installed version merges the template's
    // defaults into the live fleet in place; an unchanged version is a no-op
    // dedup exactly as before.
    if (version && existing.sourceTemplate?.version !== version) {
      return upgradeFleetFromTemplate({ existingFleet: existing, version, manifest, deps, params, now });
    }
    return { ok: true, fleet: existing, deduped: true };
  }

  const { resolved, missing, conflicts } = resolveTemplateMembers(template, deps);

  const fleet = deps.db.createFleet({
    id: `fleet_${now}_${Math.random().toString(36).slice(2, 8)}`,
    name: template.name,
    ownerEmail,
    // All-paused at birth INCLUDING the fleet layer: the cockpit shows the
    // 待启动 banner and the owner's start flips both layers (D3).
    state: "paused",
    sourceTemplate: { packId, version: version ?? null },
  });

  const idByRef = new Map();
  for (const r of resolved) {
    const id = `m_${now}_${Math.random().toString(36).slice(2, 8)}`;
    idByRef.set(r.member.ref, id);
  }
  for (const r of resolved) {
    deps.db.createMember({
      id: idByRef.get(r.member.ref),
      fleetId: fleet.id,
      title: r.member.title,
      parentId: r.member.parentRef ? (idByRef.get(r.member.parentRef) ?? null) : null,
      targetKind: r.targetKind,
      targetId: r.targetId,
      // The anchor an upgrade matches this post by (upgrade-fleet-template).
      sourceRef: r.member.ref,
      kpiSlots: r.member.kpiSlots ?? [],
      // ALL PAUSED at birth (D3): the owner reviews then starts the fleet.
      cadence: r.member.cadence ? { ...r.member.cadence, enabled: false } : null,
      // Runtime config (enrich-fleet-template-member-config): carried per
      // field, undeclared = null (never a platform default).
      model: r.member.model ?? null,
      fallbackModel: r.member.fallbackModel ?? null,
      effort: r.member.effort ?? null,
      contextBudget: r.member.contextBudget ?? null,
      carrier: r.member.carrier ?? null,
      inputPolicy: r.member.inputPolicy ?? null,
      // 并行份数与工作台（fleet-run-concurrency）：与其余运行时字段同一条
      // 「未声明即 null」纪律——装配期交叉闸已经判过生效值，这里只搬声明值。
      concurrency: Number.isInteger(r.member.concurrency) ? r.member.concurrency : null,
      workbench: r.member.workbench ?? null,
    });
  }

  // Orchestration lands with the fleet (mixed-fleet D3): the template speaks
  // member REFS, the fleet speaks member IDS — rewrite, then validate and
  // store through the SAME write-face path (one validator, one updateFleet
  // column — no second format). Edges reference posts, never the target
  // behind them, so a degraded/vacant post's edges land identically. The
  // dedup return above guarantees re-provisioning never rewrites this.
  let landedFleet = fleet;
  if (template.orchestration) {
    const idOf = (ref) => idByRef.get(ref) ?? ref;
    // A mode/constraints-only section (no edges key) is legal on the live
    // write face — it lands verbatim, no rewrite to attempt.
    const landed = {
      ...template.orchestration,
      ...(Array.isArray(template.orchestration.edges)
        ? {
            edges: template.orchestration.edges.map((e) => ({
              ...e,
              ...(typeof e.from === "string" && e.kind !== "trigger" && e.kind !== "event" ? { from: idOf(e.from) } : {}),
              ...(typeof e.to === "string" && e.kind !== "fanout" ? { to: idOf(e.to) } : {}),
              ...(Array.isArray(e.targets) ? { targets: e.targets.map(idOf) } : {}),
              ...(e.aggregate && typeof e.aggregate.judge === "string" ? { aggregate: { ...e.aggregate, judge: idOf(e.aggregate.judge) } } : {}),
            })),
          }
        : {}),
    };
    const check = validateOrchestration({ members: deps.db.listMembers(fleet.id), orchestration: landed });
    if (!check.ok) {
      return { ok: false, error: `invalid fleet template orchestration: ${check.errors[0].error}`, errors: check.errors };
    }
    landedFleet = deps.db.updateFleet(fleet.id, { orchestration: landed },
      { actor: fleet.ownerEmail ?? null, via: "fleet-provisioner:provisionFleet" }) ?? fleet;
  }

  // Converge the materialized tasks under the paused policy (they park).
  await deps.reconcile(fleet.id);

  // Pack memory policy (add-pack-memory-declaration 4.1): the declaration
  // compiles to ONE document under the pack's memory root — `d-<pack>`, shared
  // by every team landed from this pack, which is the storage's own granularity
  // and not something this change invents. `deps.syncMemoryPolicy` is an
  // injection seam so a test can observe the call without a memory service;
  // when it is absent the real landing runs, and any failure is reported in
  // `memoryPolicy` rather than failing the provision.
  const syncMemoryPolicy = typeof deps.syncMemoryPolicy === "function"
    ? deps.syncMemoryPolicy
    : (args) => landPackMemoryPolicy(args);
  const memoryPolicy = await syncMemoryPolicy({ packId, manifest, liveFleets: 1 }).catch((err) => ({
    ok: false,
    action: "failed",
    reason: String(err?.message ?? err),
  }));

  return {
    ok: true,
    fleet: landedFleet,
    memberIdByRef: Object.fromEntries(idByRef),
    missing,
    conflicts,
    pausedAtBirth: true,
    // Reported, never thrown: memory is a product surface, not a landing
    // dependency. Absent key would leave callers unable to tell "no declaration"
    // from "we did not try".
    memoryPolicy,
  };
}

// In-place template upgrade (upgrade-fleet-template).
//
// Merges the new template's defaults into the live fleet WITHOUT minting a twin
// and WITHOUT touching what the user built on top:
//   - an existing post is anchored to its template member by `sourceRef`; when
//     the anchor is absent (fleets born before this column) it falls back to the
//     live target, so legacy fleets upgrade instead of duplicating every post
//   - anchored posts KEEP their ids; only template-defined fields are rewritten
//     (title/parent/target/kpiSlots, a declared cadence with the user's pause
//     flag preserved, and runtime dimensions the new template actually declares)
//   - posts the user added (no anchor, not in the template) stay byte-identical
//   - template members with no anchored post are added, born paused
//   - orchestration is deliberately NOT rewritten — the owner's edge edits are
//     customization, and the initial section already landed at provision time
export async function upgradeFleetFromTemplate({
  existingFleet,
  version,
  manifest,
  deps,
  params = null,
  now = Date.now(),
}) {
  const input = parseTemplateInput(manifest, params);
  if (!input.ok) return input;
  const template = input.template;

  const members = deps.db.listMembers(existingFleet.id);
  const byRef = new Map();
  const used = new Set();
  for (const m of members) {
    if (typeof m.sourceRef === "string" && m.sourceRef) byRef.set(m.sourceRef, m);
  }

  // Match anchors before resolution: sourceRef first, then the live target for
  // legacy rows. A matched post is excluded from its own uniqueness check.
  const existingByRef = new Map();
  for (const m of template.members) {
    const want = targetFor(m);
    let hit = byRef.get(m.ref) ?? null;
    if (!hit && want.targetId) {
      hit = members.find((x) => !used.has(x.id) && x.targetKind === want.targetKind && x.targetId === want.targetId) ?? null;
    }
    if (hit) {
      existingByRef.set(m.ref, hit);
      used.add(hit.id);
    }
  }

  const { resolved, missing, conflicts } = resolveTemplateMembers(template, deps, { existingByRef });

  const idByRef = new Map();
  for (const r of resolved) {
    idByRef.set(r.member.ref, existingByRef.get(r.member.ref)?.id ?? `m_${now}_${Math.random().toString(36).slice(2, 8)}`);
  }

  const updated = [];
  const added = [];
  for (const r of resolved) {
    const m = r.member;
    const anchor = existingByRef.get(m.ref);
    if (anchor) {
      const updates = {
        title: m.title,
        parentId: m.parentRef ? (idByRef.get(m.parentRef) ?? null) : null,
        targetKind: r.targetKind,
        targetId: r.targetId,
        kpiSlots: m.kpiSlots ?? [],
        // Legacy rows get their anchor backfilled so the next upgrade is
        // sourceRef-exact (a target that later moves would otherwise re-match
        // by luck alone).
        ...(anchor.sourceRef ? {} : { sourceRef: m.ref }),
        ...runtimeFieldsOf(m),
      };
      // A declared cadence is template-defined; the user's pause flag is not.
      if (m.cadence) updates.cadence = { ...m.cadence, enabled: anchor.cadence?.enabled === true };
      deps.db.updateMember(anchor.id, updates);
      updated.push(m.ref);
    } else {
      deps.db.createMember({
        id: idByRef.get(m.ref),
        fleetId: existingFleet.id,
        title: m.title,
        parentId: m.parentRef ? (idByRef.get(m.parentRef) ?? null) : null,
        targetKind: r.targetKind,
        targetId: r.targetId,
        sourceRef: m.ref,
        kpiSlots: m.kpiSlots ?? [],
        // New posts are born paused even in a running fleet (install never
        // auto-runs); the owner starts them explicitly.
        cadence: m.cadence ? { ...m.cadence, enabled: false } : null,
        model: m.model ?? null,
        fallbackModel: m.fallbackModel ?? null,
        effort: m.effort ?? null,
        contextBudget: m.contextBudget ?? null,
        carrier: m.carrier ?? null,
        inputPolicy: m.inputPolicy ?? null,
        concurrency: Number.isInteger(m.concurrency) ? m.concurrency : null,
        workbench: m.workbench ?? null,
      });
      added.push(m.ref);
    }
  }

  const preserved = members.filter((m) => !used.has(m.id)).map((m) => m.id);

  // Stamp the instantiated version so the cockpit's update notice clears.
  deps.db.updateFleet(existingFleet.id, {
    sourceTemplate: { packId: existingFleet.sourceTemplate?.packId ?? null, version: version ?? null },
  });
  await deps.reconcile(existingFleet.id);

  return {
    ok: true,
    fleet: typeof deps.db.getFleet === "function" ? (deps.db.getFleet(existingFleet.id) ?? existingFleet) : existingFleet,
    upgraded: true,
    updated,
    added,
    preserved,
    missing,
    conflicts,
  };
}
