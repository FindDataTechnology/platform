#!/usr/bin/env node
// ── jobs.json compatibility reconciliation (facet-work-route 3.2) ────────────
//
// Reads an existing 壹座 jobs.json and answers, per record: can the kernel work
// route declare this schedule verbatim? Every record is accounted for — a
// record is either accepted (with the exact kernel cadence), explicitly
// excluded (manual task / no cadence), or rejected with the legal shape and a
// transcription suggestion. Nothing is silently dropped.
//
//   node scripts/facet-work-compat.mjs --jobs <path> [--out <json>]
//   node scripts/facet-work-compat.mjs --jobs <path> --catchup off
//
// Exit 0 = the report covers every record and every rejection carries a reason.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  parseCadence,
  cadencePeriodMs,
} from "../packages/facet-kernel/src/work.js";

const SIX_HOURS = 6 * 60 * 60 * 1000;

function safeParse(fn, _label) {
  try {
    return { ok: true, value: fn(), error: null };
  } catch (err) {
    return { ok: false, value: null, error: { code: err?.code ?? "INVALID_CADENCE", message: err?.message || String(err), legal: err?.details?.legal ?? null } };
  }
}

/**
 * Translate ONE existing job record to a kernel cadence declaration.
 * Returns { status: "accepted"|"excluded"|"rejected", cadence?, notes[], reason? }.
 */
export function translateJob(job, { catchup = true, now = Date.now() } = {}) {
  const notes = [];
  if (!job || typeof job !== "object") {
    return { status: "rejected", reason: "record is not an object", notes };
  }
  if (job.trigger !== "schedule") {
    return { status: "excluded", reason: `trigger='${job.trigger ?? "missing"}' — manual task, no cadence`, notes };
  }

  const _recurring = Boolean(job.cron || job.interval);
  const capped = job.maxRuns != null;
  const cadenceInput = {};
  if (job.cron) {
    if (typeof job.cron !== "string") return { status: "rejected", reason: "cron is not a string", notes };
    cadenceInput.cron = job.cron;
    if (!job.tz) {
      // The kernel requires an explicit IANA tz. The HOST resolves a legacy
      // null to UTC at acceptance — an explicit decision, recorded here.
      cadenceInput.tz = "UTC";
      notes.push("tz was null; host declares UTC explicitly");
    } else {
      cadenceInput.tz = job.tz;
    }
  } else if (job.interval) {
    cadenceInput.every = { number: job.interval.number, unit: job.interval.unit };
    if (job.anchor || job.createdAt) {
      cadenceInput.anchor = job.anchor || job.createdAt;
      if (!job.anchor) notes.push("anchor missing; host uses createdAt");
    } else {
      return { status: "rejected", reason: "interval has neither anchor nor createdAt", notes };
    }
  } else if (job.when) {
    cadenceInput.at = job.when;
  } else {
    return { status: "rejected", reason: "no cadence form (cron/interval/when all absent)", notes };
  }

  if (capped) {
    cadenceInput.maxRuns = job.maxRuns;
  }
  if (job.paused === true) cadenceInput.paused = true;

  const parsed = safeParse(() => parseCadence(cadenceInput), "cadence");

  // Miss policy: the host's catch-up discipline becomes an EXPLICIT kernel
  // declaration (never an invisible host behaviour). Interval/once have no
  // cron gap to catch up here; the fleet makeup path stays an executor concern.
  if (catchup && job.cron && !job.paused) {
    try {
      const base = parsed.ok ? parsed.value : parseCadence(cadenceInput);
      const period = cadencePeriodMs(base, now);
      if (period != null) {
        cadenceInput.missPolicy = "catchUpOnce";
        cadenceInput.toleranceMs = Math.max(2 * period, SIX_HOURS);
        notes.push(`catch-up declaration: tolerance ${cadenceInput.toleranceMs}ms (2×period, 6h floor)`);
      }
    } catch {
      notes.push("catch-up not declared: period could not be derived");
    }
  }

  const finalParse = parsed.ok ? safeParse(() => parseCadence(cadenceInput), "cadence") : parsed;
  if (!finalParse.ok) {
    return {
      status: "rejected",
      reason: finalParse.error.message,
      legal: finalParse.error.legal,
      rejectedCadence: cadenceInput,
      notes,
      suggestion: recurrenceSuggestion(job),
    };
  }
  return {
    status: "accepted",
    cadence: finalParse.value,
    original: summarizeOriginal(job),
    notes,
  };
}

function summarizeOriginal(job) {
  return {
    cron: job.cron ?? null,
    interval: job.interval ?? null,
    when: job.when ?? null,
    tz: job.tz ?? null,
    maxRuns: job.maxRuns ?? null,
    runs: job.runs ?? null,
    paused: job.paused === true,
  };
}

// A concrete transcription hint for a rejected record — never a silent drop.
function recurrenceSuggestion(job) {
  if (job.cron && typeof job.cron === "string" && job.cron.trim().startsWith("@")) {
    return "replace the macro with its 5-field equivalent + explicit tz";
  }
  if (job.cron && typeof job.cron === "string" && job.cron.trim().split(/\s+/).length === 6) {
    return "drop the seconds field (5-field form) or split the task into two 5-field declarations";
  }
  if (job.interval) {
    return "declare every N (1–200) with an explicit anchor, or move to a cron form if the unit is sub-minute";
  }
  return "declare one of cron(+tz) | at(ISO) | every(N,unit,anchor)";
}

export function compatReport(jobs, opts = {}) {
  const items = [];
  for (const job of jobs) {
    const translated = translateJob(job, opts);
    items.push({
      id: job?.id ?? "(no id)",
      trigger: job?.trigger ?? null,
      type: job?.type ?? null,
      status: translated.status,
      ...(translated.reason ? { reason: translated.reason } : {}),
      ...(translated.legal ? { legal: translated.legal } : {}),
      ...(translated.cadence ? { cadence: translated.cadence } : {}),
      ...(translated.suggestion ? { suggestion: translated.suggestion } : {}),
      ...(translated.original ? { original: translated.original } : {}),
      ...(translated.notes?.length ? { notes: translated.notes } : {}),
      sourceTag: job?.sourceTag ?? null,
    });
  }
  const counts = { accepted: 0, excluded: 0, rejected: 0 };
  for (const item of items) counts[item.status] += 1;
  return {
    total: items.length,
    ...counts,
    schedule: items.filter((item) => item.trigger === "schedule").length,
    items,
  };
}

function isEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  const argv = process.argv.slice(2);
  const index = argv.indexOf("--jobs");
  const jobsPath = index === -1 ? null : argv[index + 1];
  if (!jobsPath) {
    console.error("usage: node scripts/facet-work-compat.mjs --jobs <jobs.json> [--out <report.json>] [--catchup on|off]");
    process.exit(2);
  }
  const outIndex = argv.indexOf("--out");
  const outPath = outIndex === -1 ? null : argv[outIndex + 1];
  const catchupIndex = argv.indexOf("--catchup");
  const catchup = catchupIndex === -1 ? true : argv[catchupIndex + 1] !== "off";
  const bytes = fs.readFileSync(jobsPath);
  const jobs = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(jobs)) {
    console.error(`✗ ${jobsPath} is not a jobs array`);
    process.exit(1);
  }
  const report = {
    generatedAt: new Date().toISOString(),
    source: {
      path: path.resolve(jobsPath),
      bytes: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16),
    },
    catchup,
    ...compatReport(jobs, { catchup }),
  };
  // The contract of this report: every record accounted for, every rejection
  // carries a reason and a suggestion.
  const missingStatus = report.items.filter((item) => !["accepted", "excluded", "rejected"].includes(item.status));
  const silentRejection = report.items.filter((item) => item.status === "rejected" && (!item.reason || !item.suggestion));
  const counted = report.accepted + report.excluded + report.rejected;
  if (report.total !== jobs.length || counted !== jobs.length || missingStatus.length || silentRejection.length) {
    console.error(JSON.stringify({ ok: false, total: report.total, jobs: jobs.length, counted, missingStatus, silentRejection }, null, 2));
    process.exit(1);
  }
  if (outPath) fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({
    ok: true,
    source: report.source,
    total: report.total,
    schedule: report.schedule,
    accepted: report.accepted,
    excluded: report.excluded,
    rejected: report.rejected,
    rejections: report.items.filter((item) => item.status === "rejected").slice(0, 20),
    acceptedForms: Object.fromEntries(
      ["cron", "every", "at"].map((kind) => [kind, report.items.filter((item) => item.cadence?.kind === kind).length]),
    ),
    notes: {
      tzDefaulted: report.items.filter((item) => item.notes?.some((note) => note.includes("tz was null"))).length,
      anchorFromCreatedAt: report.items.filter((item) => item.notes?.some((note) => note.includes("anchor missing"))).length,
      catchupDeclared: report.items.filter((item) => item.notes?.some((note) => note.includes("catch-up declaration"))).length,
    },
    out: outPath ? path.resolve(outPath) : null,
  }, null, 2));
  process.exit(0);
}
