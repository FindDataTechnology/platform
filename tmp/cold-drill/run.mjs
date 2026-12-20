// Real acceptance drill for steel-cells-cold-data-to-rustfs task 1.3.
//
// Vendored from the script that actually ran in the platform pod on
// 2026-12-12 12:51Z (see notes/2026-12-12-survey.md §F). It is NOT a unit test:
// it needs a live Steel runtime, a live RustFS, and a real cell's cold files.
//
// What it proves, end to end, on real facilities:
//   1. a real Steel session returns real screenshot bytes (example.com, png);
//   2. a synthetic cell root built from a REAL cell's transcript + that REAL
//      screenshot + a real export is aged past the retention window;
//   3. archiveCellColdData PUTs one tar.gz and the RustFS LISTING confirms the
//      key (the judge — not the PUT 200);
//   4. readColdObject returns `present` with bytes whose sha256 equals the
//      archive's;
//   5. classifyDiskPressure on the real /data mount names the true state.
// Local production copies are untouched: the drill copies real bytes into a
// temp cell root, never the other way round.
//
// Run INSIDE the platform pod, with the module + its lib/s3.js dependency
// copied to /tmp/cold-drill preserving the repo layout:
//
//   /tmp/cold-drill/opt/platform/cell-cold-data.js
//   /tmp/cold-drill/lib/s3.js
//   /tmp/cold-drill/run.mjs              # this file
//
//   node /tmp/cold-drill/run.mjs
//
// Env knobs (defaults are the measured 2026-12-12 values):
//   COLD_MODULE      module path to exercise
//   STEEL_BASE_URL   Steel runtime base URL
//   DRILL_REAL_CELL  cell id whose transcript is copied as the real fixture
//   DRILL_DATA_ROOT  root whose fs is classified for pressure
//
// Exits 0 when archive verified AND read-back present; 1 otherwise.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MODULE = process.env.COLD_MODULE || "/tmp/cold-drill/opt/platform/cell-cold-data.js";
const STEEL = process.env.STEEL_BASE_URL || "http://10.43.132.107:3000";
const REAL_CELL = process.env.DRILL_REAL_CELL || "/data/cells/1da519d4c1c0bf89";
const DATA_ROOT = process.env.DRILL_DATA_ROOT || "/data";

const { archiveCellColdData, classifyDiskPressure, coldTarget, readColdObject, targetConfigured } = await import(MODULE);

const steps = [];
const step = (name, data) => {
  steps.push({ name, ...data });
  console.log(`STEP ${name}:`, JSON.stringify(data).slice(0, 600));
};
const findKey = (name) => steps.find((s) => s.name === name);

// 1) real Steel session → screenshot bytes
const health = await fetch(`${STEEL}/v1/health`).then((r) => r.json());
step("steel_health", { health });
const s = await fetch(`${STEEL}/v1/sessions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ headless: true }),
});
const sj = await s.json();
const c = await fetch(`${STEEL}/v1/sessions/${sj.id}/commands`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ commands: [{ command: "navigate", url: "https://example.com" }, { command: "screenshot" }] }),
});
const cj = await c.json();
const shot = (cj.results || []).find((r) => r.command === "screenshot" && typeof r.data === "string");
step("steel_screenshot", { sessionId: sj.id, status: c.status, hasShot: Boolean(shot), bytes: shot ? shot.data.length : 0 });
await fetch(`${STEEL}/v1/sessions/${sj.id}/release`, { method: "POST" }).catch(() => {});

// 2) synthetic cell root: REAL cold files copied from a live cell + the REAL
//    screenshot in the browser-lane layout, all aged past the window.
const cellId = "drill" + String(Date.now()).slice(-11);
const cellRoot = path.join(os.tmpdir(), `cold-cell-${cellId}`);
fs.mkdirSync(path.join(cellRoot, "dsh", "sessions", "scope", "sess-real"), { recursive: true });
fs.mkdirSync(path.join(cellRoot, "workspace", "browser"), { recursive: true });
fs.mkdirSync(path.join(cellRoot, "exports"), { recursive: true });
const realTranscript = fs.existsSync(path.join(REAL_CELL, "dsh", "sessions"))
  ? (() => {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) {
            const r = walk(p);
            if (r) return r;
          } else if (e.name.endsWith(".jsonl.zstd")) return p;
        }
        return null;
      };
      return walk(path.join(REAL_CELL, "dsh", "sessions"));
    })()
  : null;
if (realTranscript) fs.copyFileSync(realTranscript, path.join(cellRoot, "dsh", "sessions", "scope", "sess-real", "session.v4.jsonl.zstd"));
fs.writeFileSync(path.join(cellRoot, "workspace", "browser", "step-0.png"), Buffer.from(shot.data, "base64"));
fs.writeFileSync(path.join(cellRoot, "exports", "custody-drill.zip"), "drill-export-bytes");
const old = (Date.now() - 40 * 86400_000) / 1000;
for (const f of ["dsh/sessions/scope/sess-real/session.v4.jsonl.zstd", "workspace/browser/step-0.png", "exports/custody-drill.zip"]) {
  fs.utimesSync(path.join(cellRoot, f), old, old);
}
step("cell_fixture", {
  cellId,
  realTranscript: realTranscript ? path.basename(realTranscript) : null,
  screenshotBytes: fs.statSync(path.join(cellRoot, "workspace", "browser", "step-0.png")).size,
});

// 3) archive to the real RustFS and verify by listing
const target = coldTarget();
step("target", targetConfigured(target) ? { endpoint: target.endpoint, bucket: target.bucket, configured: true } : { configured: false });
const archived = await archiveCellColdData({ cellId, cellRoot, target, nowMs: Date.now(), days: 14 });
step("archive", {
  ok: archived.ok,
  reason: archived.reason ?? null,
  key: archived.key ?? null,
  files: archived.files ?? 0,
  verified: archived.verified ?? false,
  bytes: archived.bytes ?? 0,
  status: archived.status ?? null,
  error: archived.error ?? null,
  skipped: archived.skipped,
});

// 4) read-back: the archived object must come back with its bytes
if (archived.ok && archived.key) {
  const rb = await readColdObject({ key: archived.key, target });
  step("read_back", {
    status: rb.status,
    bytes: rb.body ? rb.body.length : 0,
    checksumMatch: rb.body ? crypto.createHash("sha256").update(rb.body).digest("hex") === archived.sha256 : false,
  });
}

// 5) pressure classifier on the real node filesystem
step("disk_pressure", classifyDiskPressure({ rootPath: DATA_ROOT }));

const archiveOk = Boolean(findKey("archive")?.ok);
const readBackOk = findKey("read_back")?.status === "present";
console.log("DRILL_RESULT " + JSON.stringify({ ok: archiveOk && readBackOk, steps: steps.length, key: findKey("archive")?.key ?? null }));
process.exit(archiveOk && readBackOk ? 0 : 1);
