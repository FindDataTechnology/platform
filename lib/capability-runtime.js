// ── Persistent capability + memory layers, assembled into an ephemeral runtime ──
//
// User framing (2026-12-26): skills, MCP, APIs, RBAC, knowledge bases … are all
// *capabilities*. The capability layer and the memory layer are the persistent
// layers; an agent runtime is an ephemeral sandbox assembled from them for one
// goal/round. Nothing in the runtime invents capability or memory state — it
// mounts a verified capability-set/1 snapshot plus a memory context pack, and
// records the exact assembly (digest) so a later round or restart can rebuild
// or audit it.
//
// Pure module: zero IO. Persistence lives in harness-layer-store.js; HTTP/CLI
// live in facet/harness-routes.js and facet/cli/spec-commands.mjs.

import { createHash } from "node:crypto";
import { verifyCapabilitySetSnapshot, CAPABILITY_SET_SCHEMA } from "../packages/facet-kernel/src/capability-assembly.js";

export const RUNTIME_ASSEMBLY_SCHEMA = "runtime-assembly/1";
export const RUNTIME_MODE = "ephemeral-sandbox";
export const PERSISTENT_LAYERS = Object.freeze(["capability", "memory"]);
export const SANDBOX_BOUNDARY = Object.freeze({
  workspaceWrites: "task-cwd-only",
  hostWrites: "forbidden",
  secrets: "by-reference",
  network: "declared-capabilities-only",
  persistentState: PERSISTENT_LAYERS,
  teardown: "session-stop-clears-process",
});

export class RuntimeAssemblyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "RuntimeAssemblyError";
    this.code = code;
    if (details && Object.keys(details).length) this.details = details;
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const s = text(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(value) {
  return `sha256:${createHash("sha256").update(stableStringify(value)).digest("hex")}`;
}

export function normalizeMemoryLayer(memory) {
  if (!memory || !isPlainObject(memory)) {
    return {
      persistent: true,
      attached: false,
      address: null,
      scope: null,
      packVersion: null,
      role: null,
      harness: null,
      entryIds: [],
      narrativeIds: [],
      citationRefs: [],
      note: "no_memory_attached",
    };
  }
  const address = isPlainObject(memory.address)
    ? text(memory.address.key ?? memory.address.addressKey) || null
    : text(memory.address ?? memory.addressKey) || null;
  const citations = Array.isArray(memory.citations) ? memory.citations : [];
  const entryIds = uniqueStrings([
    ...citations.map((c) => c?.entryId ?? c?.entry_id ?? null),
    ...(Array.isArray(memory.entryIds) ? memory.entryIds : []),
    ...(Array.isArray(memory.entries) ? memory.entries.map((e) => e?.entryId ?? e?.id ?? null) : []),
  ]);
  const narrativeIds = uniqueStrings([
    ...(Array.isArray(memory.narratives) ? memory.narratives.map((n) => n?.narrativeId ?? n?.id ?? null) : []),
    ...(Array.isArray(memory.narrativeIds) ? memory.narrativeIds : []),
  ]);
  const citationRefs = uniqueStrings([
    ...citations.map((c) => c?.ref ?? null),
    ...(Array.isArray(memory.citationRefs) ? memory.citationRefs : []),
  ]);
  const scope = isPlainObject(memory.address)
    ? text(memory.address.scope) || null
    : text(memory.scope) || null;
  return {
    persistent: true,
    attached: true,
    address,
    scope,
    packVersion: text(memory.version ?? memory.packVersion) || null,
    role: text(memory.role) || null,
    harness: isPlainObject(memory.harness) ? text(memory.harness.harness) || null : text(memory.harness) || null,
    entryIds,
    narrativeIds,
    citationRefs,
    ...(memory.schema ? { schema: text(memory.schema) } : {}),
    note: entryIds.length > 0 ? "memory_pack_attached" : "memory_pack_empty",
  };
}

function catalogIndex(catalog) {
  const map = new Map();
  for (const atom of Array.isArray(catalog) ? catalog : []) {
    if (!isPlainObject(atom) || typeof atom.id !== "string" || !atom.id) continue;
    map.set(atom.id, atom);
  }
  return map;
}

function assertPermissions(selected, catalogById, permissions) {
  if (catalogById.size === 0) return;
  const granted = new Set((Array.isArray(permissions) ? permissions : []).map(String));
  const grantAll = granted.has("*");
  for (const item of selected) {
    const atom = catalogById.get(item.id);
    const needed = Array.isArray(atom?.permissions) ? atom.permissions : [];
    if (!needed.length) continue;
    const missing = grantAll ? [] : needed.filter((p) => !granted.has(String(p)));
    if (missing.length > 0) {
      throw new RuntimeAssemblyError(
        "RUNTIME_PERMISSION_DENIED",
        `capability '${item.id}' needs permission(s) not granted to this runtime: ${missing.join(", ")}`,
        { id: item.id, missing },
      );
    }
  }
}

function mountItems(selected, catalogById) {
  const mounted = { skills: [], mcp: [], apis: [], rbac: [], knowledge: [], tools: [] };
  const bucketFor = { skill: "skills", mcp: "mcp", api: "apis", rbac: "rbac", knowledge: "knowledge", tool: "tools" };
  for (const item of selected) {
    const bucket = bucketFor[item.kind] ?? "tools";
    const atom = catalogById.get(item.id);
    const entry = { id: item.id, ref: item.ref, summary: item.summary ?? "", why: item.why ?? null };
    if (atom?.binding) entry.binding = atom.binding;
    if (Array.isArray(atom?.permissions) && atom.permissions.length) entry.permissions = [...atom.permissions];
    mounted[bucket].push(entry);
  }
  return mounted;
}

/**
 * Build one runtime assembly. Fail-closed on a tampered capability snapshot or
 * on missing permissions when the full catalog is supplied.
 */
export function buildRuntimeAssembly({
  goal,
  role = null,
  capabilitySet,
  catalog = null,
  memory = null,
  memoryPack = null,
  permissions = [],
  sandbox = {},
  session = {},
  tenantId = "default",
  projectId = "default",
  changeId = null,
  taskId = null,
  createdAt = null,
} = {}) {
  const goalText = text(goal);
  if (!goalText) throw new RuntimeAssemblyError("RUNTIME_GOAL_REQUIRED", "runtime assembly needs a non-empty goal");
  if (!isPlainObject(capabilitySet)) {
    throw new RuntimeAssemblyError("CAPABILITY_SET_REQUIRED", "runtime assembly needs a capability-set/1 snapshot");
  }
  const verified = verifyCapabilitySetSnapshot(capabilitySet);
  if (!verified.ok) {
    throw new RuntimeAssemblyError("CAPABILITY_SET_INVALID", `capability-set snapshot failed verification: ${verified.errors.join("; ")}`, { errors: verified.errors });
  }
  if (capabilitySet.goal !== goalText) {
    throw new RuntimeAssemblyError("RUNTIME_GOAL_MISMATCH", `capability-set goal '${capabilitySet.goal}' does not match runtime goal '${goalText}'`);
  }
  const catalogById = catalogIndex(catalog);
  assertPermissions(capabilitySet.selected, catalogById, permissions);
  const mounted = mountItems(capabilitySet.selected, catalogById);
  const byKind = {};
  for (const item of capabilitySet.selected) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  const memorySource = memoryPack ?? memory;
  const memoryLayer = normalizeMemoryLayer(memorySource);
  const boundary = { ...SANDBOX_BOUNDARY, ...(isPlainObject(sandbox) ? sandbox : {}) };
  const sessionLayer = {
    key: text(session?.key) || null,
    resumable: session?.resumable !== false,
    contextCarry: text(session?.contextCarry) || "native-session-load-first",
    recovery: text(session?.recovery) || "restart-and-reattach-same-session",
    ...(Number.isInteger(session?.maxAttempts) && session.maxAttempts > 0 ? { maxAttempts: session.maxAttempts } : {}),
  };
  const core = {
    schema: RUNTIME_ASSEMBLY_SCHEMA,
    goal: goalText,
    role: text(role) || null,
    tenantId: text(tenantId) || "default",
    projectId: text(projectId) || "default",
    changeId: text(changeId) || null,
    taskId: text(taskId) || null,
    persistentLayers: {
      capability: {
        persistent: true,
        source: capabilitySet.schema ?? CAPABILITY_SET_SCHEMA,
        digest: capabilitySet.digest,
        catalogDigest: capabilitySet.catalogDigest ?? null,
        selected: capabilitySet.selected.length,
        byKind,
        budget: capabilitySet.budget ?? null,
      },
      memory: memoryLayer,
    },
    runtime: {
      mode: RUNTIME_MODE,
      boundary,
      mounted,
      memory: { read: true, writeback: "receipt-required", persistent: true },
      session: sessionLayer,
    },
    capabilitySet,
    ...(memorySource && isPlainObject(memorySource) && memorySource.schema ? { memoryPack: memorySource } : {}),
  };
  const digest = sha256(core);
  return {
    ...core,
    assemblyId: `asm:${digest.slice("sha256:".length, "sha256:".length + 16)}`,
    digest,
    createdAt: createdAt ?? null,
  };
}

export function verifyRuntimeAssembly(assembly) {
  const errors = [];
  if (!isPlainObject(assembly)) return { ok: false, errors: ["runtime assembly must be an object"] };
  if (assembly.schema !== RUNTIME_ASSEMBLY_SCHEMA) errors.push(`schema must be '${RUNTIME_ASSEMBLY_SCHEMA}'`);
  if (!text(assembly.goal)) errors.push("goal must be a non-empty string");
  if (typeof assembly.digest !== "string" || !assembly.digest.startsWith("sha256:")) errors.push("digest must be a sha256: string");
  const cs = verifyCapabilitySetSnapshot(assembly.capabilitySet);
  if (!cs.ok) errors.push(...cs.errors.map((e) => `capabilitySet: ${e}`));
  if (errors.length === 0) {
    const { assemblyId: _id, digest, createdAt: _c, ...core } = assembly;
    const expected = sha256(core);
    if (expected !== digest) errors.push("digest does not match its contents");
    if (assembly.assemblyId !== `asm:${digest.slice("sha256:".length, "sha256:".length + 16)}`) errors.push("assemblyId does not derive from digest");
  }
  return { ok: errors.length === 0, errors };
}

export function runtimeAssemblySummary(assembly) {
  if (!isPlainObject(assembly)) return null;
  const mounted = assembly.runtime?.mounted ?? {};
  return {
    assemblyId: assembly.assemblyId ?? null,
    digest: assembly.digest ?? null,
    schema: assembly.schema ?? null,
    goal: assembly.goal ?? null,
    role: assembly.role ?? null,
    mode: assembly.runtime?.mode ?? null,
    capabilityDigest: assembly.persistentLayers?.capability?.digest ?? null,
    capabilityCount: assembly.persistentLayers?.capability?.selected ?? 0,
    byKind: assembly.persistentLayers?.capability?.byKind ?? {},
    mountedCounts: Object.fromEntries(Object.entries(mounted).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
    memoryAddress: assembly.persistentLayers?.memory?.address ?? null,
    memoryEntries: assembly.persistentLayers?.memory?.entryIds?.length ?? 0,
    sessionKey: assembly.runtime?.session?.key ?? null,
    resumable: assembly.runtime?.session?.resumable === true,
    boundary: assembly.runtime?.boundary ?? null,
  };
}

/**
 * Prompt section injected into a work session so the agent can see the exact
 * persistent layers and sandbox boundary it was assembled with.
 */
export function renderRuntimeAssemblyMarkdown(assembly) {
  if (!assembly || assembly.schema !== RUNTIME_ASSEMBLY_SCHEMA) return "";
  const summary = runtimeAssemblySummary(assembly);
  const layers = assembly.persistentLayers ?? {};
  const mem = layers.memory ?? {};
  const mounted = assembly.runtime?.mounted ?? {};
  const list = (items) => (Array.isArray(items) && items.length ? items.map((x) => `\`${x.id}\` (${x.ref})`).join("、") : "（无）");
  const lines = [
    "## 运行时装配（runtime-assembly/1 · 能力层 + 记忆层持久化，运行时沙箱）",
    "",
    `- assembly：${summary.assemblyId} · digest ${summary.digest}`,
    `- 目标：${summary.goal}${summary.role ? ` · 角色：${summary.role}` : ""}`,
    `- 持久层 capability：${summary.capabilityCount} 项（${Object.entries(summary.byKind).map(([k, v]) => `${k}=${v}`).join(" ") || "无"}） · snapshot ${summary.capabilityDigest}`,
    `- 持久层 memory：${mem.attached ? `地址 ${mem.address ?? "?"} · ${mem.entryIds?.length ?? 0} 条记忆 · version ${mem.packVersion ?? "?"}` : "未挂载（no_memory_attached）"}`,
    `- 运行时沙箱：mode=${summary.mode} · 只写工作目录=${assembly.runtime?.boundary?.workspaceWrites === "task-cwd-only"} · 宿主写入=${assembly.runtime?.boundary?.hostWrites ?? "?"} · 网络=${assembly.runtime?.boundary?.network ?? "?"} · 密钥=${assembly.runtime?.boundary?.secrets ?? "?"}`,
    `- 可恢复会话：key=${summary.sessionKey ?? "（无）"} · resumable=${summary.resumable} · contextCarry=${assembly.runtime?.session?.contextCarry ?? "?"}`,
    `- 已组装能力：skills=${(mounted.skills ?? []).length} mcp=${(mounted.mcp ?? []).length} api=${(mounted.apis ?? []).length} rbac=${(mounted.rbac ?? []).length} knowledge=${(mounted.knowledge ?? []).length} tool=${(mounted.tools ?? []).length}`,
    `- 能力明细：${list(assembly.capabilitySet?.selected ?? [])}`,
    "- 约束：运行时是临时沙箱；跨轮次/跨重启需要保留的东西必须落在 capability 层或 memory 层（记忆写回走回执），不得假定沙箱内文件会留下。",
  ];
  return lines.join("\n");
}