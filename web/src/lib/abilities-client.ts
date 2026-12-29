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

export interface VersionedAbilityCatalogResponse {
  schema?: string;
  count?: number;
  abilities: VersionedAbilitySummary[];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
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
