// Client wrappers for the knowledge wiki REST endpoints (openspec:
// knowledge-wiki-okf). Concept ids are bundle paths, so each segment is
// encoded and the server route captures the rest of the path.

import { http, type HttpResponse } from "./http";

export type TrustTier = "unverified" | "machine-confirmed" | "human-reviewed";

export interface KnowledgePage {
  id: string;
  rel?: string;
  title: string;
  description: string;
  type: string;
  status: string;
  scope?: "own" | "team";
  visibility?: "private" | "team";
  trust: TrustTier;
  stale: boolean;
  generatedAt?: string | null;
  generatedBy?: string | null;
  verifiedAt?: string | null;
  verifiedBy?: string | null;
  supersededBy?: string | null;
  tags?: string[];
  backlinks?: { fromId: string; title?: string }[];
  body?: string;
  frontmatter?: Record<string, unknown>;
}

export interface KnowledgeDiagnostic {
  severity: "error" | "warning";
  ruleId: string;
  rel: string;
  message: string;
}

export interface KnowledgeHealth {
  diagnostics: KnowledgeDiagnostic[];
  errorCount: number;
  warningCount: number;
  conceptCount: number;
  report?: string;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

function pagePath(id: string): string {
  return id
    .replace(/\.md$/i, "")
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

async function jsonOrThrow<T>(res: HttpResponse): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export interface KnowledgeSearchHit {
  id: string;
  title: string;
  snippet: string;
  type: string;
  status: string;
  trust: TrustTier;
  stale: boolean;
  supersededBy?: string | null;
  scope?: "own" | "team";
  replacementOf?: string;
}

export async function searchKnowledgePages(q: string, limit = 10): Promise<KnowledgeSearchHit[]> {
  const j = await jsonOrThrow<{ hits: KnowledgeSearchHit[] }>(
    await http(`/api/knowledge/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  );
  return j.hits ?? [];
}

export async function listKnowledgePages(): Promise<KnowledgePage[]> {
  const j = await jsonOrThrow<{ pages: KnowledgePage[] }>(await http("/api/knowledge/pages"));
  return j.pages ?? [];
}

export async function getKnowledgePage(id: string): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(await http(`/api/knowledge/pages/${pagePath(id)}`));
  return j.page;
}

export async function createKnowledgePage(input: {
  id?: string;
  type: string;
  title: string;
  description?: string;
  body?: string;
  space?: string;
  status?: string;
}): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(
    await http("/api/knowledge/pages", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(input) }),
  );
  return j.page;
}

export async function updateKnowledgePage(
  id: string,
  input: { type?: string; title?: string; description?: string; body?: string; status?: string; stale_after?: string; superseded_by?: string },
): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(
    await http(`/api/knowledge/pages/${pagePath(id)}`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(input) }),
  );
  return j.page;
}

export async function deleteKnowledgePage(id: string): Promise<void> {
  await jsonOrThrow<{ ok: boolean }>(await http(`/api/knowledge/pages/${pagePath(id)}`, { method: "DELETE" }));
}

export async function verifyKnowledgePage(id: string): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/verify`, { method: "POST" }),
  );
  return j.page;
}

export async function linkKnowledgePages(from: string, to: string, remove = false): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(
    await http(`/api/knowledge/pages/${pagePath(from)}/links`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ to, remove }),
    }),
  );
  return j.page;
}

export interface KnowledgeGraph {
  nodes: { id: string; title: string; type?: string; trust?: string; status?: string }[];
  edges: { from: string; to: string }[];
}

export async function getKnowledgeGraph(): Promise<KnowledgeGraph> {
  return jsonOrThrow<KnowledgeGraph>(await http("/api/knowledge/graph"));
}

export async function renameKnowledgePage(id: string, to: string, keepStub = false): Promise<KnowledgePage> {
  const j = await jsonOrThrow<{ page: KnowledgePage }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/rename`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ to, keepStub }),
    }),
  );
  return j.page;
}

export async function getKnowledgeDigest(): Promise<{ status: Record<string, unknown>; recent: unknown[] }> {
  return jsonOrThrow(await http("/api/knowledge/digest"));
}

export async function runKnowledgeDigest(): Promise<Record<string, unknown>> {
  return jsonOrThrow<Record<string, unknown>>(await http("/api/knowledge/digest/run", { method: "POST" }));
}

export interface ComputationSpec {
  id: string;
  runtime: string;
  params: Record<string, { type: string; required?: boolean; values?: string[] }>;
}

export async function listKnowledgeComputations(): Promise<ComputationSpec[]> {
  const j = await jsonOrThrow<{ computations: ComputationSpec[] }>(await http("/api/knowledge/computations"));
  return j.computations ?? [];
}

export async function getLatestAttestation(id: string): Promise<Record<string, unknown> | null> {
  const j = await jsonOrThrow<{ latest: Record<string, unknown> | null }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/compute`),
  );
  return j.latest;
}

export async function runKnowledgeComputation(id: string, inputs: Record<string, unknown>): Promise<Record<string, unknown>> {
  return jsonOrThrow<Record<string, unknown>>(
    await http(`/api/knowledge/pages/${pagePath(id)}/compute`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ inputs }),
    }),
  );
}

export async function exportKnowledgeBundle(): Promise<Blob> {
  const res = await fetch("/api/knowledge/export", { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

export interface KnowledgeImportReport {
  ok: boolean;
  reason?: string;
  imported?: string[];
  overwritten?: string[];
  skipped?: string[];
  refused?: string[];
}

export async function importKnowledgeBundle(file: Blob, mode: "skip" | "overwrite" = "skip"): Promise<KnowledgeImportReport> {
  const res = await fetch(`/api/knowledge/import?mode=${mode}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/gzip" },
    body: file,
  });
  try {
    return (await res.json()) as KnowledgeImportReport;
  } catch {
    return { ok: false, reason: `HTTP ${res.status}` };
  }
}

export async function publishKnowledgePage(id: string): Promise<Record<string, unknown>> {
  const j = await jsonOrThrow<{ page: Record<string, unknown> }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/publish`, { method: "POST", headers: JSON_HEADERS }),
  );
  return j.page;
}

export async function unpublishKnowledgePage(id: string): Promise<void> {
  const res = await http(`/api/knowledge/pages/${pagePath(id)}/publish`, { method: "DELETE" });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
}

// ── Public read-only publication (openspec: knowledge-publication) ──────────
//
// `publish` above writes the team-shared copy; `publish-public` writes an
// explicit anonymous projection. The two states are independent: a page is
// invisible to the public read face until this explicit action, and DELETE
// withdraws the projection without touching the owner/team copies.

export interface KnowledgePublicProjection {
  id: string;
  type: string;
  title: string;
  description?: string;
  status?: string;
  body?: string;
  artifacts?: { sha256: string; name?: string; mime?: string; bytes?: number }[];
}

export interface KnowledgePublicHealth {
  ok: boolean;
  enabled: boolean;
  published: number;
}

export async function getKnowledgePublicHealth(): Promise<KnowledgePublicHealth> {
  return jsonOrThrow<KnowledgePublicHealth>(await http("/api/knowledge/public/health"));
}

export async function listPublicKnowledgePages(): Promise<KnowledgePublicProjection[]> {
  const j = await jsonOrThrow<{ pages: KnowledgePublicProjection[] }>(await http("/api/knowledge/public/pages"));
  return j.pages ?? [];
}

export async function publishKnowledgePagePublic(id: string): Promise<KnowledgePublicProjection> {
  const j = await jsonOrThrow<{ page: KnowledgePublicProjection }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/publish-public`, { method: "POST" }),
  );
  return j.page;
}

export async function unpublishKnowledgePagePublic(id: string): Promise<void> {
  await jsonOrThrow<{ ok: boolean }>(
    await http(`/api/knowledge/pages/${pagePath(id)}/publish-public`, { method: "DELETE" }),
  );
}

export async function getKnowledgeHealth(): Promise<KnowledgeHealth> {
  return jsonOrThrow<KnowledgeHealth>(await http("/api/knowledge/health"));
}

export async function listKnowledgeTypes(): Promise<string[]> {
  const j = await jsonOrThrow<{ types: string[] }>(await http("/api/knowledge/types"));
  return j.types ?? [];
}

export type KnowledgeBulkAction = "publish" | "status" | "tags" | "review";

export interface KnowledgeBulkResultItem {
  id: string;
  ok: boolean;
  error?: string;
  // Action-specific echoes (published/unchanged, status, tags, trust, …).
  [key: string]: unknown;
}

export interface KnowledgeBulkReport {
  action: KnowledgeBulkAction;
  total: number;
  succeeded: number;
  failed: number;
  results: KnowledgeBulkResultItem[];
}

// POST /api/knowledge/bulk — per-item report; HTTP 200 even on partial failure.
export async function bulkKnowledge(input: {
  ids: string[];
  action: KnowledgeBulkAction;
  status?: string;
  superseded_by?: string;
  tags?: string[];
}): Promise<KnowledgeBulkReport> {
  return jsonOrThrow<KnowledgeBulkReport>(
    await http("/api/knowledge/bulk", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(input) }),
  );
}

export interface KnowledgeMetrics {
  pages: {
    total: number;
    own: number;
    shared: number;
    byTrust: Record<string, number>;
    byStatus: Record<string, number>;
  };
  review: {
    reviewed: number;
    unreviewed: number;
    latency: { samples: number; averageHours: number | null; medianHours: number | null };
  };
  search: { total: number; withConceptHits: number; citationRate: number | null };
  attestations: { latestByVerdict: Record<string, number>; failedRuns: number };
}

export async function getKnowledgeMetrics(): Promise<KnowledgeMetrics> {
  return jsonOrThrow<KnowledgeMetrics>(await http("/api/knowledge/metrics"));
}

// ── Portal: review queue, corrections, access entries (portal 7.1/7.2) ───────
//
// The portal is a human surface over endpoints that already exist server-side
// (fd-knowledge `review/*` and `feeds/*`). Read paths return what the store
// returns; the UI owns presentation only.

export interface ReviewProposal {
  conceptId: string;
  title: string;
  trust: TrustTier;
  hitCount: number;
  citeCount: number;
  lastUsedAt: string | null;
  supersededBy: string | null;
  reason: string;
}

export async function listReviewQueue(limit = 50): Promise<ReviewProposal[]> {
  const j = await jsonOrThrow<{ proposals: ReviewProposal[] }>(
    await http(`/api/knowledge/review/queue?limit=${limit}`),
  );
  return j.proposals ?? [];
}

export async function acceptReview(conceptId: string): Promise<void> {
  await jsonOrThrow(await http(`/api/knowledge/review/accept/${pagePath(conceptId)}`, { method: "POST" }));
}

export async function ignoreReview(conceptId: string, reason?: string): Promise<void> {
  await jsonOrThrow(
    await http(`/api/knowledge/review/ignore/${pagePath(conceptId)}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ reason }),
    }),
  );
}

export interface KnowledgeFeed {
  id: string;
  ownerScope: string;
  label: string;
  slice: Record<string, unknown>;
  createdAt: string;
  disabledAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  readCount: number;
  sliceHash: string;
  /** Only present on the create/rotate response — the key is never stored. */
  key?: string;
}

export async function listKnowledgeFeeds(): Promise<KnowledgeFeed[]> {
  const j = await jsonOrThrow<{ feeds: KnowledgeFeed[] }>(await http("/api/knowledge/feeds"));
  return j.feeds ?? [];
}

export async function createKnowledgeFeed(input: {
  id: string;
  label: string;
  slice: Record<string, unknown>;
}): Promise<KnowledgeFeed> {
  const j = await jsonOrThrow<{ feed: KnowledgeFeed }>(
    await http("/api/knowledge/feeds", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
    }),
  );
  return j.feed;
}

export async function rotateKnowledgeFeed(id: string): Promise<{ oldId: string; newFeed: KnowledgeFeed }> {
  return jsonOrThrow<{ oldId: string; newFeed: KnowledgeFeed }>(
    await http(`/api/knowledge/feeds/${pagePath(id)}/rotate`, { method: "POST" }),
  );
}

export async function setKnowledgeFeedDisabled(id: string, disabled: boolean): Promise<void> {
  await jsonOrThrow(
    await http(`/api/knowledge/feeds/${pagePath(id)}/${disabled ? "disable" : "enable"}`, { method: "POST" }),
  );
}

export async function deleteKnowledgeFeed(id: string): Promise<void> {
  await jsonOrThrow(await http(`/api/knowledge/feeds/${pagePath(id)}`, { method: "DELETE" }));
}
