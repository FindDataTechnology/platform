// ── Capability-domain team composition (yizuo-cluster · us-yzc-compose-team +
//    us-yzc-iterate-without-rebuild) ──
//
// 集群主人把若干能力域按角色组合成一支团队。能力域的唯一目录是
// site-plaza/capability-domains.json（slug / labels / entry）。
//
//   · compose：把「角色 + 能力域」绑定成成员，落成一支 stopped 态的团队；
//   · start：对照当前可用能力域逐个核验，任一成员引用的能力域不可用就
//     明确报 member_config_missing（点名成员 id / 角色 / 能力域）并拒绝启动，
//     团队保持 stopped，绝不进入 on_duty 冒充完整团队。
//   · applyChange：对已有团队做增量编排（新增成员 / 移除成员 / 替换成员能力域或
//     角色），不重建整队——其余成员的 dutySince 原样保留、团队 duty.startedAt
//     不变；新加入或换域的成员按自己的角色在变更时刻进入值守（dutySince=at）。
//     每次变更必须留下操作者（operator）与理由（reason），返回可追溯的 change
//     记录（before / after）。
//
// 本模块是纯函数（不碰磁盘/DB）：目录读取与持久化在
// server/routes/capability-domain-teams*.js。

import { randomUUID } from "node:crypto";

export const CAPABILITY_DOMAIN_TEAM_SCHEMA = "capability-domain-team/v1";
export const CAPABILITY_DOMAIN_TEAM_STATUSES = Object.freeze(["stopped", "on_duty"]);
export const MEMBER_CONFIG_MISSING = "member_config_missing";
export const MEMBER_NOT_FOUND = "member_not_found";
export const MISSING_OPERATOR = "missing_operator";
export const MISSING_REASON = "missing_reason";
export const TEAM_CHANGE_ACTIONS = Object.freeze([
  "member_added",
  "member_removed",
  "member_domain_replaced",
]);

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
  const fallbackDutySince =
    team.status === "on_duty" && team.duty && typeof team.duty === "object" ? str(team.duty.startedAt) || null : null;
  const members = (Array.isArray(team.members) ? team.members : []).map((m) => {
    const domain = str(m?.domain).toLowerCase();
    const info = normalizedCatalog?.bySlug?.get(domain) ?? null;
    return {
      ...m,
      domain,
      domainLabel: info?.label ?? m?.domainLabel ?? null,
      domainAvailable: availability.has(domain),
      dutySince: str(m?.dutySince) || fallbackDutySince,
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
  // 每个成员各自记录自己的值守起点 dutySince；后续增量编排只改被改动的成员，
  // 其余成员的 dutySince 原样保留（运行不中断的可核验锚点）。
  const startedMembers = team.members.map((member) => ({
    ...(member && typeof member === "object" ? member : {}),
    dutySince: isoTs,
  }));
  const started = {
    ...cloneTeam(team),
    members: startedMembers,
    status: "on_duty",
    duty: {
      startedAt: isoTs,
      memberIds: startedMembers.map((m) => str(m?.id) || str(m?.role)),
      domains: [...new Set(startedMembers.map((m) => str(m?.domain).toLowerCase()))],
    },
    updatedAt: isoTs,
  };
  return { ok: true, team: started };
}

// ── Incremental orchestration (us-yzc-iterate-without-rebuild) ──────────────
//
// 变更团队而不推倒重来：
//   · member_added：新增一个「角色 + 能力域」成员；
//   · member_removed：移除一个成员（至少保留 1 名成员，不能把队删空）；
//   · member_domain_replaced：替换某成员的能力域（可同时改角色）。
//
// 运行中的团队（on_duty）变更时：
//   · 未被改动的成员保持原 dutySince、团队保持 on_duty、duty.startedAt 不变
//     → 其余成员运行不中断；
//   · 新增/换域的成员在本次变更时刻进入值守（dutySince = at），按其角色/能力域；
//   · 若新增/换上的能力域不可用 → fail-closed 返回 member_config_missing 并点名
//     成员，不接受变更（不落半截状态，原团队不受影响）。
// 每次成功变更都产出 change 记录：action / operator / reason / at / memberId /
// role / domain / before / after，供追溯。

const CHANGE_OPERATOR_MAX = 200;
const CHANGE_REASON_MAX = 1000;

const uniqueDomains = (members) => [
  ...new Set((members ?? []).map((m) => str(m?.domain).toLowerCase()).filter(Boolean)),
];
const memberIdsOf = (members) => (members ?? []).map((m) => str(m?.id) || str(m?.role));

function memberSnapshot(member) {
  if (!member || typeof member !== "object") return null;
  return {
    id: member.id ?? null,
    role: member.role ?? null,
    domain: member.domain ?? null,
    domainLabel: member.domainLabel ?? null,
    domainAvailable: member.domainAvailable === true,
    dutySince: str(member.dutySince) || null,
  };
}

function rosterSnapshot(team) {
  return {
    status: team.status ?? "stopped",
    memberIds: memberIdsOf(team.members),
    domains: uniqueDomains(team.members),
    dutyStartedAt: team.duty && typeof team.duty === "object" ? (team.duty.startedAt ?? null) : null,
  };
}

function nextMemberId(members) {
  const taken = new Set((members ?? []).map((m) => str(m?.id)));
  let n = (members ?? []).length + 1;
  while (taken.has(`member-${n}`)) n += 1;
  return `member-${n}`;
}

function missingMemberError(team, missingMembers) {
  const label = str(team.name) || str(team.id) || "团队";
  const message = `团队「${label}」变更被拒：${missingMembers.length} 个成员配置缺失：${missingMembers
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

/**
 * 对已有团队应用一次增量编排变更。纯函数：不修改入参 team。
 *
 * @param {object} team   当前团队（stopped 或 on_duty）
 * @param {object} change { action, operator, reason, memberId?, member? / role? / domain? }
 * @param {object} [opts] { catalog, availableDomains, now, idFactory }
 */
export function applyCapabilityDomainTeamChange(team, change, { catalog, availableDomains, now = Date.now(), idFactory } = {}) {
  if (!team || typeof team !== "object" || !Array.isArray(team.members) || team.members.length === 0) {
    return fail("invalid_team", "团队缺少成员，无法变更", [{ code: "invalid_team", field: "members", message: "团队缺少成员，无法变更" }]);
  }
  if (!change || typeof change !== "object" || Array.isArray(change)) {
    return fail("invalid_change", "编排变更必须是对象", [{ code: "invalid_change", field: "", message: "编排变更必须是对象" }]);
  }

  const issues = [];
  const action = str(change.action);
  if (!TEAM_CHANGE_ACTIONS.includes(action)) {
    issues.push({ code: "invalid_action", field: "action", message: `不支持的编排变更动作：${action || "?"}` });
  }
  const operator = str(change.operator);
  if (!operator) {
    issues.push({ code: MISSING_OPERATOR, field: "operator", message: "编排变更必须记录操作者（operator）" });
  } else if (operator.length > CHANGE_OPERATOR_MAX) {
    issues.push({ code: "invalid_operator", field: "operator", message: `操作者不能超过 ${CHANGE_OPERATOR_MAX} 个字符` });
  }
  const reason = str(change.reason);
  if (!reason) {
    issues.push({ code: MISSING_REASON, field: "reason", message: "编排变更必须记录理由（reason）" });
  } else if (reason.length > CHANGE_REASON_MAX) {
    issues.push({ code: "invalid_reason", field: "reason", message: `变更理由不能超过 ${CHANGE_REASON_MAX} 个字符` });
  }
  if (issues.length) {
    return fail(issues[0].code, issues.map((i) => i.message).join("；"), issues);
  }

  const normalizedCatalog = normalizeCatalogArg(catalog);
  const availability = resolveCapabilityDomainAvailability(availableDomains ?? normalizedCatalog ?? null) ?? new Set();
  const running = isCapabilityDomainTeamOnDuty(team);
  const isoTs = new Date(now).toISOString();
  const beforeRoster = rosterSnapshot(team);

  // 运行中的老团队可能没有成员级 dutySince：以团队 duty.startedAt 补齐，确保
  // 「未被改动的成员值守起点不变」在本次变更里可被显式观察。
  const baseMembers = team.members.map((member) => {
    const copy = { ...(member && typeof member === "object" ? member : {}) };
    if (running && !str(copy.dutySince)) copy.dutySince = str(team.duty?.startedAt) || isoTs;
    return copy;
  });

  let nextMembers = null;
  let affectedBefore = null;
  let affectedAfter = null;
  let targetMemberId = null;
  let targetRole = null;
  let targetDomain = null;
  const warnings = [];

  if (action === "member_added") {
    const source = change.member && typeof change.member === "object" && !Array.isArray(change.member) ? change.member : change;
    const rawRole = str(source.role);
    const rawDomain = str(source.domain).toLowerCase();
    const addIssues = [];
    if (!rawRole) addIssues.push({ code: "missing_role", field: "member.role", message: "新增成员缺少角色" });
    if (!rawDomain) {
      addIssues.push({ code: "missing_domain", field: "member.domain", message: "新增成员缺少能力域" });
    } else if (!SLUG_RE.test(rawDomain)) {
      addIssues.push({ code: "invalid_domain", field: "member.domain", message: `能力域「${rawDomain}」不是合法 slug` });
    }
    const candidateId = str(source.id) || nextMemberId(baseMembers);
    if (baseMembers.some((m) => str(m?.id) === candidateId)) {
      addIssues.push({ code: "duplicate_member_id", field: "member.id", message: `成员 id 重复：${candidateId}` });
    }
    if (rawRole && baseMembers.some((m) => str(m?.role) === rawRole)) {
      const owner = baseMembers.find((m) => str(m?.role) === rawRole);
      addIssues.push({
        code: "duplicate_role",
        field: "member.role",
        message: `角色重复：${rawRole}（成员 ${owner?.id ?? "?"} 已占用）`,
      });
    }
    if (addIssues.length) {
      return fail(addIssues[0].code, addIssues.map((i) => i.message).join("；"), addIssues);
    }

    const info = normalizedCatalog?.bySlug?.get(rawDomain) ?? null;
    const available = availability.has(rawDomain);
    if (running && !available) {
      return missingMemberError(team, [
        {
          id: candidateId,
          role: rawRole,
          domain: rawDomain,
          code: MEMBER_CONFIG_MISSING,
          message: `成员 ${candidateId}（角色 ${rawRole}）配置缺失：能力域「${rawDomain}」不可用`,
        },
      ]);
    }
    if (!available) {
      warnings.push({
        code: MEMBER_CONFIG_MISSING,
        memberId: candidateId,
        role: rawRole,
        domain: rawDomain,
        message: `成员 ${candidateId}（角色 ${rawRole}）配置缺失：能力域「${rawDomain}」不可用`,
      });
    }
    const newMember = {
      id: candidateId,
      role: rawRole,
      domain: rawDomain,
      domainLabel: info?.label ?? null,
      domainAvailable: available,
    };
    if (running) newMember.dutySince = isoTs;
    nextMembers = [...baseMembers, newMember];
    targetMemberId = candidateId;
    targetRole = rawRole;
    targetDomain = rawDomain;
    affectedBefore = null;
    affectedAfter = memberSnapshot(newMember);
  } else if (action === "member_removed") {
    const memberId = str(change.memberId) || str(change.member?.id);
    const index = baseMembers.findIndex((m) => str(m?.id) === memberId);
    if (!memberId || index < 0) {
      return fail(MEMBER_NOT_FOUND, `成员不存在：${memberId || "?"}`, [
        { code: MEMBER_NOT_FOUND, field: "memberId", message: `成员不存在：${memberId || "?"}` },
      ]);
    }
    if (baseMembers.length <= 1) {
      return fail("empty_members", "团队至少需要一个成员，不能移除最后一名成员", [
        { code: "empty_members", field: "memberId", message: "团队至少需要一个成员，不能移除最后一名成员" },
      ]);
    }
    const removed = baseMembers[index];
    nextMembers = baseMembers.filter((_, i) => i !== index);
    targetMemberId = str(removed.id) || memberId;
    targetRole = str(removed.role) || null;
    targetDomain = str(removed.domain).toLowerCase() || null;
    affectedBefore = memberSnapshot(removed);
    affectedAfter = null;
  } else if (action === "member_domain_replaced") {
    const memberId = str(change.memberId) || str(change.member?.id);
    const index = baseMembers.findIndex((m) => str(m?.id) === memberId);
    if (!memberId || index < 0) {
      return fail(MEMBER_NOT_FOUND, `成员不存在：${memberId || "?"}`, [
        { code: MEMBER_NOT_FOUND, field: "memberId", message: `成员不存在：${memberId || "?"}` },
      ]);
    }
    const current = baseMembers[index];
    const source = change.member && typeof change.member === "object" && !Array.isArray(change.member) ? change.member : {};
    const rawDomain = str(change.domain ?? source.domain).toLowerCase();
    const roleProvided =
      (change.role !== undefined && change.role !== null) || (source.role !== undefined && source.role !== null);
    const nextRole = roleProvided ? str(change.role ?? source.role) : str(current.role);
    const replaceIssues = [];
    if (!rawDomain) {
      replaceIssues.push({ code: "missing_domain", field: "domain", message: `成员 ${memberId} 缺少替换后的能力域` });
    } else if (!SLUG_RE.test(rawDomain)) {
      replaceIssues.push({ code: "invalid_domain", field: "domain", message: `能力域「${rawDomain}」不是合法 slug` });
    }
    if (!nextRole) {
      replaceIssues.push({ code: "missing_role", field: "role", message: `成员 ${memberId} 缺少角色` });
    }
    if (
      nextRole &&
      baseMembers.some((m, i) => i !== index && str(m?.role) === nextRole)
    ) {
      const owner = baseMembers.find((m, i) => i !== index && str(m?.role) === nextRole);
      replaceIssues.push({
        code: "duplicate_role",
        field: "role",
        message: `角色重复：${nextRole}（成员 ${owner?.id ?? "?"} 已占用）`,
      });
    }
    if (replaceIssues.length) {
      return fail(replaceIssues[0].code, replaceIssues.map((i) => i.message).join("；"), replaceIssues);
    }
    const currentDomain = str(current.domain).toLowerCase();
    if (rawDomain === currentDomain && nextRole === str(current.role)) {
      return fail("no_change", "能力域与角色均未变化，无需记录变更", [
        { code: "no_change", field: "domain", message: "能力域与角色均未变化，无需记录变更" },
      ]);
    }

    const info = normalizedCatalog?.bySlug?.get(rawDomain) ?? null;
    const available = availability.has(rawDomain);
    if (running && !available) {
      return missingMemberError(team, [
        {
          id: memberId,
          role: nextRole,
          domain: rawDomain,
          code: MEMBER_CONFIG_MISSING,
          message: `成员 ${memberId}（角色 ${nextRole}）配置缺失：能力域「${rawDomain}」不可用`,
        },
      ]);
    }
    if (!available) {
      warnings.push({
        code: MEMBER_CONFIG_MISSING,
        memberId,
        role: nextRole,
        domain: rawDomain,
        message: `成员 ${memberId}（角色 ${nextRole}）配置缺失：能力域「${rawDomain}」不可用`,
      });
    }
    const replaced = {
      ...current,
      role: nextRole,
      domain: rawDomain,
      domainLabel: info?.label ?? null,
      domainAvailable: available,
    };
    // 换域的成员以新能力域重新进入值守（dutySince=变更时刻）；其他成员不动。
    if (running) replaced.dutySince = isoTs;
    nextMembers = baseMembers.map((m, i) => (i === index ? replaced : m));
    targetMemberId = memberId;
    targetRole = nextRole;
    targetDomain = rawDomain;
    affectedBefore = memberSnapshot(current);
    affectedAfter = memberSnapshot(replaced);
  }

  const nextDuty = running
    ? {
        ...(team.duty && typeof team.duty === "object" ? team.duty : {}),
        memberIds: memberIdsOf(nextMembers),
        domains: uniqueDomains(nextMembers),
      }
    : team.duty && typeof team.duty === "object" ? { ...team.duty } : null;
  const nextTeam = {
    ...cloneTeam(team),
    members: nextMembers,
    duty: nextDuty,
    updatedAt: isoTs,
  };
  const record = {
    id: typeof idFactory === "function" ? str(idFactory()) : `cdc_${randomUUID()}`,
    teamId: team.id ?? null,
    action,
    operator,
    reason,
    memberId: targetMemberId,
    role: targetRole,
    domain: targetDomain,
    at: isoTs,
    before: { member: affectedBefore, roster: beforeRoster },
    after: { member: affectedAfter, roster: rosterSnapshot(nextTeam) },
  };
  return { ok: true, team: nextTeam, record, warnings };
}

export function isCapabilityDomainTeamOnDuty(team) {
  return Boolean(team && team.status === "on_duty" && team.duty && typeof team.duty === "object");
}