// Intent-onboarding routes (openspec: intent-onboarding). Self-service: the
// questionnaire's answers, the provisioning plan the user confirms, and the
// activation that runs it. Mounted from misc.js next to the roles/layout
// routes; every path is scoped to the REQUESTING identity (the preference
// table is per-cell, and a cell can host several identities).
//
// The role write goes through the same assignment storage the admin surface
// uses (role-system), with one hard rule the self channel enforces: it writes
// business roles only and preserves the existing admin flag verbatim — a
// self-service answer is never a privilege escalation.

import * as packStore from "../../pack-store.js";
import { fetchLatestPackVersion, resolvePackReferences } from "../pack-manifest-source.js";
import { readyRoles } from "../../packages/core/src/lib/recipes.ts";
import { isBusinessRole } from "../../packages/core/src/lib/roles.ts";
import {
  advanceStage,
  buildPlan,
  currentAssignment,
  deriveStage,
  effectiveIntent,
  needsQuestionnaire,
  readIntent,
  recordStageEvent,
  selfAssignment,
  validateAnswers,
  writeIntent,
  roleDrift,
  roleWorkspaceReadiness,
  writeSelfAssignment,
} from "../onboarding.js";
import { appendAuditEntry, resolveAssignment } from "../roles.js";
import { updateAssignmentDoc } from "../role-doc.js";
import { redactDetail } from "../../lib/error-redaction.js";

export function registerOnboardingRoutes(ctx) {
  const { app, db, broadcast } = ctx;

  // 无会话形态（`AUTH_MODE=none`，机房版/桌面版的**唯一**形态）没有 req.user。
  // 以前这里返回 null，于是 `POST /api/onboarding/answers` 一律 400
  // "No identity on the request"，而 `needsQuestionnaire` 只看「答过没有」——
  // 结果：引导页永远跳过不了，**所有设置页被永久挡住**（2026-11-19 真机实测）。
  //
  // 用「本机唯一的主人」这个既有约定补齐：与 `AUTH_MODE=none` 下建团队落
  // `ownerEmail: "owner@local"` 是同一口径，系统里因此只有一套「谁是主人」的直觉。
  // 有会话时行为不变。
  const emailOf = (req) => req.user?.email ?? (ctx.authEnabled ? null : "owner@local");

  // The assignment document writer (single-process deployments only; hosted
  // cells write through the gateway — see writeSelfAssignment).
  const writeAssignment = (email, assignment) => {
    const normalized = String(email || "").trim().toLowerCase();
    const neutral = assignment.primary === "standard" && !assignment.secondary.length && !assignment.admin;
    const after = neutral ? null : assignment;
    // Re-read + CAS retry: a second writer's row must survive ours.
    updateAssignmentDoc(db, (doc) => {
      const before = doc.assignments[normalized] ?? null;
      if (neutral) delete doc.assignments[normalized];
      else doc.assignments[normalized] = assignment;
      if (JSON.stringify(before) === JSON.stringify(after)) return false;
      doc.audit = appendAuditEntry(doc.audit, { actor: normalized, target: normalized, before, after, source: "self" });
      return true;
    });
  };

  // Advance the first-run stage (forward-only) and record the transition.
  // Called only AFTER a write path's own persistence succeeded, so a failed
  // write never moves the stage. Returns the stage actually in effect.
  const setStage = (email, to, source) => {
    const prev = readIntent({ db, email });
    const from = prev.stage ?? null;
    const res = advanceStage(from ?? "new", to);
    if (res.error) return { stage: from, error: res.error };
    writeIntent({ db, email }, { ...prev, stage: res.stage });
    if (from !== res.stage) {
      recordStageEvent({ at: new Date().toISOString(), email, from, to: res.stage, source });
    }
    return { stage: res.stage };
  };

  // Build the plan for a role: resolve the recipe's pack REFERENCES (authored
  // display names) to this deployment's ids, then hand the map to buildPlan.
  // The viewer rides along so the market answers with the user's own
  // visibility — an invisible pack resolves to nothing and is reported
  // unavailable rather than failing the run.
  //
  // The first build only supplies the refs to resolve; it is NOT the answer.
  // (Its packs all read "unavailable" — nothing is resolved yet — so its
  // `degraded` flag says nothing about the final plan.)
  const planFor = async (role, viewer) => {
    const installed = db.isDbReady() ? db.listInstalledPacks().map((p) => p.packId) : [];
    const marketplaceOff = process.env.PACK_MARKETPLACE !== "1";
    const skeleton = buildPlan({ role, installed, marketplaceOff });
    if (!skeleton || marketplaceOff || !skeleton.packs.length) return skeleton;
    const resolved = await resolvePackReferences({
      refs: skeleton.packs.map((p) => p.ref),
      viewer,
      localMarket: ctx.localPackMarket ?? null,
    }).catch((e) => {
      console.warn(`[onboarding] pack reference resolution failed: ${e?.message || e}`);
      return {};
    });
    return buildPlan({ role, installed, marketplaceOff, resolved });
  };

  // Persist a role selection (profile + assignment) — the self channel shared
  // by the questionnaire's answers route and the one-step role workspace.
  const persistRoleSelection = async (email, roles, note) => {
    const profile = {
      roles,
      note,
      skipped: false,
      answeredAt: new Date().toISOString(),
      wantsTeam: false,
    };
    // Hosted deployments keep assignments in the gateway's store, and its
    // headers outrank anything stored here — so the gateway write is the
    // load-bearing half and comes FIRST. A failure is surfaced rather than
    // stored behind, because a cell-local answer the browser never sees is
    // exactly the silent breakage this path exists to prevent.
    const hosted = await writeSelfAssignment({ email, roles: profile.roles }).catch((e) => ({ error: redactDetail(e?.message || String(e)) }));
    if (hosted?.error) {
      // Keep the answer, fail the write (2026-11-16). The previous shape
      // threw the whole answer away on a gateway hiccup, so a user who
      // retried later started from an empty questionnaire — and if the
      // write failed without the browser noticing, the profile said
      // "answered: legal" while the role stayed `standard` forever (live
      // case: aloadtree@gmail.com, profile [stock, legal] from 2026-10-16,
      // role still fallback). Storing the intent makes that divergence
      // DETECTABLE (the profile route reports it as `roleDrift`) instead of invisible,
      // and the retry path re-asserts the same roles, so keeping it is
      // never a wrong answer — just an answer whose role write is pending.
      writeIntent({ db, email }, profile);
      console.warn(`[onboarding] gateway role write failed for ${email}: ${hosted.error} (intent kept; role pending)`);
      return { error: "Your role selection could not be saved. Please try again.", status: 502 };
    }
    if (!hosted.hosted) {
      // Single-process deployment: this cell IS the authority.
      const current = resolveAssignment({ user: { email }, db });
      writeAssignment(email, selfAssignment(profile.roles, current));
    }
    writeIntent({ db, email }, profile);
    return {
      profile,
      hosted,
      assignment: hosted?.hosted
        ? // The gateway's answer when hosted: it is what the headers will say.
          { primary: roles[0], secondary: roles.slice(1), admin: false }
        : resolveAssignment({ user: { email }, db }),
    };
  };

  // Install a plan's packs (idempotent, add-only) and report each item's
  // outcome. Shared by the questionnaire's activation and the one-step role
  // workspace so both paths install through the same market/hook seam.
  const installPlanPacks = async (plan, viewer, req) => {
    const results = [];
    for (const item of plan.packs) {
      if (item.status === "installed") {
        results.push({ packId: item.packId, name: item.name, status: "already-installed" });
        continue;
      }
      if (item.status === "unavailable") {
        // The recipe names a pack this deployment cannot resolve for this
        // viewer (absent, or invisible under admission). Reported explicitly
        // so the outcome list is honest, and never fatal to the rest (D5).
        results.push({ packId: null, ref: item.ref, name: item.name, status: "unavailable" });
        continue;
      }
      try {
        const { version, manifest } = await fetchLatestPackVersion({
          packId: item.packId,
          viewer,
          localMarket: ctx.localPackMarket ?? null,
        });
        // The install itself is injectable for the same reason switchAgentTo
        // is: pack-store binds the process-wide db module, so a route test can
        // only exercise this path if the route names the seam.
        const install = ctx.installPackHook ?? packStore.installPack;
        await install({
          packId: item.packId,
          version,
          manifest,
          user: req.user,
          // Server-driven installs carry no interactive acknowledgment; a
          // script-bearing pack answers "script-confirm-required" and is
          // reported as such rather than forced through (the user can install
          // it from the market dialog with the explicit confirm).
          confirm: false,
          hooks: {
            onMcpChanged: () => {
              broadcast({ type: "extensions_changed", resource: "mcp", action: "pack-install", name: manifest?.name || item.packId });
              ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, req.user?.email ?? undefined).catch((e) =>
                console.warn(`[onboarding] dsh MCP update failed: ${e.message}`),
              );
            },
            onCatalogChanged: () => {
              broadcast({ type: "catalog_changed" });
              void ctx.syncCatalogAgentPresets?.();
            },
          },
        });
        results.push({ packId: item.packId, name: item.name, status: "installed", version });
      } catch (err) {
        // One failing item never blocks the rest (design D5).
        results.push({
          packId: item.packId,
          name: item.name,
          status: "failed",
          error: redactDetail(err?.message || String(err)),
          ...(err?.code ? { code: err.code } : {}),
        });
      }
    }

    if (results.some((r) => r.status === "installed")) {
      await ctx.dshUpdateSkills?.().catch((e) => console.warn(`[onboarding] skills patch update failed: ${e.message}`));
    }
    return results;
  };

  // Select the recipe's default expert after the packs are installed. The
  // packs' personas must exist before the selection names one. `switchAgent`
  // owns the restart + persistence; a failure here is reported, never fatal
  // to the installs that already landed.
  //
  // Four states, and they MUST NOT be collapsed (add-team-building-first-run
  // 1.5): "this deployment has no such expert" is a DEPLOYMENT SHAPE (a
  // self-hosted cell with no cloud catalog), while "the switch threw" is a
  // FAULT. Reporting both as `failed` leaves a newcomer unable to tell "what
  // should I do" from "the platform is broken". A missing expert substitutes
  // the built-in local agent and says so with both ids.
  const selectPlanExpert = async (plan, viewer) => {
    let expert = { status: "skipped" };
    if (!plan.defaultExpert) return expert;
    const catalogIds = ctx.catalogChatAgentIds?.() ?? null;
    const present = catalogIds ? catalogIds.has(plan.defaultExpert) : null;
    if (present === false && plan.defaultExpert !== "local") {
      // Not in this deployment's merged catalog ⇒ cannot be selected at all.
      // Selecting `local` is the honest substitute (it is always present).
      expert = { status: "substituted", requested: plan.defaultExpert, selected: "local", reason: "expert-not-in-catalog" };
      try {
        let reason = null;
        const switched = await ctx.switchAgentTo?.("local", null, {
          user: viewer,
          onError: (m) => {
            reason = m;
          },
        });
        if (switched === false) {
          expert = { status: "failed", requested: plan.defaultExpert, ...(reason ? { error: reason } : {}) };
        }
      } catch (err) {
        expert = { status: "failed", requested: plan.defaultExpert, error: redactDetail(err?.message || String(err)) };
      }
      return expert;
    }
    try {
      // No websocket on this channel: the switch applies through the return
      // value and the catalog broadcast (switchAgentTo's `user` option is the
      // actor for the visibility check the socket would otherwise supply;
      // `onError` recovers the reason so a failure is reported, not guessed).
      let reason = null;
      const switched = await ctx.switchAgentTo?.(plan.defaultExpert, null, {
        user: viewer,
        onError: (m) => {
          reason = m;
        },
      });
      expert =
        switched === false
          ? { status: "failed", ...(reason ? { error: reason } : {}) }
          : { status: "selected", id: plan.defaultExpert };
    } catch (err) {
      expert = { status: "failed", error: redactDetail(err?.message || String(err)) };
    }
    return expert;
  };

  // Profile read: what the questionnaire should render, plus the ready-role
  // list (the server decides readiness — the client never guesses).
  app.get("/api/onboarding/profile", (req, res) => {
    const email = emailOf(req);
    const intent = effectiveIntent({ db, email });
    // Divergence probe (2026-11-16). The questionnaire's answer and the
    // user's business role live in TWO stores — the intent profile is
    // per-cell, the assignment is the gateway's — and nothing used to compare
    // them. A gateway write that failed left `answeredAt` set while the role
    // stayed `standard`, permanently, with no surface able to see it (live
    // case: aloadtree@gmail.com answered [stock, legal] on 2026-10-16 and was
    // still `fallback` a month later; the landing feature then could not
    // explain why a "legal" user landed on /chat).
    //
    // This reports the mismatch so an operator can see it and a retry can be
    // aimed at it. It is deliberately read-only: repairing belongs to the
    // answers route's own path, which re-asserts both halves.
    // `req.user.roles` is this request's RESOLVED assignment (server/auth.js
    // composes it from the gateway's stamped header, else this cell's own
    // store) — the same value /api/config's layout chain reads. Re-resolving
    // here with `resolveAssignment` would read the env again and, under the
    // hosted harness, answer 503; it would also be a second opinion that can
    // disagree with what the page actually rendered.
    const assignment = req.user?.roles ?? { primary: "standard", secondary: [] };
    res.json({
      profile: {
        roles: intent.roles,
        note: intent.note,
        skipped: intent.skipped,
        answeredAt: intent.answeredAt,
        source: intent.source,
      },
      needsQuestionnaire: needsQuestionnaire({ db, email }),
      // First-run stage (first-run-onboarding). `null` = not yet migrated; the
      // client then calls POST /migrate once with its legacy markers. A stored
      // stage is the single source of truth for which surface renders.
      stage: intent.stage ?? null,
      readyRoles: readyRoles(),
      // The two stores disagree: the answer never reached the role store.
      roleDrift: roleDrift({ intent, assignment }),
    });
  });

  // One-time, idempotent migration of the legacy first-run markers into the
  // stage (design D2). GET stays read-only; the client supplies its own
  // localStorage markers here. Once a stage exists this is a no-op.
  app.post("/api/onboarding/migrate", (req, res) => {
    if (!db.isDbReady()) return res.status(503).json({ error: "Database unavailable" });
    const email = emailOf(req);
    if (!email) return res.status(400).json({ error: "No identity on the request" });
    const stored = readIntent({ db, email });
    if (stored.stage) return res.json({ stage: stored.stage, migrated: false });
    const intent = effectiveIntent({ db, email });
    // A deployment preset already answered for this user — don't re-ask.
    const legacyTourDone = req.body?.legacyTourDone === true;
    const stage = intent.source === "env-preset" ? "done" : deriveStage(stored, { legacyTourDone });
    writeIntent({ db, email }, { ...stored, stage });
    recordStageEvent({ at: new Date().toISOString(), email, from: null, to: stage, source: "migrate" });
    res.json({ stage, migrated: true });
  });

  // Forward-only stage advance (design D3). Backwards moves are rejected; the
  // only legitimate re-entry is the Settings "re-choose role" flow, which
  // writes through the answers route, not here.
  app.post("/api/onboarding/stage", (req, res) => {
    if (!db.isDbReady()) return res.status(503).json({ error: "Database unavailable" });
    const email = emailOf(req);
    if (!email) return res.status(400).json({ error: "No identity on the request" });
    const to = req.body?.to;
    const result = setStage(email, to, req.body?.source || "client");
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({ stage: result.stage });
  });

  // Answers: profile + role assignments in ONE write. Returns the provisioning
  // plan so the confirmation list the user sees is exactly what would run.
  app.post("/api/onboarding/answers", async (req, res) => {
    if (!db.isDbReady()) return res.status(503).json({ error: "Database unavailable" });
    const result = validateAnswers(req.body || {});
    if (result.error) return res.status(400).json({ error: result.error });
    const email = emailOf(req);
    if (!email) return res.status(400).json({ error: "No identity on the request" });

    // The build path records intent and NO roles (add-team-building-first-run
    // 4.2). It must not write an assignment, re-resolve the layout, or mark the
    // profile skipped — the door (team-building-first-run) takes over from here.
    if (result.value.wantsTeam) {
      const wantsTeamProfile = {
        roles: [],
        note: result.value.note,
        skipped: false,
        answeredAt: new Date().toISOString(),
        wantsTeam: true,
      };
      writeIntent({ db, email }, wantsTeamProfile);
      setStage(email, "provisioned", "team");
      return res.json({ role: null, wantsTeam: true, plan: null, layoutPreset: null });
    }

    if (result.value.skipped) {
      const profile = {
        roles: [],
        note: result.value.note,
        skipped: true,
        answeredAt: new Date().toISOString(),
        wantsTeam: false,
      };
      writeIntent({ db, email }, profile);
      // A skip jumps to `provisioned` (the first-result guidance may appear
      // once, dismissible).
      setStage(email, "provisioned", "skip");
      return res.json({ profile, assignment: currentAssignment({ db, email }), plan: null });
    }

    const saved = await persistRoleSelection(email, result.value.roles, result.value.note);
    // A gateway write failure returned above and never reaches here — the
    // stage must not move on a failed answer.
    if (saved.error) return res.status(saved.status || 502).json({ error: saved.error });
    const primary = result.value.roles[0];
    // Stage: a real role answer becomes `role_answered` (the confirmation list
    // is next).
    setStage(email, "role_answered", "answer");
    res.json({
      profile: saved.profile,
      assignment: saved.assignment,
      plan: await planFor(primary, req.user ?? null),
    });
  });

  // Activation: install the recipe's packs (idempotent), select the recipe's
  // default expert, and report each item's outcome. Add-only: nothing is ever
  // uninstalled, and re-activation with unchanged answers changes nothing.
  app.post("/api/onboarding/provision", async (req, res) => {
    if (!db.isDbReady()) return res.status(503).json({ error: "Database unavailable" });
    const email = emailOf(req);
    if (!email) return res.status(400).json({ error: "No identity on the request" });

    const intent = effectiveIntent({ db, email });
    const role = intent.roles[0];
    if (!role) return res.status(400).json({ error: "Answer the questionnaire first" });
    const viewer = req.user ?? (ctx.authEnabled ? null : { email: ctx.cellUserEmail || "owner@local", groups: [] });
    const plan = await planFor(role, viewer);
    if (!plan) return res.status(400).json({ error: `No recipe for role '${role}'` });
    const results = await installPlanPacks(plan, viewer, req);
    const expert = await selectPlanExpert(plan, viewer);

    // Provisioning ran (add-only). Artifacts may be partial, but the user's
    // workspace is now the `provisioned` surface: the results screen (role
    // path) or the first-result guidance. Advancing here is what tells the
    // client to leave the confirmation list.
    setStage(email, "provisioned", "activate");
    const firstScreen = { layoutPreset: plan.layoutPreset ?? null, landing: plan.landing ?? null };
    res.json({ role, results, expert, layoutPreset: plan.layoutPreset, landing: plan.landing ?? null, firstScreen });
  });

  // Role-assembled workspace (product-blueprints/yizuo.yaml
  // us-yz-role-assembled-workspace): "open a workspace with this role" in one
  // first-run pass — the role's published pack(s), its default expert and its
  // first screen (layout preset + landing). All-or-nothing on the role's
  // config: a role with no recipe or no published pack on this deployment
  // answers `role_config_missing` BEFORE any side effect (no role assignment,
  // no intent write, no pack install, no expert switch, no stage advance), so
  // an unconfigured role never opens a half-assembled empty workspace.
  app.post("/api/onboarding/role-workspace", async (req, res) => {
    if (!db.isDbReady()) return res.status(503).json({ error: "Database unavailable" });
    const email = emailOf(req);
    if (!email) return res.status(400).json({ error: "No identity on the request" });
    const role = typeof req.body?.role === "string" ? req.body.role.trim() : "";
    if (!role || !isBusinessRole(role)) {
      return res.status(400).json({ ok: false, code: "unknown_role", error: `unknown role: ${role || "(missing)"}` });
    }

    const viewer = req.user ?? (ctx.authEnabled ? null : { email: ctx.cellUserEmail || "owner@local", groups: [] });
    const marketplaceOff = process.env.PACK_MARKETPLACE !== "1";
    const plan = await planFor(role, viewer);
    const readiness = roleWorkspaceReadiness({ role, plan, marketplaceOff });
    if (!readiness.ok) {
      const detail =
        readiness.reason === "no_published_pack" || readiness.reason === "marketplace_off"
          ? "没有已发布的套装"
          : readiness.reason === "no_pack_configured"
            ? "未配置套装"
            : "缺少首配方案";
      return res.status(422).json({
        ok: false,
        code: "role_config_missing",
        error: `角色配置缺失：角色「${role}」${detail}，无法开出工作区`,
        role,
        reason: readiness.reason,
        missing: readiness.missing,
      });
    }

    const results = await installPlanPacks(plan, viewer, req);
    const usable = results.filter((r) => r.status === "installed" || r.status === "already-installed");
    if (usable.length === 0) {
      return res.status(502).json({
        ok: false,
        code: "role_assembly_failed",
        error: `角色装配失败：角色「${role}」的套装未能安装`,
        role,
        results,
      });
    }

    const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
    const saved = await persistRoleSelection(email, [role], note);
    if (saved.error) {
      return res.status(502).json({ ok: false, code: "role_write_failed", error: saved.error, role, results });
    }
    const expert = await selectPlanExpert(plan, viewer);
    const firstScreen = { layoutPreset: plan.layoutPreset ?? null, landing: plan.landing ?? null };
    setStage(email, "provisioned", "role-workspace");
    res.json({
      ok: true,
      role,
      results,
      expert,
      layoutPreset: firstScreen.layoutPreset,
      landing: firstScreen.landing,
      firstScreen,
      assignment: saved.assignment,
    });
  });
}
