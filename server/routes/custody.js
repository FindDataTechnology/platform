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
import { buildCustodyArchive, writeExportAudit, finishExportAudit, readExportAudit } from "../custody-export.js";
import { KINDS, kindOf, readPolicy, writePolicy, planPrune, applyPrune, readAudit } from "../custody-retention.js";
import { runBackup, listBackups, readBackupSettings, writeBackupSettings, backupConfigured, backupTarget } from "../custody-backup.js";
import { restoreArchive, runRestoreDrill, backupUsable, readLastDrill } from "../custody-restore.js";
import { s3DownloadToFile } from "../../lib/s3.js";
import fs2 from "node:fs";
import os2 from "node:os";

const LINK_TTL_MS = 60 * 60 * 1000;

// ── dir usage (du-ish) ──────────────────────────────────────────────────────
// This walk touches every file under a cell (~29k on the heaviest): sync stat
// here blocked the cell event loop ~43s per request (measured on the heaviest
// production cell; a pod eviction was traced back to it).
// Two fixes: the walk is async (yields between entries), and results are
// cached per dir with a short TTL so repeat calls never re-walk. Summary
// numbers may lag reality by up to the TTL; the response's tolerance note
// already covers "bytes are approximate".
const USAGE_TTL_MS = 30 * 1000;
const usageCache = new Map(); // dir -> { at, promise }; at=0 marks an in-flight walk

/** Reset the dir-usage cache (test hook; production code never needs it). */
export function resetUsageCache() {
  usageCache.clear();
}

// Stat in batches: one await per file makes a 29k-file walk crawl; an
// unbounded Promise.all over a huge dir would block the loop building promises.
const STAT_BATCH = 256;

async function walkUsage(root) {
  let bytes = 0;
  let files = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let dirents;
    try { dirents = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch { continue; } // missing/unreadable dir counts as empty, same as the sync walk
    const fileEntries = [];
    for (const entry of dirents) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) fileEntries.push(full);
    }
    for (let i = 0; i < fileEntries.length; i += STAT_BATCH) {
      const stats = await Promise.all(fileEntries.slice(i, i + STAT_BATCH).map((p) =>
        fs.promises.stat(p).catch(() => null), // vanished between readdir and stat
      ));
      for (const st of stats) if (st) { bytes += st.size; files += 1; }
    }
  }
  return { bytes, files };
}

/** Cached async dir usage: concurrent callers share one walk, fresh callers reuse it for USAGE_TTL_MS. */
function dirUsage(root) {
  const hit = usageCache.get(root);
  if (hit && (hit.at === 0 || Date.now() - hit.at < USAGE_TTL_MS)) return hit.promise;
  const entry = { at: 0, promise: null };
  entry.promise = walkUsage(root).then(
    (value) => { entry.at = Date.now(); return value; },
    (err) => { usageCache.delete(root); throw err; },
  );
  usageCache.set(root, entry);
  return entry.promise;
}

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
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const actor = req.user?.email ?? null;
    const id = crypto.randomUUID();
    const job = { status: "running", createdAt: Date.now(), label: label ?? null, kinds: kinds ?? null };
    jobs.set(id, job);
    // Recorded before the detached work starts: a crash mid-export still leaves
    // "who asked for what", just without an outcome.
    writeExportAudit({ exportId: id, actor, kinds: kinds ?? null, since: since ?? null, until: until ?? null, label: label ?? null }, db);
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
        finishExportAudit(id, { status: "ready", bytes: out.bytes, entries: out.manifest.entries.length }, db);
        console.log(`[custody] export ${id} ready (${out.bytes} bytes, ${out.manifest.entries.length} entries)`);
      } catch (err) {
        job.status = "failed";
        job.error = String(err?.message || err);
        finishExportAudit(id, { status: "failed", error: job.error }, db);
        console.warn(`[custody] export ${id} failed: ${job.error}`);
      }
    })();
  });

  // ── Storage summary (P5) ─────────────────────────────────────────────────
  // Read-only. Every number names its own source so "uses 3GB" cannot be read
  // two ways: chat bytes are DB row content (SQLite LENGTH), file bytes are
  // on-disk sizes. The tolerance note ships in the response, not only here.
  app.get("/api/storage/summary", async (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    // try/catch keeps the old sync-throw→500 semantics: express does not catch
    // rejections from async handlers.
    try {
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const root = cellRoot();
    const usage = {
      cron: { sessions: 0, messages: 0, bytes: 0 },
      bot: { sessions: 0, messages: 0, bytes: 0 },
      chat: { sessions: 0, messages: 0, bytes: 0 },
    };
    if (db) {
      try {
        const rows = db.prepare(
          `SELECT s.id AS id, COUNT(m.id) AS messages,
                  COALESCE(SUM(LENGTH(m.content)),0) + COALESCE(SUM(LENGTH(COALESCE(m.blocks,''))),0) AS bytes
           FROM chat_sessions s LEFT JOIN chat_messages m ON m.session_id = s.id
           GROUP BY s.id`,
        ).all();
        for (const r of rows) {
          const cat = usage[kindOf(r.id)];
          cat.sessions += 1;
          cat.messages += Number(r.messages);
          cat.bytes += Number(r.bytes);
        }
      } catch { /* no chat tables yet: zero usage, not a 500 */ }
    }
    const [transcripts, resources] = await Promise.all([
      dirUsage(path.join(root, "dsh", "sessions")),
      dirUsage(path.join(root, "data", "resources-store")),
    ]);

    // Reuse the retention plan verbatim: the reclaimable figure IS what the
    // preview would delete, so the two surfaces can never disagree.
    let reclaimable = { sessions: 0, messages: 0, bytes: 0, transcripts: 0, transcriptsBytes: 0, byKind: {} };
    if (db) {
      const plan = planPrune(readPolicy(db), db);
      const transcriptsRoot = path.join(root, "dsh", "sessions");
      let transcriptBytes = 0;
      for (const id of plan.transcripts) {
        try {
          for (const ws of fs.readdirSync(transcriptsRoot)) transcriptBytes += (await dirUsage(path.join(transcriptsRoot, ws, id))).bytes;
        } catch { /* a missing sessions root is "nothing to reclaim" */ }
      }
      reclaimable = {
        sessions: plan.sessions.length,
        messages: plan.messages,
        bytes: plan.bytes,
        transcripts: plan.transcripts.length,
        transcriptsBytes: transcriptBytes,
        byKind: plan.byKind,
      };
    }

    const last = listBackups(db, 1)[0] ?? null;
    const backup = {
      configured: backupConfigured(),
      enabled: readBackupSettings(db).enabled,
      lastRun: last
        ? {
            id: last.id,
            status: last.status,
            startedAt: new Date(last.started_at).toISOString(),
            finishedAt: last.finished_at ? new Date(last.finished_at).toISOString() : null,
            bytes: last.bytes ?? null,
            usable: last.status === "ready" ? backupUsable(db, last.id) : false,
            error: last.error ?? null,
            // Distinguishes "not drilled yet" from "drill ran and failed": both
            // read usable=false, but only the latter is a failure the user can act on.
            lastDrill: readLastDrill(db, last.id),
          }
        : null,
    };

    res.json({
      cellId: cellId(),
      usage: { cron: usage.cron, bot: usage.bot, chat: usage.chat, transcripts, resources },
      reclaimable,
      backup,
      method: {
        chatBytes: "chat/cron/bot 的 bytes = SUM(LENGTH(content)+LENGTH(blocks))，是 UTF-8 字符计数而非磁盘字节；未计入数据库页、索引与空闲页",
        fileBytes: "transcripts/resources 为递归 stat 的文件大小之和，与 du 同口径（不计文件系统块对齐与目录项）",
        reclaimable: "取自当前策略的 retention 计划（planPrune），与 POST /api/custody/retention/preview 同口径；transcriptsBytes 是随 cron 删除的转录目录磁盘大小",
        tolerance: "行数精确；chat 字节低于 UTF-8 实际字节（中文约 1/3），app.db 实际占盘更高；文件字节与 du 只差块对齐（<4KB/文件）；文件字节结果缓存 30s，刚写入/刚删除的文件可能滞后一轮",
      },
    });
    } catch (err) {
      res.status(500).json({ error: String(err?.message || err) });
    }
  });

  // ── Retention policy (P2) ────────────────────────────────────────────────
  app.get("/api/custody/retention", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const policy = readPolicy(ctx.db?.getDb?.() ?? ctx.db);
    res.json({
      kinds: KINDS,
      policy: Object.fromEntries(KINDS.map((k) => [k, policy[k]])),
      overrides: [...(policy.overrides ?? new Map())].map(([jobId, p]) => ({ jobId, ...p })),
      audit: readAudit(ctx.db?.getDb?.() ?? ctx.db, 20).map((a) => ({ ...a, at: new Date(a.at).toISOString() })),
      note: "windowDays=0 表示永久保留；keepLast 是每个定时任务至少保留的最近次数",
    });
  });

  app.put("/api/custody/retention", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const { kind, jobId, windowDays, keepLast } = req.body ?? {};
    if (!jobId && !KINDS.includes(kind)) return res.status(400).json({ error: "kind must be one of cron, bot, chat" });
    if (!Number.isFinite(Number(windowDays)) || Number(windowDays) < 0) return res.status(400).json({ error: "windowDays must be >= 0" });
    try {
      writePolicy({ kind, jobId, windowDays: Number(windowDays), keepLast: Number(keepLast) || 0 }, ctx.db?.getDb?.() ?? ctx.db);
    } catch (err) {
      return res.status(400).json({ error: String(err?.message || err) });
    }
    res.json({ ok: true });
  });

  app.post("/api/custody/retention/preview", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const plan = planPrune(readPolicy(db), db);
    res.json({
      byKind: plan.byKind,
      sessions: plan.sessions.length,
      messages: plan.messages,
      bytes: plan.bytes,
      // transcripts only follow a cron delete; shown here so the number is not a surprise
      transcripts: plan.transcripts.length,
      sample: plan.sessions.slice(0, 10).map((s) => ({ id: s.id, kind: s.kind, updatedAt: s.updated_at })),
    });
  });

  app.post("/api/custody/retention/apply", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    if (req.body?.confirm !== true) return res.status(400).json({ error: "confirm: true is required" });
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const plan = planPrune(readPolicy(db), db);
    const result = applyPrune(plan, { actor: req.user?.email ?? null, note: req.body?.note ?? null, db });
    // Cron transcripts follow the index: leaving them behind would make the
    // session list "rebuildable" into empty conversations.
    let removedTranscripts = 0;
    if (req.body?.includeTranscripts === true) {
      const sessionsRoot = path.join(cellRoot(), "dsh", "sessions");
      for (const id of result.transcripts) {
        try {
          for (const ws of fs.readdirSync(sessionsRoot)) {
            const dir = path.join(sessionsRoot, ws, id);
            if (fs.existsSync(dir)) { fs.rmSync(dir, { recursive: true, force: true }); removedTranscripts += 1; }
          }
        } catch { /* a missing sessions root is "nothing to remove" */ }
      }
    }
    res.json({ ok: true, sessions: result.sessions, transcriptsRemoved: removedTranscripts, planned: plan.sessions.length });
  });

  // ── RustFS backup (P3) ───────────────────────────────────────────────────
  app.get("/api/custody/backups", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const target = backupTarget();
    res.json({
      configured: backupConfigured(target),
      target: { endpoint: target.endpoint || null, bucket: target.bucket || null },
      settings: readBackupSettings(db),
      backups: listBackups(db).map((b) => ({
        ...b,
        startedAt: new Date(b.started_at).toISOString(),
        finishedAt: b.finished_at ? new Date(b.finished_at).toISOString() : null,
        usable: b.status === "ready" ? backupUsable(db, b.id) : false,
      })),
    });
  });

  app.put("/api/custody/backup/settings", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled must be boolean" });
    writeBackupSettings({ enabled: req.body.enabled }, ctx.db?.getDb?.() ?? ctx.db);
    res.json({ ok: true, ...readBackupSettings(ctx.db?.getDb?.() ?? ctx.db) });
  });

  app.post("/api/custody/backup", async (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    if (!backupConfigured()) return res.status(409).json({ error: "backup target not configured (RustFS)" });
    const kinds = Array.isArray(req.body?.kinds) ? req.body.kinds : null;
    const result = await runBackup({ db: ctx.db?.getDb?.() ?? ctx.db, cellId: cellId(), dataDir: cellRoot(), kinds });
    res.status(result.status === "ready" ? 200 : 502).json(result);
  });

  // ── Restore + drill (P4) ─────────────────────────────────────────────────
  // Stream to a temp file: a custody archive can be hundreds of MB and the
  // restore path must not hold it in memory.
  const fetchArchiveFile = async (key) => {
    const target = backupTarget();
    if (!backupConfigured(target)) throw new Error("backup target not configured (RustFS)");
    const file = path.join(os2.tmpdir(), `custody-restore-${Date.now()}.zip`);
    const got = await s3DownloadToFile({ ...target, key, filePath: file });
    if (!got?.ok) throw new Error(`RustFS read failed: ${got?.status ?? "unknown"} ${got?.error ?? ""}`.trim());
    return file;
  };

  // Restore ONLY into a fresh sibling directory. Restoring over the live tree is
  // deliberately not exposed: the customer-facing entry is "bring the backup
  // back somewhere I can inspect", not "rewrite what is running". The live
  // index is untouched (restoreArchive is additive: INSERT OR IGNORE for
  // sessions, skip-existing for messages/files).
  app.post("/api/custody/restore", async (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    if (req.body?.target !== "new-space") return res.status(400).json({ error: 'target must be "new-space"' });
    if (req.body?.confirm !== true) return res.status(400).json({ error: "confirm: true is required" });
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const backupId = String(req.body?.backupId ?? "");
    if (!backupId) return res.status(400).json({ error: "backupId is required" });
    const row = listBackups(db, 200).find((b) => b.id === backupId);
    if (!row || row.status !== "ready" || !row.object_key) return res.status(404).json({ error: "no ready backup with that id" });
    try {
      const file = await fetchArchiveFile(row.object_key);
      try {
        const dest = path.join(path.dirname(cellRoot()), `${cellId()}-restored-${Date.now()}`);
        const counts = await restoreArchive({ db, archivePath: file, dataDir: dest });
        res.json({ ok: true, target: "new-space", path: dest, ...counts });
      } finally {
        try { fs2.rmSync(file, { force: true }); } catch { /* best effort */ }
      }
    } catch (err) {
      res.status(502).json({ ok: false, error: String(err?.message || err) });
    }
  });

  app.post("/api/custody/drill", async (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    const db = ctx.db?.getDb?.() ?? ctx.db;
    const wanted = req.body?.backupId ? String(req.body.backupId) : null;
    const row = wanted
      ? listBackups(db, 200).find((b) => b.id === wanted)
      : listBackups(db, 200).find((b) => b.status === "ready");
    if (!row || row.status !== "ready") return res.status(404).json({ error: "no ready backup to drill" });
    const result = await runRestoreDrill({ db, backup: row, getArchiveFile: fetchArchiveFile });
    res.status(result.ok ? 200 : 502).json({ backupId: row.id, ...result });
  });

  app.get("/api/custody/exports", (req, res) => {
    if (!ctx.requireAdmin(req, res)) return;
    sweep();
    const db = ctx.db?.getDb?.() ?? ctx.db;
    res.json({
      audit: readExportAudit(db, 20),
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
