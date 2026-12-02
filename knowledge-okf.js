// ── Open Knowledge Format (OKF) v0.3 primitives ─────────────────────────────
//
// Pure functions only: parse/serialize a concept, resolve concept links, and
// derive trust/lifecycle signals. No IO, no DB — the store and the UI both use
// this module so "what counts as a concept", "is this link a concept link" and
// "what tier is this page" have exactly one implementation.
//
// The format is Google's OKF v0.3: Markdown files with YAML frontmatter, where
// `type` is the only required key and provenance/trust/lifecycle are optional
// families. A consumer MUST tolerate unknown keys and MUST NOT reject an
// unverified concept — both rules are enforced here by construction (unknown
// keys round-trip, and trust is advisory metadata rather than a filter).

import path from "node:path";
import yaml from "js-yaml";

export const OKF_VERSION = "0.3";
export const RESERVED_FILENAMES = new Set(["index.md", "log.md"]);
export const HOUSE_TYPES = new Set([
  "Tutorial",
  "Howto",
  "Reference",
  "Explanation",
  "Decision",
  "Note",
  "MOC",
  "Runbook",
  "Index",
  "Attested Computation",
  "Source",
]);

const FM_OPEN = /^---\r?\n/;
const FM_CLOSE = /\r?\n---\r?\n/;
// [text](target) — skip images (![...](...)) because an image asset is not a
// concept edge. The target stops at whitespace or a closing paren, which covers
// the CommonMark inline form with an optional title.
const LINK_RE = /(!?)\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

export function splitFrontmatter(raw) {
  const text = String(raw ?? "");
  if (!FM_OPEN.test(text)) return { frontmatter: {}, body: text, hasFrontmatter: false };
  const rest = text.replace(FM_OPEN, "");
  const close = rest.search(FM_CLOSE);
  if (close < 0) return { frontmatter: {}, body: text, hasFrontmatter: false };
  let parsed;
  try {
    parsed = yaml.load(rest.slice(0, close));
  } catch {
    return { frontmatter: {}, body: text, hasFrontmatter: true, parseError: true };
  }
  const frontmatter =
    parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  return {
    frontmatter,
    body: rest.slice(close).replace(FM_CLOSE, ""),
    hasFrontmatter: true,
    parseError: false,
  };
}

export const parsePage = splitFrontmatter;

export function dumpPage({ frontmatter = {}, body = "" }) {
  const fm = yaml.dump(frontmatter, { lineWidth: 120, noRefs: true }).trimEnd();
  return `---\n${fm}\n---\n${body}`;
}

export function conceptIdFromRel(rel) {
  return String(rel).replace(/\\/g, "/").replace(/\.md$/i, "");
}

export function relFromConceptId(id) {
  return `${String(id).replace(/\\/g, "/").replace(/\.md$/i, "")}.md`;
}

export function isReservedRel(rel) {
  return RESERVED_FILENAMES.has(path.posix.basename(String(rel)));
}

export function isValidType(frontmatter) {
  return typeof frontmatter?.type === "string" && frontmatter.type.trim() !== "";
}

// Resolve a Markdown link target to a bundle concept. Returns one of:
//   { kind: "external" | "anchor" | "asset" | "unresolved" | "concept", id? }
// `resolved` is the bundle-relative concept path (without .md) when kind is
// "concept"; a `.md` target inside the bundle that does not exist is still a
// "concept" path with `exists` left to the caller.
export function resolveLink(fromRel, target) {
  if (typeof target !== "string") return { kind: "anchor" };
  const raw = target.trim();
  if (!raw || raw.startsWith("#")) return { kind: "anchor" };
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return { kind: "external" };
  const clean = raw.split("#")[0].split("?")[0];
  if (!clean) return { kind: "anchor" };
  if (!/\.md$/i.test(clean)) return { kind: "asset" };
  const normalized = clean.startsWith("/")
    ? path.posix.normalize(clean.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(String(fromRel)), clean));
  if (normalized.startsWith("..")) return { kind: "external" };
  return { kind: "concept", id: conceptIdFromRel(normalized), rel: normalized };
}

export function extractLinks(body) {
  const out = [];
  const text = String(body ?? "");
  LINK_RE.lastIndex = 0;
  for (let m = LINK_RE.exec(text); m; m = LINK_RE.exec(text)) {
    if (m[1] === "!") continue;
    out.push({ text: m[0], target: m[2] });
  }
  return out;
}

// Actor convention (§7): `human:<id>`, `team:<id>`, `process:<id>`, or
// `<producer>/<version>`. Only `human:` yields the human-reviewed tier.
export function actorKind(actor) {
  if (typeof actor !== "string") return "other";
  if (actor.startsWith("human:")) return "human";
  return "other";
}

function parseTime(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  const t = Date.parse(String(value));
  return Number.isNaN(t) ? null : t;
}

export function generatedAt(frontmatter) {
  return parseTime(frontmatter?.generated?.at);
}

// `verified` may be a list of events or a single bare mapping (§5.2). Events
// without both keys are ignored.
export function verifiedEvents(frontmatter) {
  const raw = frontmatter?.verified;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter(
    (e) => e && typeof e === "object" && typeof e.by === "string" && parseTime(e.at) != null,
  );
}

export function currentVerifications(frontmatter) {
  const gen = generatedAt(frontmatter);
  return verifiedEvents(frontmatter).filter((e) => gen == null || parseTime(e.at) >= gen);
}

// Trust tier is DERIVED, never stored (§5.3): an agent rewrite that bumps
// generated.at invalidates earlier human reviews automatically.
export function trustTier(frontmatter) {
  const current = currentVerifications(frontmatter);
  if (!current.length) return "unverified";
  return current.some((e) => actorKind(e.by) === "human") ? "human-reviewed" : "machine-confirmed";
}

export function latestVerification(frontmatter) {
  const events = currentVerifications(frontmatter);
  if (!events.length) return null;
  return events.reduce((a, b) => (parseTime(b.at) >= parseTime(a.at) ? b : a));
}

export function statusOf(frontmatter) {
  const raw = frontmatter?.status;
  if (raw === undefined || raw === null || raw === "") return "stable";
  return String(raw);
}

// Unknown status is NOT stable (§5.4). `current` is the one predicate callers
// use to decide whether a concept may be presented as current knowledge.
export function isCurrent(frontmatter) {
  return statusOf(frontmatter) === "stable" || statusOf(frontmatter) === "draft";
}

export function isDeprecated(frontmatter) {
  return statusOf(frontmatter) === "deprecated";
}

export function supersededBy(frontmatter) {
  const v = frontmatter?.superseded_by;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function staleAfter(frontmatter) {
  return parseTime(frontmatter?.stale_after);
}

export function isStale(frontmatter, now = Date.now()) {
  const t = staleAfter(frontmatter);
  return t != null && now >= t;
}

// Read-model projection shared by the UI, search, and the MCP tools.
export function conceptMeta({ frontmatter = {}, body = "", rel }) {
  const last = latestVerification(frontmatter);
  return {
    id: conceptIdFromRel(rel),
    rel: String(rel),
    title: typeof frontmatter.title === "string" && frontmatter.title.trim()
      ? frontmatter.title
      : conceptIdFromRel(rel),
    description: typeof frontmatter.description === "string" ? frontmatter.description : "",
    type: typeof frontmatter.type === "string" ? frontmatter.type : "",
    status: statusOf(frontmatter),
    visibility: ["private", "team"].includes(frontmatter?.visibility) ? frontmatter.visibility : "private",
    audience: typeof frontmatter?.audience === "string" && frontmatter.audience.trim()
      ? frontmatter.audience.trim()
      : null,
    trust: trustTier(frontmatter),
    stale: isStale(frontmatter),
    generatedAt: frontmatter?.generated?.at ?? null,
    generatedBy: frontmatter?.generated?.by ?? null,
    verifiedAt: last?.at ?? null,
    verifiedBy: last?.by ?? null,
    supersededBy: supersededBy(frontmatter),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
    related: Array.isArray(frontmatter.related) ? frontmatter.related.filter((x) => typeof x === "string") : [],
    body,
  };
}

export function newConceptFrontmatter({
  type,
  title,
  description,
  by,
  at = new Date().toISOString(),
  status = "draft",
} = {}) {
  const fm = { type: type || "Note", status, generated: { by: by || "human:unknown", at } };
  if (title) fm.title = title;
  if (description) fm.description = description;
  return fm;
}
