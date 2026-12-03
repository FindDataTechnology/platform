// Knowledge wiki REST API (openspec: knowledge-wiki-okf).
//
// The UI writes as a human actor; verification is the only route that records
// a `human:` verification event and it requires an authenticated identity under
// forward_auth. Agents use the MCP tools instead (they cannot call verify).

import express from "express";
import * as knowledge from "../../knowledge-store.js";
import { exportBundle, importBundle, MAX_ARCHIVE_BYTES } from "../../knowledge-bundle-io.js";
import { lintBundle, formatReport } from "../../knowledge-lint.js";
import { generateIndexMap } from "../../knowledge-map.js";
import { runDigest, digestStatus } from "../../knowledge-digest.js";
import { runAndRecord, latestAttestation, listComputations } from "../../knowledge-attest.js";
import { knowledgeMetrics } from "../../knowledge-metrics.js";
import { HOUSE_TYPES } from "../../knowledge-okf.js";

function humanActor(req) {
  const email = req.user?.email || req.ssoUser?.email || null;
  if (email) return `human:${email}`;
  if (process.env.AUTH_MODE !== "forward_auth") return "human:local";
  return null;
}

// Shared reads/publish are group-scoped (knowledge-sharing-acl). Always pass an
// array so the REST surface is fail-closed; internal callers omit it.
function callerGroups(req) {
  return Array.isArray(req.user?.groups) ? req.user.groups : [];
}

function conceptView(concept) {
  if (!concept) return null;
  const { body, frontmatter, ...rest } = concept;
  return { ...rest, frontmatter, body };
}

export function registerKnowledgeRoutes(ctx) {
  const { app } = ctx;
  app.get("/api/knowledge/export", (_req, res) => {
    try {
      const archive = exportBundle(knowledge.knowledgeDir());
      res.setHeader("Content-Type", "application/gzip");
      res.setHeader("Content-Disposition", 'attachment; filename="knowledge-bundle.tar.gz"');
      res.send(archive);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post(
    "/api/knowledge/import",
    express.raw({ type: "application/gzip", limit: MAX_ARCHIVE_BYTES }),
    (req, res) => {
      try {
        const archive = Buffer.isBuffer(req.body) ? req.body : null;
        if (!archive) return res.status(400).json({ error: "application/gzip body required" });
        const mode = req.query?.mode === "overwrite" ? "overwrite" : "skip";
        const report = importBundle(archive, { bundleDir: knowledge.knowledgeDir(), mode });
        if (report.ok) {
          knowledge.rebuildIndex();
          generateIndexMap(knowledge.knowledgeDir());
        }
        res.status(report.ok ? 200 : 409).json(report);
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    },
  );

  app.get("/api/knowledge/types", (_req, res) => {
    // HOUSE_TYPES is a Set: JSON.stringify(Set) is `{}`, which left the create form
    // with only its Note fallback (2026-12-01 验收实撞: /api/knowledge/types → {"types":{}}).
    res.json({ types: [...HOUSE_TYPES] });
  });

  // Human search reads the same concept hits the library MCP hands to agents.
  // searchConcepts scopes shared pages by groups; own-bundle hits are filtered
  // through getConcept again so an out-of-audience page is absent, not merely
  // hidden in the UI. Trust/stale/superseded stay as hints on the hit.
  app.get("/api/knowledge/search", (req, res) => {
    const q = String(req.query?.q ?? "").trim();
    if (!q) return res.json({ query: q, hits: [] });
    const groups = callerGroups(req);
    const limit = Math.max(1, Math.min(20, Number(req.query?.limit) || 10));
    try {
      const hits = knowledge.searchConcepts(q, { limit, groups })
        .filter((hit) => knowledge.getConcept(hit.id, { groups }));
      res.json({ query: q, hits });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/pages", (req, res) => {
    res.json({ pages: knowledge.listAllConcepts({ includeBody: false, groups: callerGroups(req) }) });
  });

  // Bulk authoring (openspec: knowledge-authoring-ops). Per-item report, HTTP
  // 200 even when some items fail: a partial success is a real outcome, and the
  // caller retries the failed ids from `results`.
  app.post("/api/knowledge/bulk", (req, res) => {
    const { ids, action, status, superseded_by: supersededBy, tags } = req.body || {};
    if (action === "review") {
      const actor = humanActor(req);
      if (!actor) return res.status(401).json({ error: "登录后才能审核", code: "unauthenticated" });
    }
    try {
      const report = knowledge.bulkConcepts({
        ids,
        action,
        status,
        supersededBy,
        tags,
        by: humanActor(req) || "process:bulk",
      });
      res.json(report);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/metrics", (_req, res) => {
    try {
      res.json(knowledgeMetrics());
    } catch (err) {
      res.status(500).json({ error: err.message, degraded: true });
    }
  });

  app.get("/api/knowledge/pages/:id(*)/compute", (req, res) => {
    const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
    if (!page) return res.status(404).json({ error: "Not found" });
    res.json({ latest: latestAttestation(page.id) });
  });

  app.get("/api/knowledge/pages/:id(*)", (req, res) => {
    const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
    if (!page) return res.status(404).json({ error: "Not found" });
    res.json({ page: conceptView(page) });
  });

  // ── Public read-only publication (openspec: knowledge-publication) ────────
  // Anonymous: auth.js exempts this prefix. Reads ONLY the explicit public
  // snapshot, never the owner's bundle or the team shared copy. On a hosted
  // deployment the gateway answers these before proxying (gateway/index.js).
  const PUBLIC_CACHE = "public, max-age=60";
  app.get("/api/knowledge/public/health", (_req, res) => {
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({
      ok: true,
      enabled: knowledge.publicationEnabled(),
      published: knowledge.listPublicProjections().length,
    });
  });
  app.get("/api/knowledge/public/pages", (_req, res) => {
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({ pages: knowledge.listPublicProjections() });
  });
  app.get("/api/knowledge/public/pages/:id(*)", (req, res) => {
    const page = knowledge.getPublicProjection(req.params.id);
    if (!page) return res.status(404).json({ error: "Not found" });
    res.setHeader("Cache-Control", PUBLIC_CACHE);
    res.json({ page });
  });

  // Explicit publish/unpublish. Registered before the generic :id routes so
  // `publish-public` is not swallowed as a concept id.
  app.post("/api/knowledge/pages/:id(*)/publish-public", (req, res) => {
    try {
      res.json({ page: knowledge.publishPublicConcept(req.params.id, { groups: callerGroups(req) }) });
    } catch (err) {
      const status = err.message === "publish_not_authorized" ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  });
  app.delete("/api/knowledge/pages/:id(*)/publish-public", (req, res) => {
    const groups = req.user?.groups || [];
    if (!groups.includes("platform")) return res.status(403).json({ error: "platform admin required" });
    try {
      const removed = knowledge.unpublishPublicConcept(req.params.id);
      if (!removed) return res.status(404).json({ error: "Not found" });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Citations & Review Queue (openspec: knowledge-usage-evidence 5.2/5.5) ─────
  app.post("/api/knowledge/citations/declare", (req, res) => {
    try {
      const { conceptIds, ref } = req.body || {};
      if (!Array.isArray(conceptIds) || !conceptIds.length) {
        return res.status(400).json({ error: "conceptIds array required" });
      }
      const count = knowledge.declareCitations(conceptIds, { ref });
      res.json({ declared: count });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/review/queue", (req, res) => {
    try {
      const { since, limit } = req.query || {};
      const proposals = knowledge.proposeReviewQueue({
        since: since ? String(since) : undefined,
        limit: Math.max(1, Math.min(200, Number(limit) || 50)),
      });
      res.json({ proposals });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/review/accept/:id(*)", (req, res) => {
    const actor = humanActor(req);
    if (!actor) return res.status(401).json({ error: "登录后才能审核", code: "unauthenticated" });
    try {
      const verified = knowledge.acceptReviewProposal(req.params.id, actor);
      res.json({ page: conceptView(verified) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/review/ignore/:id(*)", (req, res) => {
    try {
      const { reason } = req.body || {};
      const result = knowledge.ignoreReviewProposal(req.params.id, { reason });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Knowledge Feeds (openspec: knowledge-feed 6.2) ──────────────────────────
  // Owner-scoped management (only bundle owner can manage)
  function requireFeedOwner(req, res, feed) {
    const email = req.user?.email || req.ssoUser?.email;
    if (!email) return res.status(401).json({ error: "authentication required" });
    if (feed.ownerScope !== email && !req.user?.groups?.includes("platform")) {
      return res.status(403).json({ error: "only feed owner can manage" });
    }
    return null;
  }

  app.post("/api/knowledge/feeds", (req, res) => {
    try {
      const { id, label, slice, expiresAt } = req.body || {};
      const email = req.user?.email || req.ssoUser?.email || "local";
      if (!id || !label || !slice) {
        return res.status(400).json({ error: "id, label, slice required" });
      }
      const feed = knowledge.createFeed({ id, ownerScope: email, label, slice, expiresAt });
      res.status(201).json({ feed });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/feeds", (req, res) => {
    const email = req.user?.email || req.ssoUser?.email;
    const feeds = knowledge.listFeeds({ ownerScope: email });
    res.json({ feeds });
  });

  app.get("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      res.json({ feed });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      const updated = knowledge.updateFeed(req.params.id, req.body || {});
      res.json({ feed: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/rotate", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      const result = knowledge.rotateFeed(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/disable", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.disableFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/feeds/:id(*)/enable", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.enableFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/feeds/:id(*)", (req, res) => {
    try {
      const feed = knowledge.getFeed(req.params.id);
      if (!feed) return res.status(404).json({ error: "Not found" });
      const err = requireFeedOwner(req, res, feed);
      if (err) return err;
      knowledge.deleteFeed(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Read path with feed enforcement
  app.get("/api/knowledge/feed/search", (req, res) => {
    try {
      const q = String(req.query?.q ?? "").trim();
      if (!q) return res.json({ query: q, hits: [] });
      const { feedId, limit } = req.query || {};
      const result = knowledge.searchConceptsWithFeed(q, {
        limit: Math.max(1, Math.min(20, Number(limit) || 10)),
        groups: callerGroups(req),
        feedId: feedId ? String(feedId) : undefined,
      });
      res.json({ query: q, ...result });
    } catch (err) {
      if (err.code === "FEED_NOT_FOUND") return res.status(404).json({ error: "Feed not found" });
      if (err.code === "FEED_DISABLED") return res.status(403).json({ error: "Feed disabled" });
      if (err.code === "FEED_EXPIRED") return res.status(403).json({ error: "Feed expired" });
      if (err.code === "SLICE_VIOLATION") return res.status(403).json({ error: "Query exceeds feed slice", rejected: err.rejected });
      if (err.code === "FEED_VIOLATION") return res.status(403).json({ error: "Concept not in feed slice", conceptId: err.conceptId });
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/feed/pages/:id(*)", (req, res) => {
    try {
      const { feedId } = req.query || {};
      const result = knowledge.getConceptWithFeed(req.params.id, { feedId: feedId ? String(feedId) : undefined });
      if (!result?.concept) return res.status(404).json({ error: "Not found" });
      res.json({ page: conceptView(result.concept), feed: result.feed, replaced: result.replaced });
    } catch (err) {
      if (err.code === "FEED_NOT_FOUND") return res.status(404).json({ error: "Feed not found" });
      if (err.code === "FEED_DISABLED") return res.status(403).json({ error: "Feed disabled" });
      if (err.code === "FEED_EXPIRED") return res.status(403).json({ error: "Feed expired" });
      if (err.code === "FEED_VIOLATION") return res.status(403).json({ error: "Concept not in feed slice", conceptId: err.conceptId });
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages", (req, res) => {
    try {
      const actor = humanActor(req) || "human:local";
      const { id, type, title, description, body, space, status, audience } = req.body || {};
      if (!title || String(title).trim() === "") {
        return res.status(400).json({ error: "title is required" });
      }
      const created = knowledge.createConcept({
        id: id || undefined,
        type: type || "Note",
        title,
        description,
        body: body || "",
        by: actor,
        space: space || "notes",
        audience,
      });
      if (status && status !== "draft") {
        return res.json({ page: conceptView(knowledge.updateConceptFrontmatter(created.id, { status })) });
      }
      res.status(201).json({ page: conceptView(created) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put("/api/knowledge/pages/:id(*)", (req, res) => {
    try {
      const existing = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!existing) return res.status(404).json({ error: "Not found" });
      const actor = humanActor(req) || "human:local";
      const { type, title, description, body, status, stale_after, superseded_by, audience } = req.body || {};
      const frontmatter = { ...existing.frontmatter };
      if (type !== undefined) frontmatter.type = type;
      if (title !== undefined) frontmatter.title = title;
      if (description !== undefined) frontmatter.description = description;
      if (status !== undefined) frontmatter.status = status;
      if (audience !== undefined) {
        if (typeof audience === "string" && audience.trim()) frontmatter.audience = audience.trim();
        else delete frontmatter.audience;
      }
      if (stale_after !== undefined) {
        if (stale_after) frontmatter.stale_after = stale_after;
        else delete frontmatter.stale_after;
      }
      if (superseded_by !== undefined) {
        if (superseded_by) frontmatter.superseded_by = superseded_by;
        else delete frontmatter.superseded_by;
      }
      frontmatter.generated = { by: actor, at: new Date().toISOString() };
      const updated = knowledge.writeConcept({
        id: existing.id,
        frontmatter,
        body: body !== undefined ? body : existing.body,
      });
      res.json({ page: conceptView(updated) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/pages/:id(*)/publish", (req, res) => {
    const groups = req.user?.groups || [];
    if (!groups.includes("platform")) return res.status(403).json({ error: "platform admin required" });
    try {
      const removed = knowledge.unpublishConcept(req.params.id);
      if (!removed) return res.status(404).json({ error: "Not found" });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/knowledge/pages/:id(*)", (req, res) => {
    const removed = knowledge.deleteConcept(req.params.id);
    if (!removed) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  });

  app.post("/api/knowledge/pages/:id(*)/verify", (req, res) => {
    const actor = humanActor(req);
    if (!actor) return res.status(401).json({ error: "登录后才能审核", code: "unauthenticated" });
    try {
      const verified = knowledge.verifyConcept(req.params.id, actor);
      res.json({ page: conceptView(verified) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/publish", (req, res) => {
    try {
      const by = req.user?.email || req.ssoUser?.email || "local";
      res.json({ page: knowledge.publishConcept(req.params.id, { by, groups: callerGroups(req) }) });
    } catch (err) {
      const status = err.message === "publish_not_authorized" ? 403 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/rename", (req, res) => {
    try {
      const { to, keepStub } = req.body || {};
      if (!to) return res.status(400).json({ error: "to is required" });
      const renamed = knowledge.renameConcept(req.params.id, String(to), { keepStub: Boolean(keepStub) });
      res.json({ page: conceptView(renamed) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/map", (_req, res) => {
    try {
      res.json(generateIndexMap(knowledge.knowledgeDir()));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/knowledge/pages/:id(*)/links", (req, res) => {
    try {
      const { to, remove } = req.body || {};
      if (!to) return res.status(400).json({ error: "to is required" });
      const linked = knowledge.addLink(req.params.id, String(to), { remove: Boolean(remove) });
      res.json({ page: conceptView(linked) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/health", (_req, res) => {
    try {
      const result = lintBundle(knowledge.knowledgeDir());
      res.json({ ...result, report: formatReport(result) });
    } catch (err) {
      res.status(500).json({ error: err.message, degraded: true });
    }
  });

  app.get("/api/knowledge/computations", (_req, res) => {
    res.json({ computations: listComputations() });
  });

  app.post("/api/knowledge/pages/:id(*)/compute", async (req, res) => {
    try {
      const page = knowledge.getConcept(req.params.id, { groups: callerGroups(req) });
      if (!page) return res.status(404).json({ error: "Not found" });
      const result = await runAndRecord(page, req.body?.inputs || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get("/api/knowledge/graph", (_req, res) => {
    const port = knowledge.getStoragePort();
    const nodes = port.listKnowledgePageRows().map((p) => ({
      id: p.id,
      title: p.title || p.id,
      type: p.type,
      trust: p.trust,
      status: p.status,
    }));
    const edges = port.listKnowledgeLinks().filter((e) => e.resolved).map((e) => ({ from: e.fromId, to: e.toId }));
    res.json({ nodes, edges });
  });

  app.get("/api/knowledge/digest", (_req, res) => {
    const port = knowledge.getStoragePort();
    res.json({ status: digestStatus(), recent: port.listKnowledgeDigests(10) });
  });

  app.post("/api/knowledge/digest/run", async (_req, res) => {
    const result = await runDigest();
    res.json(result);
  });

  app.post("/api/knowledge/reindex", (_req, res) => {
    try {
      res.json(knowledge.rebuildIndex());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}