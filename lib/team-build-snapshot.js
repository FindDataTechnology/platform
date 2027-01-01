// ── 团队构建快照（team-builder us-tb-build-snapshot-prefetch）──────────────────
//
// 每次建队/改队都落一份结构化构建快照：成员、能力域、记忆 / 通知 / 知库 /
// RBAC / bench 声明、引用版本（pack / bench 的 version 与 digest）与时间。
// 迭代时可以按团队 id 回查「当初怎么建的」，整条链只用内部组件（每次构建
// 只读本机已装 manifest 与舰队库，不依赖任何外部服务），不需要临时补数据。
//
// 本模块是两个纯函数：
//   · buildTeamBuildSnapshot —— 从已落地的 fleet/member 行 + 来源 manifest
//     组装快照；缺省值写显式 null / []，绝不省略字段。
//   · validateTeamBuildSnapshot —— 快照的唯一校验入口：缺必填字段或引用
//     外部未声明服务时逐条点名（字段路径 / 服务名），不静默省略；只引用
//     内部组件（或根本没有外部服务）时通过（负例对照）。

import { createHash } from "node:crypto";
import { parseFleetTemplate } from "../server/fleet-template.js";

export const BUILD_SNAPSHOT_SCHEMA = "team-build-snapshot/v1";

/** 团队级声明里必须显式出现的键（值可以是 null，键不能缺）。 */
export const SNAPSHOT_DECLARATION_KEYS = Object.freeze([
  "memory",
  "notification",
  "knowledge",
  "rbac",
  "bench",
]);

/** 成员级声明里必须显式出现的键（值可以是 null，键不能缺）。 */
export const MEMBER_DECLARATION_KEYS = Object.freeze([
  "memory",
  "notification",
  "knowledge",
  "rbac",
]);

// 构建链只使用内部组件（story：整条链只依赖内部组件）。
export const INTERNAL_BUILD_COMPONENTS = Object.freeze([
  "fleet-template",
  "fleet-provisioner",
  "fleets-db",
  "team-rbac",
  "pack-bench",
]);

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const hasValue = (v) => v !== undefined && v !== null && !(typeof v === "string" && !v.trim());

// 团队级声明取并集：pack 级配置与模板 fleet 层声明（如 fleet.memory.grants /
// fleet.knowledge.grants）并存时保留双方键；后续来源覆盖同名键，全缺 = null。
function mergeTeamDeclaration(...parts) {
  let out = null;
  for (const part of parts) {
    if (part === undefined || part === null) continue;
    out = isPlainObject(out) && isPlainObject(part) ? { ...out, ...part } : part;
  }
  return out ?? null;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/** 来源 manifest 的内容摘要（sha256 64 hex）——同一份 manifest 恒定同 digest。 */
export function manifestDigest(manifest) {
  return createHash("sha256").update(canonicalJson(manifest ?? null), "utf8").digest("hex");
}

function collectCapabilityDomains(manifest) {
  const out = new Set();
  if (Array.isArray(manifest?.domain)) {
    for (const d of manifest.domain) {
      if (typeof d === "string" && d.trim()) out.add(d.trim());
    }
  }
  if (typeof manifest?.bench?.domain === "string" && manifest.bench.domain.trim()) {
    out.add(manifest.bench.domain.trim());
  }
  return [...out].sort();
}

// 快照引用的服务清单。内部组件（平台 MCP registry 引用、工具岗 target 的
// server 名）标 internal:true；外部服务只能来自 manifest.connector_bindings
// 的显式声明（declared:true），其余任何外部引用都会被校验点名。
function collectServices({ manifest, members }) {
  const out = new Map();
  const add = (svc) => {
    const key = `${svc.origin}:${svc.id}`;
    if (!out.has(key)) out.set(key, svc);
  };
  const mcpServers = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [];
  for (const entry of mcpServers) {
    const name = typeof entry?.registryName === "string" ? entry.registryName.trim() : "";
    if (!name) continue;
    add({
      id: name,
      kind: "mcp",
      origin: "internal",
      internal: true,
      declared: true,
      source: "manifest.mcpServers",
    });
  }
  for (const m of members) {
    if (m?.targetKind !== "tool") continue;
    const server = typeof m.targetId === "string" ? m.targetId.split("::")[0].trim() : "";
    if (!server) continue;
    add({
      id: server,
      kind: "mcp",
      origin: "internal",
      internal: true,
      declared: true,
      source: "member.target",
    });
  }
  const bindings = Array.isArray(manifest?.connector_bindings) ? manifest.connector_bindings : [];
  for (const b of bindings) {
    const provider = typeof b?.provider === "string" ? b.provider.trim() : "";
    if (!provider) continue;
    add({
      id: provider,
      kind: "connector",
      origin: "external",
      internal: false,
      // 外部服务由 manifest.connector_bindings 显式声明，才允许出现在快照里。
      declared: true,
      source: "manifest.connector_bindings",
      bindingKey: typeof b?.key === "string" ? b.key : null,
      optional: b?.optional === true,
    });
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id) || a.origin.localeCompare(b.origin));
}

function buildMemberEntry(member, { templateMember = null, rawMember = null } = {}) {
  return {
    id: member.id,
    ref: member.ref ?? null,
    title: member.title,
    parentId: member.parentId ?? null,
    targetKind: member.targetKind ?? null,
    targetId: member.targetId ?? null,
    target: { kind: member.targetKind ?? null, id: member.targetId ?? null },
    kpiSlots: Array.isArray(member.kpiSlots) ? member.kpiSlots : [],
    cadence: member.cadence ?? null,
    model: member.model ?? null,
    fallbackModel: member.fallbackModel ?? null,
    effort: member.effort ?? null,
    contextBudget: member.contextBudget ?? null,
    carrier: member.carrier ?? null,
    inputPolicy: member.inputPolicy ?? null,
    concurrency: member.concurrency ?? null,
    workbench: member.workbench ?? null,
    harness: member.harness ?? null,
    // 逐岗声明：四个键永远显式出现（未声明 = null，不省略）。
    declarations: {
      memory: templateMember?.memory ?? rawMember?.memory ?? member?.memory ?? null,
      notification: rawMember?.notification ?? templateMember?.notification ?? member?.notification ?? null,
      knowledge: rawMember?.knowledge ?? templateMember?.knowledge ?? member?.knowledge ?? null,
      // RBAC 优先取建队期编译好的生效权限（member.rbac），模板原始声明兜底。
      rbac: member.rbac ?? templateMember?.rbac ?? rawMember?.rbac ?? null,
    },
  };
}

/**
 * 组装一份构建快照（纯函数）。
 *
 * manifest 缺失（来源包已卸载）时沿用 previousSnapshot 的声明/引用，避免把
 * 「本次拿不到」伪装成「当初没声明」；previousSnapshot 也没有时写显式 null。
 */
export function buildTeamBuildSnapshot({
  fleet,
  members = [],
  manifest = null,
  packId = null,
  packVersion = null,
  packDigest = null,
  trigger = "provision",
  now = Date.now(),
  previousSnapshot = null,
} = {}) {
  let template = null;
  if (manifest && typeof manifest === "object") {
    const parsed = parseFleetTemplate(manifest);
    if (parsed.ok) template = parsed.template;
  }
  const templateByRef = new Map((template?.members ?? []).map((m) => [m.ref, m]));
  const rawMembers = Array.isArray(manifest?.fleet?.members) ? manifest.fleet.members : [];
  const rawByRef = new Map(
    rawMembers.filter((m) => isPlainObject(m) && typeof m.ref === "string").map((m) => [m.ref, m]),
  );

  const resolvedPackId = packId ?? fleet?.sourceTemplate?.packId ?? previousSnapshot?.references?.pack?.id ?? null;
  const resolvedPackVersion =
    packVersion ?? fleet?.sourceTemplate?.version ?? previousSnapshot?.references?.pack?.version ?? null;
  const resolvedPackDigest =
    packDigest ?? (manifest ? manifestDigest(manifest) : previousSnapshot?.references?.pack?.digest ?? null);
  const packRef = resolvedPackId
    ? { id: resolvedPackId, version: resolvedPackVersion ?? null, digest: resolvedPackDigest ?? null }
    : null;

  const bench = manifest ? (manifest.bench ?? null) : (previousSnapshot?.declarations?.bench ?? null);
  let benchRef = null;
  if (manifest && bench) {
    benchRef = {
      name: bench?.source?.name ?? null,
      tier: bench?.source?.tier ?? null,
      version: bench?.source?.version ?? null,
      digest: bench?.source?.digest ?? null,
    };
  } else if (!manifest && previousSnapshot?.references?.bench) {
    benchRef = previousSnapshot.references.bench;
  }

  const fleetMemoryGrants = isPlainObject(fleet?.memoryGrants) ? { grants: fleet.memoryGrants } : null;
  const fleetKnowledgeGrants =
    Array.isArray(fleet?.knowledgeGrants) && fleet.knowledgeGrants.length
      ? { grants: fleet.knowledgeGrants }
      : null;
  const declarations = {
    memory: manifest
      ? mergeTeamDeclaration(manifest.memory, template?.memory, fleetMemoryGrants)
      : mergeTeamDeclaration(fleetMemoryGrants, previousSnapshot?.declarations?.memory),
    notification: manifest
      ? (manifest.notification ?? manifest.notifications ?? null)
      : (previousSnapshot?.declarations?.notification ?? null),
    knowledge: manifest
      ? mergeTeamDeclaration(manifest.knowledge, template?.knowledge, fleetKnowledgeGrants)
      : mergeTeamDeclaration(fleetKnowledgeGrants, previousSnapshot?.declarations?.knowledge),
    rbac: template?.rbac ?? (manifest ? (manifest.fleet?.rbac ?? null) : (previousSnapshot?.declarations?.rbac ?? null)),
    bench,
    connectors: manifest
      ? (Array.isArray(manifest.connector_bindings) ? manifest.connector_bindings : null)
      : (previousSnapshot?.declarations?.connectors ?? null),
  };

  const services = manifest ? collectServices({ manifest, members }) : (previousSnapshot?.services ?? []);
  const components = INTERNAL_BUILD_COMPONENTS.map((id) => ({ id, kind: "internal" }));

  return {
    schema: BUILD_SNAPSHOT_SCHEMA,
    teamId: fleet?.id ?? null,
    teamName: fleet?.name ?? null,
    trigger,
    capturedAt: new Date(now).toISOString(),
    capturedAtMs: now,
    capabilityDomains: manifest
      ? collectCapabilityDomains(manifest)
      : (previousSnapshot?.capabilityDomains ?? []),
    declarations,
    members: members.map((m) =>
      buildMemberEntry(m, {
        templateMember: m?.ref ? templateByRef.get(m.ref) ?? null : null,
        rawMember: m?.ref ? rawByRef.get(m.ref) ?? null : null,
      }),
    ),
    references: { pack: packRef, bench: benchRef },
    services,
    components,
    buildChain: { components: [...INTERNAL_BUILD_COMPONENTS], external: [] },
  };
}

function isInternalService(svc) {
  return (
    svc.internal === true ||
    svc.origin === "internal" ||
    svc.kind === "internal" ||
    svc.scope === "internal"
  );
}

// 快照里已显式声明的外部服务 id：declarations.connectors[].provider 或
// declaredServices[]（两者都见即并集）。
function declaredExternalServiceIds(snapshot) {
  const out = new Set();
  const connectors = snapshot?.declarations?.connectors;
  if (Array.isArray(connectors)) {
    for (const c of connectors) {
      const provider = isPlainObject(c) ? (c.provider ?? c.id) : null;
      if (typeof provider === "string" && provider.trim()) out.add(provider.trim());
    }
  }
  if (Array.isArray(snapshot?.declaredServices)) {
    for (const d of snapshot.declaredServices) {
      const id = isPlainObject(d) ? (d.id ?? d.provider) : d;
      if (typeof id === "string" && id.trim()) out.add(id.trim());
    }
  }
  return out;
}

/**
 * 校验一份构建快照。返回 { ok, errors: [{ code, field, path, error, service? }] }。
 * 缺必填字段点名字段路径；引用外部未声明服务点名服务 id（不静默省略）；
 * 仅引用内部组件（或未引用任何外部服务）时校验通过（负例对照）。
 */
export function validateTeamBuildSnapshot(snapshot) {
  const errors = [];
  const push = (field, error, extra = {}) => {
    errors.push({ code: extra.code ?? "snapshot_required_field_missing", field, path: field, error, ...extra });
  };
  if (!isPlainObject(snapshot)) {
    return {
      ok: false,
      errors: [{ code: "snapshot_not_object", field: "$", path: "$", error: "snapshot must be an object" }],
    };
  }

  for (const key of ["schema", "teamId", "teamName", "trigger", "capturedAt"]) {
    if (typeof snapshot[key] !== "string" || !snapshot[key].trim()) {
      push(key, `missing required field '${key}'`);
    }
  }
  if (typeof snapshot.capturedAt === "string" && snapshot.capturedAt.trim() && !Number.isFinite(Date.parse(snapshot.capturedAt))) {
    push("capturedAt", "field 'capturedAt' must be a valid timestamp");
  }
  if (!Array.isArray(snapshot.capabilityDomains)) {
    push("capabilityDomains", "missing required field 'capabilityDomains' (use [] when none)");
  }

  if (!isPlainObject(snapshot.declarations)) {
    push("declarations", "missing required field 'declarations'");
  } else {
    for (const key of SNAPSHOT_DECLARATION_KEYS) {
      if (!Object.hasOwn(snapshot.declarations, key)) {
        push(`declarations.${key}`, `missing required field 'declarations.${key}'（显式 null 也要保留，不得静默省略）`);
      }
    }
  }

  if (!Array.isArray(snapshot.members)) {
    push("members", "missing required field 'members'");
  } else {
    snapshot.members.forEach((m, i) => {
      const base = `members[${i}]`;
      if (!isPlainObject(m)) {
        push(base, `${base} must be an object`);
        return;
      }
      const label = typeof m.ref === "string" && m.ref ? `member '${m.ref}'` : base;
      if (typeof m.title !== "string" || !m.title.trim()) {
        push(`${base}.title`, `missing required field '${base}.title' (${label})`);
      }
      if (!isPlainObject(m.target)) {
        push(`${base}.target`, `missing required field '${base}.target' (${label})`);
      } else {
        if (typeof m.target.kind !== "string" || !m.target.kind.trim()) {
          push(`${base}.target.kind`, `missing required field '${base}.target.kind' (${label})`);
        }
        // 空串是「空缺岗位」的 sentinel（模板冲突降级），字段本身必须存在（string）。
        if (typeof m.target.id !== "string") {
          push(`${base}.target.id`, `missing required field '${base}.target.id' (${label})`);
        }
      }
      if (!isPlainObject(m.declarations)) {
        push(`${base}.declarations`, `missing required field '${base}.declarations' (${label})`);
      } else {
        for (const key of MEMBER_DECLARATION_KEYS) {
          if (!Object.hasOwn(m.declarations, key)) {
            push(
              `${base}.declarations.${key}`,
              `missing required field '${base}.declarations.${key}' (${label}；显式 null 也要保留，不得静默省略)`,
            );
          }
        }
      }
    });
  }

  if (!isPlainObject(snapshot.references)) {
    push("references", "missing required field 'references'");
  } else {
    if (!Object.hasOwn(snapshot.references, "pack")) {
      push("references.pack", "missing required field 'references.pack' (use null for a pack-less fleet)");
    } else if (snapshot.references.pack !== null) {
      const pack = snapshot.references.pack;
      if (!isPlainObject(pack)) {
        push("references.pack", "field 'references.pack' must be an object or null");
      } else {
        for (const key of ["id", "version", "digest"]) {
          if (!hasValue(pack[key])) {
            push(`references.pack.${key}`, `missing required field 'references.pack.${key}'`);
          }
        }
      }
    }

    const benchDeclared =
      isPlainObject(snapshot.declarations) &&
      snapshot.declarations.bench !== null &&
      snapshot.declarations.bench !== undefined;
    if (!Object.hasOwn(snapshot.references, "bench")) {
      push("references.bench", "missing required field 'references.bench' (use null when the team declares no bench)");
    } else if (snapshot.references.bench !== null) {
      const bench = snapshot.references.bench;
      if (!isPlainObject(bench)) {
        push("references.bench", "field 'references.bench' must be an object or null");
      } else {
        for (const key of ["version", "digest"]) {
          if (!hasValue(bench[key])) {
            push(`references.bench.${key}`, `missing required field 'references.bench.${key}'`);
          }
        }
      }
    } else if (benchDeclared) {
      push(
        "references.bench",
        "missing required field 'references.bench' — declarations.bench requires bench version and digest",
      );
    }
  }

  if (!Array.isArray(snapshot.services)) {
    push("services", "missing required field 'services' (use [] when no services are referenced)");
  } else {
    const declared = declaredExternalServiceIds(snapshot);
    snapshot.services.forEach((svc, i) => {
      const base = `services[${i}]`;
      if (!isPlainObject(svc)) {
        push(base, `${base} must be an object`);
        return;
      }
      if (typeof svc.id !== "string" || !svc.id.trim()) {
        push(`${base}.id`, `missing required field '${base}.id'`);
        return;
      }
      if (isInternalService(svc)) return;
      if (svc.declared === true || declared.has(svc.id.trim())) return;
      errors.push({
        code: "snapshot_external_service_undeclared",
        field: `${base}.id`,
        path: base,
        service: svc.id,
        error: `snapshot references external service '${svc.id}' without a declaration (${base})`,
      });
    });
  }

  // 构建链只允许内部组件；若 external 里出现外部服务，同样必须显式声明，
  // 否则点名服务，不静默省略。
  if (!isPlainObject(snapshot.buildChain)) {
    push("buildChain", "missing required field 'buildChain'");
  } else {
    const declared = declaredExternalServiceIds(snapshot);
    if (!Array.isArray(snapshot.buildChain.components)) {
      push("buildChain.components", "missing required field 'buildChain.components' (use [] when none)");
    } else {
      snapshot.buildChain.components.forEach((comp, i) => {
        const base = `buildChain.components[${i}]`;
        if (typeof comp === "string") {
          if (!comp.trim()) push(base, `${base} must not be empty`);
          return;
        }
        if (!isPlainObject(comp)) {
          push(base, `${base} must be a non-empty string or object`);
          return;
        }
        if (typeof comp.id !== "string" || !comp.id.trim()) {
          push(`${base}.id`, `missing required field '${base}.id'`);
          return;
        }
        const externalish = comp.kind === "external" || comp.origin === "external" || comp.internal === false;
        if (!externalish) return;
        if (comp.declared === true || declared.has(comp.id.trim())) return;
        errors.push({
          code: "snapshot_external_service_undeclared",
          field: `${base}.id`,
          path: base,
          service: comp.id,
          error: `snapshot buildChain references external service '${comp.id}' without a declaration (${base})`,
        });
      });
    }
    if (!Array.isArray(snapshot.buildChain.external)) {
      push("buildChain.external", "missing required field 'buildChain.external' (use [] when the chain is internal-only)");
    } else {
      snapshot.buildChain.external.forEach((svc, i) => {
        const base = `buildChain.external[${i}]`;
        if (!isPlainObject(svc)) {
          push(base, `${base} must be an object`);
          return;
        }
        if (typeof svc.id !== "string" || !svc.id.trim()) {
          push(`${base}.id`, `missing required field '${base}.id'`);
          return;
        }
        if (isInternalService(svc)) return;
        if (svc.declared === true || declared.has(svc.id.trim())) return;
        errors.push({
          code: "snapshot_external_service_undeclared",
          field: `${base}.id`,
          path: base,
          service: svc.id,
          error: `snapshot buildChain references external service '${svc.id}' without a declaration (${base})`,
        });
      });
    }
  }

  return { ok: errors.length === 0, errors };
}