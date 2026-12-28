// Tide development-mode bindings: Facet memory domains, ability packs, + A2A event reporting.
//
// A mode's `method.bindings` declares which existing Facet capabilities the
// method consumes. This module is intentionally adapter-thin: memory writes
// still go through the mounted fd-memory MCP server, A2A still uses the same
// JSON-RPC `message/send` shape as `facet run`; Tide only resolves the
// declaration, injects precise instructions into the packet prompt, and
// records event delivery outcomes on the packet.

import fs from "node:fs";
import path from "node:path";
import { DOMAIN_KEY_VOCABULARY } from "./pack-memory.js";

export const A2A_EVENTS = Object.freeze([
  "packet_blocked",
  "packet_failed",
  "verify_failed",
  "packet_ready",
  "packet_integrated",
]);

const MAX_TEXT = 1000;
const ABILITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/;
const MAX_ABILITY_ITEMS = 20;
const CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_MEMORY_SCOPE = "{sprintId}/{packetId}";
const DEFAULT_MEMORY_READ = "开始前用 memory_query 检索同键既有结论、约束与历史决策。";
const DEFAULT_MEMORY_WRITE = "结束前用 memory_write_page 写回本次变更摘要、验证证据与阻塞原因。";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeEndpoint(value) {
  const raw = text(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

function normalizeMemory(raw, errors, prefix = "method.bindings.memory") {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} must be an object when provided`);
    return null;
  }
  const keyBy = text(raw.keyBy);
  if (!keyBy) errors.push(`${prefix}.keyBy must be a non-empty string`);
  else if (!DOMAIN_KEY_VOCABULARY.includes(keyBy)) {
    errors.push(`${prefix}.keyBy must be one of ${DOMAIN_KEY_VOCABULARY.join(", ")} (got ${JSON.stringify(keyBy)})`);
  }
  const scope = raw.scope === undefined ? DEFAULT_MEMORY_SCOPE : text(raw.scope);
  if (!scope) errors.push(`${prefix}.scope must be a non-empty string when provided`);
  else if (scope.length > 200) errors.push(`${prefix}.scope is too long (${scope.length} > 200 chars)`);
  const read = raw.read === undefined ? DEFAULT_MEMORY_READ : text(raw.read);
  const write = raw.write === undefined ? DEFAULT_MEMORY_WRITE : text(raw.write);
  if (read.length > MAX_TEXT) errors.push(`${prefix}.read is too long (${read.length} > ${MAX_TEXT} chars)`);
  if (write.length > MAX_TEXT) errors.push(`${prefix}.write is too long (${write.length} > ${MAX_TEXT} chars)`);
  return { keyBy, scope: scope || DEFAULT_MEMORY_SCOPE, read, write };
}

function normalizeA2A(raw, errors, prefix = "method.bindings.a2a") {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} must be an object when provided`);
    return null;
  }
  const channel = raw.channel === undefined ? "tide.sprint" : text(raw.channel);
  if (!CHANNEL_RE.test(channel)) errors.push(`${prefix}.channel must match ${CHANNEL_RE}`);
  let notifyOn = [];
  if (raw.notifyOn !== undefined) {
    if (!Array.isArray(raw.notifyOn)) {
      errors.push(`${prefix}.notifyOn must be an array when provided`);
    } else {
      for (let i = 0; i < raw.notifyOn.length; i += 1) {
        const event = text(raw.notifyOn[i]);
        if (!A2A_EVENTS.includes(event)) {
          errors.push(`${prefix}.notifyOn[${i}] must be one of ${A2A_EVENTS.join(", ")}`);
          continue;
        }
        if (!notifyOn.includes(event)) notifyOn.push(event);
      }
    }
  }
  let endpoint = null;
  if (raw.endpoint !== undefined) {
    endpoint = safeEndpoint(raw.endpoint);
    if (!endpoint) errors.push(`${prefix}.endpoint must be an http(s) URL when provided`);
  }
  let roleEndpoints = null;
  if (raw.roleEndpoints !== undefined) {
    if (!isPlainObject(raw.roleEndpoints)) {
      errors.push(`${prefix}.roleEndpoints must be an object mapping role id to http(s) URL when provided`);
    } else {
      roleEndpoints = {};
      for (const [rawRole, rawUrl] of Object.entries(raw.roleEndpoints)) {
        const roleId = text(rawRole);
        if (!/^[a-z][a-z0-9-]{0,63}$/.test(roleId)) {
          errors.push(`${prefix}.roleEndpoints key must match /^[a-z][a-z0-9-]{0,63}$/ (got ${JSON.stringify(rawRole)})`);
          continue;
        }
        const roleUrl = safeEndpoint(rawUrl);
        if (!roleUrl) {
          errors.push(`${prefix}.roleEndpoints.${roleId} must be an http(s) URL when provided`);
          continue;
        }
        roleEndpoints[roleId] = roleUrl;
      }
    }
  }
  let ownerEndpoints = null;
  if (raw.ownerEndpoints !== undefined) {
    if (!isPlainObject(raw.ownerEndpoints)) {
      errors.push(`${prefix}.ownerEndpoints must be an object mapping owner id to http(s) URL when provided`);
    } else {
      ownerEndpoints = {};
      for (const [rawOwner, rawUrl] of Object.entries(raw.ownerEndpoints)) {
        const ownerId = text(rawOwner);
        if (!ownerId || ownerId.length > 120 || /\s/.test(ownerId)) {
          errors.push(`${prefix}.ownerEndpoints key must be a non-empty owner id without whitespace (max 120 chars, got ${JSON.stringify(rawOwner)})`);
          continue;
        }
        const ownerUrl = safeEndpoint(rawUrl);
        if (!ownerUrl) {
          errors.push(`${prefix}.ownerEndpoints.${ownerId} must be an http(s) URL when provided`);
          continue;
        }
        ownerEndpoints[ownerId.toLowerCase()] = ownerUrl;
      }
    }
  }
  return {
    channel,
    notifyOn,
    ...(endpoint ? { endpoint } : {}),
    ...(roleEndpoints && Object.keys(roleEndpoints).length ? { roleEndpoints } : {}),
    ...(ownerEndpoints && Object.keys(ownerEndpoints).length ? { ownerEndpoints } : {}),
  };
}

function normalizeAbilityList(raw, errors, prefix) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`${prefix} must be an array of pack/skill ids when provided`);
    return [];
  }
  if (raw.length > MAX_ABILITY_ITEMS) errors.push(`${prefix} must contain at most ${MAX_ABILITY_ITEMS} entries`);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const value = text(raw[i]);
    if (!value) {
      errors.push(`${prefix}[${i}] must be a non-empty string`);
      continue;
    }
    if (!ABILITY_ID_RE.test(value)) {
      errors.push(`${prefix}[${i}] must match ${ABILITY_ID_RE} (got ${JSON.stringify(value)})`);
      continue;
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function normalizeAbilities(raw, errors, prefix = "method.bindings.abilities") {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} must be an object when provided`);
    return null;
  }
  const packs = normalizeAbilityList(raw.packs, errors, `${prefix}.packs`);
  const skills = normalizeAbilityList(raw.skills, errors, `${prefix}.skills`);
  const note = raw.note === undefined ? "" : text(raw.note);
  if (note.length > 500) errors.push(`${prefix}.note is too long (${note.length} > 500 chars)`);
  if (!packs.length && !skills.length && !note) {
    errors.push(`${prefix} must declare non-empty packs or skills`);
    return null;
  }
  return { packs, skills, ...(note ? { note } : {}) };
}

/**
 * Validate/normalize `method.bindings`. Kept separate from stages/gates so the
 * method layer and the bindings adapter share one closed vocabulary.
 */
export function normalizeBindings(raw, { errors = [] } = {}) {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push("method.bindings must be an object when provided");
    return null;
  }
  const memory = normalizeMemory(raw.memory, errors);
  const a2a = normalizeA2A(raw.a2a, errors);
  const abilities = normalizeAbilities(raw.abilities, errors);
  if (!memory && !a2a && !abilities) return null;
  return { ...(memory ? { memory } : {}), ...(a2a ? { a2a } : {}), ...(abilities ? { abilities } : {}) };
}

export function summarizeBindings(bindings) {
  if (!bindings || typeof bindings !== "object") return null;
  const memory = bindings.memory
    ? {
      keyBy: bindings.memory.keyBy ?? null,
      scope: bindings.memory.scope ?? null,
      read: bindings.memory.read ?? "",
      write: bindings.memory.write ?? "",
    }
    : null;
  const a2a = bindings.a2a
    ? {
      channel: bindings.a2a.channel ?? null,
      notifyOn: Array.isArray(bindings.a2a.notifyOn) ? [...bindings.a2a.notifyOn] : [],
      ...(bindings.a2a.endpoint ? { endpoint: bindings.a2a.endpoint } : {}),
      ...(bindings.a2a.roleEndpoints && Object.keys(bindings.a2a.roleEndpoints).length ? { roleEndpoints: { ...bindings.a2a.roleEndpoints } } : {}),
      ...(bindings.a2a.ownerEndpoints && Object.keys(bindings.a2a.ownerEndpoints).length ? { ownerEndpoints: { ...bindings.a2a.ownerEndpoints } } : {}),
    }
    : null;
  const abilities = bindings.abilities
    ? {
      packs: Array.isArray(bindings.abilities.packs) ? [...bindings.abilities.packs] : [],
      skills: Array.isArray(bindings.abilities.skills) ? [...bindings.abilities.skills] : [],
      ...(bindings.abilities.note ? { note: bindings.abilities.note } : {}),
    }
    : null;
  if (!memory && !a2a && !abilities) return null;
  return { ...(memory ? { memory } : {}), ...(a2a ? { a2a } : {}), ...(abilities ? { abilities } : {}) };
}

function fillTemplate(template, ctx = {}) {
  return String(template ?? "").replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, key) => {
    const value = ctx[key];
    return value === undefined || value === null || value === "" ? "-" : String(value);
  });
}

/** Resolve the memory coordinate for one packet (or an unplanned sprint). */
export function resolveMemoryBinding(bindings, ctx = {}) {
  const memory = bindings?.memory;
  if (!memory) return null;
  const keyBy = memory.keyBy;
  let keyValue = null;
  if (keyBy === "change") keyValue = ctx.changeId || ctx.change || null;
  else if (keyBy === "wave") keyValue = ctx.wave || ctx.sprintId || null;
  else keyValue = ctx[keyBy] ?? null;
  if (!keyValue) keyValue = ctx.sprintId || ctx.packetId || "-";
  return {
    keyBy,
    keyValue: String(keyValue),
    scope: fillTemplate(memory.scope, ctx),
    read: memory.read,
    write: memory.write,
  };
}

/**
 * Index repository packs and all skills declared by their manifests. Supports
 * both pack-level and skills-only ability bindings without assuming the caller
 * also listed the owning pack. Missing/foreign pack directories are skipped.
 */
export function buildPackInventory(repoRoot) {
  const packs = {};
  const skills = {};
  if (!repoRoot) return { packs, skills };
  let entries = [];
  try { entries = fs.readdirSync(path.join(repoRoot, "packs"), { withFileTypes: true }); } catch { return { packs, skills }; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestFile = path.join(repoRoot, "packs", entry.name, "manifest.json");
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      const names = [];
      for (const skill of Array.isArray(manifest?.skills) ? manifest.skills : []) {
        const name = typeof skill?.name === "string" ? skill.name.trim() : "";
        if (!name) continue;
        names.push(name);
        if (!skills[name]) skills[name] = entry.name;
      }
      packs[entry.name] = names;
    } catch { /* ignore malformed pack */ }
  }
  return { packs, skills };
}

/**
 * Snapshot the declared ability packs/skills for one packet. `repoRoot` or a
 * prebuilt `inventory` lets us inspect `packs/<id>/manifest.json` so missing
 * packs/skills are reported explicitly instead of silently assumed.
 */
export function resolveAbilityBinding(bindings, { repoRoot = null, inventory = null } = {}) {
  const abilities = bindings?.abilities;
  if (!abilities) return null;
  const packs = Array.isArray(abilities.packs) ? abilities.packs : [];
  const skills = Array.isArray(abilities.skills) ? abilities.skills : [];
  const availablePacks = [];
  const missingPacks = [];
  const packSkills = new Set();
  const resolved = Boolean(repoRoot || inventory);
  const inv = inventory ?? buildPackInventory(repoRoot);
  if (resolved) {
    for (const packId of packs) {
      if (Object.hasOwn(inv.packs, packId)) {
        availablePacks.push(packId);
        for (const skill of inv.packs[packId] ?? []) packSkills.add(skill);
      } else {
        missingPacks.push(packId);
      }
    }
  }
  const availableSkills = [];
  const missingSkills = [];
  for (const skill of skills) {
    if (!resolved) {
      availableSkills.push(skill);
      continue;
    }
    if (packSkills.has(skill) || Object.hasOwn(inv.skills, skill)) availableSkills.push(skill);
    else missingSkills.push(skill);
  }
  return {
    packs,
    skills,
    ...(abilities.note ? { note: abilities.note } : {}),
    ...(resolved ? { availablePacks, missingPacks, availableSkills, missingSkills } : {}),
  };
}

/** Prompt lines that make the binding concrete without adding a second tool. */
export function bindingPromptLines(bindings, ctx = {}) {
  if (!bindings || typeof bindings !== "object") return [];
  const lines = [];
  const memory = resolveMemoryBinding(bindings, ctx);
  if (memory) {
    lines.push(
      `Facet 记忆绑定（fd-memory）：先用 memory_query 检索 key_by=${memory.keyBy} / 值=${memory.keyValue} / scope=${memory.scope} 的既有结论；${memory.read} 完成后用 memory_write_page 写回（scope=${memory.scope}${memory.keyBy ? `，metadata.${memory.keyBy}=${memory.keyValue}` : ""}）：${memory.write} 不要写入凭据或机密。`,
    );
  }
  const abilities = bindings.abilities;
  if (abilities) {
    const packs = Array.isArray(abilities.packs) && abilities.packs.length ? `packs=${abilities.packs.join("、")}` : "";
    const skills = Array.isArray(abilities.skills) && abilities.skills.length ? `skills=${abilities.skills.join("、")}` : "";
    const merged = [packs, skills].filter(Boolean).join("；");
    lines.push(
      `Facet 能力装配绑定：${merged || "按 note 执行"}${abilities.note ? `；${abilities.note}` : ""}。执行前按需加载对应 pack/skill 说明；若当前环境缺少该 pack/skill 或所需凭据，必须在结果中明确记录缺失，不得假装可用或伪造验证结果。`,
    );
  }
  const a2a = bindings.a2a;
  if (a2a) {
    const routedRoles = a2a.roleEndpoints && Object.keys(a2a.roleEndpoints).length ? `，责任角色路由：${Object.keys(a2a.roleEndpoints).join("、")}` : "";
    const routedOwners = a2a.ownerEndpoints && Object.keys(a2a.ownerEndpoints).length ? `，人工负责人路由：${Object.keys(a2a.ownerEndpoints).join("、")}` : "";
    lines.push(
      `A2A 事件绑定：channel=${a2a.channel}${a2a.notifyOn?.length ? `，运行时上报事件：${a2a.notifyOn.join("、")}` : ""}${routedOwners}${routedRoles}；遇到阻塞或验证失败时如实写入结果，平台会按绑定上报。`,
    );
  }
  return lines;
}

function resolveEventEndpoint(binding, { env = process.env, role = null, owner = null } = {}) {
  const roleId = typeof role === "string" ? role.trim() : "";
  const rawOwner = typeof owner === "string" ? owner.trim() : "";
  const ownerId = rawOwner ? rawOwner.toLowerCase() : null;
  if (ownerId) {
    const ownerUrl = safeEndpoint(binding?.ownerEndpoints?.[ownerId]);
    if (ownerUrl) return { endpoint: ownerUrl, routedBy: "owner", ownerId, roleId: roleId || null };
  }
  if (roleId) {
    const roleUrl = safeEndpoint(binding?.roleEndpoints?.[roleId]);
    if (roleUrl) return { endpoint: roleUrl, routedBy: "role", ownerId, roleId };
  }
  const explicit = safeEndpoint(binding?.endpoint);
  if (explicit) return { endpoint: explicit, routedBy: "binding", ownerId, roleId: roleId || null };
  const generic = safeEndpoint(env?.FACET_A2A_ENDPOINT);
  if (generic) return { endpoint: generic, routedBy: "env:default", ownerId, roleId: roleId || null };
  const channel = String(binding?.channel ?? "").trim();
  if (channel) {
    const envKey = `FACET_A2A_ENDPOINT_${channel.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
    const byChannel = safeEndpoint(env?.[envKey]);
    if (byChannel) return { endpoint: byChannel, routedBy: "env:channel", ownerId, roleId: roleId || null };
  }
  return { endpoint: null, routedBy: null, ownerId, roleId: roleId || null };
}

function a2aTextOf(result) {
  if (!result || typeof result !== "object") return "";
  const parts = Array.isArray(result.parts) ? result.parts : [];
  return parts.filter((p) => typeof p?.text === "string").map((p) => p.text).join("").trim();
}

/**
 * Best-effort A2A event notification. Never throws and never blocks packet
 * completion on transport failure; the outcome is returned for persistence.
 */
const A2A_RECEIPT_STATUSES = new Set(["accepted", "in_progress", "done", "rejected"]);

// Structured acknowledgement contract carried in the text part of a JSON-RPC
// result: { schema: "tide-a2a-receipt/1", ackId?, status?, assignee?, note?, at? }.
export function parseA2AReceipt(result) {
  const raw = a2aTextOf(result).trim();
  if (!raw) return null;
  let doc = null;
  try { doc = JSON.parse(raw); } catch { return null; }
  const candidate = doc && typeof doc === "object" && doc.receipt && typeof doc.receipt === "object" ? doc.receipt : doc;
  if (!candidate || typeof candidate !== "object" || candidate.schema !== "tide-a2a-receipt/1") return null;
  const status = A2A_RECEIPT_STATUSES.has(String(candidate.status ?? "")) ? String(candidate.status) : "accepted";
  return {
    schema: "tide-a2a-receipt/1",
    ...(candidate.ackId ? { ackId: String(candidate.ackId).slice(0, 120) } : {}),
    status,
    ...(candidate.assignee ? { assignee: String(candidate.assignee).slice(0, 120) } : {}),
    ...(candidate.note ? { note: String(candidate.note).slice(0, 300) } : {}),
    ...(candidate.at ? { at: String(candidate.at).slice(0, 80) } : {}),
  };
}

export async function maybeNotifyA2A({
  bindings,
  event,
  payload = {},
  role = null,
  owner = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  retries = 0,
  retryDelayMs = 0,
  sleepImpl = null,
} = {}) {
  const binding = bindings?.a2a;
  if (!binding) return null;
  const effectiveRole = role ?? payload?.stageRole ?? null;
  const effectiveOwner = owner ?? payload?.owner ?? payload?.ownership?.assignee ?? null;
  if (!event || !Array.isArray(binding.notifyOn) || !binding.notifyOn.includes(event)) {
    return {
      event,
      skipped: true,
      reason: "event_not_subscribed",
      routedBy: null,
      roleId: effectiveRole || null,
      owner: typeof effectiveOwner === "string" && effectiveOwner.trim() ? effectiveOwner.trim() : null,
    };
  }
  const route = resolveEventEndpoint(binding, { env, role: effectiveRole, owner: effectiveOwner });
  const endpoint = route.endpoint;
  const routing = { routedBy: route.routedBy, roleId: route.roleId, owner: route.ownerId ?? null };
  if (!endpoint) return { event, skipped: true, reason: "no_endpoint", ...routing };
  if (typeof fetchImpl !== "function") return { event, skipped: true, reason: "no_fetch", ...routing };
  const body = {
    jsonrpc: "2.0",
    id: `tide-sprint-${Date.now().toString(36)}`,
    method: "message/send",
    params: {
      message: {
        role: "user",
        message_id: `m-tide-${Date.now().toString(36)}`,
        parts: [{ kind: "text", text: JSON.stringify({ channel: binding.channel, event, ...(route.ownerId ? { owner: route.ownerId } : {}), ...payload }) }],
      },
    },
  };
  const maxRetries = Math.max(0, Math.min(5, Math.trunc(Number(retries) || 0)));
  const delayMs = Math.max(0, Math.min(10000, Math.trunc(Number(retryDelayMs) || 0)));
  const wait = typeof sleepImpl === "function" ? sleepImpl : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const maxAttempts = 1 + maxRetries;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(`${endpoint.replace(/\/+$/, "")}/`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined,
      });
      const raw = await res.text();
      let doc = null;
      try { doc = JSON.parse(raw); } catch { /* keep raw */ }
      if (!res.ok || doc?.error) {
        const failure = {
          event,
          ok: false,
          status: res.status,
          endpoint,
          ...routing,
          error: doc?.error?.message ? String(doc.error.message).slice(0, 300) : raw.slice(0, 300),
          at: Date.now(),
          transportAttempts: attempt,
        };
        const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= maxAttempts) return failure;
      } else {
        const receipt = parseA2AReceipt(doc?.result);
        return {
          event,
          ok: true,
          status: res.status,
          endpoint,
          ...routing,
          reply: a2aTextOf(doc?.result).slice(0, 300),
          ...(receipt ? { receipt } : {}),
          at: Date.now(),
          transportAttempts: attempt,
        };
      }
    } catch (err) {
      const failure = {
        event,
        ok: false,
        endpoint,
        ...routing,
        error: String(err?.message ?? err).slice(0, 300),
        at: Date.now(),
        transportAttempts: attempt,
      };
      if (attempt >= maxAttempts) return failure;
    }
    if (attempt < maxAttempts && delayMs > 0) await wait(delayMs * attempt);
  }
  return { event, ok: false, endpoint, ...routing, error: "a2a_retry_exhausted", at: Date.now(), transportAttempts: maxAttempts };
}

export default {
  A2A_EVENTS,
  normalizeBindings,
  summarizeBindings,
  resolveMemoryBinding,
  resolveAbilityBinding,
  bindingPromptLines,
  maybeNotifyA2A,
};