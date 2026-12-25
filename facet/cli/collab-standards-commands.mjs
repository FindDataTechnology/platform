// ── facet standards: long-term standards registry CLI (collab-standards/1) ──
//
//   facet standards list [--kind <k>] [--status <s>] [--q <text>] [--limit N]
//   facet standards show --id <standardId> [--include all|versions,revisions,events]
//   facet standards refresh [--root <repo>] [--constraints-dir <dir>] [--no-narrative]
//   facet standards revisions [--standard-id <id>] [--status proposed|approved|rejected] [--limit N]
//   facet standards propose --id <standardId> (--content <text> | --content-file <file>)
//                           [--title <t>] [--proposed-version <v>] [--submitted-by <id>] [--reason <text>]
//   facet standards approve --revision <revisionId> --approver <id> [--role <role>] [--reason <text>]
//   facet standards reject --revision <revisionId> --approver <id> [--role <role>] [--reason <text>]
//
// Output is one JSON object per line. PG is required (shared 5432 instance,
// database `facet`; FACET_NARRATIVE_DATABASE_URL overrides).

import fs from "node:fs";
import path from "node:path";
import { createCollabStandardsStore } from "../../lib/collab-standards-store.js";
import { createWorkNarrativeStore } from "../../lib/work-narrative-store.js";
import { refreshStandardsCatalog } from "../../lib/collab-standards.js";

export const STANDARDS_USAGE = [
  "usage: facet standards <list|show|refresh|revisions|propose|approve|reject> [options]",
  "",
  "  list [--kind blueprint|spec|constraint|skill|skill:pack|rubric] [--status effective] [--q <text>] [--limit N]",
  "  show --id <standardId> [--include all|versions,revisions,events]",
  "  refresh [--root <repo>] [--constraints-dir <dir>] [--no-narrative]",
  "  revisions [--standard-id <id>] [--status proposed|approved|rejected] [--limit N]",
  "  propose --id <standardId> (--content <text> | --content-file <file>)",
  "          [--title <t>] [--proposed-version <v>] [--submitted-by <id>] [--reason <text>]",
  "  approve --revision <revisionId> --approver <id> [--role <role>] [--reason <text>]",
  "  reject --revision <revisionId> --approver <id> [--role <role>] [--reason <text>]",
  "",
  "common options: --url <postgres-url>  覆盖 PG（默认 FACET_NARRATIVE_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help", "no-narrative"]);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function parseIntFlag(raw, name, { min = 1, max = 1000, fallback } = {}) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`--${name} 必须是 ${min}..${max} 的整数`), { code: "USAGE" });
  }
  return n;
}

function formatError(err) {
  return {
    ok: false,
    error: {
      code: err?.code ?? "COLLAB_STANDARDS_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function approverFromFlags(flags) {
  const raw = flags.approver;
  if (!raw) throw Object.assign(new Error("缺少 --approver <id>"), { code: "USAGE" });
  return { id: String(raw).trim(), role: flags.role ?? null };
}

export async function standardsMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.error ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(STANDARDS_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["list", "show", "refresh", "revisions", "propose", "approve", "reject"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }

  let store = deps.store ?? null;
  let narrativeStore = deps.narrativeStore ?? null;
  let ownsStore = false;
  let ownsNarrative = false;
  try {
    if (!store) {
      store = createCollabStandardsStore({ url: flags.url ?? null, env: process.env });
      ownsStore = true;
    }
    const needNarrative = cmd === "refresh" || cmd === "propose" || cmd === "approve" || cmd === "reject";
    if (needNarrative && !narrativeStore && !flags["no-narrative"]) {
      narrativeStore = createWorkNarrativeStore({ url: flags.url ?? null, env: process.env });
      ownsNarrative = true;
    }
    let result;
    if (cmd === "list") {
      const standards = await store.listStandards({
        kind: flags.kind ?? null,
        status: flags.status ?? null,
        q: flags.q ?? null,
        limit: parseIntFlag(flags.limit, "limit", { min: 1, max: 1000, fallback: 200 }),
      });
      result = { count: standards.length, standards };
    } else if (cmd === "show") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("缺少 --id <standardId>"), { code: "USAGE" });
      const include = String(flags.include ?? "all");
      const all = include === "all" || include === "";
      const standard = await store.getStandard(id, {
        includeVersions: all || include.includes("versions"),
        includeRevisions: all || include.includes("revisions"),
        includeEvents: all || include.includes("events"),
      });
      if (!standard) {
        throw Object.assign(new Error(`标准不存在：${id}`), { code: "COLLAB_STANDARD_NOT_FOUND" });
      }
      result = { standard };
    } else if (cmd === "refresh") {
      const summary = await refreshStandardsCatalog({
        store,
        narrativeStore,
        env: process.env,
        now: Date.now(),
        root: path.resolve(flags.root ?? process.cwd()),
        constraintsDir: flags["constraints-dir"] ? path.resolve(flags["constraints-dir"]) : null,
      });
      result = summary;
    } else if (cmd === "revisions") {
      const revisions = await store.listRevisions({
        standardId: flags["standard-id"] ?? null,
        status: flags.status ?? null,
        limit: parseIntFlag(flags.limit, "limit", { min: 1, max: 1000, fallback: 200 }),
      });
      result = { count: revisions.length, revisions };
    } else if (cmd === "propose") {
      const standardId = String(flags.id ?? positional[1] ?? "").trim();
      if (!standardId) throw Object.assign(new Error("缺少 --id <standardId>"), { code: "USAGE" });
      let content = flags.content;
      if (flags["content-file"] !== undefined) {
        content = fs.readFileSync(path.resolve(flags["content-file"]), "utf8");
      }
      if (content === undefined || content === null || content === "") {
        throw Object.assign(new Error("缺少 --content 或 --content-file"), { code: "USAGE" });
      }
      const revision = await store.createRevision({
        standardId,
        content,
        title: flags.title ?? null,
        proposedVersion: flags["proposed-version"] ?? null,
        submittedBy: flags["submitted-by"] ?? process.env.USER ?? "cli",
        reason: flags.reason ?? null,
        now: Date.now(),
        narrativeStore,
      });
      result = { revision };
    } else if (cmd === "approve" || cmd === "reject") {
      const revisionId = String(flags.revision ?? positional[1] ?? "").trim();
      if (!revisionId) throw Object.assign(new Error("缺少 --revision <revisionId>"), { code: "USAGE" });
      const approver = approverFromFlags(flags);
      const fn = cmd === "approve" ? store.approveRevision : store.rejectRevision;
      const decision = await fn({
        revisionId,
        approver,
        reason: flags.reason ?? null,
        policies: [],
        now: Date.now(),
        narrativeStore,
      });
      result = decision;
    }
    log(JSON.stringify({ ok: true, ...result }));
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    if (ownsStore && store) {
      try {
        await store.close?.();
      } catch { /* best-effort close */ }
    }
    if (ownsNarrative && narrativeStore) {
      try {
        await narrativeStore.close?.();
      } catch { /* best-effort close */ }
    }
  }
}