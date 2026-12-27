// facet artifact CLI: register / list / show / review / publish / archive / stats
//
// Human-facing deliverables ledger backed by shared PostgreSQL.
// Output is single-line JSON (same convention as `facet plan`).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildArtifactStats,
  inferArtifactRenderer,
  summarizeArtifact,
  annotateArtifactFreshness,
} from "../../lib/artifact-ledger.js";
import { createArtifactLedgerStore } from "../../lib/artifact-ledger-store.js";

const ARTIFACT_API_SCHEMA = "artifact-api/1";
const BOOLEAN_FLAGS = new Set(["json", "help", "with-content"]);

const USAGE = [
  "facet artifact register --file architecture.html --title \"Tide 架构\" --kind architecture --source goal:tide-plan",
  "facet artifact register --file artifact.json",
  "facet artifact list [--kind architecture] [--status published] [--audience human] [--q 架构]",
  "facet artifact show <artifactId>",
  "facet artifact preview <artifactId>",
  "facet artifact review <artifactId> --decision approve --note \"通过\"",
  "facet artifact publish <artifactId>",
  "facet artifact archive <artifactId>",
  "facet artifact stats",
];

const TEXT_EXTENSIONS = new Set([
  "md",
  "mdx",
  "markdown",
  "txt",
  "html",
  "htm",
  "svg",
  "mmd",
  "mermaid",
  "puml",
  "plantuml",
  "d2",
  "dot",
  "json",
  "yaml",
  "yml",
  "diff",
  "patch",
  "js",
  "mjs",
  "ts",
  "py",
  "go",
  "rs",
  "sql",
]);

function parseArtifactArgs(argv) {
  const flags = {};
  const multi = {};
  const positional = [];
  const MULTI = new Set(["source", "tag", "evidence"]);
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
        throw Object.assign(new Error(`missing value for --${name}`), { code: "USAGE" });
      }
      if (MULTI.has(name)) {
        if (!multi[name]) multi[name] = [];
        multi[name].push(value);
      } else {
        flags[name] = value;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, multi, positional };
}

function outputJson(value, log) {
  log(JSON.stringify(value));
}

function formatError(err) {
  const details = err?.details && typeof err.details === "object" ? err.details : null;
  return {
    ok: false,
    error: {
      code: err?.code ?? "ARTIFACT_ERROR",
      message: err?.message ?? String(err),
      ...(details ? { details } : {}),
      ...(Array.isArray(details?.fields) ? { fields: details.fields } : {}),
      ...(Array.isArray(details?.errors) ? { errors: details.errors } : {}),
    },
  };
}

function tenantOf(deps, flags) {
  return String(flags.tenant ?? deps.tenant ?? process.env.FACET_ARTIFACT_TENANT_ID ?? process.env.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
}

function actorOf(deps, flags) {
  return (
    String(flags.actor ?? deps.actor ?? process.env.FACET_OPERATOR ?? "").trim() ||
    (() => {
      try {
        return os.userInfo().username;
      } catch {
        return "local";
      }
    })()
  );
}

function extensionOf(file) {
  const base = path.basename(file);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function inferKindFromFile(file, title = "") {
  const ext = extensionOf(file);
  const hay = `${path.basename(file)} ${title}`.toLowerCase();
  if (/架构|architecture/.test(hay)) return "architecture";
  if (/规范|spec|prd/.test(hay)) return "spec";
  if (/证据|evidence/.test(hay)) return "evidence";
  if (/报告|report/.test(hay)) return "report";
  if (ext === "html" || ext === "htm") return "interactive";
  if (ext === "svg" || ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "webp" || ext === "gif") return "diagram";
  if (ext === "mmd" || ext === "mermaid" || ext === "puml" || ext === "d2" || ext === "dot") return "diagram";
  if (ext === "json") return "report";
  if (ext === "pdf") return "document";
  return "document";
}

function buildArtifactFromArgs({ flags, multi, positional }, { tenant, actor }) {
  let raw = {};
  const fileArg = flags.file ?? flags["content-file"];
  if (fileArg) {
    const abs = path.resolve(fileArg);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch (err) {
      throw Object.assign(new Error(`cannot read file ${fileArg}: ${err?.message || err}`), { code: "ARTIFACT_FILE_INVALID" });
    }
    if (!stat.isFile()) {
      throw Object.assign(new Error(`not a file: ${fileArg}`), { code: "ARTIFACT_FILE_INVALID" });
    }
    const ext = extensionOf(abs);
    const contentFileFlag = Boolean(flags["content-file"]);
    if (ext === "json" && !contentFileFlag && !flags.kind) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
      } catch (err) {
        throw Object.assign(new Error(`invalid JSON in ${fileArg}: ${err?.message || err}`), { code: "ARTIFACT_FILE_INVALID" });
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed.title || parsed.kind || parsed.content || parsed.url || parsed.path || parsed.id)) {
        raw = { ...parsed };
      }
    }
    if (Object.keys(raw).length === 0) {
      const title = flags.title || path.basename(abs, path.extname(abs));
      const kind = flags.kind || inferKindFromFile(abs, title);
      const renderer = flags.renderer || inferArtifactRenderer({ kind, contentType: "", path: abs, content: TEXT_EXTENSIONS.has(ext) ? "x" : "" });
      raw = { ...raw, kind, renderer, title, path: abs };
      if (TEXT_EXTENSIONS.has(ext)) {
        const content = fs.readFileSync(abs, "utf8");
        raw.content = content;
        if (ext === "svg") raw.contentType = "image/svg+xml";
        else if (ext === "html" || ext === "htm") raw.contentType = "text/html";
        else if (ext === "json") raw.contentType = "application/json";
        else if (ext === "md" || ext === "mdx" || ext === "markdown") raw.contentType = "text/markdown";
      } else if (ext === "pdf") {
        raw.contentType = "application/pdf";
      }
    }
  }
  // Explicit flags override descriptor/file-derived fields.
  const map = {
    id: "id",
    title: "title",
    summary: "summary",
    kind: "kind",
    audience: "audience",
    renderer: "renderer",
    status: "status",
    owner: "owner",
    version: "version",
    path: "path",
    url: "url",
    content: "content",
    "content-type": "contentType",
  };
  for (const [flag, key] of Object.entries(map)) {
    if (flags[flag] !== undefined) raw[key] = flags[flag];
  }
  if (flags.spec !== undefined) {
    if (typeof flags.spec === "string") {
      try {
        raw.spec = JSON.parse(flags.spec);
      } catch {
        raw.spec = flags.spec;
      }
    } else {
      raw.spec = flags.spec;
    }
  }
  if (flags.content === "@-") {
    raw.content = fs.readFileSync(0, "utf8");
  }
  if (flags.file && flags["content-file"]) {
    const abs = path.resolve(flags["content-file"]);
    raw.path = abs;
    raw.content = fs.readFileSync(abs, "utf8");
  }
  raw.tenantId = tenant;
  raw.owner = raw.owner || actor;
  if (Array.isArray(multi.source) && multi.source.length > 0) raw.sources = multi.source;
  if (Array.isArray(multi.tag) && multi.tag.length > 0) raw.tags = multi.tag;
  if (Array.isArray(multi.evidence) && multi.evidence.length > 0) raw.evidence = multi.evidence;
  if (positional[1] && !raw.id) raw.id = positional[1];
  if (!raw.title) throw Object.assign(new Error("缺少 --title 或描述文件中的 title"), { code: "USAGE" });
  return raw;
}

async function detailOf(store, tenantId, artifactId) {
  const artifact = await store.getArtifact({ tenantId, artifactId });
  if (!artifact) throw Object.assign(new Error(`产出物不存在：${artifactId}`), { code: "ARTIFACT_NOT_FOUND" });
  const reviews = await store.listReviews({ tenantId, artifactId });
  const events = typeof store.listEvents === "function" ? await store.listEvents({ tenantId, artifactId, limit: 100 }) : [];
  const annotated = annotateArtifactFreshness(artifact, (p) => {
    try {
      const st = fs.statSync(p);
      return { exists: st.isFile(), mtimeMs: st.mtimeMs };
    } catch {
      return { exists: false };
    }
  }, new Date().toISOString());
  const published =
    typeof store.getPublishedArtifact === "function"
      ? await store.getPublishedArtifact({ tenantId, artifactId })
      : null;
  const draftSummary = summarizeArtifact(annotated, reviews, { includeContent: true, published });
  return {
    artifact: draftSummary,
    draft: draftSummary,
    published: published ? summarizeArtifact(published, [], { includeContent: true }) : null,
    hasPublished: Boolean(published),
    hasUnpublishedChanges: Boolean(draftSummary.hasUnpublishedChanges),
    reviews,
    events,
  };
}

export async function artifactMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  let store = null;
  try {
    const { flags, multi, positional } = parseArtifactArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "")).trim();
    if (!cmd || cmd === "help" || flags.help) {
      outputJson({ ok: true, usage: USAGE }, log);
      return 0;
    }
    const tenantId = tenantOf(deps, flags);
    const actor = actorOf(deps, flags);
    store = deps.store ?? (await (deps.createStore ?? createArtifactLedgerStore)({ env: deps.env ?? process.env }));
    let result;
    if (cmd === "register") {
      const raw = buildArtifactFromArgs({ flags, multi, positional }, { tenant: tenantId, actor });
      const existing = raw.id ? await store.getArtifact({ tenantId, artifactId: raw.id }) : null;
      const artifact = await store.saveArtifact({ tenantId, raw, actor, now: deps.now ? deps.now() : Date.now() });
      const reviews = await store.listReviews({ tenantId, artifactId: artifact.id });
      const published =
        typeof store.getPublishedArtifact === "function"
          ? await store.getPublishedArtifact({ tenantId, artifactId: artifact.id })
          : null;
      const summary = summarizeArtifact(artifact, reviews, { includeContent: true, published });
      result = {
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        tenantId,
        created: !existing,
        artifact: summary,
        draft: summary,
        published: summary.published,
        hasUnpublishedChanges: summary.hasUnpublishedChanges,
      };
    } else if (cmd === "list") {
      const artifacts = await store.listArtifacts({
        tenantId,
        kind: flags.kind ?? null,
        status: flags.status ?? null,
        audience: flags.audience ?? null,
        renderer: flags.renderer ?? null,
        tag: flags.tag ?? null,
        q: flags.q ?? null,
        limit: Number(flags.limit) > 0 ? Math.min(200, Math.trunc(Number(flags.limit))) : 50,
      });
      const reviewsById = new Map();
      if (typeof store.listReviewsForArtifacts === "function") {
        for (const review of await store.listReviewsForArtifacts({ tenantId, artifactIds: artifacts.map((a) => a.id) })) {
          if (!reviewsById.has(review.artifactId)) reviewsById.set(review.artifactId, []);
          reviewsById.get(review.artifactId).push(review);
        }
      } else {
        for (const artifact of artifacts) reviewsById.set(artifact.id, await store.listReviews({ tenantId, artifactId: artifact.id }));
      }
      const publishedById = new Map();
      if (typeof store.listPublishedForArtifacts === "function") {
        for (const snapshot of await store.listPublishedForArtifacts({ tenantId, artifactIds: artifacts.map((a) => a.id) })) {
          publishedById.set(snapshot.id, snapshot);
        }
      } else if (typeof store.getPublishedArtifact === "function") {
        for (const artifact of artifacts) {
          const snapshot = await store.getPublishedArtifact({ tenantId, artifactId: artifact.id });
          if (snapshot) publishedById.set(artifact.id, snapshot);
        }
      }
      const summaries = artifacts.map((artifact) => {
        const annotated = annotateArtifactFreshness(artifact, (p) => {
          try {
            const st = fs.statSync(p);
            return { exists: st.isFile(), mtimeMs: st.mtimeMs };
          } catch {
            return { exists: false };
          }
        }, new Date().toISOString());
        return summarizeArtifact(annotated, reviewsById.get(artifact.id) ?? [], {
          published: publishedById.get(artifact.id) ?? null,
        });
      });
      result = {
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        tenantId,
        count: summaries.length,
        stats: buildArtifactStats(summaries),
        artifacts: summaries,
      };
    } else if (cmd === "show" || cmd === "preview" || cmd === "publish" || cmd === "archive") {
      const artifactId = String(flags.id ?? positional[1] ?? "").trim();
      if (!artifactId) throw Object.assign(new Error(`${cmd} 需要 artifactId（位置参数或 --id）`), { code: "USAGE" });
      if (cmd === "publish") await store.publishArtifact({ tenantId, artifactId, actor, note: flags.note ?? "", now: deps.now ? deps.now() : Date.now() });
      if (cmd === "archive") await store.archiveArtifact({ tenantId, artifactId, actor, note: flags.note ?? "", now: deps.now ? deps.now() : Date.now() });
      const detail = await detailOf(store, tenantId, artifactId);
      result = { ok: true, schema: ARTIFACT_API_SCHEMA, tenantId, artifactId, ...detail };
    } else if (cmd === "review") {
      const artifactId = String(flags.id ?? positional[1] ?? "").trim();
      if (!artifactId) throw Object.assign(new Error("review 需要 artifactId（位置参数或 --id）"), { code: "USAGE" });
      if (!flags.decision) throw Object.assign(new Error("review 需要 --decision approve|reject|request_change|comment"), { code: "USAGE" });
      const saved = await store.addReview({
        tenantId,
        artifactId,
        raw: {
          decision: flags.decision,
          note: flags.note ?? "",
          ...(flags.revision !== undefined ? { revision: flags.revision } : {}),
          ...(flags.version !== undefined ? { version: flags.version } : {}),
        },
        actor,
        now: deps.now ? deps.now() : Date.now(),
      });
      const detail = await detailOf(store, tenantId, artifactId);
      result = { ok: true, schema: ARTIFACT_API_SCHEMA, tenantId, artifactId, ...detail, review: saved.review };
    } else if (cmd === "stats") {
      const artifacts = await store.listArtifacts({ tenantId, limit: 200 });
      const summaries = artifacts.map((artifact) => summarizeArtifact(artifact, []));
      result = { ok: true, schema: ARTIFACT_API_SCHEMA, tenantId, stats: buildArtifactStats(summaries) };
    } else {
      throw Object.assign(new Error(`unknown artifact subcommand: ${cmd}`), { code: "USAGE" });
    }
    outputJson(result, log);
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    if (store && !deps.store) {
      try {
        await store.close?.();
      } catch {
        /* best-effort */
      }
    }
  }
}

export default artifactMain;