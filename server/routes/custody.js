// Custody routes (openspec: customer-data-custody P1).
//
// Export is deliberately asynchronous: a customer's cell can hold gigabytes of
// transcripts, and holding an HTTP request open for a zip of that size is how
// exchanges turn into "it hung and I retried five times". POST starts a job,
// GET :id answers its state, GET :id/download streams the finished file.
//
// Access: tenant admin only. The archive is the whole account's memory — the
// single most sensitive object this service produces.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PLATFORM_DATA_DIR } from "../../paths.js";
import { buildCustodyArchive } from "../custody-export.js";

const LINK_TTL_MS = 60 * 60 * 1000;

export function registerCustodyRoutes(ctx) {
  const { app } = ctx;
  const jobs = new Map(); // id -> { status, path?, bytes?, digest?, error?, createdAt, expiresAt }

  const cellRoot = () => {
    // A cell keeps its tree under <root>/{data,dsh}; PLATFORM_DATA_DIR is <root>/data.
    if (PLATFORM_DATA_DIR) return path.dirname(PLATFORM_DATA_DIR);
    return process.cwd();
  };
  const cellId = () => process.env.CELL_ID || crypto.createHash("sha256").update(cellRoot()).digest("hex").slice(0, 16);

  const sweep = () => {
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (job.expiresAt && now > job.expiresAt) {
        try { if (job.path) fs.rmSync(job.path, { force: true }); } catch { /* already gone */ }
        jobs.delete(id);
      }
    }
  };

  app.post("/api/custody/export", async (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const { kinds, since, until, label } = req.body ?? {};
    if (kinds !== undefined && (!Array.isArray(kinds) || kinds.some((k) => !["chat", "transcripts", "resources"].includes(k)))) {
      return res.status(400).json({ error: "kinds must be a subset of chat, transcripts, resources" });
    }
    const id = crypto.randomUUID();
    const job = { status: "running", createdAt: Date.now(), label: label ?? null, kinds: kinds ?? null };
    jobs.set(id, job);
    res.status(202).json({ id, status: "running" });

    // Detached on purpose: the request has already been answered.
    void (async () => {
      try {
        const out = await buildCustodyArchive({
          db: ctx.db?.getDb?.() ?? ctx.db,
          cellId: cellId(),
          dataDir: cellRoot(),
          kinds: kinds ?? ["chat", "transcripts", "resources"],
          since: since ?? null,
          until: until ?? null,
          label: label ?? null,
        });
        Object.assign(job, {
          status: "ready",
          path: out.path,
          bytes: out.bytes,
          digest: out.digest,
          entries: out.manifest.entries.length,
          expiresAt: Date.now() + LINK_TTL_MS,
        });
        console.log(`[custody] export ${id} ready (${out.bytes} bytes, ${out.manifest.entries.length} entries)`);
      } catch (err) {
        job.status = "failed";
        job.error = String(err?.message || err);
        console.warn(`[custody] export ${id} failed: ${job.error}`);
      }
    })();
  });

  app.get("/api/custody/exports", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    sweep();
    res.json({
      exports: [...jobs].map(([id, j]) => ({
        id,
        status: j.status,
        label: j.label,
        createdAt: new Date(j.createdAt).toISOString(),
        bytes: j.bytes ?? null,
        digest: j.digest ?? null,
        entries: j.entries ?? null,
        expiresAt: j.expiresAt ? new Date(j.expiresAt).toISOString() : null,
        error: j.error ?? null,
      })),
    });
  });

  app.get("/api/custody/exports/:id", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "not found" });
    res.json({
      id: req.params.id,
      status: job.status,
      bytes: job.bytes ?? null,
      digest: job.digest ?? null,
      entries: job.entries ?? null,
      error: job.error ?? null,
      expiresAt: job.expiresAt ? new Date(job.expiresAt).toISOString() : null,
    });
  });

  app.get("/api/custody/exports/:id/download", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const job = jobs.get(req.params.id);
    if (!job || job.status !== "ready" || !job.path) return res.status(404).json({ error: "not ready" });
    if (Date.now() > job.expiresAt) return res.status(410).json({ error: "link expired; export again" });
    res.setHeader("content-type", "application/zip");
    res.setHeader("content-disposition", `attachment; filename="${path.basename(job.path)}"`);
    res.setHeader("cache-control", "private, no-store");
    fs.createReadStream(job.path).pipe(res);
  });
}
