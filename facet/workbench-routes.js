// ── Personal workstation (per-principal workbench overlay) ───────────────────
//
// A personal workbench is a *composition layer* that references global
// Abilities + authorized dashboard entries. It never copies Ability bodies,
// never adds to the Ability count, and never bypasses the RBAC gate:
//   · mount gate: only abilities/dashboards visible to the principal are listed
//   · self gate:  dashboard:self:<kind>:<id> update (default allow; explicit deny wins)
//   · publish:    dashboard:team:<id> create (default deny; approver/admin only)
//
// Storage: PostgreSQL tables workbench_* in the facet RBAC database. Versions
// are immutable snapshots; every save/restore/publish appends an event.

import { readDomainsCatalogText } from "../lib/domains-catalog.js";
import { createDashboardAuthorizer } from "./dashboard-rbac.js";
import {
  personalDashboardResource,
  teamDashboardResource,
} from "../lib/dashboard-rbac.js";
import { principalFromRequest } from "./rbac-routes.js";
import { buildDashboardCatalogPayload } from "./dashboard-catalog.js";
import { BUILTIN_DASHBOARDS } from "./dashboard-catalog.js";
import * as db from "../db.js";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS workbench_dashboards (
     principal_kind text NOT NULL,
     principal_id text NOT NULL,
     desk_id text NOT NULL DEFAULT 'default',
     dashboard_id text NOT NULL,
     title text NOT NULL DEFAULT '',
     layout jsonb NOT NULL DEFAULT '{}'::jsonb,
     selected_abilities jsonb NOT NULL DEFAULT '[]'::jsonb,
     dashboard_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
     version integer NOT NULL DEFAULT 1,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (principal_kind, principal_id, desk_id, dashboard_id)
   )`,
  `CREATE TABLE IF NOT EXISTS workbench_dashboard_versions (
     id bigserial PRIMARY KEY,
     principal_kind text NOT NULL,
     principal_id text NOT NULL,
     desk_id text NOT NULL,
     dashboard_id text NOT NULL,
     version integer NOT NULL,
     snapshot jsonb NOT NULL,
     created_by text,
     created_at timestamptz NOT NULL DEFAULT now(),
     UNIQUE (principal_kind, principal_id, desk_id, dashboard_id, version)
   )`,
  `CREATE TABLE IF NOT EXISTS workbench_events (
     id bigserial PRIMARY KEY,
     principal_kind text,
     principal_id text,
     desk_id text,
     dashboard_id text,
     event_type text NOT NULL,
     detail jsonb NOT NULL DEFAULT '{}'::jsonb,
     actor text,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS workbench_templates (
     id text PRIMARY KEY,
     title text NOT NULL,
     spec jsonb NOT NULL,
     source_principal_kind text,
     source_principal_id text,
     source_desk_id text,
     source_dashboard_id text,
     version integer NOT NULL DEFAULT 1,
     published_by text,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
];

function rowToWorkbench(row) {
  if (!row) return null;
  return {
    id: `${row.principal_kind}:${row.principal_id}:${row.desk_id}:${row.dashboard_id}`,
    principalKind: row.principal_kind,
    principalId: row.principal_id,
    deskId: row.desk_id,
    dashboardId: row.dashboard_id,
    title: row.title ?? "",
    layout: row.layout ?? {},
    selectedAbilities: Array.isArray(row.selected_abilities) ? row.selected_abilities : [],
    dashboardRefs: Array.isArray(row.dashboard_refs) ? row.dashboard_refs : [],
    version: row.version,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

function rowToTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    spec: row.spec ?? {},
    source: {
      principalKind: row.source_principal_kind,
      principalId: row.source_principal_id,
      deskId: row.source_desk_id,
      dashboardId: row.source_dashboard_id,
    },
    version: row.version,
    publishedBy: row.published_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

export function createWorkbenchStore({ query } = {}) {
  if (typeof query !== "function") throw new TypeError("createWorkbenchStore requires query(sql, params)");
  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const sql of SCHEMA) await query(sql);
      })().catch((e) => {
        schemaReady = null;
        throw e;
      });
    }
    return schemaReady;
  }

  async function listWorkbenches({ principalKind, principalId, deskId = "default" }) {
    await ensureSchema();
    const r = await query(
      `SELECT * FROM workbench_dashboards
       WHERE principal_kind = $1 AND principal_id = $2 AND desk_id = $3
       ORDER BY updated_at DESC`,
      [principalKind, principalId, deskId],
    );
    return (r.rows ?? []).map(rowToWorkbench);
  }

  async function getWorkbench({ principalKind, principalId, deskId = "default", dashboardId }) {
    await ensureSchema();
    const r = await query(
      `SELECT * FROM workbench_dashboards
       WHERE principal_kind = $1 AND principal_id = $2 AND desk_id = $3 AND dashboard_id = $4`,
      [principalKind, principalId, deskId, dashboardId],
    );
    return rowToWorkbench(r.rows?.[0]);
  }

  async function saveWorkbench({ principalKind, principalId, deskId = "default", dashboardId, title, layout, selectedAbilities, dashboardRefs, actor = null, eventType = "save", detail = {} }) {
    await ensureSchema();
    const r = await query(
      `INSERT INTO workbench_dashboards
         (principal_kind, principal_id, desk_id, dashboard_id, title, layout, selected_abilities, dashboard_refs, version, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,1,now())
       ON CONFLICT (principal_kind, principal_id, desk_id, dashboard_id) DO UPDATE SET
         title = EXCLUDED.title,
         layout = EXCLUDED.layout,
         selected_abilities = EXCLUDED.selected_abilities,
         dashboard_refs = EXCLUDED.dashboard_refs,
         version = workbench_dashboards.version + 1,
         updated_at = now()
       RETURNING *`,
      [
        principalKind, principalId, deskId, dashboardId,
        String(title ?? "").slice(0, 120),
        JSON.stringify(layout ?? {}),
        JSON.stringify(Array.isArray(selectedAbilities) ? selectedAbilities : []),
        JSON.stringify(Array.isArray(dashboardRefs) ? dashboardRefs : []),
      ],
    );
    const saved = rowToWorkbench(r.rows?.[0]);
    await query(
      `INSERT INTO workbench_dashboard_versions
         (principal_kind, principal_id, desk_id, dashboard_id, version, snapshot, created_by)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
       ON CONFLICT (principal_kind, principal_id, desk_id, dashboard_id, version) DO NOTHING`,
      [principalKind, principalId, deskId, dashboardId, saved.version, JSON.stringify(saved), actor],
    );
    await query(
      `INSERT INTO workbench_events (principal_kind, principal_id, desk_id, dashboard_id, event_type, detail, actor)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
      [principalKind, principalId, deskId, dashboardId, eventType, JSON.stringify(detail), actor],
    );
    return saved;
  }

  async function listVersions({ principalKind, principalId, deskId = "default", dashboardId, limit = 20 }) {
    await ensureSchema();
    const r = await query(
      `SELECT version, snapshot, created_by, created_at FROM workbench_dashboard_versions
       WHERE principal_kind = $1 AND principal_id = $2 AND desk_id = $3 AND dashboard_id = $4
       ORDER BY version DESC LIMIT $5`,
      [principalKind, principalId, deskId, dashboardId, Math.min(Math.max(Number(limit) || 20, 1), 100)],
    );
    return (r.rows ?? []).map((row) => ({
      version: row.version,
      snapshot: row.snapshot ?? {},
      createdBy: row.created_by ?? null,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    }));
  }

  async function listEvents({ principalKind, principalId, deskId = "default", dashboardId, limit = 30 }) {
    await ensureSchema();
    const r = await query(
      `SELECT * FROM workbench_events
       WHERE principal_kind = $1 AND principal_id = $2 AND desk_id = $3 AND dashboard_id = $4
       ORDER BY created_at DESC LIMIT $5`,
      [principalKind, principalId, deskId, dashboardId, Math.min(Math.max(Number(limit) || 30, 1), 100)],
    );
    return (r.rows ?? []).map((row) => ({
      id: row.id,
      eventType: row.event_type,
      detail: row.detail ?? {},
      actor: row.actor ?? null,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    }));
  }

  async function publishTemplate({ id, title, spec, principalKind, principalId, deskId, dashboardId, actor }) {
    await ensureSchema();
    const r = await query(
      `INSERT INTO workbench_templates
         (id, title, spec, source_principal_kind, source_principal_id, source_desk_id, source_dashboard_id, version, published_by, updated_at)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,1,$8,now())
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title, spec = EXCLUDED.spec,
         version = workbench_templates.version + 1, published_by = EXCLUDED.published_by, updated_at = now()
       RETURNING *`,
      [id, title, JSON.stringify(spec), principalKind, principalId, deskId, dashboardId, actor],
    );
    const tpl = rowToTemplate(r.rows?.[0]);
    await query(
      `INSERT INTO workbench_events (principal_kind, principal_id, desk_id, dashboard_id, event_type, detail, actor)
       VALUES ($1,$2,$3,$4,'publish',$5::jsonb,$6)`,
      [principalKind, principalId, deskId, dashboardId, JSON.stringify({ templateId: id, version: tpl.version }), actor],
    );
    return tpl;
  }

  async function listTemplates() {
    await ensureSchema();
    const r = await query("SELECT * FROM workbench_templates ORDER BY updated_at DESC");
    return (r.rows ?? []).map(rowToTemplate);
  }

  return {
    ensureSchema, listWorkbenches, getWorkbench, saveWorkbench, listVersions, listEvents,
    publishTemplate, listTemplates,
  };
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DESK_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function parseStringArray(value, max = 100) {
  if (!Array.isArray(value)) return null;
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const s = String(item ?? "").trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length > max) return null;
  }
  return out;
}

function loadGlobalAbilities(webDist) {
  try {
    const fallbackFile = webDist ? `${webDist}/domains.json` : undefined;
    const catalog = readDomainsCatalogText({ fallbackFile });
    const data = catalog?.data;
    if (!data) return [];
    if (Array.isArray(data.abilityCatalog)) return data.abilityCatalog;
    const out = [];
    for (const d of Array.isArray(data.domains) ? data.domains : []) {
      for (const a of Array.isArray(d?.abilities) ? d.abilities : []) out.push(a);
    }
    return out;
  } catch {
    return [];
  }
}

export function registerWorkbenchRoutes(app, {
  resolveUser,
  rbacStore = null,
  rbacQuery = null,
  workbenchStore = null,
  webDist = null,
  dbImpl = db,
  builtins = BUILTIN_DASHBOARDS,
  adminGroups = [],
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerWorkbenchRoutes requires resolveUser");
  const authorizer = rbacStore ? createDashboardAuthorizer({ store: rbacStore, channel: "facet-workbench" }) : null;
  const store = workbenchStore ?? (typeof rbacQuery === "function" ? createWorkbenchStore({ query: rbacQuery }) : null);

  const requireHuman = (req, res) => {
    const user = resolveUser(req);
    const principal = principalFromRequest(req, resolveUser);
    if (req.rbacIdentityError) {
      res.status(401).json({ ok: false, error: "invalid identity credential" });
      return null;
    }
    if (!user || !principal) {
      res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    if (principal.kind !== "user") {
      res.status(403).json({ ok: false, error: "workbench_requires_human_principal" });
      return null;
    }
    if (!store || !authorizer) {
      res.status(503).json({ ok: false, error: "workbench_store_unavailable" });
      return null;
    }
    return { user, principal };
  };

  async function visibleCatalog(req) {
    const dashPayload = buildDashboardCatalogPayload({
      builtins,
      packs: dbImpl.isDbReady() ? dbImpl.listInstalledPacks() : [],
      now: Date.now(),
      workspaceUrl: process.env.FACET_PLATFORM_WORKSPACE || undefined,
    });
    const dashFiltered = await authorizer.filterDashboards({ req, resolveUser, dashboards: dashPayload.dashboards ?? [] });
    const allAbilities = loadGlobalAbilities(webDist).map((a) => ({
      id: String(a.id ?? "").trim(),
      label: a.label ?? a.name ?? a.id ?? "",
      label_en: a.label_en ?? null,
      description: a.description ?? null,
      description_en: a.description_en ?? null,
      i18n: a.i18n && typeof a.i18n === "object" && !Array.isArray(a.i18n) ? a.i18n : null,
      domainIds: Array.isArray(a.domainIds) ? a.domainIds : [],
    })).filter((a) => a.id);
    const abFiltered = await authorizer.filterItems({
      req, resolveUser, items: allAbilities,
      resourceOf: (a) => `ability:${a.id}`, action: "read",
    });
    return {
      abilities: abFiltered.items,
      abilitiesOmitted: abFiltered.omitted ?? 0,
      dashboards: dashFiltered.dashboards,
      dashboardsOmitted: dashFiltered.omitted ?? 0,
    };
  }

  app.get("/api/workbench", async (req, res) => {
    const ctx = requireHuman(req, res);
    if (!ctx) return;
    try {
      const deskId = String(req.query?.desk ?? "default");
      if (!DESK_RE.test(deskId)) return res.status(400).json({ ok: false, error: "invalid desk id" });
      const [workbenches, catalog, templates] = await Promise.all([
        store.listWorkbenches({ principalKind: "user", principalId: ctx.user.email, deskId }),
        visibleCatalog(req),
        store.listTemplates(),
      ]);
      res.json({
        ok: true,
        principal: { kind: "user", id: ctx.user.email, groups: ctx.user.groups ?? [] },
        deskId,
        workbenches,
        catalog,
        templates,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.put("/api/workbench/:dashboardId", async (req, res) => {
    const ctx = requireHuman(req, res);
    if (!ctx) return;
    const dashboardId = String(req.params?.dashboardId ?? "").trim();
    if (!ID_RE.test(dashboardId)) return res.status(400).json({ ok: false, error: "invalid dashboard id" });
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const deskId = String(body.deskId ?? body.desk_id ?? "default");
    if (!DESK_RE.test(deskId)) return res.status(400).json({ ok: false, error: "invalid desk id" });
    const selectedAbilities = parseStringArray(body.selectedAbilities ?? body.selected_abilities ?? []);
    const dashboardRefs = parseStringArray(body.dashboardRefs ?? body.dashboard_refs ?? []);
    const layout = body.layout && typeof body.layout === "object" && !Array.isArray(body.layout) ? body.layout : {};
    if (!selectedAbilities || !dashboardRefs) return res.status(400).json({ ok: false, error: "selectedAbilities/dashboardRefs must be arrays of ≤100 strings" });
    if (JSON.stringify(layout).length > 32768) return res.status(400).json({ ok: false, error: "layout too large" });

    try {
      const catalog = await visibleCatalog(req);
      const abilityIds = new Set(catalog.abilities.map((a) => a.id));
      const unknownAbilities = selectedAbilities.filter((id) => !abilityIds.has(id));
      if (unknownAbilities.length) {
        return res.status(403).json({ ok: false, error: "ability_reference_denied_or_unknown", abilities: unknownAbilities });
      }
      const dashKeys = new Set(catalog.dashboards.map((d) => d.key));
      const unknownDash = dashboardRefs.filter((k) => !dashKeys.has(k));
      if (unknownDash.length) {
        return res.status(403).json({ ok: false, error: "dashboard_reference_denied_or_unknown", dashboards: unknownDash });
      }
      const selfGate = await authorizer.authorize({
        req, resolveUser,
        action: "update",
        resource: personalDashboardResource({ kind: "user", id: ctx.user.email }),
        defaultEffect: "allow",
        audit: true,
      });
      if (!selfGate.allowed) return res.status(403).json({ ok: false, error: "workbench_self_update_forbidden", reason: selfGate.reason });
      const saved = await store.saveWorkbench({
        principalKind: "user", principalId: ctx.user.email, deskId, dashboardId,
        title: String(body.title ?? "").slice(0, 120),
        layout, selectedAbilities, dashboardRefs,
        actor: ctx.user.email,
      });
      res.json({ ok: true, workbench: saved });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get("/api/workbench/:dashboardId/versions", async (req, res) => {
    const ctx = requireHuman(req, res);
    if (!ctx) return;
    const dashboardId = String(req.params?.dashboardId ?? "").trim();
    const deskId = String(req.query?.desk ?? "default");
    if (!ID_RE.test(dashboardId) || !DESK_RE.test(deskId)) return res.status(400).json({ ok: false, error: "invalid id" });
    try {
      const versions = await store.listVersions({ principalKind: "user", principalId: ctx.user.email, deskId, dashboardId, limit: req.query?.limit });
      const events = await store.listEvents({ principalKind: "user", principalId: ctx.user.email, deskId, dashboardId, limit: 30 });
      res.json({ ok: true, versions, events, count: versions.length });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/api/workbench/:dashboardId/restore", async (req, res) => {
    const ctx = requireHuman(req, res);
    if (!ctx) return;
    const dashboardId = String(req.params?.dashboardId ?? "").trim();
    const deskId = String(req.body?.deskId ?? "default");
    const version = Number(req.body?.version);
    if (!ID_RE.test(dashboardId) || !DESK_RE.test(deskId) || !Number.isInteger(version) || version < 1) {
      return res.status(400).json({ ok: false, error: "invalid restore request" });
    }
    try {
      const versions = await store.listVersions({ principalKind: "user", principalId: ctx.user.email, deskId, dashboardId, limit: 100 });
      const target = versions.find((v) => v.version === version);
      if (!target) return res.status(404).json({ ok: false, error: "version_not_found" });
      const snap = target.snapshot ?? {};
      const saved = await store.saveWorkbench({
        principalKind: "user", principalId: ctx.user.email, deskId, dashboardId,
        title: snap.title ?? "", layout: snap.layout ?? {},
        selectedAbilities: snap.selectedAbilities ?? [], dashboardRefs: snap.dashboardRefs ?? [],
        actor: ctx.user.email, eventType: "restore", detail: { restoredFrom: version },
      });
      res.json({ ok: true, workbench: saved, restoredFrom: version });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // Publish a personal workbench as a shared team template. This is a shared
  // lifecycle action: default effect is DENY, so only explicit allow policies
  // or approver/admin role templates (or platform admin groups) pass.
  app.post("/api/workbench/:dashboardId/publish", async (req, res) => {
    const ctx = requireHuman(req, res);
    if (!ctx) return;
    const dashboardId = String(req.params?.dashboardId ?? "").trim();
    if (!ID_RE.test(dashboardId)) return res.status(400).json({ ok: false, error: "invalid dashboard id" });
    const deskId = String(req.body?.deskId ?? "default");
    const templateId = String(req.body?.templateId ?? dashboardId).trim();
    if (!ID_RE.test(templateId) || !DESK_RE.test(deskId)) return res.status(400).json({ ok: false, error: "invalid template id" });
    try {
      const user = ctx.user;
      const isAdmin = Array.isArray(adminGroups) && adminGroups.some((g) => (user.groups ?? []).includes(g));
      let allowed = isAdmin;
      let gate = null;
      if (!allowed) {
        gate = await authorizer.authorize({
          req, resolveUser,
          action: "create",
          resource: teamDashboardResource(templateId),
          defaultEffect: "deny",
          useRoleTemplates: true,
          templateAction: "create",
          templateResource: teamDashboardResource(templateId),
          audit: true,
        });
        allowed = gate.allowed === true;
      }
      if (!allowed) {
        return res.status(403).json({ ok: false, error: "dashboard_publish_forbidden", reason: gate?.reason ?? "admin_only" });
      }
      const wb = await store.getWorkbench({ principalKind: "user", principalId: user.email, deskId, dashboardId });
      if (!wb) return res.status(404).json({ ok: false, error: "workbench_not_found" });
      const spec = {
        schema: "workbench-template/v1",
        layout: wb.layout,
        selectedAbilities: wb.selectedAbilities,
        dashboardRefs: wb.dashboardRefs,
        sourceWorkbench: { deskId, dashboardId, version: wb.version },
      };
      const template = await store.publishTemplate({
        id: templateId,
        title: String(req.body?.title ?? wb.title ?? templateId).slice(0, 120),
        spec,
        principalKind: "user", principalId: user.email, deskId, dashboardId,
        actor: user.email,
      });
      res.json({ ok: true, template, gate: isAdmin ? { allowed: true, reason: "platform_admin_group" } : gate });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
}
