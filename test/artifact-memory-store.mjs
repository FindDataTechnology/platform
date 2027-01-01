// In-memory artifact store for route/CLI tests (mirrors lib/artifact-ledger-store.js).
import {
  ArtifactLedgerError,
  annotateArtifactFreshness,
  buildPublishedSnapshot,
  canPublishArtifact,
  normalizeArtifact,
  normalizeArtifactEvent,
  normalizeArtifactReview,
} from "../lib/artifact-ledger.js";

function clone(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

export function makeMemoryArtifactStore() {
  const artifacts = new Map();
  const published = new Map();
  const reviews = [];
  const events = [];

  function key(tenantId, artifactId) {
    return `${tenantId}\u0000${artifactId}`;
  }

  function tenantOk(tenantId) {
    const t = String(tenantId ?? "").trim();
    if (!t) throw new ArtifactLedgerError("ARTIFACT_TENANT_REQUIRED", "tenantId required");
    return t;
  }

  function addEvent({ tenantId, artifactId, type, revision, version, actor, details, now }) {
    const ev = normalizeArtifactEvent({ artifactId, type, revision, version, actor, details, createdAt: now });
    events.push({ tenantId, ...ev });
    return ev;
  }

  function snapshotLegacyPublished(tenantId, artifact, { now = Date.now(), actor = null } = {}) {
    if (!artifact || artifact.status !== "published") return null;
    const k = key(tenantId, artifact.id);
    const existing = published.get(k);
    if (existing) return existing;
    const publishedAt = Number(artifact.publishedAt ?? artifact.updatedAt ?? now) || now;
    const snapshot = buildPublishedSnapshot(
      { ...artifact, publishedAt },
      { now: publishedAt, actor: actor || artifact.updatedBy || artifact.owner || null },
    );
    published.set(k, clone(snapshot));
    return snapshot;
  }

  return {
    async saveArtifact({ tenantId, raw = {}, actor = null, now = Date.now() } = {}) {
      const tenant = tenantOk(tenantId);
      const requestedId = String(raw.id ?? raw.artifactId ?? raw.artifact_id ?? "").trim();
      const existing = requestedId ? artifacts.get(key(tenant, requestedId)) ?? null : null;
      if (existing) snapshotLegacyPublished(tenant, existing, { now, actor });
      const artifact = normalizeArtifact(raw, { now, existing, actor });
      const isNew = !existing;
      const changed = Boolean(existing && (existing.revision !== artifact.revision || existing.checksum !== artifact.checksum));
      const statusChanged = Boolean(existing && existing.status !== artifact.status);
      if (isNew || changed || statusChanged) {
        artifacts.set(key(tenant, artifact.id), clone(artifact));
        addEvent({
          tenantId: tenant,
          artifactId: artifact.id,
          type: isNew ? "created" : changed ? "revision" : "status",
          revision: artifact.revision,
          version: artifact.version,
          actor: actor || artifact.updatedBy || artifact.owner,
          details: {
            ...(existing ? { previousRevision: existing.revision, previousStatus: existing.status } : {}),
            status: artifact.status,
            kind: artifact.kind,
            renderer: artifact.renderer,
          },
          now,
        });
      }
      return clone(artifact);
    },
    async getArtifact({ tenantId, artifactId } = {}) {
      const tenant = tenantOk(tenantId);
      return clone(artifacts.get(key(tenant, String(artifactId ?? "").trim())) ?? null);
    },
    async getPublishedArtifact({ tenantId, artifactId } = {}) {
      const tenant = tenantOk(tenantId);
      const k = key(tenant, String(artifactId ?? "").trim());
      const snapshot = published.get(k) ?? snapshotLegacyPublished(tenant, artifacts.get(k) ?? null);
      return clone(snapshot ?? null);
    },
    async listPublishedForArtifacts({ tenantId, artifactIds = [] } = {}) {
      const tenant = tenantOk(tenantId);
      const out = [];
      for (const rawId of artifactIds || []) {
        const k = key(tenant, String(rawId).trim());
        const snapshot = published.get(k) ?? snapshotLegacyPublished(tenant, artifacts.get(k) ?? null);
        if (snapshot) out.push(clone(snapshot));
      }
      return out;
    },
    async listArtifacts({ tenantId, kinds = null, kind = null, status = null, audience = null, renderer = null, tag = null, q = null, limit = 50 } = {}) {
      const tenant = tenantOk(tenantId);
      const kindList = (Array.isArray(kinds) ? kinds : kind ? [kind] : []).filter(Boolean);
      const query = String(q ?? "").trim().toLowerCase();
      return [...artifacts.entries()]
        .filter(([k]) => k.startsWith(`${tenant}\u0000`))
        .map(([, v]) => clone(v))
        .filter((a) => (!kindList.length || kindList.includes(a.kind)))
        .filter((a) => (!status || a.status === status))
        .filter((a) => (!audience || a.audience === audience))
        .filter((a) => (!renderer || a.renderer === renderer))
        .filter((a) => (!tag || (a.tags || []).includes(tag)))
        .filter((a) => (!query || `${a.title} ${a.summary}`.toLowerCase().includes(query)))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        .slice(0, Math.max(1, Math.min(500, Number(limit) || 50)));
    },
    async listReviews({ tenantId, artifactId, limit = 200 } = {}) {
      const tenant = tenantOk(tenantId);
      return reviews
        .filter((r) => r.tenantId === tenant && r.artifactId === String(artifactId ?? ""))
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, limit)
        .map((r) => clone(r));
    },
    async listReviewsForArtifacts({ tenantId, artifactIds = [], limit = 1000 } = {}) {
      const tenant = tenantOk(tenantId);
      const ids = new Set((artifactIds || []).map(String));
      return reviews
        .filter((r) => r.tenantId === tenant && ids.has(r.artifactId))
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, limit)
        .map((r) => clone(r));
    },
    async listEvents({ tenantId, artifactId, limit = 100 } = {}) {
      const tenant = tenantOk(tenantId);
      return events
        .map((e, index) => ({ e, index }))
        .filter(({ e }) => e.tenantId === tenant && e.artifactId === String(artifactId ?? ""))
        .sort((a, b) => b.e.createdAt - a.e.createdAt || b.index - a.index)
        .slice(0, limit)
        .map(({ e }) => clone(e));
    },
    async addReview({ tenantId, artifactId, raw = {}, actor = null, now = Date.now() } = {}) {
      const tenant = tenantOk(tenantId);
      const artifact = artifacts.get(key(tenant, String(artifactId ?? "").trim()));
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${artifactId}`, { artifactId });
      snapshotLegacyPublished(tenant, artifact, { now, actor: raw.actor ?? actor });
      const review = normalizeArtifactReview({ ...raw, actor: raw.actor ?? actor }, { artifact, now, actor });
      reviews.push({ tenantId, ...review });
      let nextStatus = artifact.status;
      let publishedAt = artifact.publishedAt;
      if (artifact.status !== "archived") {
        if (review.decision === "approve" && artifact.status !== "published") nextStatus = "approved";
        if (review.decision === "reject" || review.decision === "request_change") {
          nextStatus = "changes_requested";
          publishedAt = null;
        }
      }
      const updated = { ...artifact, status: nextStatus, publishedAt, updatedBy: review.actor, updatedAt: now };
      artifacts.set(key(tenant, artifact.id), clone(updated));
      addEvent({
        tenantId: tenant,
        artifactId: artifact.id,
        type: "reviewed",
        revision: artifact.revision,
        version: artifact.version,
        actor: review.actor,
        details: { decision: review.decision, note: review.note, reviewId: review.reviewId },
        now,
      });
      return { artifact: clone(updated), review: clone(review) };
    },
    async publishArtifact({ tenantId, artifactId, actor = null, note = "", now = Date.now() } = {}) {
      const tenant = tenantOk(tenantId);
      const artifact = artifacts.get(key(tenant, String(artifactId ?? "").trim()));
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${artifactId}`, { artifactId });
      const currentReviews = reviews.filter((r) => r.tenantId === tenant && r.artifactId === artifact.id);
      const gate = canPublishArtifact(artifact, currentReviews);
      if (!gate.ok) {
        throw new ArtifactLedgerError(gate.reason, gate.message, {
          artifactId: artifact.id,
          revision: artifact.revision,
          version: artifact.version,
          ...(gate.reviewState ? { reviewState: gate.reviewState } : {}),
          ...(gate.fields ? { fields: gate.fields, errors: gate.errors } : {}),
        });
      }
      if (artifact.status === "published") {
        snapshotLegacyPublished(tenant, artifact, { now, actor });
        return clone(artifact);
      }
      const operator = String(actor ?? "").trim() || artifact.updatedBy || artifact.owner || "unknown";
      const previousPublished = published.get(key(tenant, artifact.id)) ?? null;
      const snapshot = buildPublishedSnapshot(artifact, { now, actor: operator });
      published.set(key(tenant, artifact.id), clone(snapshot));
      artifacts.set(key(tenant, artifact.id), clone(snapshot));
      addEvent({
        tenantId: tenant,
        artifactId: artifact.id,
        type: "published",
        revision: artifact.revision,
        version: artifact.version,
        actor: operator,
        details: {
          note: String(note).slice(0, 500),
          ...(previousPublished ? { previousPublishedRevision: previousPublished.revision, previousPublishedVersion: previousPublished.version } : {}),
        },
        now,
      });
      return clone(snapshot);
    },
    async archiveArtifact({ tenantId, artifactId, actor = null, note = "", now = Date.now() } = {}) {
      const tenant = tenantOk(tenantId);
      const artifact = artifacts.get(key(tenant, String(artifactId ?? "").trim()));
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${artifactId}`, { artifactId });
      if (artifact.status === "archived") return clone(artifact);
      snapshotLegacyPublished(tenant, artifact, { now, actor });
      const operator = String(actor ?? "").trim() || artifact.updatedBy || artifact.owner || "unknown";
      const updated = { ...artifact, status: "archived", updatedBy: operator, updatedAt: now };
      artifacts.set(key(tenant, artifact.id), clone(updated));
      addEvent({ tenantId: tenant, artifactId: artifact.id, type: "archived", revision: artifact.revision, version: artifact.version, actor: operator, details: { note: String(note).slice(0, 500) }, now });
      return clone(updated);
    },
    async close() {},
    _dropPublishedSnapshot({ tenantId, artifactId } = {}) {
      const tenant = tenantOk(tenantId);
      published.delete(key(tenant, String(artifactId ?? "").trim()));
    },
    _annotate: annotateArtifactFreshness,
  };
}