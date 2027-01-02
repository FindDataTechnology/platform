// Fleet template provisioner (agent-fleet-templates).
//
// Pure orchestration over the existing single-writer surfaces — fleets-db,
// catalog, clusters store, reconcile — never a direct write into another
// module's storage. Contract (design D3/D4/D5 + unique-post fix):
//   dedup    : a live fleet from the same pack for the same owner returns as-is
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
//   upgrade  : an EXPLICIT owner act (upgrade-fleet-template) merges a newer
//              template into the live fleet — never automatic. Matched posts
//              keep their ids and only take fields the new template declares;
//              user-added/removed posts are preserved, targets are never
//              reassigned, orchestration is never overwritten
import { parseFleetTemplate, resolveFleetTemplateParams, MEMBER_RUNTIME_FIELDS, checkFleetTemplateDependencies } from "./fleet-template.js";
import { channelAvailability as deploymentChannelAvailability } from "../lib/notification-channels/index.js";
import { compileTemplateRbac } from "../lib/team-rbac.js";
import { validateOrchestration } from "./fleet-orchestration.js";
// The pack's `process` axis becomes the pack memory root's policy (add-pack-
// memory-declaration 4.1). Landing a team must never depend on memory being
// reachable, so this call is degrade-open by construction and its outcome is
// reported rather than thrown.
import { landPackMemoryPolicy } from "./pack-memory-policy-landing.js";
import { captureTeamBuildSnapshot } from "./team-build-snapshot.js";

// Template target kind → the live member (targetKind, targetId) pair. One
// mapping shared by resolution and the upgrade's legacy target fallback.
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
function parseTemplateInput(manifest, params, channelAvailability = null) {
  let parsed = parseFleetTemplate(manifest, { channelAvailability });
  if (!parsed.ok) {
    return {
      ok: false,
      error: `invalid fleet template: ${parsed.error}`,
      ...(parsed.code ? { code: parsed.code } : {}),
      ...(parsed.channel ? { channel: parsed.channel } : {}),
      ...(parsed.exceeding ? { exceeding: parsed.exceeding } : {}),
    };
  }
  let template = parsed.template;
  if (template.params) {
    const resolved = resolveFleetTemplateParams(template, params ?? {});
    if (!resolved.ok) {
      return { ok: false, code: "params-invalid", error: "invalid template params", errors: resolved.errors };
    }
    // 结构闸后置：替换后的模板必须自己重新通过整条解析链（cron/形状/编排
    // 各项位置检查都是在 placeholder 处被有意延期的）。
    parsed = parseFleetTemplate({ ...manifest, fleet: resolved.resolved.template }, { channelAvailability });
    if (!parsed.ok) {
      return {
        ok: false,
        code: "params-invalid",
        error: `template params leave an invalid template: ${parsed.error}`,
        ...(parsed.channel ? { channel: parsed.channel } : {}),
        ...(parsed.exceeding ? { exceeding: parsed.exceeding } : {}),
      };
    }
    template = parsed.template;
  }
  return { ok: true, template };
}

// 建队校验对照部署实际启用的通知渠道（us-tb-member-notify-choice A2）：
// deps.channelAvailability 可注入（测试/多部署）；否则读 server 侧真实
// notification-channels 运行态。声明了未启用渠道的模板在建队前如实拒绝。
function channelAvailabilityForDeps(deps) {
  if (typeof deps?.channelAvailability === "function") return deps.channelAvailability();
  if (deps?.channelAvailability !== undefined) return deps.channelAvailability;
  return deploymentChannelAvailability();
}

// Per-post resolution + unique-post degradation, shared by fresh provisioning
// and the upgrade's newly-added members. Takes the member list it is resolving
// so the upgrade never re-resolves (or self-conflicts) an already-matched post.
function resolveMemberTargets(members, deps, { preserveTargetsOnConflict = false } = {}) {
  const missing = [];
  const conflicts = [];
  const resolved = [];
  // Targets claimed by earlier posts of THIS batch — the cross-fleet check
  // below can't see them yet (this fleet doesn't exist), so intra-template
  // duplicates are caught here. Keyed kind:id (persona/cluster ids may
  // collide as strings). a2a never claims.
  const claimed = new Set();

  for (const m of members) {
    let { targetKind, targetId } = targetFor(m);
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
    // signal sources carry no attribution ambiguity — the manual bot-post
    // route agrees wherever it already knows the kind).
    if (!degraded && targetKind !== "a2a" && targetKind !== "tool" && targetKind !== "bot") {
      const key = `${targetKind}:${targetId}`;
      if (claimed.has(key)) {
        conflict = { occupiedBy: null, intraTemplate: true };
      } else {
        const existing = deps.db.findPostByTarget(targetKind, targetId);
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
        // Whole-team import (us-yz-workspace-export A2) reproduces the source
        // formation: the exported role reference is part of the artifact, so
        // an occupied target is REPORTED in `conflicts` but the reference is
        // kept (成立同构团队) rather than blanked to the vacant sentinel.
        if (preserveTargetsOnConflict) {
          claimed.add(key);
        } else {
          // Empty-string sentinel: the persona/cluster EXISTS so resolution
          // would succeed — vacancy must be structural. Every other write path
          // (建岗/swap) rejects empty targetIds, so only this path can mint one.
          targetId = "";
        }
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

// The runtime columns an upgrade may rewrite in place. Null means
// "undeclared = inherit", so only a dimension the new template actually
// declares overwrites the value the owner has on the live post.
function declaredRuntimeFields(member) {
  const out = {};
  for (const key of MEMBER_RUNTIME_FIELDS) {
    if (key === "harness") continue; // gated separately on the host catalog (landHarness)
    if (member[key] !== undefined && member[key] !== null) out[key] = member[key];
  }
  return out;
}

// deps: { db, resolveExisting({kind,id}) => boolean|object, rosterPresetId,
//         reconcile(fleetId), catalogAgentIds(): Set<string> }
// Execution harness gate (carry-member-harness-in-templates 3.1): a member's
// declared harness only lands when the landing host's catalog has an execute
// facet for it. A missing facet degrades to null (host default) and is REPORTED
// per-post — never silent, never a whole-fleet failure.
function landHarness(member, getHarness) {
  const declared = member.harness;
  if (!declared) return { value: null, degraded: null };
  const rec = typeof getHarness === "function" ? getHarness(declared) : null;
  if (rec && rec.execute) return { value: declared, degraded: null };
  return { value: null, degraded: { ref: member.ref, harness: declared, reason: "host not execute-capable" } };
}

// Shared materialization for "land a parsed template as a brand-new fleet":
// used by pack instantiation (provisionFleetFromTemplate, after dedup) and by
// whole-team import (importFleetFromTemplate, us-yz-workspace-export). Every
// member is born paused, targets degrade per-post (never the fleet), the
// orchestration section is rewritten ref→id and validated through the same
// write face, and a build snapshot is captured.
async function materializeFleetFromTemplate({
  template,
  manifest,
  sourceTemplateBase,
  ownerEmail,
  deps,
  now,
  workspace,
  rbacByRef,
  packIdForMemory = null,
  version = null,
  trigger = "provision",
  preserveTargetsOnConflict = false,
}) {
  const packId = packIdForMemory;
  const { resolved, missing, conflicts } = resolveMemberTargets(template.members, deps, { preserveTargetsOnConflict });
  const getHarness = typeof deps.getHarness === "function" ? deps.getHarness : null;
  const harnessByRef = new Map(resolved.map((r) => [r.member.ref, landHarness(r.member, getHarness)]));
  const harnessDegraded = resolved
    .map((r) => harnessByRef.get(r.member.ref).degraded)
    .filter(Boolean);

  const fleet = deps.db.createFleet({
    id: `fleet_${now}_${Math.random().toString(36).slice(2, 8)}`,
    name: template.name,
    ownerEmail,
    // All-paused at birth INCLUDING the fleet layer: the cockpit shows the
    // 待启动 banner and the owner's start flips both layers (D3).
    state: "paused",
    sourceTemplate: sourceTemplateBase,
    // Fleet-level shared disk (land-fleet-workspace-on-run-domain 2.1): the
    // template's declaration lands with the fleet, not only in the facet.
    // 3.1: a cross-domain cast carries the workspace in the request body, which
    // outranks the template; undefined falls back to the template declaration.
    workspace: workspace !== undefined ? workspace : (template.workspace ?? null),
    // 团队级知库授权（us-tb-member-knowledge-role A2）：随舰队行落库，供成员
    // 写面校验与模板导出 round-trip 使用；未声明 = null。
    knowledgeGrants: template.knowledge?.grants ?? null,
    // 团队级记忆授权（us-tb-member-memory-choice A2）：随舰队行落库，供成员
    // 写面校验与模板导出 round-trip 使用；未声明 = null。
    memoryGrants: template.memory?.grants ?? null,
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
      // 模板 ref（merge-member-status-into-linked-console 5.2）：模板成员的稳定身份，
      // 随岗位落库。FACET 按 ref（而非易变的标题）对齐运行域成员。
      ref: r.member.ref,
      parentId: r.member.parentRef ? (idByRef.get(r.member.parentRef) ?? null) : null,
      targetKind: r.targetKind,
      targetId: r.targetId,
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
      // 成员依赖的来源 pack（us-yz-workspace-export）：模板声明了就落库，
      // 未声明 = null；导入替换内建成员依赖预检就认这一列。
      packId: r.member.packId ?? null,
      // harness（carry-member-harness 3.1）：声明与宿主执行面相配则原样落地，
      // 不配则置空并点名（harnessDegraded），不静默落默认。
      harness: harnessByRef.get(r.member.ref).value,
      // 建队期编译好的每岗 RBAC（四层交集）；模板没声明 RBAC 时不写。
      ...(rbacByRef ? { rbac: rbacByRef[r.member.ref] ?? null } : {}),
      // 逐岗知库权限（us-tb-member-knowledge-role）：模板声明即落库，未声明 = null。
      knowledge: r.member.knowledge ?? null,
      // 逐岗记忆机制 + 章程（us-tb-member-memory-choice）：模板声明即落库。
      memory: r.member.memory ?? null,
      // 逐岗消息通知机制（us-tb-member-notify-choice）：模板声明即落库。
      notification: r.member.notification ?? null,
    }, deps.auditMeta ?? null);
  }

  // Casting anchor (upgrade-fleet-template): ref → memberId rides the existing
  // sourceTemplate JSON column (no migration). A later explicit upgrade matches
  // posts by this table before falling back to title/target.
  const anchored = typeof deps.db.updateFleet === "function"
    ? deps.db.updateFleet(fleet.id, {
        sourceTemplate: { ...sourceTemplateBase, memberRefs: Object.fromEntries(idByRef) },
      })
    : null;
  let landedFleet = anchored ?? fleet;

  // Orchestration lands with the fleet (mixed-fleet D3): the template speaks
  // member REFS, the fleet speaks member IDS — rewrite, then validate and
  // store through the SAME write-face path (one validator, one updateFleet
  // column — no second format). Edges reference posts, never the target
  // behind them, so a degraded/vacant post's edges land identically. The
  // dedup return above guarantees re-provisioning never rewrites this.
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
  let memoryPolicy = null;
  if (packId) {
    const syncMemoryPolicy = typeof deps.syncMemoryPolicy === "function"
      ? deps.syncMemoryPolicy
      : (args) => landPackMemoryPolicy(args);
    memoryPolicy = await syncMemoryPolicy({ packId, manifest, liveFleets: 1 }).catch((err) => ({
      ok: false,
      action: "failed",
      reason: String(err?.message ?? err),
    }));
  }

  // Build snapshot (team-builder us-tb-build-snapshot-prefetch): 建队实化完成
  // 即落一份结构化快照（成员/能力域/记忆·通知·知库·RBAC·bench 声明/引用版本/
  // 时间），后续迭代按团队 id 回查「当初怎么建的」。只读本机库与 manifest。
  let buildSnapshot = null;
  try {
    buildSnapshot = captureTeamBuildSnapshot({
      db: deps.db,
      fleetId: fleet.id,
      trigger,
      manifest,
      packId: packId ?? null,
      packVersion: version ?? null,
      now,
    });
  } catch (err) {
    console.warn(`[fleet-provisioner] build snapshot failed: ${err?.message || err}`);
  }

  return {
    ok: true,
    fleet: landedFleet,
    memberIdByRef: Object.fromEntries(idByRef),
    missing,
    conflicts,
    degraded: harnessDegraded,
    pausedAtBirth: true,
    // Reported, never thrown: memory is a product surface, not a landing
    // dependency. Absent key would leave callers unable to tell "no declaration"
    // from "we did not try".
    memoryPolicy,
    buildSnapshot: buildSnapshot?.snapshot ?? null,
    buildSnapshotValidation: buildSnapshot?.validation ?? null,
  };
}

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
  // 跨域铸队覆盖（land-fleet-workspace-on-run-domain 3.1）：供给域 from-pack 的
  // 请求体带来的舰队工作区，优先于模板声明；undefined = 未携带 → 回落模板。
  workspace = undefined,
}) {
  const input = parseTemplateInput(manifest, params, channelAvailabilityForDeps(deps));
  if (!input.ok) return input;
  const template = input.template;
  // 建队期 RBAC 编译（team-builder us-tb-rbac-by-preference）：四层取交集后
  // 随岗位持久化；模板声明了任一 RBAC 段才写，旧模板行为字节不变。
  let rbacByRef = null;
  if (template.rbac || template.members.some((m) => m.rbac !== undefined)) {
    const compiled = compileTemplateRbac({ templateRbac: template.rbac ?? null, members: template.members, manifest });
    if (!compiled.ok) return { ok: false, error: compiled.error, code: "team_rbac_unknown_permission" };
    rbacByRef = compiled.byMemberRef;
  }

  // Dedup anchor (D5): same pack + same owner + still live → the existing
  // fleet is the answer; re-installing a pack must not mint a twin. A newer
  // installed version is NOT migrated here — upgrade is an explicit owner act.
  const existing = deps.db.findFleetByTemplate(packId, ownerEmail);
  if (existing) return { ok: true, fleet: existing, deduped: true };

  return materializeFleetFromTemplate({
    template,
    manifest,
    sourceTemplateBase: { packId, version: version ?? null },
    ownerEmail,
    deps,
    now,
    workspace,
    rbacByRef,
    packIdForMemory: packId,
    version,
    trigger: "provision",
  });
}

// Whole-team import (us-yz-workspace-export A2): take the artifact exported by
// GET /api/fleets/:id/export, run it through the SAME template parser, check
// every member dependency (source pack installed? model in the target roster?)
// against the receiving workspace, and land an isomorphic team (same member
// roster/roles/cadence/runtime tuning, refs and orchestration rewired to the
// new member ids, all paused at birth).
//
// Refusal is ALL-OR-NOTHING and itemized: if any declared pack is not installed
// or any declared model is absent from a KNOWN roster, nothing is written and
// `missing` lists every gap at once (kind + packId/model + member refs).
export async function importFleetFromTemplate({
  manifest,
  ownerEmail,
  deps,
  name = null,
  workspace = undefined,
  now = Date.now(),
}) {
  // Accept the exported artifact as-is ({ fleet: {...} }) or a bare fleet
  // section; anything else fails through the parser with its own error code.
  const doc =
    manifest && typeof manifest === "object" && !Array.isArray(manifest) &&
    manifest.fleet && typeof manifest.fleet === "object" && !Array.isArray(manifest.fleet)
      ? manifest
      : { fleet: manifest };
  const parsed = parseFleetTemplate(doc, { channelAvailability: channelAvailabilityForDeps(deps) });
  if (!parsed.ok) {
    return {
      ok: false,
      error: `invalid fleet template: ${parsed.error}`,
      ...(parsed.code ? { code: parsed.code } : {}),
      ...(parsed.channel ? { channel: parsed.channel } : {}),
      ...(parsed.exceeding ? { exceeding: parsed.exceeding } : {}),
    };
  }
  const template = parsed.template;
  if (typeof name === "string" && name.trim()) template.name = name.trim().slice(0, 120);

  const dependencyCheck = checkFleetTemplateDependencies(template, {
    getInstalledPack: deps.getInstalledPack ?? null,
    modelRoster: deps.modelRoster ?? null,
  });
  if (!dependencyCheck.ok) {
    return {
      ok: false,
      code: "dependencies-missing",
      error: `import refused — target workspace is missing member dependencies: ${dependencyCheck.missing
        .map((m) => m.error)
        .join("; ")}`,
      missing: dependencyCheck.missing,
    };
  }

  let rbacByRef = null;
  if (template.rbac || template.members.some((m) => m.rbac !== undefined)) {
    const compiled = compileTemplateRbac({ templateRbac: template.rbac ?? null, members: template.members, manifest: doc });
    if (!compiled.ok) return { ok: false, error: compiled.error, code: "team_rbac_unknown_permission" };
    rbacByRef = compiled.byMemberRef;
  }

  const materialized = await materializeFleetFromTemplate({
    template,
    manifest: doc,
    sourceTemplateBase: { packId: null, version: null, imported: true },
    ownerEmail,
    deps,
    now,
    workspace,
    rbacByRef,
    packIdForMemory: null,
    version: null,
    trigger: "import",
    // A2 同构团队：导出产物里的角色引用原样保留（占用冲突仍在 conflicts 里如实报告）。
    preserveTargetsOnConflict: true,
  });
  return { ...materialized, imported: true };
}

// Explicit, owner-initiated template upgrade (upgrade-fleet-template).
//
// Merges a newer template's DECLARATIONS into the live fleet. It never
// replaces the live post set:
//   - match by sourceTemplate.memberRefs (ref → post id); fleets born before
//     the anchor fall back to a UNIQUE title match, then a UNIQUE target match
//   - a matched post KEEPS its id and target (the person on duty is the
//     owner's call — the template cannot reassign it); it only takes fields the
//     new template actually declares: title always, kpiSlots when non-empty,
//     cadence when non-null (the owner's pause flag is preserved), parentRef
//     when non-null, and runtime dimensions that are non-null
//   - posts the owner added, and template members the new template dropped but
//     that are still on duty, are preserved — nothing is deleted
//   - new template members are added through the SAME resolution/degradation
//     rules as instantiation (vacant/conflict degrade per post, not the fleet)
//   - orchestration is NOT rewritten (the owner's live edges win)
export async function upgradeFleetFromTemplate({
  existingFleet,
  version,
  manifest,
  deps,
  params = null,
  now = Date.now(),
}) {
  const input = parseTemplateInput(manifest, params, channelAvailabilityForDeps(deps));
  if (!input.ok) return input;
  const template = input.template;

  // Same-version re-deploy is a no-op (upgrade-fleet-template): rewrites the
  // template's declared fields onto live members again for nothing. The route
  // already refuses non-newer versions, but this keeps the function idempotent
  // for direct callers.
  if (existingFleet.sourceTemplate?.version === version) {
    return {
      ok: true,
      fleet: typeof deps.db.getFleet === "function" ? (deps.db.getFleet(existingFleet.id) ?? existingFleet) : existingFleet,
      upgraded: false,
      updated: [],
      added: [],
      preserved: [],
      missing: [],
      conflicts: [],
    };
  }

  const members = deps.db.listMembers(existingFleet.id);
  const getHarness = typeof deps.getHarness === "function" ? deps.getHarness : null;
  const harnessDegrades = new Map();
  const used = new Set();
  const idByRef = new Map();
  const matches = new Map();

  const anchor = existingFleet.sourceTemplate?.memberRefs ?? null;
  const unique = (pred) => {
    const hits = members.filter((m) => !used.has(m.id) && pred(m));
    return hits.length === 1 ? hits[0] : null;
  };

  for (const m of template.members) {
    // 1) exact anchor, 2) unique title, 3) unique live target.
    const anchoredId = anchor && typeof anchor[m.ref] === "string" ? anchor[m.ref] : null;
    let hit = anchoredId ? members.find((x) => x.id === anchoredId) ?? null : null;
    if (!hit) hit = unique((x) => x.title === m.title);
    if (!hit) {
      const want = targetFor(m);
      hit = unique((x) => x.targetKind === want.targetKind && x.targetId === want.targetId);
    }
    if (hit) {
      matches.set(m.ref, hit);
      used.add(hit.id);
      idByRef.set(m.ref, hit.id);
    } else {
      idByRef.set(m.ref, `m_${now}_${Math.random().toString(36).slice(2, 8)}`);
    }
  }

  // Only the members with no live post are resolved/created — a matched post is
  // never re-resolved (which would clash with itself) and never reassigned.
  const newMembers = template.members.filter((m) => !matches.has(m.ref));
  const { resolved, missing, conflicts } = resolveMemberTargets(newMembers, deps);

  const updated = [];
  for (const m of template.members) {
    const post = matches.get(m.ref);
    if (!post) continue;
    const updates = { title: m.title };
    // Empty kpiSlots = "not declared" on the template side — keep the owner's.
    if (m.kpiSlots.length > 0) updates.kpiSlots = m.kpiSlots;
    if (m.cadence) updates.cadence = { ...m.cadence, enabled: post.cadence?.enabled === true };
    if (m.parentRef) updates.parentId = idByRef.get(m.parentRef) ?? null;
    Object.assign(updates, declaredRuntimeFields(m));
    // 逐岗知库权限（us-tb-member-knowledge-role）：模板声明了新值时覆盖；
    // 未声明（parser 输出无该键）保留既有声明，不改写。
    if (m.knowledge !== undefined) updates.knowledge = m.knowledge;
    // 逐岗记忆机制 + 章程（us-tb-member-memory-choice）：模板声明了机制值时
    // 覆盖；旧模板（parser 输出 null）保留既有声明，不静默清空。
    if (m.memory) updates.memory = m.memory;
    // 逐岗消息通知机制（us-tb-member-notify-choice）：模板声明了新值时覆盖；
    // 未声明（parser 输出无该键）保留既有声明，不静默清空。
    if (m.notification) updates.notification = m.notification;
    // 成员依赖的来源 pack（us-yz-workspace-export）：模板声明了新来源才覆盖。
    if (m.packId) updates.packId = m.packId;
    // Matched posts take the harness only when this host executes it.
    const dh = landHarness(m, getHarness);
    if (dh.value) updates.harness = dh.value;
    else if (m.harness) harnessDegrades.set(m.ref, dh.degraded);
    deps.db.updateMember(post.id, updates);
    updated.push(m.ref);
  }

  const added = [];
  for (const r of resolved) {
    const d = landHarness(r.member, getHarness);
    if (d.degraded) harnessDegrades.set(r.member.ref, d.degraded);
    deps.db.createMember({
      id: idByRef.get(r.member.ref),
      fleetId: existingFleet.id,
      title: r.member.title,
      // 模板 ref（merge-member-status-into-linked-console 5.2）：重装新增岗位同样带 ref。
      ref: r.member.ref,
      parentId: r.member.parentRef ? (idByRef.get(r.member.parentRef) ?? null) : null,
      targetKind: r.targetKind,
      targetId: r.targetId,
      kpiSlots: r.member.kpiSlots ?? [],
      // New posts are born paused even in a running fleet (install never
      // auto-runs); the owner starts them explicitly.
      cadence: r.member.cadence ? { ...r.member.cadence, enabled: false } : null,
      model: r.member.model ?? null,
      fallbackModel: r.member.fallbackModel ?? null,
      effort: r.member.effort ?? null,
      contextBudget: r.member.contextBudget ?? null,
      carrier: r.member.carrier ?? null,
      inputPolicy: r.member.inputPolicy ?? null,
      concurrency: Number.isInteger(r.member.concurrency) ? r.member.concurrency : null,
      workbench: r.member.workbench ?? null,
      packId: r.member.packId ?? null,
      harness: d.value,
      knowledge: r.member.knowledge ?? null,
      memory: r.member.memory ?? null,
      notification: r.member.notification ?? null,
    });
    added.push(r.member.ref);
  }

  // Everything the template did not match stays byte-identical (owner-added
  // posts and posts for members the new template dropped).
  const preserved = members.filter((m) => !used.has(m.id)).map((m) => m.id);

  // Advance the source version + refresh the anchor so the next upgrade is
  // exact and the cockpit's "new version" notice clears.
  deps.db.updateFleet(existingFleet.id, {
    sourceTemplate: {
      ...existingFleet.sourceTemplate,
      version: version ?? null,
      memberRefs: Object.fromEntries(idByRef),
    },
    // 新模板声明了团队知库授权才覆盖；未声明保留既有授权。
    ...(template.knowledge !== undefined ? { knowledgeGrants: template.knowledge.grants } : {}),
    // 新模板声明了团队记忆授权才覆盖；未声明保留既有授权。
    ...(template.memory !== undefined ? { memoryGrants: template.memory.grants } : {}),
  });
  await deps.reconcile(existingFleet.id);

  // 改队（模板升级）同样落一份新 revision 的构建快照。
  let buildSnapshot = null;
  try {
    buildSnapshot = captureTeamBuildSnapshot({
      db: deps.db,
      fleetId: existingFleet.id,
      trigger: "upgrade",
      manifest,
      packId: existingFleet.sourceTemplate?.packId ?? null,
      packVersion: version ?? null,
      now,
    });
  } catch (err) {
    console.warn(`[fleet-provisioner] build snapshot failed: ${err?.message || err}`);
  }

  return {
    ok: true,
    fleet: typeof deps.db.getFleet === "function" ? (deps.db.getFleet(existingFleet.id) ?? existingFleet) : existingFleet,
    upgraded: true,
    updated,
    added,
    preserved,
    missing,
    conflicts,
    degraded: [...harnessDegrades.values()],
    buildSnapshot: buildSnapshot?.snapshot ?? null,
    buildSnapshotValidation: buildSnapshot?.validation ?? null,
  };
}
