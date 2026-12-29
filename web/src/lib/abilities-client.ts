// Client for the versioned ability registry (`/api/abilities`, schema
// `ability-catalog/2`). The legacy `/api/ability-catalog` projection stays in
// `domainsRender.ts`; this module is the source of truth for versioned
// delivery objects shown on the ability catalog and ACP chat surfaces.

export interface VersionedAbilitySummary {
  id: string;
  name: string;
  description: string;
  owner: string | null;
  domain: string | null;
  latestVersion: string;
  stableVersion: string | null;
  digest: string;
  deprecated: boolean;
  createdAt: string;
  updatedAt: string;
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
  contract?: Record<string, unknown> | null;
  skills?: unknown[];
  mcpServers?: unknown[];
  permissions?: unknown;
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

export interface VersionedAbilityMount {
  mountId: string;
  agentId: string | null;
  mode: string;
  digest: string;
  mountedAt: string;
  lastRefreshedAt: string | null;
  updatedAt: string;
  abilities: VersionedAbilityMountAbility[];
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
    byAbility: Array<{ id: string; mounts: number }>;
  };
  executions: {
    total: number;
    last30d: number;
    byHarness: Record<string, number>;
  };
  channelEvents: number;
  relations: number;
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
      const body = (await res.json()) as { message?: string; error?: string };
      message = body.message || body.error || message;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export async function listVersionedAbilities(): Promise<VersionedAbilitySummary[]> {
  const data = await getJson<VersionedAbilityCatalogResponse>("/api/abilities");
  return Array.isArray(data.abilities) ? data.abilities : [];
}

export async function getVersionedAbilityStats(): Promise<VersionedAbilityStats> {
  const data = await getJson<{ ok?: boolean; stats: VersionedAbilityStats }>("/api/abilities/stats");
  return data.stats;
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

export async function listVersionedAbilityMounts(abilityId: string): Promise<VersionedAbilityMount[]> {
  const data = await getJson<{ ok?: boolean; mounts?: VersionedAbilityMount[] }>(
    `/api/abilities/mounts?abilityId=${encodeURIComponent(abilityId)}&limit=50`,
  );
  return Array.isArray(data.mounts) ? data.mounts : [];
}

export async function setVersionedAbilityChannel(
  abilityId: string,
  channel: string,
  version: string,
  reason?: string,
): Promise<VersionedAbilityDetail> {
  const data = await getJson<{ ok?: boolean; ability: VersionedAbilityDetail }>(
    `/api/abilities/${encodeURIComponent(abilityId)}/channels/${encodeURIComponent(channel)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version, ...(reason?.trim() ? { reason: reason.trim() } : {}) }),
    },
  );
  return data.ability;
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
