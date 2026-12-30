// Capability-domain teams HTTP face (yizuo-cluster · us-yzc-compose-team +
// us-yzc-iterate-without-rebuild).
//
// 把若干能力域按角色组合成一支团队，并让团队启动进入值守：
//   GET    /api/capability-domain-teams/domains                当前可用能力域目录（供组队选择）
//   GET    /api/capability-domain-teams                        我组建的团队（按当前可用性投影）
//   POST   /api/capability-domain-teams                        { name, members:[{ id?, role, domain }] } 组队
//   GET    /api/capability-domain-teams/:id                    单支团队（含 missingMembers / canStart）
//   POST   /api/capability-domain-teams/:id/start              启动团队进入值守（on_duty）
//   POST   /api/capability-domain-teams/:id/members            新增成员 { role, domain, reason }（不改动其他成员）
//   DELETE /api/capability-domain-teams/:id/members/:memberId  移除成员 { reason }
//   PATCH  /api/capability-domain-teams/:id/members/:memberId  替换成员能力域/角色 { domain, role?, reason }
//   GET    /api/capability-domain-teams/:id/changes            编排变更记录（操作者/理由/时间/before/after）
//
// 启动是 fail-closed 的：任一成员引用的能力域不可用 → 409 member_config_missing，
// 响应点名成员 id / 角色 / 能力域，且不落任何部分启动状态；团队保持 stopped。
// 运行中团队的增量编排同样 fail-closed（换上的域不可用 → 409 且原团队不变），
// 每次成功变更都记下操作者（当前用户）与理由（reason），其余成员 dutySince 不变。
// 鉴权与 ownership 口径与 /api/clusters 一致（auth-off 时请求者即机器主人）。

import fs from "node:fs";
import { repoRoot } from "../../paths.js";
import { publicError } from "../../lib/error-redaction.js";
import {
  MEMBER_CONFIG_MISSING,
  MEMBER_NOT_FOUND,
  applyCapabilityDomainTeamChange,
  composeCapabilityDomainTeam,
  normalizeCapabilityDomainCatalog,
  presentCapabilityDomainTeam,
  startCapabilityDomainTeam,
} from "../../lib/capability-domain-team.js";
import { getCapabilityDomainTeamDatabase } from "./capability-domain-teams-db.js";

export const CAPABILITY_DOMAIN_TEAMS_API_SCHEMA = "capability-domain-teams-api/1";
export const CAPABILITY_DOMAINS_FILE_ENV = "CAPABILITY_DOMAINS_FILE";

export function resolveCapabilityDomainCatalogFiles({ env = process.env, file } = {}) {
  const out = [];
  const explicit = String(file || env?.[CAPABILITY_DOMAINS_FILE_ENV] || "").trim();
  if (explicit) out.push(explicit);
  out.push(repoRoot("site-plaza", "capability-domains.json"));
  return [...new Set(out)];
}

/** 读能力域目录（CAPABILITY_DOMAINS_FILE 可覆盖；缺省用随包 site-plaza 目录）。 */
export function loadCapabilityDomainCatalog({ env = process.env, file } = {}) {
  for (const candidate of resolveCapabilityDomainCatalogFiles({ env, file })) {
    try {
      const doc = JSON.parse(fs.readFileSync(candidate, "utf8"));
      const catalog = normalizeCapabilityDomainCatalog(doc);
      if (catalog && catalog.domains.length > 0) return { ...catalog, file: candidate };
    } catch {
      /* 尝试下一个候选；全部失败时调用方 fail-closed */
    }
  }
  return null;
}

function resolveUserFactory(ctx) {
  return (req) => req.user ?? (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });
}

export function createCapabilityDomainTeamRoutes(app, ctx = null, deps = {}) {
  const store = deps.store ?? getCapabilityDomainTeamDatabase();
  const loadCatalog = deps.loadCatalog ?? (() => loadCapabilityDomainCatalog());
  const now = deps.now ?? (() => Date.now());
  const idFactory =
    deps.idFactory ?? (() => `cdt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
  const resolveUser = resolveUserFactory(ctx);

  const readCatalog = () => {
    const raw = loadCatalog();
    if (!raw) return null;
    return raw.bySlug instanceof Map ? raw : normalizeCapabilityDomainCatalog(raw);
  };

  const requireOwnedTeam = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required", code: "unauthenticated" });
      return null;
    }
    const team = store.get(req.params.id);
    if (!team) {
      res.status(404).json({ ok: false, error: "Capability domain team not found", code: "team_not_found" });
      return null;
    }
    const owner = team.ownerEmail ?? ctx?.cellUserEmail ?? null;
    const authorized = !ctx?.authEnabled || (owner !== null && owner === user.email);
    if (!authorized && !ctx?.isAdminUser?.(user)) {
      res.status(404).json({ ok: false, error: "Capability domain team not found", code: "team_not_found" });
      return null;
    }
    return { user, team };
  };

  app.get("/api/capability-domain-teams/domains", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ ok: false, error: "Authentication required", code: "unauthenticated" });
    const catalog = readCatalog();
    if (!catalog) {
      return res.status(503).json({
        ok: false,
        code: "capability_domain_catalog_unavailable",
        error: "能力域目录不可读，无法判定可用能力域",
      });
    }
    return res.json({
      ok: true,
      schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
      catalogFile: catalog.file ?? null,
      domains: catalog.domains,
    });
  });

  app.get("/api/capability-domain-teams", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ ok: false, error: "Authentication required", code: "unauthenticated" });
    try {
      const catalog = readCatalog();
      const teams = store.listByOwner(user.email).map((team) => presentCapabilityDomainTeam(team, { catalog }));
      return res.json({ ok: true, schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA, teams });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  });

  app.post("/api/capability-domain-teams", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ ok: false, error: "Authentication required", code: "unauthenticated" });
    try {
      const catalog = readCatalog();
      if (!catalog) {
        return res.status(503).json({
          ok: false,
          code: "capability_domain_catalog_unavailable",
          error: "能力域目录不可读，无法判定可用能力域",
        });
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const out = composeCapabilityDomainTeam(
        { id: idFactory(), name: body.name, members: body.members },
        { catalog, now: now() },
      );
      if (!out.ok) {
        return res.status(400).json({
          ok: false,
          code: out.code,
          error: out.error,
          issues: out.issues ?? [],
        });
      }
      const saved = store.create(out.team, { ownerEmail: user.email });
      return res.status(201).json({
        ok: true,
        schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
        team: presentCapabilityDomainTeam(saved, { catalog }),
        warnings: out.warnings ?? [],
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  });

  app.get("/api/capability-domain-teams/:id", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const owned = requireOwnedTeam(req, res);
      if (!owned) return;
      const catalog = readCatalog();
      return res.json({
        ok: true,
        schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
        team: presentCapabilityDomainTeam(owned.team, { catalog }),
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  });

  app.post("/api/capability-domain-teams/:id/start", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const owned = requireOwnedTeam(req, res);
      if (!owned) return;
      const catalog = readCatalog();
      if (!catalog) {
        return res.status(503).json({
          ok: false,
          code: "capability_domain_catalog_unavailable",
          error: "能力域目录不可读，无法判定可用能力域",
        });
      }
      const out = startCapabilityDomainTeam(owned.team, { catalog, now: now() });
      if (!out.ok) {
        // 启动被拒：不写库、不返回任何“已启动成员”，团队保持原状态（stopped）。
        return res.status(409).json({
          ok: false,
          schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
          code: out.code ?? MEMBER_CONFIG_MISSING,
          error: out.error,
          missingMembers: out.missingMembers ?? [],
          issues: out.issues ?? [],
          team: presentCapabilityDomainTeam(owned.team, { catalog }),
        });
      }
      const saved = store.update(out.team);
      return res.json({
        ok: true,
        schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
        team: presentCapabilityDomainTeam(saved, { catalog }),
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  });

  // ── 增量编排（us-yzc-iterate-without-rebuild）：增删成员 / 换域，不推倒重来 ──

  const changeIdFactory =
    deps.changeIdFactory ?? (() => `cdc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const statusForChangeCode = (code) => {
    if (code === MEMBER_CONFIG_MISSING) return 409;
    if (code === MEMBER_NOT_FOUND) return 404;
    return 400;
  };

  const applyTeamChange = (req, res, buildChange) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const owned = requireOwnedTeam(req, res);
      if (!owned) return;
      const catalog = readCatalog();
      if (!catalog) {
        return res.status(503).json({
          ok: false,
          code: "capability_domain_catalog_unavailable",
          error: "能力域目录不可读，无法判定可用能力域",
        });
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const change = buildChange(req, body, owned.user);
      const out = applyCapabilityDomainTeamChange(owned.team, change, {
        catalog,
        now: now(),
        idFactory: changeIdFactory,
      });
      if (!out.ok) {
        const status = statusForChangeCode(out.code);
        const payload = {
          ok: false,
          schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
          code: out.code,
          error: out.error,
          issues: out.issues ?? [],
        };
        if (Array.isArray(out.missingMembers)) payload.missingMembers = out.missingMembers;
        if (status === 409) payload.team = presentCapabilityDomainTeam(owned.team, { catalog });
        return res.status(status).json(payload);
      }
      const saved = store.update(out.team);
      const changeRecord = store.appendChange(out.record);
      return res.json({
        ok: true,
        schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
        team: presentCapabilityDomainTeam(saved, { catalog }),
        change: changeRecord,
        warnings: out.warnings ?? [],
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  };

  app.post("/api/capability-domain-teams/:id/members", (req, res) => {
    applyTeamChange(req, res, (req, body, user) => {
      const member =
        body.member && typeof body.member === "object" && !Array.isArray(body.member)
          ? body.member
          : { id: body.id, role: body.role, domain: body.domain };
      return {
        action: "member_added",
        operator: user?.email,
        reason: body.reason ?? req.query?.reason,
        member,
      };
    });
  });

  app.delete("/api/capability-domain-teams/:id/members/:memberId", (req, res) => {
    applyTeamChange(req, res, (req, body, user) => ({
      action: "member_removed",
      operator: user?.email,
      reason: body.reason ?? req.query?.reason,
      memberId: req.params.memberId,
    }));
  });

  app.patch("/api/capability-domain-teams/:id/members/:memberId", (req, res) => {
    applyTeamChange(req, res, (req, body, user) => {
      const nested =
        body.member && typeof body.member === "object" && !Array.isArray(body.member) ? body.member : {};
      return {
        action: "member_domain_replaced",
        operator: user?.email,
        reason: body.reason ?? req.query?.reason,
        memberId: req.params.memberId,
        domain: body.domain ?? nested.domain,
        ...(body.role !== undefined || nested.role !== undefined
          ? { role: body.role !== undefined ? body.role : nested.role }
          : {}),
      };
    });
  });

  app.get("/api/capability-domain-teams/:id/changes", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const owned = requireOwnedTeam(req, res);
      if (!owned) return;
      const changes = store.listChanges(owned.team.id);
      return res.json({
        ok: true,
        schema: CAPABILITY_DOMAIN_TEAMS_API_SCHEMA,
        teamId: owned.team.id,
        changes,
      });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err, { label: "capability-domain-team" }));
    }
  });
}