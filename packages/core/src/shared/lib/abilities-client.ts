// Client for the versioned ability registry (`/api/abilities`, schema
// `ability-catalog/2`). The legacy `/api/ability-catalog` projection stays in
// `domainsRender.ts`; this module is the source of truth for versioned
// delivery objects shown on the ability catalog and ACP chat surfaces.

import type { LocalizedFieldMap } from "./localizedContent";

export interface VersionedAbilitySurfaceCounts {
  contract: number;
  toolkit: number;
  components: number;
  dashboards: number;
  tools: number;
  widgets: number;
}

export interface VersionedAbilitySummary {
  id: string;
  name: string;
  description: string;
  i18n?: LocalizedFieldMap | null;
  owner: string | null;
  domain: string | null;
  latestVersion: string;
  stableVersion: string | null;
  digest: string;
  deprecated: boolean;
  createdAt: string;
  updatedAt: string;
  /** Declared composable delivery surfaces (contract / toolkit / components / dashboards). */
  surfaces?: string[];
  surfaceCounts?: VersionedAbilitySurfaceCounts;
  /** Optional human-view hint copied from the manifest (never replaces machine semantics). */
  presentation?: Record<string, unknown>;
}

export interface VersionedAbilityVersionRef {
  version: string;
  digest: string;
  publishedAt: string;
  lifecycle?: VersionedAbilityLifecycleStatus;
  replacedBy?: VersionedAbilityReplacedBy | string | null;
}

export type VersionedAbilityLifecycleStatus = "active" | "deprecated" | "archived" | "retired";

export interface VersionedAbilityReplacedBy {
  abilityId: string;
  version: string;
}

export interface VersionedAbilityLifecycle {
  status: VersionedAbilityLifecycleStatus;
  replacedBy: VersionedAbilityReplacedBy | string | null;
  reason: string | null;
  at: string | null;
  relationId: string | null;
}

export interface SetVersionLifecycleInput {
  status: Exclude<VersionedAbilityLifecycleStatus, "active">;
  replacedBy?: VersionedAbilityReplacedBy | string | null;
  reason?: string;
}

export interface SetVersionLifecycleResult {
  lifecycle: VersionedAbilityLifecycle;
  ability: VersionedAbilityDetail | null;
}

export interface VersionedAbilityManifest {
  schema?: string;
  id?: string;
  version?: string;
  name?: string;
  description?: string;
  i18n?: LocalizedFieldMap | null;
  contract?: Record<string, unknown> | null;
  skills?: unknown[];
  mcpServers?: unknown[];
  permissions?: unknown;
  toolkit?: unknown[];
  components?: unknown[];
  dashboards?: unknown[];
  host_mount?: Record<string, unknown>;
  summary?: string;
  domain?: string;
  [key: string]: unknown;
}

export interface VersionedAbilityDetail extends VersionedAbilitySummary {
  channels: Record<string, string>;
  version: string;
  publishedAt: string;
  publishedBy: string | null;
  lifecycle?: VersionedAbilityLifecycleStatus;
  replacedBy?: VersionedAbilityReplacedBy | string | null;
  manifest: VersionedAbilityManifest | null;
  versions: VersionedAbilityVersionRef[];
}

export interface VersionedAbilityRelationEndpoint {
  abilityId: string;
  version: string;
  digest: string;
}

export interface VersionedAbilityRelation {
  id: string;
  from: VersionedAbilityRelationEndpoint;
  to: VersionedAbilityRelationEndpoint | null;
  relation: string;
  reason: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface VersionedAbilityChannelEvent {
  id: string;
  abilityId: string;
  channel: string;
  fromVersion: string | null;
  toVersion: string;
  reason: string | null;
  actor: string | null;
  at: string;
}

export interface VersionedAbilityMountAbility {
  id: string;
  version: string;
  digest: string;
}

export interface VersionedAbilityStaleMountAbility {
  id: string;
  mountedVersion: string;
  currentStableVersion: string;
}

export interface VersionedAbilityMount {
  mountId: string;
  agentId: string | null;
  mode: string;
  digest: string;
  mountedAt: string;
  lastRefreshedAt: string | null;
  updatedAt: string;
  abilities: VersionedAbilityMountAbility[];
  stale?: boolean;
  staleAbilities?: VersionedAbilityStaleMountAbility[];
}

export interface VersionedAbilityMountsQuery {
  abilityId?: string;
  agentId?: string;
  mode?: string;
  version?: string;
  limit?: number;
  offset?: number;
}

export interface VersionedAbilityMountRefreshResult {
  total: number;
  changed: number;
  unchanged: number;
  retained: number;
  failed: Array<{ mountId: string; error: string }>;
  results: Array<{
    mountId: string;
    changed: boolean;
    retained?: boolean;
    previousDigest?: string;
    digest?: string;
    error?: string;
  }>;
}

export interface VersionedAbilityDiffWarning {
  code: string;
  message: string;
}

export interface VersionedAbilityMcpServerSummary {
  registryName: string;
  allowTools: string[];
  required: boolean;
}

export interface VersionedAbilityMcpChange {
  registryName: string;
  allowToolsAdded: string[];
  allowToolsRemoved: string[];
  requiredFrom: boolean;
  requiredTo: boolean;
}

export interface VersionedAbilityDiff {
  schema: string;
  abilityId: string | null;
  fromVersion: string | null;
  toVersion: string | null;
  bump: string;
  changed: boolean;
  breaking: {
    declared: boolean;
    previouslyDeclared: boolean;
    semverMajor: boolean;
    notes: string | null;
  };
  contract: {
    changed: boolean;
    fields: Array<{ field: string; from: unknown; to: unknown }>;
  };
  skills: {
    added: string[];
    removed: string[];
    changed: string[];
    unchangedCount: number;
  };
  mcpServers: {
    added: VersionedAbilityMcpServerSummary[];
    removed: VersionedAbilityMcpServerSummary[];
    changed: VersionedAbilityMcpChange[];
    unchangedCount: number;
  };
  permissions: { added: string[]; removed: string[] };
  metadata: { changedFields: string[] };
  changedSections?: Record<string, boolean>;
  warnings: VersionedAbilityDiffWarning[];
}

export interface VersionedAbilityMountImpactEntry {
  mountId: string;
  agentId: string | null;
  mode: string;
  before: { version: string | null; digest: string | null };
  after?: { version: string | null; digest: string | null };
  digestChanged?: boolean;
  errors?: Array<{ abilityId?: string; error?: string; range?: string; lifecycle?: { status?: string; replacedBy?: unknown } }>;
}

export interface VersionedAbilityChannelImpact {
  schema: string;
  abilityId: string;
  channel: string;
  fromVersion: string | null;
  toVersion: string;
  unchanged: boolean;
  mounts: {
    totalConsumers: number;
    affectedCount: number;
    unchangedCount: number;
    blockedCount: number;
    affected: VersionedAbilityMountImpactEntry[];
    blocked: VersionedAbilityMountImpactEntry[];
  };
}

export interface VersionedAbilityStats {
  abilities: {
    total: number;
    deprecated: number;
    byDomain: Record<string, number>;
  };
  versions: {
    total: number;
  };
  channels: {
    total: number;
    byChannel: Record<string, number>;
  };
  mounts: {
    total: number;
    resident: number;
    spawn: number;
    stale?: number;
    byAbility: Array<{ id: string; mounts: number }>;
  };
  mountEvents?: {
    total: number;
    byKind: Record<string, number>;
  };
  executions: {
    total: number;
    last30d: number;
    byHarness: Record<string, number>;
  };
  contract?: {
    events: number;
    ok: number;
    blocked: number;
    violations: number;
    byCode: Record<string, number>;
  };
  grants?: {
    total: number;
    byScope: Record<string, number>;
  };
  channelEvents: number;
  relations: number;
}

export interface VersionedAbilityGrant {
  scopeType: "agent" | "pack";
  scopeId: string;
  permissions: string[];
  updatedAt: string;
  updatedBy: string | null;
}

export interface VersionedAbilityContractEvent {
  id: string;
  mountId: string | null;
  agentId: string | null;
  sessionId: string | null;
  taskId: string | null;
  harness: string | null;
  mode: string | null;
  digest: string | null;
  abilities: string[];
  abilityEntries?: Array<{ id: string; version: string | null; digest: string | null }>;
  contract: (Record<string, unknown> & { grantedPermissionsSource?: string }) | null;
  ok: boolean;
  violations: Array<Record<string, unknown>>;
  error: string | null;
  createdAt: string;
}

export interface VersionedAbilityCatalogResponse {
  schema?: string;
  count?: number;
  abilities: VersionedAbilitySummary[];
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init, headers: { accept: "application/json", ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`.trim();
    try {
      const body = (await res.json()) as {
        message?: string;
        error?: string | { message?: string };
        errors?: Array<{ error?: string; message?: string }>;
      };
      const nested = typeof body.error === "object" && body.error ? body.error.message : "";
      const list = Array.isArray(body.errors)
        ? body.errors.map((entry) => entry?.error || entry?.message || "").filter(Boolean).join("; ")
        : "";
      message = body.message || (typeof body.error === "string" ? body.error : nested) || list || message;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export async function getVersionedAbilityDiff(
  id: string,
  from: string,
  to: string,
): Promise<VersionedAbilityDiff> {
  const params = new URLSearchParams({ from, to });
  const data = await getJson<{ ok?: boolean; diff: VersionedAbilityDiff }>(
    `/api/abilities/${encodeURIComponent(id)}/diff?${params.toString()}`,
  );
  return data.diff;
}

export async function getVersionedAbilityChannelImpact(
  id: string,
  channel: string,
  version: string,
): Promise<{ impact: VersionedAbilityChannelImpact; diff: VersionedAbilityDiff | null }> {
  const params = new URLSearchParams({ version });
  const data = await getJson<{
    ok?: boolean;
    impact: VersionedAbilityChannelImpact;
    diff?: VersionedAbilityDiff | null;
  }>(`/api/abilities/${encodeURIComponent(id)}/channels/${encodeURIComponent(channel)}/impact?${params.toString()}`);
  return { impact: data.impact, diff: data.diff ?? null };
}

export interface VersionedAbilityHealthContract {
  events: number;
  window: number;
  windowOk?: number;
  windowBlocked?: number;
  windowViolations?: number;
  ok: number;
  blocked: number;
  violations: number;
  byCode: Record<string, number>;
  okRate: number | null;
  blockedRate: number | null;
  windowOkRate?: number | null;
  windowBlockedRate?: number | null;
  windowViolationRate?: number | null;
  lastAt: string | null;
}

export interface VersionedAbilityHealthOutcomeMetric {
  observed: number;
  total: number;
  avg: number | null;
}

export interface VersionedAbilityHealthOutcomes {
  total: number;
  withOutcome: number;
  success: number;
  failed: number;
  cancelled: number;
  unknown: number;
  durationMs: VersionedAbilityHealthOutcomeMetric;
  tokens: VersionedAbilityHealthOutcomeMetric;
  costUsd: VersionedAbilityHealthOutcomeMetric;
  turns: VersionedAbilityHealthOutcomeMetric;
  successRate: number | null;
  failureRate: number | null;
  lastAt: string | null;
}

export interface VersionedAbilityHealthVersion {
  version: string;
  digest: string | null;
  publishedAt: string | null;
  lifecycle: string;
  replacedBy: unknown;
  channels: string[];
  mounts: { total: number; resident: number; spawn: number };
  executions: { total: number; window: number; lastAt: string | null };
  outcomes: VersionedAbilityHealthOutcomes;
  contract: VersionedAbilityHealthContract;
}

export interface VersionedAbilityRollout {
  schema: string;
  abilityId: string;
  channel: string;
  version: string;
  baselineVersion: string;
  percentage: number;
  updatedAt: string;
  updatedBy: string | null;
}

export interface VersionedAbilityPromotionBlocker {
  code: string;
  message: string;
  have?: number;
  require?: number;
  value?: number;
  threshold?: number;
}

export interface VersionedAbilityPromotionEvaluation {
  schema: string;
  abilityId: string;
  channel: string;
  fromVersion: string | null;
  toVersion: string | null;
  decision: "allow" | "confirmation_required" | "blocked";
  blockers: VersionedAbilityPromotionBlocker[];
  highRisk: Array<{ code: string; message: string }>;
  requiresConfirmation: boolean;
  signals: Record<string, number | null>;
}

export interface VersionedAbilityHealth {
  schema: string;
  abilityId: string;
  generatedAt: string;
  windowDays: number;
  stableVersion: string | null;
  latestVersion: string | null;
  channels: Record<string, string>;
  versions: VersionedAbilityHealthVersion[];
  mounts: {
    total: number;
    resident: number;
    spawn: number;
    stale: number;
    byVersion: Record<string, number>;
  };
  executions: {
    total: number;
    window: number;
    lastAt: string | null;
    byHarness: Record<string, number>;
    byVersion: Record<string, number>;
  };
  outcomes: VersionedAbilityHealthOutcomes;
  contract: VersionedAbilityHealthContract & { unattributed: number };
  lastActivityAt: string | null;
}

export async function listVersionedAbilities(): Promise<VersionedAbilitySummary[]> {
  const data = await getJson<VersionedAbilityCatalogResponse>("/api/abilities");
  return Array.isArray(data.abilities) ? data.abilities : [];
}

export async function getVersionedAbilityStats(): Promise<VersionedAbilityStats> {
  const data = await getJson<{ ok?: boolean; stats: VersionedAbilityStats }>("/api/abilities/stats");
  return data.stats;
}

export async function getVersionedAbilityHealth(
  id: string,
  options: { windowDays?: number; now?: string } = {},
): Promise<VersionedAbilityHealth> {
  const params = new URLSearchParams();
  if (options.windowDays != null) params.set("windowDays", String(options.windowDays));
  if (options.now) params.set("now", options.now);
  const query = params.toString();
  const data = await getJson<{ ok?: boolean; health: VersionedAbilityHealth }>(
    `/api/abilities/${encodeURIComponent(id)}/health${query ? `?${query}` : ""}`,
  );
  return data.health;
}

export async function listVersionedAbilityGrants(): Promise<VersionedAbilityGrant[]> {
  const data = await getJson<{ ok?: boolean; grants?: VersionedAbilityGrant[] }>("/api/abilities/grants");
  return Array.isArray(data.grants) ? data.grants : [];
}

export async function setVersionedAbilityGrant(input: {
  agentId?: string;
  packId?: string;
  permissions: string[];
}): Promise<VersionedAbilityGrant> {
  const data = await getJson<{ ok?: boolean; grant: VersionedAbilityGrant }>("/api/abilities/grants", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return data.grant;
}

export async function listVersionedAbilityContractEvents(
  query: { abilityId?: string; version?: string; ok?: boolean; code?: string; mountId?: string; limit?: number } = {},
): Promise<VersionedAbilityContractEvent[]> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value));
  }
  const data = await getJson<{ ok?: boolean; events?: VersionedAbilityContractEvent[] }>(
    `/api/abilities/contract-events?${params.toString()}`,
  );
  return Array.isArray(data.events) ? data.events : [];
}

export interface VersionedAbilityPackConsumer {
  packId: string;
  name: string;
  range?: string;
}

export async function listVersionedAbilityPackConsumers(id: string): Promise<VersionedAbilityPackConsumer[]> {
  const data = await getJson<{ ok?: boolean; consumers?: VersionedAbilityPackConsumer[] }>(
    `/api/abilities/${encodeURIComponent(id)}/consumers`,
  );
  return Array.isArray(data.consumers) ? data.consumers : [];
}

export async function getVersionedAbility(id: string, version?: string): Promise<VersionedAbilityDetail> {
  const query = version ? `?version=${encodeURIComponent(version)}` : "";
  const data = await getJson<{ ok?: boolean; ability: VersionedAbilityDetail }>(
    `/api/abilities/${encodeURIComponent(id)}${query}`,
  );
  return data.ability;
}

export async function listVersionedAbilityRelations(abilityId: string): Promise<VersionedAbilityRelation[]> {
  const data = await getJson<{ ok?: boolean; relations?: VersionedAbilityRelation[] }>(
    `/api/abilities/relations?abilityId=${encodeURIComponent(abilityId)}`,
  );
  return Array.isArray(data.relations) ? data.relations : [];
}

export async function listVersionedAbilityChannelEvents(abilityId: string): Promise<VersionedAbilityChannelEvent[]> {
  const data = await getJson<{ ok?: boolean; events?: VersionedAbilityChannelEvent[] }>(
    `/api/abilities/channels/events?abilityId=${encodeURIComponent(abilityId)}`,
  );
  return Array.isArray(data.events) ? data.events : [];
}

export async function listVersionedAbilityMounts(
  abilityIdOrQuery?: string | VersionedAbilityMountsQuery,
): Promise<VersionedAbilityMount[]> {
  const query = typeof abilityIdOrQuery === "string"
    ? { abilityId: abilityIdOrQuery, limit: 50 }
    : { limit: 50, ...(abilityIdOrQuery ?? {}) };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value));
  }
  const data = await getJson<{ ok?: boolean; mounts?: VersionedAbilityMount[] }>(
    `/api/abilities/mounts?${params.toString()}`,
  );
  return Array.isArray(data.mounts) ? data.mounts : [];
}

export async function refreshVersionedAbilityMounts(input: {
  abilityId?: string;
  agentId?: string;
  dryRun?: boolean;
} = {}): Promise<VersionedAbilityMountRefreshResult> {
  const data = await getJson<{ ok?: boolean } & VersionedAbilityMountRefreshResult>(
    "/api/abilities/mounts/refresh",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return {
    total: data.total ?? 0,
    changed: data.changed ?? 0,
    unchanged: data.unchanged ?? 0,
    retained: data.retained ?? 0,
    failed: data.failed ?? [],
    results: data.results ?? [],
  };
}

export async function setVersionedAbilityChannel(
  abilityId: string,
  channel: string,
  version: string,
  reason?: string,
  options: { gate?: boolean; confirm?: boolean; policy?: Record<string, number | null | boolean> } = {},
): Promise<VersionedAbilityDetail> {
  const payload: Record<string, unknown> = { version };
  if (reason?.trim()) payload.reason = reason.trim();
  if (options.gate) payload.gate = true;
  if (options.confirm) payload.confirm = true;
  if (options.policy) payload.policy = options.policy;
  const data = await getJson<{ ok?: boolean; ability: VersionedAbilityDetail }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/channels/${encodeURIComponent(channel)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  return data.ability;
}

export async function rollbackVersionedAbilityChannel(
  abilityId: string,
  channel: string,
  options: { toVersion?: string; reason?: string } = {},
): Promise<VersionedAbilityDetail> {
  const payload: Record<string, unknown> = {};
  if (options.toVersion) payload.toVersion = options.toVersion;
  if (options.reason?.trim()) payload.reason = options.reason.trim();
  const data = await getJson<{ ok?: boolean; ability: VersionedAbilityDetail }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/channels/${encodeURIComponent(channel)}/rollback`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  return data.ability;
}

export async function listVersionedAbilityRollouts(abilityId: string): Promise<VersionedAbilityRollout[]> {
  const data = await getJson<{ ok?: boolean; rollouts?: VersionedAbilityRollout[] }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/rollouts`,
  );
  return Array.isArray(data.rollouts) ? data.rollouts : [];
}

export async function setVersionedAbilityRollout(
  abilityId: string,
  channel: string,
  version: string,
  percentage: number,
  baselineVersion?: string,
): Promise<VersionedAbilityRollout> {
  const payload: Record<string, unknown> = { version, percentage };
  if (baselineVersion?.trim()) payload.baselineVersion = baselineVersion.trim();
  const data = await getJson<{ ok?: boolean; rollout: VersionedAbilityRollout }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/channels/${encodeURIComponent(channel)}/rollout`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  return data.rollout;
}

export async function clearVersionedAbilityRollout(abilityId: string, channel: string): Promise<void> {
  await getJson<{ ok?: boolean }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/channels/${encodeURIComponent(channel)}/rollout`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clear: true }),
    },
  );
}

export async function setVersionLifecycle(
  abilityId: string,
  version: string,
  input: SetVersionLifecycleInput,
): Promise<SetVersionLifecycleResult> {
  const payload: Record<string, unknown> = { status: input.status };
  if (input.replacedBy) payload.replacedBy = input.replacedBy;
  if (input.reason?.trim()) payload.reason = input.reason.trim();
  const data = await getJson<{ ok?: boolean; lifecycle: VersionedAbilityLifecycle; ability?: VersionedAbilityDetail | null }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/versions/${encodeURIComponent(version)}/lifecycle`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  return { lifecycle: data.lifecycle, ability: data.ability ?? null };
}

/** Stable short digest label for compact badges/rows. */
export interface VersionedAbilityValidationError {
  code?: string;
  entry?: string;
  error: string;
}

export interface VersionedAbilityValidationResult {
  ok: boolean;
  errors: VersionedAbilityValidationError[];
}

export interface VersionedAbilityPublishResult {
  unchanged: boolean;
  abilityId: string;
  version: string;
  digest: string;
  channel: string;
  publishedAt: string;
}

function normalizeValidationErrors(value: unknown, fallback: string): VersionedAbilityValidationError[] {
  if (!Array.isArray(value)) return fallback ? [{ error: fallback }] : [];
  const out: VersionedAbilityValidationError[] = [];
  for (const raw of value) {
    if (typeof raw === "string" && raw.trim()) {
      out.push({ error: raw });
    } else if (raw && typeof raw === "object") {
      const entry = raw as { code?: unknown; entry?: unknown; error?: unknown; message?: unknown };
      const error = typeof entry.error === "string" ? entry.error : typeof entry.message === "string" ? entry.message : "";
      if (!error) continue;
      out.push({
        ...(typeof entry.code === "string" ? { code: entry.code } : {}),
        ...(typeof entry.entry === "string" ? { entry: entry.entry } : {}),
        error,
      });
    }
  }
  if (out.length === 0 && fallback) out.push({ error: fallback });
  return out;
}

/**
 * Validate an ability/1 manifest without publishing. Unlike getJson this
 * exposes a 400's structured `errors[]` (the form shows every field error),
 * so it parses the body directly and never throws on validation failures.
 */
export async function validateVersionedAbility(
  manifest: VersionedAbilityManifest,
): Promise<VersionedAbilityValidationResult> {
  const res = await fetch("/api/abilities/validate", {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ manifest }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    errors?: unknown;
    message?: string;
    error?: string;
  };
  const fallback = body.message || body.error || (res.ok ? "" : `${res.status} ${res.statusText}`.trim());
  const errors = normalizeValidationErrors(body.errors, res.ok ? "" : fallback);
  return { ok: Boolean(res.ok && body.ok !== false && errors.length === 0), errors };
}

export async function publishVersionedAbility(
  manifest: VersionedAbilityManifest,
  channel = "stable",
): Promise<VersionedAbilityPublishResult> {
  const data = await getJson<{
    ok?: boolean;
    unchanged?: boolean;
    abilityId: string;
    version: string;
    digest: string;
    channel?: string;
    publishedAt: string;
  }>("/api/abilities", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ manifest, channel: channel.trim() || "stable" }),
  });
  return {
    unchanged: Boolean(data.unchanged),
    abilityId: data.abilityId,
    version: data.version,
    digest: data.digest,
    channel: data.channel || channel.trim() || "stable",
    publishedAt: data.publishedAt,
  };
}

export function shortAbilityDigest(digest?: string | null, length = 12): string {
  const value = String(digest || "").trim();
  if (!value) return "";
  return value.length <= length ? value : `${value.slice(0, length)}…`;
}

/** Render a manifest field that may be a string, array of strings/objects, or structured object. */
export function abilityManifestList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          const name = record.name ?? record.title ?? record.id ?? record.path;
          if (typeof name === "string" && name.trim()) {
            const desc = record.description ?? record.purpose;
            return typeof desc === "string" && desc.trim() ? `${name.trim()} — ${desc.trim()}` : name.trim();
          }
        }
        return "";
      })
      .filter(Boolean);
  }
  if (typeof value === "object") {
    const out: string[] = [];
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const rendered = abilityManifestList(entry);
      if (rendered.length === 0) continue;
      out.push(`${key}: ${rendered.join(" · ")}`);
    }
    return out;
  }
  return [String(value)];
}
