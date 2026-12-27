// ── Capability-domain team composition (yizuo-cluster · us-yzc-compose-team) ──
//
// 集群主人把若干能力域按角色组合成一支团队。能力域的唯一目录是
// site-plaza/capability-domains.json（slug / labels / entry）。
//
//   · compose：把「角色 + 能力域」绑定成成员，落成一支 stopped 态的团队；
//   · start：对照当前可用能力域逐个核验，任一成员引用的能力域不可用就
//     明确报 member_config_missing（点名成员 id / 角色 / 能力域）并拒绝启动，
//     团队保持 stopped，绝不进入 on_duty 冒充完整团队。
//
// 本模块是纯函数（不碰磁盘/DB）：目录读取与持久化在
// server/routes/capability-domain-teams*.js。

import { randomUUID } from "node:crypto";

export const CAPABILITY_DOMAIN_TEAM_SCHEMA = "capability-domain-team/v1";
export const CAPABILITY_DOMAIN_TEAM_STATUSES = Object.freeze(["stopped", "on_duty"]);
export const MEMBER_CONFIG_MISSING = "member_config_missing";

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const str = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

function localized(value, lang = "zh-CN") {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  return str(value[lang]) || str(value.en) || Object.values(value).map(str).find(Boolean) || "";
}

function cloneTeam(team) {
  if (!team || typeof team !== "object") return team;
  return {
    ...team,
    members: Array.isArray(team.members) ? team.members.map((m) => (m && typeof m === "object" ? { ...m } : m)) : team.members,
    duty: team.duty && typeof team.duty === "object" ? { ...team.duty } : team.duty,
  };
}

function fail(code, message, issues) {
  return { ok: false, code, error: message, issues };
}

/**
 * 归一化能力域目录（site-plaza/capability-domains.json 的形状）。
 * 可用判定：目录中登记、entry.kind 非空、且未被显式置为不可用。
 */
export function normalizeCapabilityDomainCatalog(doc) {
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.domains)) return null;
  const domains = [];
  const seen = new Set();
  for (const raw of doc.domains) {
    if (!raw || typeof raw !== "object") continue;
    const slug = str(raw.slug).toLowerCase();
    if (!SLUG_RE.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    const entry = raw.entry && typeof raw.entry === "object" ? raw.entry : null;
    const disabled =
      raw.available === false ||
      raw.disabled === true ||
      ["unavailable", "disabled", "offline", "retired"].includes(str(raw.status).toLowerCase());
    const hasEntry = Boolean(entry && str(entry.kind));
    const available = !disabled && hasEntry;
    domains.push({
      slug,
      cluster: str(raw.cluster) || null,
      label: localized(raw.labels) || slug,
      summary: localized(raw.summary),
      boundary: localized(raw.boundary),
      entry: entry ? { kind: str(entry.kind), url: str(entry.url) || null } : null,
      available,
      unavailableReason: available ? null : disabled ? "disabled" : "missing_entry",
    });
  }
  return {
    schema: str(doc.schema) || null,
    generatedAt: str(doc.generatedAt) || null,
    domains,
    bySlug: new Map(domains.map((d) => [d.slug, d])),
  };
}

/**
 * 解析「当前可用能力域」集合。接受：
 *   · slug 数组 / Set；
 *   · 原始能力域目录文档（domains: [...]）；
 *   · normalizeCapabilityDomainCatalog() 的归一化结果；
 *   · { available: [...] } 显式清单。
 * 无可用信息时返回 null（调用方按 fail-closed 处理）。
 */
export function resolveCapabilityDomainAvailability(source) {
  if (!source) return null;
  if (source instanceof Set) {
    return new Set([...source].map((s) => str(s).toLowerCase()).filter((s) => SLUG_RE.test(s)));
  }
  if (Array.isArray(source)) {
    const out = new Set();
    for (const item of source) {
      const slug = typeof item === "string" ? str(item).toLowerCase() : str(item?.slug).toLowerCase();
      if (SLUG_RE.test(slug)) out.add(slug);
    }
    return out;
  }
  if (typeof source === "object") {
    if (Array.isArray(source.available)) return resolveCapabilityDomainAvailability(source.available);
    const catalog = source.bySlug instanceof Map ? source : normalizeCapabilityDomainCatalog(source);
    if (!catalog) return null;
    const out = new Set();
    for (const d of catalog.domains) {
      if (d.available !== false) out.add(d.slug);
    }
    return out;
  }
  return null;
}

function normalizeCatalogArg(catalog) {
  if (!catalog) return null;
  if (catalog.bySlug instanceof Map) return catalog;
  return normalizeCapabilityDomainCatalog(catalog);
}

/**
 * 组建一支能力域团队：每个成员必须同时绑定角色（role）与能力域（domain），
 * 角色在团队内唯一（分工明确）。组建不要求能力域此刻可用——不可用会作为
 * warning 带出，并在 start 时被 fail-closed 拦下。
 */
export function composeCapabilityDomainTeam(input, { catalog, availableDomains, now = Date.now(), idFactory } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return fail("invalid_team", "团队定义必须是对象", [{ code: "invalid_team", field: "", message: "团队定义必须是对象" }]);
  }
  const normalizedCatalog = normalizeCatalogArg(catalog);
  const availability = resolveCapabilityDomainAvailability(availableDomains ?? normalizedCatalog ?? null) ?? new Set();

  const issues = [];
  const name = str(input.name);
  if (!name) issues.push({ code: "invalid_team_name", field: "name", message: "团队名称不能为空" });
  else if (name.length > 120) issues.push({ code: "invalid_team_name", field: "name", message: "团队名称不能超过 120 个字符" });

  const rawMembers = Array.isArray(input.members) ? input.members : null;
  if (!rawMembers || rawMembers.length === 0) {
    issues.push({ code: "empty_members", field: "members", message: "团队至少需要一个成员" });
  }

  const members = [];
  const memberIds = new Set();
  const roleOwners = new Map();
  (rawMembers ?? []).forEach((raw, index) => {
    const field = `members[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      issues.push({ code: "invalid_member", field, message: `第 ${index + 1} 个成员必须是对象` });
      return;
    }
    const role = str(raw.role);
    const domain = str(raw.domain).toLowerCase();
    const memberId = str(raw.id) || `member-${index + 1}`;
    let bad = false;
    if (!role) {
      issues.push({ code: "missing_role", field: `${field}.role`, message: `成员 ${memberId} 缺少角色` });
      bad = true;
    }
    if (!domain) {
      issues.push({ code: "missing_domain", field: `${field}.domain`, message: `成员 ${memberId}（角色 ${role || "?"}）缺少能力域` });
      bad = true;
    } else if (!SLUG_RE.test(domain)) {
      issues.push({ code: "invalid_domain", field: `${field}.domain`, message: `成员 ${memberId} 的能力域「${domain}」不是合法 slug` });
      bad = true;
    }
    if (memberIds.has(memberId)) {
      issues.push({ code: "duplicate_member_id", field: `${field}.id`, message: `成员 id 重复：${memberId}` });
      bad = true;
    }
    if (role && roleOwners.has(role)) {
      issues.push({
        code: "duplicate_role",
        field: `${field}.role`,
        message: `角色重复：${role}（成员 ${roleOwners.get(role)} 与 ${memberId}）`,
      });
      bad = true;
    }
    if (bad) return;
    memberIds.add(memberId);
    roleOwners.set(role, memberId);
    const info = normalizedCatalog?.bySlug?.get(domain) ?? null;
    members.push({
      id: memberId,
      role,
      domain,
      domainLabel: info?.label ?? null,
      domainAvailable: availability.has(domain),
    });
  });

  if (issues.length) {
    return fail(issues[0].code, issues.map((i) => i.message).join("；"), issues);
  }

  const teamId = str(input.id) || (typeof idFactory === "function" ? str(idFactory()) : `cdt_${randomUUID()}`);
  if (!teamId) {
    return fail("invalid_team", "团队 id 不能为空", [{ code: "invalid_team", field: "id", message: "团队 id 不能为空" }]);
  }
  const isoTs = new Date(now).toISOString();
  const team = {
    schema: CAPABILITY_DOMAIN_TEAM_SCHEMA,
    id: teamId,
    name,
    status: "stopped",
    duty: null,
    members,
    createdAt: isoTs,
    updatedAt: isoTs,
  };
  const warnings = members
    .filter((m) => !m.domainAvailable)
    .map((m) => ({
      code: MEMBER_CONFIG_MISSING,
      memberId: m.id,
      role: m.role,
      domain: m.domain,
      message: `成员 ${m.id}（角色 ${m.role}）配置缺失：能力域「${m.domain}」不可用`,
    }));
  return { ok: true, team, warnings };
}

/** 读取态投影：按当前可用能力域给每个成员补 domainLabel / domainAvailable 与 canStart。 */
export function presentCapabilityDomainTeam(team, { catalog, availableDomains } = {}) {
  if (!team || typeof team !== "object") return null;
  const normalizedCatalog = normalizeCatalogArg(catalog);
  const availability = resolveCapabilityDomainAvailability(availableDomains ?? normalizedCatalog ?? null) ?? new Set();
  const members = (Array.isArray(team.members) ? team.members : []).map((m) => {
    const domain = str(m?.domain).toLowerCase();
    const info = normalizedCatalog?.bySlug?.get(domain) ?? null;
    return {
      ...m,
      domain,
      domainLabel: info?.label ?? m?.domainLabel ?? null,
      domainAvailable: availability.has(domain),
    };
  });
  const missingMembers = members
    .filter((m) => !m.domainAvailable)
    .map((m) => ({ id: m.id ?? null, role: m.role ?? null, domain: m.domain ?? null, code: MEMBER_CONFIG_MISSING }));
  return {
    ...cloneTeam(team),
    members,
    missingMembers,
    canStart: members.length > 0 && missingMembers.length === 0,
  };
}

/**
 * 启动团队进入值守（on_duty）。启动前逐个核验成员引用的能力域是否可用：
 * 任一不可用 → 返回 member_config_missing，点名缺失成员，拒绝启动（不落任何
 * 部分启动状态）；全部可用 → 进入 on_duty 并记录 duty。
 */
export function startCapabilityDomainTeam(team, { catalog, availableDomains, now = Date.now() } = {}) {
  if (!team || typeof team !== "object" || !Array.isArray(team.members) || team.members.length === 0) {
    return fail("invalid_team", "团队缺少成员，无法启动", [{ code: "invalid_team", field: "members", message: "团队缺少成员，无法启动" }]);
  }
  const normalizedCatalog = normalizeCatalogArg(catalog);
  const availability = resolveCapabilityDomainAvailability(availableDomains ?? normalizedCatalog ?? null) ?? new Set();

  const missingMembers = [];
  for (const member of team.members) {
    const id = str(member?.id) || str(member?.role) || "?";
    const role = str(member?.role) || null;
    const domain = str(member?.domain).toLowerCase() || null;
    if (!domain || !availability.has(domain)) {
      missingMembers.push({
        id,
        role,
        domain,
        code: MEMBER_CONFIG_MISSING,
        message: `成员 ${id}${role ? `（角色 ${role}）` : ""}配置缺失：能力域「${domain || "?"}」不可用`,
      });
    }
  }
  if (missingMembers.length > 0) {
    const label = str(team.name) || str(team.id) || "团队";
    const message = `团队「${label}」未启动，${missingMembers.length} 个成员配置缺失：${missingMembers
      .map((m) => m.message)
      .join("；")}`;
    return {
      ok: false,
      code: MEMBER_CONFIG_MISSING,
      error: message,
      missingMembers,
      team: cloneTeam(team),
    };
  }

  const isoTs = new Date(now).toISOString();
  const started = {
    ...cloneTeam(team),
    status: "on_duty",
    duty: {
      startedAt: isoTs,
      memberIds: team.members.map((m) => str(m?.id) || str(m?.role)),
      domains: [...new Set(team.members.map((m) => str(m?.domain).toLowerCase()))],
    },
    updatedAt: isoTs,
  };
  return { ok: true, team: started };
}

export function isCapabilityDomainTeamOnDuty(team) {
  return Boolean(team && team.status === "on_duty" && team.duty && typeof team.duty === "object");
}