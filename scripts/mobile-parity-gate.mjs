#!/usr/bin/env node
// ── Mobile three-client parity / version-drift gate ──────────────────────────
//
// Story: product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate
//   A1  web 新增一个可达路由 → 跑一致性对账 → 该能力在移动端的状态被分类
//       （已有 / 计划中 / 明确不做），无分类则判红并生成候选
//   A2  一份三端页面清单 → 生成版本对账报告 → 报告带生成时间、来源 commit
//       与逐项判定，可直接作为 Tide 候选来源
//
// What it does (all machine-derived, no hand-kept inventory):
//   • web       parse reachable routes out of web/src/App.tsx (<Route path=…>,
//               early-return lanes such as /login and /share/:rest; redirect
//               routes are listed but do not need their own classification)
//   • miniapp   parse pages + subPackages out of miniapp/src/app.config.ts
//   • app       derive expo-router routes from the app/src/app file tree
//   • manifest  scripts/mobile-parity-classification.json is the ONE hand-owned
//               decision table: every reachable web page route gets a status
//               (已有 / 计划中 / 明确不做) for miniapp AND app.
//
// Fail-closed rules:
//   • web page route with no manifest entry             → red + candidate
//   • entry with unknown status / missing reason / ref  → red + candidate
//   • "已有" whose ref is not in that client's inventory → red + candidate
//   • manifest entry whose web route no longer exists    → red (stale entry)
//   • any red run still writes the report + candidates (so Tide can consume
//     the gap directly) and exits 1; missing inputs/usage exit 2.
//   • 「计划中」 without a valid `since` (YYYY-MM-DD)        → red + candidate
//   • 「计划中」 whose `since` is older than maxPlannedAgeDays (default 14,
//     MOBILE_PLANNED_MAX_AGE_DAYS overrides) → mobile-parity-aged-planned
//     candidate; the classification itself stays legal and the verdict stays
//     pass (aging is a debt signal Tide consumes, not an error).
//
// Production acceptance evidence the blueprint cites lives in-tree at
// docs/verification/mobile-r27-rollout/ (r27 two batches, md + json only).
//
// Usage:
//   node scripts/mobile-parity-gate.mjs [--out <dir>] [--classification <file>]
//        [--workspace <dir>] [--commit <sha>] [--json]
//
// Default output: evidence/mobile-audit/out/parity-report.{json,md} and
// parity-candidates.json.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import * as miniappTheme from "./miniapp-theme-tokens.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PARITY_CLASSIFICATION_SCHEMA = "mobile-parity-classification/1";
export const PARITY_REPORT_SCHEMA = "mobile-parity-report/1";
export const PARITY_CANDIDATES_SCHEMA = "mobile-parity-candidates/1";
export const MOBILE_STATUSES = Object.freeze(["已有", "计划中", "明确不做"]);
export const DEFAULT_CLASSIFICATION_REL = "scripts/mobile-parity-classification.json";
export const DEFAULT_OUT_REL = "evidence/mobile-audit/out";
export const DEFAULT_PLANNED_MAX_AGE_DAYS = 14;
export const AGED_PLANNED_CANDIDATE_KIND = "mobile-parity-aged-planned";
export const MOBILE_R27_EVIDENCE_REL = "docs/verification/mobile-r27-rollout";

// Early-return / public lanes in web/src/App.tsx that render outside <Routes>.
// Each one is only counted when its anchor literal is still in the source, so
// removing a lane from App.tsx makes its manifest entry go stale (red) instead
// of silently disappearing from the inventory.
const DECLARED_WEB_LANES = [
  { pattern: "/login", anchor: 'pathname !== "/login"' },
  { pattern: "/share/:rest", anchor: 'pathname.startsWith("/share/")' },
  { pattern: "/zhiyu/embed/:rest", anchor: 'pathname.startsWith("/zhiyu/embed/")' },
  { pattern: "/zhiyu/join/:rest", anchor: 'pathname.startsWith("/zhiyu/join/")' },
];

// ── tiny source helpers ──────────────────────────────────────────────────────

/**
 * Strip JS line + block comments in one string-aware pass. A regex over the
 * whole file is wrong here: `// older /extensions/*) …` contains `/*` inside a
 * LINE comment, and a block-comment regex would eat every line until the next
 * `*​/` hundreds of lines below (2026-12-30: App.tsx lost 490 lines that way).
 */
export function stripComments(src) {
  const text = String(src);
  let out = "";
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Read one JSX opening tag starting at `<Tag`; handles {} nesting + strings. */
function readJsxOpeningTag(src, start) {
  let i = start;
  // skip tag name
  while (i < src.length && /[A-Za-z0-9_.]/.test(src[i])) i += 1;
  let braces = 0;
  let quote = null;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") braces += 1;
    else if (ch === "}") braces = Math.max(0, braces - 1);
    else if (ch === ">" && braces === 0) {
      const before = src.slice(start, i).trimEnd();
      return {
        text: src.slice(start, i + 1),
        selfClosing: before.endsWith("/"),
        end: i + 1,
      };
    }
  }
  return null;
}

/** Extract the balanced `{...}` expression after `name=` in a tag body. */
function extractJsxPropExpr(tagText, name) {
  const at = tagText.search(new RegExp(`\\b${name}\\s*=\\s*`));
  if (at === -1) return null;
  let i = tagText.indexOf("=", at) + 1;
  while (i < tagText.length && /\s/.test(tagText[i])) i += 1;
  if (tagText[i] === '"') {
    const end = tagText.indexOf('"', i + 1);
    return end === -1 ? null : { expr: tagText.slice(i + 1, end), quoted: true };
  }
  if (tagText[i] !== "{") return null;
  let depth = 0;
  let quote = null;
  const start = i + 1;
  for (; i < tagText.length; i += 1) {
    const ch = tagText[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return { expr: tagText.slice(start, i), quoted: false };
    }
  }
  return null;
}

/**
 * Parse web reachable routes from web/src/App.tsx.
 * Returns { pageRoutes, redirectRoutes, wildcard, lanes } where each route is
 * { pattern, kind: "page"|"redirect", source: "<Route>"|"lane", redirectTo? }.
 */
export function parseWebRoutes(source) {
  const src = stripComments(source);
  const routes = [];
  const re = /<Route\b/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const tag = readJsxOpeningTag(src, m.index);
    if (!tag) continue;
    const quoted = /(?:^|\s)path\s*=\s*"([^"]*)"/.exec(tag.text);
    if (!quoted) continue;
    const pattern = quoted[1];
    const element = extractJsxPropExpr(tag.text, "element");
    const elementExpr = element?.expr?.trim() ?? "";
    // Only a root redirect component (Navigate / *Redirect, e.g.
    // StudioRouteRedirect, PacksRedirect) is a redirect; a ternary like
    // `access ? <Page/> : <Navigate/>` is a gated PAGE route.
    const rootComponent = /^<([A-Za-z0-9_.]+)\b/.exec(elementExpr)?.[1] ?? "";
    const isRedirect = rootComponent === "Navigate" || rootComponent.endsWith("Redirect");
    let redirectTo = null;
    if (isRedirect) {
      const nm = /<Navigate\b[^>]*\bto=(?:"([^"]+)"|\{([\s\S]*?)\})/.exec(elementExpr);
      if (nm) redirectTo = (nm[1] ?? nm[2] ?? "").trim().replace(/\s+/g, " ") || null;
    }
    if (pattern === "*") {
      routes.push({ pattern, kind: "wildcard", source: "<Route>" });
      continue;
    }
    routes.push({
      pattern,
      kind: isRedirect ? "redirect" : "page",
      source: "<Route>",
      ...(redirectTo ? { redirectTo } : {}),
    });
  }
  const lanes = [];
  for (const lane of DECLARED_WEB_LANES) {
    if (src.includes(lane.anchor)) {
      lanes.push({ pattern: lane.pattern, kind: "page", source: "lane" });
    }
  }
  // Dedupe (same pattern twice) keeping the first, prefer <Route> over lane.
  const seen = new Set();
  const all = [];
  for (const r of [...routes, ...lanes]) {
    if (seen.has(r.pattern)) continue;
    seen.add(r.pattern);
    all.push(r);
  }
  const pageRoutes = all.filter((r) => r.kind === "page");
  const redirectRoutes = all.filter((r) => r.kind === "redirect");
  const wildcard = all.filter((r) => r.kind === "wildcard").map((r) => r.pattern);
  return { all, pageRoutes, redirectRoutes, wildcard };
}

/** Read one balanced bracket slice starting at `open` (src[open] is `[`). */
function readBalanced(src, open) {
  const close = src[open] === "[" ? "]" : "}";
  let depth = 0;
  let quote = null;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === src[open]) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

/** Parse miniapp/src/app.config.ts → main pages + subPackages (+ flatten). */
export function parseMiniappConfig(source) {
  const src = stripComments(source);
  const pagesIdx = src.search(/\bpages\s*:\s*\[/);
  if (pagesIdx === -1) throw new Error("miniapp app.config: pages[] not found");
  const pagesOpen = src.indexOf("[", pagesIdx);
  const pagesBlock = readBalanced(src, pagesOpen);
  if (!pagesBlock) throw new Error("miniapp app.config: pages[] unbalanced");
  const mainPages = [...pagesBlock.matchAll(/"([^"]+)"/g)].map((x) => x[1]);

  const subIdx = src.search(/\bsubPackages\s*:\s*\[/);
  const subPackages = [];
  if (subIdx !== -1) {
    const subOpen = src.indexOf("[", subIdx);
    const subBlock = readBalanced(src, subOpen);
    if (!subBlock) throw new Error("miniapp app.config: subPackages[] unbalanced");
    // iterate top-level { ... } objects inside subBlock
    let i = 0;
    while (i < subBlock.length) {
      const open = subBlock.indexOf("{", i);
      if (open === -1) break;
      const obj = readBalanced(subBlock, open);
      if (!obj) break;
      const rootM = /\broot\s*:\s*"([^"]+)"/.exec(obj);
      const pIdx = obj.search(/\bpages\s*:\s*\[/);
      let pages = [];
      if (pIdx !== -1) {
        const block = readBalanced(obj, obj.indexOf("[", pIdx));
        if (block) pages = [...block.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
      }
      const root = rootM ? rootM[1].replace(/^\/+|\/+$/g, "") : "";
      subPackages.push({ root, pages });
      i = open + obj.length;
    }
  }
  const allPages = [
    ...mainPages,
    ...subPackages.flatMap((sp) => (sp.pages ?? []).map((p) => `${sp.root}/${p.replace(/^\/+/, "")}`)),
  ];
  return { mainPages, subPackages, pages: allPages };
}

/** Derive expo-router route patterns from app/src/app files. */
export function parseAppRoutes(routeDir) {
  if (!existsSync(routeDir)) return [];
  const files = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (/\.(tsx|ts|jsx|js)$/.test(ent.name)) files.push(abs);
    }
  };
  walk(routeDir);
  const routes = [];
  for (const file of files) {
    const rel = path.relative(routeDir, file).split(path.sep).join("/");
    const base = rel.replace(/\.(tsx|ts|jsx|js)$/, "");
    const last = base.split("/").pop() ?? "";
    if (last.startsWith("_") || last.startsWith("+")) continue;
    const segs = base
      .split("/")
      .filter((s) => !(s.startsWith("(") && s.endsWith(")"))) // route groups
      .map((s) => {
        if (s === "index") return "";
        const catchAll = /^\[\.\.\.(.+)\]$/.exec(s);
        if (catchAll) return `*${catchAll[1]}`;
        const dyn = /^\[(.+)\]$/.exec(s);
        if (dyn) return `:${dyn[1]}`;
        return s;
      })
      .filter((s) => s !== "");
    routes.push(`/${segs.join("/")}`.replace(/\/+/g, "/"));
  }
  return [...new Set(routes)].sort();
}

// ── evaluation ───────────────────────────────────────────────────────────────

const slug = (s) => String(s).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "root";

const PLANNED_DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse a YYYY-MM-DD calendar day as UTC midnight; null when not a real day (2026-02-31 rejected). */
export function parseIsoDayMs(value) {
  if (typeof value !== "string" || !ISO_DAY_RE.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  if (new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms;
}

/** Whole days elapsed since the day `since` as of `nowMs` (negative for a future `since`). */
export function plannedAgeDays(since, nowMs) {
  const sinceMs = parseIsoDayMs(since);
  if (sinceMs === null || !Number.isFinite(nowMs)) return null;
  return Math.floor((nowMs - sinceMs) / PLANNED_DAY_MS);
}

/** Explicit option > MOBILE_PLANNED_MAX_AGE_DAYS env > default 14 days. */
export function resolvePlannedMaxAgeDays(explicit) {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) return explicit;
  const raw = process.env.MOBILE_PLANNED_MAX_AGE_DAYS;
  if (raw !== undefined && String(raw).trim() !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return DEFAULT_PLANNED_MAX_AGE_DAYS;
}

function resolveNowMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now)) return now;
  if (typeof now === "string") {
    const ms = Date.parse(now);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

function validateStatusObject(client, value, inventory) {
  const problems = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    problems.push(`${client}: missing status object`);
    return problems;
  }
  const status = value.status;
  if (!MOBILE_STATUSES.includes(status)) {
    problems.push(`${client}: status must be one of ${MOBILE_STATUSES.join("/")} (got ${JSON.stringify(status ?? null)})`);
    return problems;
  }
  if (status === "已有") {
    const ref = typeof value.ref === "string" ? value.ref.trim() : "";
    if (!ref) problems.push(`${client}: 已有 requires a ref (page/route id)`);
    else if (!inventory.has(ref)) problems.push(`${client}: 已有 ref "${ref}" is not in the extracted ${client} inventory`);
  } else {
    const reason = typeof value.reason === "string" ? value.reason.trim() : "";
    if (!reason) problems.push(`${client}: ${status} requires a non-empty reason`);
    if (status === "计划中") {
      const since = typeof value.since === "string" ? value.since.trim() : "";
      if (!since) problems.push(`${client}: 计划中 requires since (YYYY-MM-DD) — 老化候选的起始日期`);
      else if (parseIsoDayMs(since) === null) problems.push(`${client}: 计划中 since "${since}" is not a real calendar date (YYYY-MM-DD)`);
    }
  }
  return problems;
}

// ── phone primary entries (single source across three clients) ──────────────
//
// Round 3 gave web a bottom bar; the mini-program and the native app still had
// their own idea of "primary", and nothing could see the drift. The list now
// lives in @platform/core (lib/mobile-entries.ts) and each client only adapts it.
// This section machine-checks three things the kernel cannot check itself:
//   1. the canonical list parses and is non-trivial (≥2 unique slugs, webPath on
//      every declaration, declaration count matching the slug count);
//   2. neither adapter re-declares the list (its own literal array would let a
//      client silently fork the order again) and both import the kernel;
//   3. a client that claims `ready: true` really can land the entry today — the
//      target must exist in that client's registered pages/routes. A `ready:
//      false` entry must say WHY (`pendingReason`), so a gap is a named gap and
//      never an unexplained shorter bar.

export const MOBILE_ENTRIES_SCHEMA = "mobile-entries-parity/1";
export const MOBILE_ENTRIES_CORE_REL = "packages/core/src/lib/mobile-entries.ts";
export const MOBILE_ENTRY_ADAPTERS = {
  miniapp: "miniapp/src/mobile-entries.ts",
  app: "app/src/lib/mobile-entries.ts",
};

/** Parse `MOBILE_PRIMARY_SLUGS = [...]` out of the kernel declaration. */
export function parseMobileEntrySlugs(source) {
  const src = stripComments(source);
  const m = /MOBILE_PRIMARY_SLUGS\s*=\s*\[([^\]]*)\]/.exec(src);
  if (!m) return { slugs: [], error: "找不到 MOBILE_PRIMARY_SLUGS 字面量（内核必须显式列出手机主入口）" };
  const slugs = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  return { slugs, error: null };
}

/**
 * Parse the destination table: for every `slug: "x"` declaration block, read its
 * webPath plus the miniapp/app `{ target, ready, pendingReason }` objects. The
 * block layout is ours and stable; an unparsable table is fail-closed (the gate
 * reports a problem rather than a pass).
 */
export function parseMobileEntryDeclarations(source) {
  const src = stripComments(source);
  const marks = [...src.matchAll(/\bslug:\s*"([^"]+)"/g)];
  const declarations = [];
  const problems = [];
  for (let i = 0; i < marks.length; i += 1) {
    const slug = marks[i][1];
    const start = marks[i].index;
    const end = i + 1 < marks.length ? marks[i + 1].index : src.length;
    const block = src.slice(start, end);
    const webPath = /\bwebPath:\s*"([^"]*)"/.exec(block)?.[1] ?? null;
    const client = (name) => {
      const idx = new RegExp(`\\b${name}:\\s*\\{`).exec(block)?.index;
      if (idx === undefined) return null;
      const open = block.indexOf("{", idx);
      const obj = readBalanced(block, open);
      if (!obj) return null;
      const target = /\btarget:\s*"([^"]*)"/.exec(obj)?.[1] ?? null;
      const readyRaw = /\bready:\s*(true|false)/.exec(obj)?.[1] ?? null;
      const pendingReason = /\bpendingReason:\s*"([^"]*)"/.exec(obj)?.[1] ?? null;
      return { target, ready: readyRaw === null ? null : readyRaw === "true", pendingReason };
    };
    const miniapp = client("miniapp");
    const app = client("app");
    if (!miniapp) problems.push(`${slug}: 缺少 miniapp 落点声明`);
    if (!app) problems.push(`${slug}: 缺少 app 落点声明`);
    declarations.push({ slug, webPath, miniapp, app });
  }
  return { declarations, problems };
}

/**
 * Evaluate the three-client entry contract. Pure: takes sources + inventories.
 */
export function evaluateMobileEntries({ coreSource, adapters = {}, miniappPages = [], appRoutes = [] }) {
  const problems = [];
  const { slugs, error: slugError } = parseMobileEntrySlugs(coreSource ?? "");
  if (slugError) problems.push(slugError);
  if (slugs.length < 2) problems.push(`手机主入口只有 ${slugs.length} 项（至少要两项，否则谈不上“同一套入口”）`);
  const dupes = slugs.filter((s, i) => slugs.indexOf(s) !== i);
  if (dupes.length) problems.push(`主入口 slug 重复：${[...new Set(dupes)].join(", ")}`);

  const { declarations, problems: declProblems } = parseMobileEntryDeclarations(coreSource ?? "");
  problems.push(...declProblems);
  if (declarations.length !== slugs.length) {
    problems.push(`落点声明 ${declarations.length} 条与 slug 清单 ${slugs.length} 项不一致`);
  }
  for (const d of declarations) {
    if (!slugs.includes(d.slug)) problems.push(`${d.slug}: 有落点声明但不在 MOBILE_PRIMARY_SLUGS 里`);
    if (!d.webPath || !d.webPath.startsWith("/")) problems.push(`${d.slug}: webPath 缺失或不以 / 开头`);
  }
  for (const s of slugs) {
    if (!declarations.some((d) => d.slug === s)) problems.push(`${s}: 在 slug 清单里但没有落点声明`);
  }

  const miniappPageSet = new Set(miniappPages);
  const appRouteSet = new Set(appRoutes.map((r) => String(r).replace(/^\/+/, "")));
  const perClient = {};

  for (const [clientName, rel] of Object.entries(MOBILE_ENTRY_ADAPTERS)) {
    const source = adapters[clientName];
    if (typeof source !== "string") {
      problems.push(`${clientName}: 适配层缺失（${rel}）——没有适配层，这个客户端就还是自己一套入口`);
      perClient[clientName] = { file: rel, ready: 0, pending: 0, entries: [] };
      continue;
    }
    if (!/from\s+"@platform\/core"/.test(source)) {
      problems.push(`${clientName}: 适配层没有从 @platform/core 引入主入口清单（${rel}）`);
    }
    // A literal array of ≥2 canonical slugs means the client re-declared the
    // order locally instead of adapting the kernel's.
    const literal = new RegExp(`\\[\\s*"(?:${slugs.join("|")})"\\s*,`).exec(source);
    if (literal) {
      problems.push(`${clientName}: 适配层里出现了自建的 slug 字面量数组，等于把入口顺序又抄了一遍（${rel}）`);
    }
    const inventory = clientName === "miniapp" ? miniappPageSet : appRouteSet;
    const entries = [];
    for (const d of declarations) {
      const dest = d[clientName];
      if (!dest) continue;
      const row = { slug: d.slug, target: dest.target, ready: dest.ready, pendingReason: dest.pendingReason };
      if (dest.ready === null) {
        problems.push(`${clientName}.${d.slug}: ready 未声明（必须显式 true/false）`);
      } else if (dest.ready) {
        // "/" normalizes to "" — the expo-router root route — so an empty
        // string is a REAL target here, not a missing one.
        const target = clientName === "miniapp" ? dest.target : String(dest.target ?? "").replace(/^\/+/, "");
        if (target === null || target === undefined || !inventory.has(target)) {
          problems.push(`${clientName}.${d.slug}: 声明 ready 但落点 ${dest.target ?? "(空)"} 不在该客户端已注册的页面/路由里`);
          row.verified = false;
        } else {
          row.verified = true;
        }
      } else {
        if (!dest.pendingReason) {
          problems.push(`${clientName}.${d.slug}: ready=false 但没有 pendingReason（缺口语必须点名原因）`);
        }
        row.verified = false;
      }
      entries.push(row);
    }
    perClient[clientName] = {
      file: rel,
      ready: entries.filter((e) => e.verified).length,
      pending: entries.filter((e) => !e.verified).length,
      entries,
    };
  }

  return {
    schema: MOBILE_ENTRIES_SCHEMA,
    ok: problems.length === 0,
    counts: {
      canonical: slugs.length,
      perClient: Object.fromEntries(Object.entries(perClient).map(([k, v]) => [k, { ready: v.ready, pending: v.pending }])),
    },
    canonical: { slugs, declarations },
    clients: perClient,
    problems,
  };
}

/** Render the entries section of the parity report. */
export function renderMobileEntriesMarkdown(section) {
  if (!section) return [];
  const lines = [];
  lines.push("");
  lines.push("## 手机主入口（三端同一套）");
  lines.push("");
  lines.push(
    `- 规范源：\`${MOBILE_ENTRIES_CORE_REL}\`（schema \`${MOBILE_ENTRIES_SCHEMA}\`）· 主入口 ${section.counts.canonical} 项`,
  );
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  lines.push("");
  lines.push("| slug | web | miniapp 落点 | app 落点 |");
  lines.push("|---|---|---|---|");
  const cell = (dest) => {
    if (!dest) return "—";
    const mark = dest.ready ? "ready" : "pending";
    const why = dest.ready ? "" : `：${mdCell(dest.pendingReason ?? "无原因")}`;
    return `${mark} \`${mdCell(dest.target ?? "")}\`${why}`;
  };
  for (const d of section.canonical.declarations) {
    lines.push(`| \`${mdCell(d.slug)}\` | \`${mdCell(d.webPath ?? "")}\` | ${cell(d.miniapp)} | ${cell(d.app)} |`);
  }
  for (const [client, info] of Object.entries(section.clients ?? {})) {
    lines.push("");
    lines.push(`- ${client}：ready ${info.ready} / pending ${info.pending}（\`${info.file}\`）`);
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone control plane (read-only Tide rounds + ability catalog) ────────────
//
// The phone screens for Tide and abilities are read surfaces: they may not
// carry a write verb, and they may not each hard-code the endpoints — that is
// how one client ends up reading `/api/goal/loops` while the other reads a
// stale path and shows "nothing is running".
//
// What this section pins (the kernel's own behaviour is pinned by
// test/mobile-control-plane.test.mjs, which exercises the normalizers directly):
//   1. the kernel module exists and still exports every symbol both clients use;
//   2. neither client declares the route constant itself — both go through the
//      kernel's fetch helpers (`fetchGoalSummaries` / `fetchAbilities`);
//   3. both screens are really registered in their client's page/route list;
//   4. neither client file contains a write verb (read-only by contract).

export const MOBILE_CONTROL_PLANE_SCHEMA = "mobile-control-plane-parity/2";
export const MOBILE_CONTROL_PLANE_CORE_REL = "packages/core/src/mobile-control-plane.ts";
// Round 19: the live instance sends goal `updatedAt` as epoch milliseconds, while
// the fixture-written norm used `readString` — every goal came back with
// `updatedAt: null`, the phone showed no time and "newest first" silently
// degraded to server order. Timestamps now go through one reader that accepts
// both spellings; these two constants let the gate pin the rule and the sample.
export const MOBILE_TIME_CORE_REL = "packages/core/src/mobile-time.ts";
export const MOBILE_TIME_LIVE_SAMPLE_REL = "test/fixtures/goal-loops-live-sample.json";
export const MOBILE_TIME_EXPORTS = Object.freeze(["readTimestamp", "timestampMs"]);
/** A timestamp field must never be read with the string-only reader again. */
const TIMESTAMP_VIA_READSTRING = /readString\(\s*[^)]*\b(?:updatedAt|createdAt|updated_at|created_at)\b[^)]*\)/;
export const MOBILE_CONTROL_PLANE_EXPORTS = Object.freeze([
  "normalizeGoalSummaries",
  "normalizeAbilities",
  "goalRoundsLabel",
  "abilityVersionLabel",
  "groupAbilitiesByDomain",
  "isControlPlaneAbsent",
  "isControlPlaneUnavailable",
  "fetchGoalSummaries",
  "fetchAbilities",
]);
export const MOBILE_CONTROL_PLANE_CLIENTS = Object.freeze({
  miniapp: { file: "miniapp/src/pages/control/index.tsx", route: "pages/control/index" },
  app: { file: "app/src/app/control.tsx", route: "control" },
});
/** Route literals a client must NOT own: the kernel owns the endpoints. */
const CONTROL_PLANE_ROUTE_LITERALS = ["/api/goal/loops", "/api/abilities"];

/** `export function x` / `export async function x` / listed in an `export {…}`. */
export function parseCoreExports(source) {
  const src = stripComments(source ?? "");
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

/** Evaluate the read-only control-plane contract across kernel + both clients. */
export function evaluateMobileControlPlane({
  coreSource,
  clients = {},
  miniappPages = [],
  appRoutes = [],
  timeSource,
  liveSample,
}) {
  const problems = [];
  const perClient = {};
  const exported = parseCoreExports(coreSource ?? "");
  if (!coreSource) {
    problems.push(`控制面内核缺失（${MOBILE_CONTROL_PLANE_CORE_REL}）——没有单一真源，两端会各写一套`);
  } else {
    for (const name of MOBILE_CONTROL_PLANE_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}（两端都在用它）`);
    }
    const coreSrc = stripComments(coreSource);
    if (TIMESTAMP_VIA_READSTRING.test(coreSrc)) {
      problems.push("内核又拿 readString 读 updatedAt/createdAt 了——实例发的是 epoch 毫秒数，手机上的时间和最近排序会静默消失");
    }
    if (!/from\s+"\.\/mobile-time"/.test(coreSrc) || !/\breadTimestamp\(/.test(coreSrc)) {
      problems.push(`内核读时间戳没有走 ${MOBILE_TIME_CORE_REL} 的 readTimestamp（两种写法都要认）`);
    }
  }

  // The timestamp helper itself: must exist, export the two readers, and accept
  // both spellings the instance uses (string + epoch ms number).
  if (typeof timeSource !== "string") {
    problems.push(`时间戳助手缺失（${MOBILE_TIME_CORE_REL}）——内核引了它却拿不到文件`);
  } else {
    const timeSrc = stripComments(timeSource);
    const timeExports = parseCoreExports(timeSource);
    for (const name of MOBILE_TIME_EXPORTS) {
      if (!timeExports.has(name)) problems.push(`时间戳助手不再导出 ${name}（${MOBILE_TIME_CORE_REL}）`);
    }
    if (!/typeof\s+v\s*===\s*"number"/.test(timeSrc) && !/typeof\s+\w+\s*===\s*"number"/.test(timeSrc)) {
      problems.push("时间戳助手不认数字（epoch 毫秒）——实例 /api/goal/loops 的 updatedAt 正是数字");
    }
    if (!/Date\.parse\(/.test(timeSrc)) problems.push("时间戳助手没有校验字符串能不能解析成日期（坏值会变成 Invalid Date 上屏）");
  }

  // The live sample must stay numeric: if someone "fixes" the fixture to ISO the
  // regression is invisible again (that is exactly how it hid the first time).
  const sampleGoals = Array.isArray(liveSample?.goals) ? liveSample.goals : null;
  if (!sampleGoals || sampleGoals.length === 0) {
    problems.push(`真响应样本缺失或为空（${MOBILE_TIME_LIVE_SAMPLE_REL}）——没有实例原样样本就发现不了类型漂移`);
  } else if (!sampleGoals.every((g) => typeof g?.updatedAt === "number")) {
    problems.push(`真响应样本的 updatedAt 不是数字了（${MOBILE_TIME_LIVE_SAMPLE_REL}）——这是从真实实例裁下来的原样类型，改成 ISO 就再也测不出这个缺陷`);
  }
  const miniappSet = new Set(miniappPages);
  const appSet = new Set(appRoutes.map((r) => String(r).replace(/^\/+/, "")));

  for (const [client, decl] of Object.entries(MOBILE_CONTROL_PLANE_CLIENTS)) {
    const source = clients[client];
    const row = { file: decl.file, route: decl.route, registered: false, readOnly: false };
    if (typeof source !== "string") {
      problems.push(`${client}: 控制面页面缺失（${decl.file}）——手机上看不到 Tide 轮次与能力目录`);
      perClient[client] = row;
      continue;
    }
    if (!/from\s+"@platform\/core"/.test(source)) {
      problems.push(`${client}: 控制面页没有从 @platform/core 引入归一化（${decl.file}）`);
    }
    for (const literal of CONTROL_PLANE_ROUTE_LITERALS) {
      if (source.includes(`"${literal}`) || source.includes(`'${literal}`)) {
        problems.push(`${client}: 页面里自己写了端点字面量 ${literal}，等于绕开内核的 fetch 助手（${decl.file}）`);
      }
    }
    const usesFetchers = /fetchGoalSummaries/.test(source) && /fetchAbilities/.test(source);
    if (!usesFetchers) problems.push(`${client}: 控制面页没有用内核的 fetchGoalSummaries / fetchAbilities（${decl.file}）`);
    const inventory = client === "miniapp" ? miniappSet : appSet;
    const route = client === "miniapp" ? decl.route : String(decl.route).replace(/^\/+/, "");
    row.registered = inventory.has(route);
    if (!row.registered) problems.push(`${client}: 控制面页 ${decl.route} 没在该客户端已注册的页面/路由里`);
    const writeVerb = /\bmethod:\s*["'](POST|PUT|PATCH|DELETE)["']/i.exec(source);
    row.readOnly = !writeVerb;
    if (writeVerb) {
      problems.push(`${client}: 控制面页出现写方法 ${writeVerb[1].toUpperCase()}（手机端控制面只读，写回桌面端）`);
    }
    perClient[client] = row;
  }

  return {
    schema: MOBILE_CONTROL_PLANE_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_CONTROL_PLANE_CORE_REL,
    time: { core: MOBILE_TIME_CORE_REL, liveSample: MOBILE_TIME_LIVE_SAMPLE_REL, sampleGoals: sampleGoals?.length ?? 0 },
    clients: perClient,
    problems,
  };
}

/** Render the control-plane section of the parity report. */
export function renderMobileControlPlaneMarkdown(section) {
  if (!section) return [];
  const lines = [""];
  lines.push("## 手机控制面（Tide 轮次 + 能力目录，只读）");
  lines.push("");
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`）`);
  if (section.time) {
    lines.push(`- 时间戳：\`${section.time.core}\` 的 readTimestamp 两种写法都认（ISO 字符串 / epoch 毫秒），真响应样本 \`${section.time.liveSample}\` ${section.time.sampleGoals} 条`);
  }
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  lines.push("");
  lines.push("| 端 | 页面 | 已注册 | 无写方法 |");
  lines.push("|---|---|---|---|");
  for (const [client, info] of Object.entries(section.clients ?? {})) {
    lines.push(
      `| ${client} | \`${mdCell(info.file)}\` | ${info.registered ? "是" : "**否**"} | ${info.readOnly ? "是" : "**否**"} |`,
    );
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── tide board readability on a phone (round 20) ─────────────────────────────
//
// The board page prints what /api/tide/tasks gives it. Measured on a live
// 2330-task ledger at 390×844: the `updated` column was a 13-digit epoch
// number, status/verdict cells were the ledger's English words in a Chinese
// UI, `cancelled` (735 rows) was missing from the filter, and column headers
// were hard-coded English even though the i18n keys already existed.
// None of that throws, so nothing was red. This section pins the view rules:
// the row view lives in the kernel, the page consumes it, and the five locales
// ship a word for every status and verdict the ledger actually emits.

export const MOBILE_TIDE_BOARD_SCHEMA = "mobile-tide-board-parity/1";
export const MOBILE_TIDE_BOARD_CORE_REL = "packages/core/src/tide-board.ts";
export const MOBILE_TIDE_BOARD_PAGE_REL = "web/src/pages/TideTaskBoard.tsx";
export const MOBILE_TIDE_BOARD_LOCALES = Object.freeze(["zh-CN", "en", "ja", "fr", "es"]);
export const MOBILE_TIDE_BOARD_CORE_EXPORTS = Object.freeze([
  "TIDE_BOARD_STATUSES",
  "TIDE_BOARD_VERDICTS",
  "normalizeTideBoard",
  "tideBoardStatusKey",
  "tideBoardVerdictKey",
  "tideBoardTimeLabel",
  "sortTideBoardRows",
]);
/** Verdict words the live ledger emits (counted 2026-12-30 on 127.0.0.1:3155). */
export const MOBILE_TIDE_BOARD_VERDICTS = Object.freeze(["pass", "block", "fail", "unknown", "env_gated_pending"]);
/** The status the filter used to miss (735 rows on the live ledger). */
export const MOBILE_TIDE_BOARD_MUST_STATUS = "cancelled";

export function evaluateMobileTideBoard({ coreSource = "", pageSource = "", locales = {} } = {}) {
  const problems = [];
  const coreSrc = stripComments(coreSource);
  const pageSrc = stripComments(pageSource);

  // 1. kernel: row view exists and exports the rules the page needs
  if (!coreSource) {
    problems.push(`看板行视图内核缺失（${MOBILE_TIDE_BOARD_CORE_REL}）`);
  } else {
    // parseCoreExports covers `export function` / `export {…}`; the two word
    // lists are `export const` arrays, so count those too.
    const exported = parseCoreExports(coreSource);
    for (const m of coreSrc.matchAll(/export\s+const\s+([A-Z][A-Z0-9_]*)\b/g)) exported.add(m[1]);
    for (const name of MOBILE_TIDE_BOARD_CORE_EXPORTS) {
      if (!exported.has(name)) problems.push(`看板内核不再导出 ${name}`);
    }
    const statusBlock = /TIDE_BOARD_STATUSES\s*=\s*\[([^\]]*)\]/.exec(coreSrc);
    if (!statusBlock) problems.push("看板内核的 TIDE_BOARD_STATUSES 不是字面量数组");
    else if (!statusBlock[1].includes(`"${MOBILE_TIDE_BOARD_MUST_STATUS}"`)) {
      problems.push(`TIDE_BOARD_STATUSES 少了 "${MOBILE_TIDE_BOARD_MUST_STATUS}"——真实台账里 735 条这个状态，筛选选不到`);
    }
    for (const v of MOBILE_TIDE_BOARD_VERDICTS) {
      const verdictBlock = /TIDE_BOARD_VERDICTS\s*=\s*\[([^\]]*)\]/.exec(coreSrc);
      if (verdictBlock && !verdictBlock[1].includes(`"${v}"`)) problems.push(`TIDE_BOARD_VERDICTS 少了 "${v}"（真实台账会发这个词）`);
    }
  }

  // 2. page: consumes the kernel; never prints raw epoch / raw machine words
  if (!pageSource) {
    problems.push(`潮汐看板页缺失（${MOBILE_TIDE_BOARD_PAGE_REL}）`);
  } else {
    if (!/normalizeTideBoard/.test(pageSrc)) problems.push("看板页没有走内核 normalizeTideBoard——行视图规则又回到页面里了");
    if (!/from\s+"@platform\/core"/.test(pageSrc)) problems.push("看板页没有从 @platform/core 引入行视图");
    if (!/TIDE_BOARD_STATUSES/.test(pageSrc)) problems.push("看板页的状态筛选没有用内核的 TIDE_BOARD_STATUSES（手写列表正是漏掉 cancelled 的原因）");
    // A bare `{renderValue(row.X)}` cell is the regression; `row.statusKey ?
    // t(row.statusKey) : renderValue(row.status)` is the deliberate fallback for
    // a word we do not ship, so only the standalone form is red.
    for (const raw of ["updatedAt", "status", "gateVerdict"]) {
      if (new RegExp(`\\{\\s*renderValue\\(\\s*row\\.${raw}\\s*\\)\\s*\\}`).test(pageSrc)) {
        problems.push(`看板页又把 row.${raw} 原样上屏了（epoch 数字 / 台账英文原词）`);
      }
    }
    for (const [field, why] of [
      ["row.updatedLabel", "更新时间没有用内核的 updatedLabel"],
      ["row.statusKey", "状态没有用内核的 statusKey"],
      ["row.gateKey", "Gate 判定没有用内核的 gateKey"],
    ]) {
      if (!pageSrc.includes(field)) problems.push(`看板页缺 ${field}——${why}`);
    }
    if (/const\s+STATUS_OPTIONS\s*=/.test(pageSrc)) problems.push("看板页又自己写了 STATUS_OPTIONS——筛选清单必须来自内核");
    for (const col of ["evidence", "updated"]) {
      if (!pageSrc.includes(`tideBoard.columns.${col}`)) problems.push(`看板页表头 ${col} 没有走词条 tideBoard.columns.${col}（写死英文）`);
    }
    if (!/tideBoard\.verdicts|gateKey/.test(pageSrc)) problems.push("看板页没有用 gateKey / tideBoard.verdicts 翻译 Gate 判定");
    // A 6-column table is 560px wide: on a 390px phone the status / updated
    // cells exist but only behind a horizontal scroll. Phones get a card list.
    if (!pageSrc.includes('data-testid="tide-cards"')) {
      problems.push("看板页没有手机卡片列表（tide-cards）——手机上 560px 宽的表格要横滑才看得到状态与更新时间");
    }
    if (!/tide-mobile-sort/.test(pageSrc)) problems.push("看板页手机端没有排序入口（tide-mobile-sort）——表格头部的排序按钮在手机上不存在");
    for (const k of ["tideBoard.sort.task", "tideBoard.sort.updated"]) {
      if (!pageSrc.includes(k)) problems.push(`看板页排序没有走词条 ${k}`);
    }
  }

  // 3. locales: five languages ship a word for every status + verdict we show
  const localeProblems = [];
  for (const loc of MOBILE_TIDE_BOARD_LOCALES) {
    const doc = locales[loc];
    if (!doc || typeof doc !== "object") {
      localeProblems.push(`${loc}: 缺 common.json`);
      continue;
    }
    const tb = doc.tideBoard ?? {};
    if (!tb.columns?.evidence) localeProblems.push(`${loc}: 缺 tideBoard.columns.evidence`);
    if (!tb.statuses?.[MOBILE_TIDE_BOARD_MUST_STATUS]) localeProblems.push(`${loc}: 缺 tideBoard.statuses.${MOBILE_TIDE_BOARD_MUST_STATUS}`);
    for (const v of MOBILE_TIDE_BOARD_VERDICTS) {
      if (!tb.verdicts?.[v]) localeProblems.push(`${loc}: 缺 tideBoard.verdicts.${v}`);
    }
    for (const k of ["task", "updated"]) {
      if (!tb.sort?.[k]) localeProblems.push(`${loc}: 缺 tideBoard.sort.${k}`);
    }
  }
  for (const p of localeProblems) problems.push(`词条：${p}`);

  return {
    schema: MOBILE_TIDE_BOARD_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_TIDE_BOARD_CORE_REL,
    page: MOBILE_TIDE_BOARD_PAGE_REL,
    locales: MOBILE_TIDE_BOARD_LOCALES,
    problems,
  };
}

export function renderMobileTideBoardMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机潮汐看板真数据可读（状态/判定/时间）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`），页面 \`${section.page}\``);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── tide board paging on a phone (round 22) ─────────────────────────────────
//
// The board page read the WHOLE ledger in one request: 2330 rows / 516KB on
// the live instance, and the server spent 12–44s building it because
// buildTideTasks asked `task_events` once PER TASK (an N+1 over the
// synchronous PG bridge). The phone only ever shows 20 rows a page.
//
// This section pins the three sides of the fix:
//   · server: limit/offset/sort/dir are parsed with explicit 400s (never a
//     silent fallback to "all rows"), the route uses that parser and a SQL
//     LIMIT/OFFSET, and the per-task evidence query is gone (batched, chunked);
//   · kernel: a page view (`normalizeTideBoardPage`) + dedupe append;
//   · page: asks for limit/offset, offers 「加载更多」 with a 「已显示 x / 共 y 条」
//     status, and does NOT sort client-side (a sort over one page would claim
//     an order it cannot know); five locales ship the words.

export const MOBILE_TIDE_BOARD_PAGING_SCHEMA = "mobile-tide-board-paging/1";
export const MOBILE_TIDE_BOARD_PAGING_SERVER_REL = "facet/tide-overview-routes.js";
export const MOBILE_TIDE_BOARD_PAGING_CORE_EXPORTS = Object.freeze([
  "TIDE_BOARD_PAGE_SIZE",
  "normalizeTideBoardPage",
  "appendTideBoardRows",
]);
export const MOBILE_TIDE_BOARD_PAGING_LOCALE_KEYS = Object.freeze(["loaded", "more", "loadingMore", "failed"]);

export function evaluateMobileTideBoardPaging({ coreSource = "", pageSource = "", serverSource = "", locales = {} } = {}) {
  const problems = [];
  const coreSrc = stripComments(coreSource);
  const pageSrc = stripComments(pageSource);
  const srvSrc = stripComments(serverSource);

  // 1. kernel
  if (!coreSource) {
    problems.push(`看板内核缺失（${MOBILE_TIDE_BOARD_CORE_REL}）`);
  } else {
    const exported = parseCoreExports(coreSource);
    for (const m of coreSrc.matchAll(/export\s+const\s+([A-Z][A-Z0-9_]*)\b/g)) exported.add(m[1]);
    for (const name of MOBILE_TIDE_BOARD_PAGING_CORE_EXPORTS) {
      if (!exported.has(name)) problems.push(`看板内核不再导出 ${name}`);
    }
    const sizeBlock = /TIDE_BOARD_PAGE_SIZE\s*=\s*(\d+)/.exec(coreSrc);
    if (!sizeBlock) problems.push("TIDE_BOARD_PAGE_SIZE 不是字面量数字");
    else {
      const n = Number(sizeBlock[1]);
      if (n < 10 || n > 200) problems.push(`TIDE_BOARD_PAGE_SIZE=${n} 不在 10..200（一页要装得下一屏，也不能一次把全量拉回来）`);
    }
  }

  // 2. server: parser + SQL paging + no per-task evidence query
  if (!serverSource) {
    problems.push(`潮汐看板服务端路由缺失（${MOBILE_TIDE_BOARD_PAGING_SERVER_REL}）`);
  } else {
    for (const fn of ["parseTideTasksQuery", "tideTasksOrderBy", "buildTideTasks"]) {
      if (!new RegExp(`export\\s+function\\s+${fn}\\b`).test(srvSrc)) problems.push(`服务端不再导出 ${fn}`);
    }
    if (!/parseTideTasksQuery\s*\(/.test(srvSrc)) problems.push("服务端路由没有用 parseTideTasksQuery——分页参数又回到手写");
    if (!/status\(400\)[\s\S]{0,120}invalid_|q\.error/.test(srvSrc)) problems.push("服务端对坏分页参数没有显式 400（静默退回全量 = 手机又背 2330 条）");
    if (!/LIMIT \? OFFSET \?/.test(srvSrc)) problems.push("服务端 SQL 没有 LIMIT ? OFFSET ?——limit/offset 只是摆设");
    if (!/"updated_at\s.*NULLS LAST|NULLS LAST/.test(srvSrc)) problems.push("服务端 ORDER BY 没有 NULLS LAST——无时间戳的行会排到「最新」那一头");
    // N+1 regression: a prepare() inside a per-task loop over tasks.
    if (/for\s*\(\s*const\s+t\s+of\s+tasks\s*\)[\s\S]{0,400}?\.prepare\s*\(/.test(srvSrc)) {
      problems.push("buildTideTasks 又按任务逐个 prepare（N+1：2330 个任务 = 2330 次往返，实测 12–44 秒）");
    }
    if (!/hasMore\s*:/.test(srvSrc)) problems.push("响应缺 hasMore——页面不知道还有没有下一页");
    if (!/total\s*:/.test(srvSrc)) problems.push("响应缺 total——页面无法显示「已显示 x / 共 y 条」");
  }

  // 3. page
  if (!pageSource) {
    problems.push(`潮汐看板页缺失（${MOBILE_TIDE_BOARD_PAGE_REL}）`);
  } else {
    if (!/normalizeTideBoardPage\s*\(/.test(pageSrc)) problems.push("看板页没有用内核 normalizeTideBoardPage 读分页载荷");
    if (!/appendTideBoardRows\s*\(/.test(pageSrc)) problems.push("看板页加载下一页没有走内核 appendTideBoardRows（重复 taskId 会上屏两次）");
    if (!/TIDE_BOARD_PAGE_SIZE/.test(pageSrc)) problems.push("看板页没有用内核 TIDE_BOARD_PAGE_SIZE——每页条数又写死在页面里");
    if (!/qs\.set\("limit"/.test(pageSrc) || !/qs\.set\("offset"/.test(pageSrc)) problems.push("看板页请求没带 limit / offset——又变回一次拉全量");
    if (/sortTideBoardRows/.test(pageSrc)) problems.push("看板页还在客户端排序（sortTideBoardRows）：一页内的排序会声称一个它不知道的全量顺序，排序必须交给服务端 sort/dir");
    if (!pageSrc.includes('data-testid="tide-load-more"')) problems.push("看板页没有「加载更多」入口（tide-load-more）");
    if (!pageSrc.includes('data-testid="tide-paging-status"')) problems.push("看板页没有分页状态（tide-paging-status：已显示 x / 共 y 条）");
    for (const k of MOBILE_TIDE_BOARD_PAGING_LOCALE_KEYS) {
      if (!pageSrc.includes(`tideBoard.paging.${k}`)) problems.push(`看板页分页没有走词条 tideBoard.paging.${k}`);
    }
  }

  // 4. locales
  for (const loc of MOBILE_TIDE_BOARD_LOCALES) {
    const doc = locales[loc];
    if (!doc || typeof doc !== "object") {
      problems.push(`词条：${loc}: 缺 common.json`);
      continue;
    }
    for (const k of MOBILE_TIDE_BOARD_PAGING_LOCALE_KEYS) {
      if (!doc.tideBoard?.paging?.[k]) problems.push(`词条：${loc}: 缺 tideBoard.paging.${k}`);
    }
  }

  return {
    schema: MOBILE_TIDE_BOARD_PAGING_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_TIDE_BOARD_CORE_REL,
    page: MOBILE_TIDE_BOARD_PAGE_REL,
    server: MOBILE_TIDE_BOARD_PAGING_SERVER_REL,
    locales: MOBILE_TIDE_BOARD_LOCALES,
    problems,
  };
}

export function renderMobileTideBoardPagingMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机潮汐看板按页取数（不再一次拉 2330 条）", ""];
  lines.push(`- 服务端：\`${section.server}\`（schema \`${section.schema}\`），内核 \`${section.core}\`，页面 \`${section.page}\``);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── page state on the viewport gate (round 23) ──────────────────────────────
//
// The viewport gate waited on `main, h1` + "≥5 controls" and measured. On /tide
// the shell (tab bar + h1) satisfies both at ~200ms while the board still says
// 「正在读取潮汐台账…」 with a skeleton — so the gate called a skeleton green
// (r22 /tide: interactiveCount=6, i.e. the tab bar only, 949ms).
//
// This section pins the contract mobile-page-state/1 on three sides:
//   · the library states declare it (RouteSkeleton → loading, ErrorState and
//     UnavailableState → error), and /tide declares loading / error / ready;
//   · the gate waits on the loading markers before measuring, with a bounded
//     wait, and judges still-loading / page-error-state;
//   · an error state is only excused when an allowlisted HTTP error explains
//     it (an error box is not a pass by default).

export const MOBILE_PAGE_STATE_SCHEMA = "mobile-page-state/1";
export const MOBILE_PAGE_STATE_FILES = Object.freeze({
  gate: "scripts/mobile-viewport-gate.mjs",
  skeleton: "web/src/ds/blocks/route-skeleton.tsx",
  statesKit: "web/src/ds/blocks/states-kit.tsx",
  tidePage: "web/src/pages/TideTaskBoard.tsx",
  appShell: "web/src/App.tsx",
  inboxPage: "web/src/pages/InboxPage.tsx",
  projectsPage: "web/src/pages/ProjectsPage.tsx",
  machinesPage: "web/src/pages/MachinesPage.tsx",
  domainsPage: "web/src/pages/DomainsPage.tsx",
  abilityCatalog: "web/src/components/domain/AbilityCatalogView.tsx",
  // 能力解释页（/abilities/:abilityId）：与 facet 共用的 shared 组件，
  // 手机面上同一条路由，所以它的页面态也要自报（否则手机上量的是骨架屏）。
  abilityDetail: "packages/core/src/shared/components/domain/AbilityDetailView.tsx",
  fleetPage: "web/src/pages/FleetPage.tsx",
});

// Every route the mobile audit walks has to say which of the three states it is
// in; otherwise the gate has nothing to wait for and the page stays "unmarked"
// (a skeleton or an error box then passes as if it were the page).
export const MOBILE_PAGE_STATE_ROUTES = Object.freeze([
  { path: "/, /login, /chat, /settings", file: "appShell", key: "appShellSource" },
  { path: "/inbox", file: "inboxPage", key: "inboxSource" },
  { path: "/projects", file: "projectsPage", key: "projectsSource" },
  { path: "/machines", file: "machinesPage", key: "machinesSource" },
  { path: "/domains", file: "domainsPage", key: "domainsSource" },
  { path: "/abilities", file: "abilityCatalog", key: "abilityCatalogSource" },
  { path: "/abilities/:abilityId", file: "abilityDetail", key: "abilityDetailSource" },
  // /fleet on a phone is a terminal "desktop only" notice (no fetch, nothing to
  // wait for or fail); its desktop branches render guidance, not an error box.
  { path: "/fleet", file: "fleetPage", key: "fleetSource", allowNoError: true },
  { path: "/tide", file: "tidePage", key: "tidePageSource" },
]);

export function evaluateMobilePageState({
  gateSource = "",
  skeletonSource = "",
  statesKitSource = "",
  tidePageSource = "",
  appShellSource = "",
  inboxSource = "",
  projectsSource = "",
  machinesSource = "",
  domainsSource = "",
  abilityCatalogSource = "",
  abilityDetailSource = "",
  fleetSource = "",
} = {}) {
  const problems = [];
  const gate = stripComments(gateSource);
  const skeleton = stripComments(skeletonSource);
  const kit = stripComments(statesKitSource);
  const tide = stripComments(tidePageSource);
  const pages = {
    appShellSource: stripComments(appShellSource),
    inboxSource: stripComments(inboxSource),
    projectsSource: stripComments(projectsSource),
    machinesSource: stripComments(machinesSource),
    domainsSource: stripComments(domainsSource),
    abilityCatalogSource: stripComments(abilityCatalogSource),
    abilityDetailSource: stripComments(abilityDetailSource),
    fleetSource: stripComments(fleetSource),
  };

  // 1. gate
  if (!gateSource) {
    problems.push(`视口门缺失（${MOBILE_PAGE_STATE_FILES.gate}）`);
  } else {
    if (!gate.includes(`"${MOBILE_PAGE_STATE_SCHEMA}"`)) problems.push(`视口门没声明契约 ${MOBILE_PAGE_STATE_SCHEMA}`);
    if (!/waitForFunction\(\(sel\) => document\.querySelector\(sel\) === null, PAGE_STATE_MARKERS\.loading/.test(gate)) {
      problems.push("视口门没有在测量前等 loading 标记消失——骨架屏又会被当成页面量");
    }
    if (!/export function evaluatePageState\b/.test(gate)) problems.push("视口门缺 evaluatePageState（加载态/错误态的判定规则）");
    if (!/kind: "still-loading"/.test(gate)) problems.push("视口门没有 still-loading 判红——等到超时也算过");
    if (!/kind: "page-error-state"/.test(gate)) problems.push("视口门没有 page-error-state 判红——停在报错框也算过");
    if (!/readyTimeoutMs = \d+/.test(gate)) problems.push("等就绪没有有限上限（readyTimeoutMs 默认值）——慢页面会把门挂死");
    if (!/ready-timeout-ms/.test(gate)) problems.push("等就绪上限不能从 CLI 覆盖（缺 --ready-timeout-ms）");
    if (!/evaluatePageState\(\{ pageState, detail: pageStateDetail, waitMs: readyWaitMs, exemptedHttpErrors \}\)/.test(gate)) {
      problems.push("evaluatePage 没有把页面态并进 violations");
    }
  }

  // 2. library states
  if (!skeletonSource) problems.push(`路由骨架缺失（${MOBILE_PAGE_STATE_FILES.skeleton}）`);
  else {
    if (!skeleton.includes('data-page-state="loading"')) problems.push("RouteSkeleton 没有 data-page-state=\"loading\"");
    if (!skeleton.includes('aria-busy="true"')) problems.push("RouteSkeleton 丢了 aria-busy=\"true\"");
  }
  if (!statesKitSource) problems.push(`状态组件缺失（${MOBILE_PAGE_STATE_FILES.statesKit}）`);
  else {
    const n = (kit.match(/data-page-state="error"/g) ?? []).length;
    if (n < 2) problems.push(`ErrorState 与 UnavailableState 都要带 data-page-state="error"（现在 ${n} 处）`);
  }

  // 3. /tide declares all three states on its board container
  if (!tidePageSource) problems.push(`潮汐看板页缺失（${MOBILE_PAGE_STATE_FILES.tidePage}）`);
  else {
    const m = tide.match(/data-page-state=\{([^}]*)\}/);
    if (!m) problems.push("/tide 看板容器没有自报 data-page-state");
    else {
      for (const st of ["loading", "ready", "error"]) {
        if (!m[1].includes(`"${st}"`)) problems.push(`/tide 的 data-page-state 缺 ${st} 分支`);
      }
      if (!/rows === null \? "loading"/.test(m[1])) problems.push("/tide 的 loading 不在 rows === null 上——数据没到时可能先自报 ready");
    }
  }

  // 4. the remaining routes declare their own state (no page is left unmarked)
  for (const route of MOBILE_PAGE_STATE_ROUTES) {
    // /tide is checked above with its own rule; the app shell declares literal
    // states (item 5) instead of an expression.
    if (route.file === "tidePage" || route.file === "appShell") continue;
    const src = pages[route.key];
    if (!src) {
      problems.push(`${route.path} 的页面源缺失（${MOBILE_PAGE_STATE_FILES[route.file]}）`);
      continue;
    }
    const need = route.allowNoError ? ["loading", "ready"] : ["error", "loading", "ready"];
    const decls = [...src.matchAll(/data-page-state=\{([^}]*)\}/g)].map((m) => m[1]);
    const decl = decls.find((d) => need.every((st) => d.includes(`"${st}"`)));
    if (decls.length === 0) {
      problems.push(`${route.path} 没有自报 data-page-state（留成 unmarked，骨架屏/报错框会被当成页面）`);
    } else if (!decl) {
      problems.push(`${route.path} 的 data-page-state 缺分支（需要 ${need.join(" / ")}；现在：${decls.join(" | ")}）`);
    } else if (!route.allowNoError && !/\b(error|err|loadError|rosterCode|registryError)\b/.test(decl.split("?")[0])) {
      problems.push(`${route.path} 的 data-page-state 没把错误分支放最前（错误须优先于加载与就绪）`);
    }
  }

  // 5. the app shell carries the four shell routes: booting → loading, auth
  //    failure → error, the mounted shell → ready.
  const app = pages.appShellSource;
  if (app) {
    if (!/bg-background text-foreground" data-page-state="loading"/.test(app)) {
      problems.push("App 壳的鉴权等待态没有 data-page-state=\"loading\"");
    }
    if (!/data-page-state="error" data-testid="auth-error"/.test(app)) {
      problems.push("App 壳的鉴权失败态没有 data-page-state=\"error\"");
    }
    if (!/overflow-hidden bg-background text-foreground" data-page-state="ready"/.test(app)) {
      problems.push("App 壳的已挂载容器没有 data-page-state=\"ready\"（/, /login, /chat, /settings 会留成 unmarked）");
    }
  }

  // 6. /projects and /machines stop hand-drawing their error box: they use the
  //    library ErrorState so the error state is declared and retryable.
  for (const [label, src, testid] of [
    ["/projects", pages.projectsSource, "projects-load-error"],
    ["/machines", pages.machinesSource, "machines-error"],
  ]) {
    if (!src) continue;
    const needle = `data-testid="${testid}"`;
    const idx = src.indexOf(needle);
    if (idx < 0) {
      problems.push(`${label} 丢了 ${testid} 报错标识（应挂在 ErrorState 上）`);
      continue;
    }
    const start = src.lastIndexOf("<", idx);
    const end = src.indexOf(">", idx);
    const tag = start >= 0 && end > idx ? src.slice(start, end) : "";
    if (!/^<ErrorState\b/.test(tag)) {
      problems.push(`${label} 仍在自绘报错框（${testid} 挂在不以 ErrorState 开头的元素上）——换成标准 ErrorState`);
    } else if (!/\bonRetry=/.test(tag)) {
      problems.push(`${label} 的 ${testid} 没接到 ErrorState 的 onRetry（报错后无法重试）`);
    }
  }

  return {
    schema: MOBILE_PAGE_STATE_SCHEMA,
    ok: problems.length === 0,
    files: { ...MOBILE_PAGE_STATE_FILES },
    routes: MOBILE_PAGE_STATE_ROUTES.map((r) => r.path),
    problems,
  };
}

export function renderMobilePageStateMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 视口门等到真数据再量（骨架屏 / 报错框不算通过）", ""];
  lines.push(`- 契约 \`${section.schema}\`；门 \`${section.files.gate}\`；状态组件 \`${section.files.skeleton}\`、\`${section.files.statesKit}\`；页面 \`${section.files.tidePage}\``);
  lines.push(`- 覆盖路由 ${(section.routes ?? []).length} 组：${(section.routes ?? []).join("、")}`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone fleet status (S-mobile-fleet-status A1/A2) ─────────────────────────
//
// The phone control plane shows machines too: online / silent / never
// reported, with the last heartbeat. Two failure modes this section prevents:
//   1. the two phone clients normalize `/api/machines` on their own (or bake
//      the endpoint literal), so one of them shows "nothing paired" while the
//      other shows nodes;
//   2. the silence threshold drifts from the gateway's (30 min): desktop says
//      silent while the phone still says online (or the reverse). The kernel's
//      FLEET_SILENCE_MS must equal gateway DEFAULT_SILENCE_MS.
// A2 ("refreshing past the threshold flips the node abnormal") is pinned in
// test/mobile-fleet.test.mjs (status is recomputed from lastSeenAt + now).

export const MOBILE_FLEET_SCHEMA = "mobile-fleet-parity/1";
export const MOBILE_FLEET_CORE_REL = "packages/core/src/mobile-fleet.ts";
export const MOBILE_FLEET_GATEWAY_REL = "gateway/fleet-machines-routes.js";
export const MOBILE_FLEET_EXPORTS = Object.freeze([
  "normalizeFleetNodes",
  "fleetNodeStatus",
  "fleetMinutesSinceHeartbeat",
  "fleetNodeHasAlert",
  "sortFleetNodes",
  "fetchFleetNodes",
]);
export const MOBILE_FLEET_CLIENTS = Object.freeze({
  miniapp: { file: "miniapp/src/pages/control/index.tsx", rowPrefix: "mp-control-fleet-" },
  app: { file: "app/src/app/control.tsx", rowPrefix: "app-control-fleet-" },
});

/** Pull `const NAME = <expr>;` out of a source file, whitespace-normalized. */
export function parseNumericConstExpr(source, name) {
  const src = stripComments(source ?? "");
  const m = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*([^;\\n]+);`).exec(src);
  if (!m) return null;
  return m[1].replace(/\s+/g, " ").trim();
}

/** Evaluate the fleet-status contract across kernel + gateway threshold + both clients. Pure. */
export function evaluateMobileFleet({ coreSource, gatewaySource = "", clients = {} } = {}) {
  const problems = [];
  const states = {};
  const exported = parseCoreExports(coreSource ?? "");
  if (!coreSource) {
    problems.push(`机群状态内核缺失（${MOBILE_FLEET_CORE_REL}）——两端会各写一套机群判定`);
  } else {
    for (const name of MOBILE_FLEET_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}`);
    }
  }
  const kernelExpr = parseNumericConstExpr(coreSource, "FLEET_SILENCE_MS");
  const gatewayExpr = parseNumericConstExpr(gatewaySource, "DEFAULT_SILENCE_MS");
  if (!kernelExpr) problems.push(`机群内核没有 FLEET_SILENCE_MS 常量（无法与网关阈值对齐）`);
  if (!gatewayExpr) problems.push(`读不到 ${MOBILE_FLEET_GATEWAY_REL} 的 DEFAULT_SILENCE_MS（阈值一致性无从校验）`);
  if (kernelExpr && gatewayExpr && kernelExpr !== gatewayExpr) {
    problems.push(`静默阈值与网关不一致：内核 FLEET_SILENCE_MS=${kernelExpr}，网关 DEFAULT_SILENCE_MS=${gatewayExpr}——手机与桌面会一个说离线一个说在线`);
  }
  for (const [client, decl] of Object.entries(MOBILE_FLEET_CLIENTS)) {
    const source = clients[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 控制面页缺失（${decl.file}）`);
      states[client] = { wired: false, missing: ["页面缺失"] };
      continue;
    }
    const src = stripComments(source);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("没有从 @platform/core 引入");
    for (const fn of ["fetchFleetNodes", "fleetNodeStatus", "sortFleetNodes"]) {
      if (!new RegExp(`\\b${fn}\\s*\\(`).test(src)) missing.push(`没有调用 ${fn}`);
    }
    if (src.includes('"/api/machines') || src.includes("'/api/machines")) {
      missing.push("页面里自己写了端点字面量 /api/machines（应走内核 fetchFleetNodes）");
    }
    if (!/["']fleet["']/.test(src)) missing.push("没有机群那一格（fleet tab）");
    if (!src.includes(decl.rowPrefix)) missing.push(`没有渲染机群节点行（缺 ${decl.rowPrefix}<deviceId>）`);
    states[client] = { wired: missing.length === 0, missing };
    for (const m of missing) problems.push(`${client}: ${m}`);
  }
  return {
    schema: MOBILE_FLEET_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_FLEET_CORE_REL,
    gateway: MOBILE_FLEET_GATEWAY_REL,
    threshold: { kernel: kernelExpr, gateway: gatewayExpr },
    clients: states,
    problems,
  };
}

/** Render the fleet-status section of the parity report. */
export function renderMobileFleetMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机机群状态（节点在线/离线/从未上报 + 心跳）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`）`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  lines.push(`- 静默阈值：内核 \`${section.threshold?.kernel ?? "—"}\` vs 网关 \`${section.threshold?.gateway ?? "—"}\``);
  for (const [client, st] of Object.entries(section.clients ?? {})) {
    lines.push(`- ${client}：${st.wired ? "已接内核（机群格 + 心跳/超时/告警）" : `缺 ${st.missing.length} 项`}`);
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone blueprint stories (S-mobile-control-plane-read A1) ───────────────
//
// The control plane's fourth tab reads product-blueprint stories. Three phone-
// only failure modes this section exists to catch:
//   1. each client parses `/api/product-blueprints` itself (or bakes the
//      literal), so one end prints a story as done while the other prints it as
//      pending;
//   2. the route is declared read-only but a write verb appears, or the story
//      status gets defaulted (`status ?? "ready"`) — a blueprint that never
//      claimed "ready" would read as deliverable on the phone;
//   3. the server route is written but never mounted, so both phones show
//      "这个实例没有产品蓝图面" forever.
// The kernel's own absence rules are pinned in test/mobile-blueprints.test.mjs.

export const MOBILE_BLUEPRINTS_SCHEMA = "mobile-blueprints-parity/1";
export const MOBILE_BLUEPRINTS_CORE_REL = "packages/core/src/mobile-blueprints.ts";
export const MOBILE_BLUEPRINTS_ROUTE_REL = "server/routes/product-blueprints.js";
export const MOBILE_BLUEPRINTS_SERVER_REL = "server.js";
export const MOBILE_BLUEPRINTS_ENDPOINT = "/api/product-blueprints";
export const MOBILE_BLUEPRINTS_EXPORTS = Object.freeze(["normalizeBlueprintReport", "groupStoriesByBlueprint", "fetchBlueprintReport"]);
export const MOBILE_BLUEPRINTS_CLIENTS = Object.freeze({
  miniapp: { file: "miniapp/src/pages/control/index.tsx", rowPrefix: "mp-control-story-", digestPrefix: "mp-control-blueprint-digest" },
  app: { file: "app/src/app/control.tsx", rowPrefix: "app-control-story-", digestPrefix: "app-control-blueprint-digest" },
});

/** Pull `const NAME = "literal";` out of a source file. */
export function parseStringConstExpr(source, name) {
  const src = stripComments(source ?? "");
  const m = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(src);
  return m ? (m[1] ?? m[2]) : null;
}

/** Evaluate the blueprint-story contract across kernel + server route + both clients. Pure. */
export function evaluateMobileBlueprints({ coreSource, routeSource, serverSource, clients = {} } = {}) {
  const problems = [];
  const states = {};

  if (!coreSource) {
    problems.push(`蓝图故事内核缺失（${MOBILE_BLUEPRINTS_CORE_REL}）——两端会各写一套故事状态判定`);
  } else {
    const exported = parseCoreExports(coreSource);
    for (const name of MOBILE_BLUEPRINTS_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}`);
    }
    const endpoint = parseStringConstExpr(coreSource, "PRODUCT_BLUEPRINTS_ROUTE");
    if (endpoint !== MOBILE_BLUEPRINTS_ENDPOINT) {
      problems.push(`内核的 PRODUCT_BLUEPRINTS_ROUTE 不是 ${MOBILE_BLUEPRINTS_ENDPOINT}（读到「${endpoint ?? "—"}」）`);
    }
    const src = stripComments(coreSource);
    if (!/"unknown"/.test(src)) problems.push("内核没有 unknown 这个状态词——没写 status 的故事会被说成别的");
    if (/\?\?\s*["']ready["']/.test(src) || /status\s*:\s*["']ready["']/.test(src)) {
      problems.push("内核把缺失 status 默认成了 ready——蓝图没承诺的事会被手机读成可交付");
    }
  }

  if (!routeSource) {
    problems.push(`产品蓝图只读面缺失（${MOBILE_BLUEPRINTS_ROUTE_REL}）——手机控制面读不到故事`);
  } else {
    const src = stripComments(routeSource);
    if (!new RegExp(`app\\.get\\(\\s*["']${MOBILE_BLUEPRINTS_ENDPOINT}["']`).test(src)) {
      problems.push(`只读面没有注册 GET ${MOBILE_BLUEPRINTS_ENDPOINT}`);
    }
    const writeVerb = /\bapp\.(post|put|patch|delete)\s*\(/.exec(src);
    if (writeVerb) problems.push(`只读面出现写方法 app.${writeVerb[1]}（手机端蓝图故事只读）`);
    if (/status\s*:\s*["']ready["']/.test(src)) problems.push("只读面自己造了 ready 状态");
  }

  if (!/registerProductBlueprintRoutes\s*\(\s*ctx\s*\)/.test(stripComments(serverSource ?? ""))) {
    problems.push(`${MOBILE_BLUEPRINTS_SERVER_REL} 没有调用 registerProductBlueprintRoutes(ctx)——面写了但没挂上`);
  }

  for (const [client, decl] of Object.entries(MOBILE_BLUEPRINTS_CLIENTS)) {
    const source = clients[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 控制面页缺失（${decl.file}）`);
      states[client] = { wired: false, missing: ["页面缺失"] };
      continue;
    }
    const src = stripComments(source);
    // A JSX text that contains `/*` opens a phantom block comment: stripComments
    // then swallows everything up to the next `*/`, and every check below goes
    // green on a file that no longer contains the markers at all. Report it as
    // its own cause instead of "marker missing".
    const phantom = (needle, message) => (src.includes(needle) ? null : source.includes(needle) ? `${message}（对账门剥离注释后这段不见了：源码里出现 /* 序列会开启幽灵块注释）` : message);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("没有从 @platform/core 引入");
    for (const fn of ["fetchBlueprintReport", "groupStoriesByBlueprint"]) {
      if (!new RegExp(`\\b${fn}\\s*\\(`).test(src)) missing.push(`没有调用 ${fn}`);
    }
    if (src.includes(`"${MOBILE_BLUEPRINTS_ENDPOINT}`) || src.includes(`'${MOBILE_BLUEPRINTS_ENDPOINT}`)) {
      missing.push(`页面里自己写了端点字面量 ${MOBILE_BLUEPRINTS_ENDPOINT}（应走内核 fetchBlueprintReport）`);
    }
    if (!/["']blueprints["']/.test(src)) missing.push("没有蓝图那一格（blueprints tab）");
    const rowGap = phantom(decl.rowPrefix, `没有渲染故事行（缺 ${decl.rowPrefix}<storyId>）`);
    if (rowGap) missing.push(rowGap);
    const digestGap = phantom(decl.digestPrefix, `没有渲染故事摘要（缺 ${decl.digestPrefix}）`);
    if (digestGap) missing.push(digestGap);
    const statusGap = /statusKnown/.test(src) ? null : phantom("statusKnown", "没有区分「未声明状态」的故事（statusKnown 未使用）");
    if (statusGap) missing.push(statusGap);
    states[client] = { wired: missing.length === 0, missing };
    for (const m of missing) problems.push(`${client}: ${m}`);
  }

  return {
    schema: MOBILE_BLUEPRINTS_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_BLUEPRINTS_CORE_REL,
    route: MOBILE_BLUEPRINTS_ROUTE_REL,
    endpoint: MOBILE_BLUEPRINTS_ENDPOINT,
    clients: states,
    problems,
  };
}

/** Render the blueprint-story section of the parity report. */
export function renderMobileBlueprintsMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机蓝图故事（产品蓝图故事 status/verdict，只读）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`）+ 只读面 \`${section.route}\``);
  lines.push(`- 端点：\`GET ${section.endpoint}\`（一轮内核 fetch，两端不自持字面量）`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const [client, st] of Object.entries(section.clients ?? {})) {
    lines.push(`- ${client}：${st.wired ? "已接内核（蓝图格 + 故事状态/验收条数/未声明标注）" : `缺 ${st.missing.length} 项`}`);
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── offline honesty (S-mobile-offline-honest) ───────────────────────────────
//
// Two phone-only failure modes this section exists to catch:
//   1. a plane-mode phone reading exactly like a broken server. Nothing is
//      cached, nothing carries a timestamp, so the page shows "读取失败" (or an
//      empty list) and the user concludes the system is down. The kernel must
//      own ONE timestamped cache, and a cache miss must be `null` — never `[]`,
//      which the page would print as "没有待办".
//   2. an outbox that lies about success. A replay of an offline ruling must
//      land as applied / duplicate (409 first-resolution-wins) / failed, must
//      stop at a transport error and keep the rest queued.
//
// The kernel's own decisions are pinned by test/mobile-offline.test.mjs; this
// section pins that both app clients actually go through it.

export const MOBILE_OFFLINE_PARITY_SCHEMA = "mobile-offline-parity/1";
export const MOBILE_OFFLINE_CORE_REL = "packages/core/src/mobile-offline.ts";
export const MOBILE_OFFLINE_EXPORTS = Object.freeze([
  "writeCache",
  "readCache",
  "cacheAgeLabel",
  "offlineBannerText",
  "probeConnectivity",
  "enqueueOutbox",
  "replayOutbox",
  "classifyReplayOutcome",
  "parseOutbox",
  "serializeOutbox",
]);
export const MOBILE_OFFLINE_ADAPTERS = Object.freeze({
  miniapp: { file: "miniapp/src/lib/offline.ts" },
  app: { file: "app/src/lib/offline.ts" },
});
export const MOBILE_OFFLINE_CLIENTS = Object.freeze({
  miniapp: {
    file: "miniapp/src/pages/inbox/index.tsx",
    banner: "mp-inbox-offline",
    pending: "mp-inbox-pending",
    ageFn: "offlineBannerText",
  },
  app: { file: "app/src/app/(tabs)/inbox.tsx", banner: "inbox-offline", pending: "inbox.pendingNote", ageFn: "cacheAgeLabel" },
});

/** Evaluate the offline-honesty contract across kernel + both adapters + both pages. Pure. */
export function evaluateMobileOffline({ coreSource, adapters = {}, clients = {} } = {}) {
  const problems = [];
  const states = {};

  if (!coreSource) {
    problems.push(`离线内核缺失（${MOBILE_OFFLINE_CORE_REL}）——两端会各写一套「多久算旧」`);
  } else {
    const exported = parseCoreExports(coreSource);
    for (const name of MOBILE_OFFLINE_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}`);
    }
    const src = stripComments(coreSource);
    if (!/["']duplicate["']/.test(src)) problems.push("内核没有 duplicate 这个重放结果——重复提交会被记成失败");
    if (!/\b409\b/.test(src) || !/\b412\b/.test(src)) {
      problems.push("内核不再把 409/412 认成「已被先裁定」（重复提交会显示成失败）");
    }
    if (!/["']unknown["']/.test(src)) problems.push("内核没有 unknown 连接态——超时会被说成离线");
    if (/navigator\.onLine|@tarojs|async-storage/.test(src)) {
      problems.push("内核里出现了传输/存储耦合（navigator.onLine 或客户端存储）——应该由适配层注入");
    }
  }

  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_ADAPTERS)) {
    const source = adapters[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 离线适配层缺失（${decl.file}）`);
      continue;
    }
    const src = stripComments(source);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("适配层没有从 @platform/core 引入");
    for (const fn of ["probeConnectivity", "readCache", "writeCache", "parseOutbox", "serializeOutbox"]) {
      if (!new RegExp(`\\b${fn}\\b`).test(src)) missing.push(`适配层没有用到 ${fn}`);
    }
    for (const m of missing) problems.push(`${client}: ${m}`);
  }

  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_CLIENTS)) {
    const source = clients[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 待办页缺失（${decl.file}）`);
      states[client] = { wired: false, missing: ["页面缺失"] };
      continue;
    }
    const src = stripComments(source);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("没有从 @platform/core 引入");
    for (const fn of ["readInboxCache", "writeInboxCache", "enqueueOutbox", "replayOutbox", decl.ageFn]) {
      // Generic call sites (`readInboxCache<InboxPayload>()`) are normal here,
      // so match the identifier, not `name(`.
      if (!new RegExp(`\\b${fn}\\b`).test(src)) missing.push(`没有调用 ${fn}`);
    }
    if (!src.includes(decl.banner)) missing.push(`没有离线横幅（缺 testid ${decl.banner}）`);
    if (!src.includes(decl.pending)) missing.push(`没有待发条数（缺 ${decl.pending}）`);
    states[client] = { wired: missing.length === 0, missing };
    for (const m of missing) problems.push(`${client}: ${m}`);
  }

  return {
    schema: MOBILE_OFFLINE_PARITY_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_OFFLINE_CORE_REL,
    adapters: Object.fromEntries(Object.entries(MOBILE_OFFLINE_ADAPTERS).map(([k, v]) => [k, v.file])),
    clients: states,
    problems,
  };
}

/** Render the offline-honesty section of the parity report. */
export function renderMobileOfflineMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机离线诚实（断网显示离线 + 缓存时间戳 + 待发队列）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`），存储/传输由两端适配层注入`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const [client, st] of Object.entries(section.clients ?? {})) {
    lines.push(`- ${client}：${st.wired ? "已接内核（离线横幅 + 缓存时间戳 + 待发/重放）" : `缺 ${st.missing.length} 项`}`);
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── chat never loses a word (S-mobile-chat-parity A1/A2) ────────────────────
//
// Two lies this section exists to prevent on the chat screen:
//   1. a prompt whose send never reached the server is left looking delivered
//      (no failed state, no retry) — the user retypes work that was lost;
//   2. the transcript dies with the app process, so a backgrounded phone comes
//      back to an empty screen (the cache is missing, or read as []).
//
// Kernel rules are pinned by test/mobile-chat.test.mjs; this section pins that
// the screen actually goes through them and keeps a retry affordance.
//
// Scope, honestly: the native client's chat is a local transcript, so it owns
// the cache. The mini-program's chat is a streamed runtime session whose turns
// live in the chat store — restoring THAT across a process death is not done
// yet, and this section does not pretend otherwise (see the report note).

export const MOBILE_CHAT_PARITY_SCHEMA = "mobile-chat-parity/1";
export const MOBILE_CHAT_CORE_REL = "packages/core/src/mobile-chat.ts";
export const MOBILE_CHAT_EXPORTS = Object.freeze([
  "beginSend",
  "resolveSend",
  "mergeTranscript",
  "retryTarget",
  "parseTranscript",
  "serializeTranscript",
  "trimTranscript",
]);
export const MOBILE_CHAT_CLIENTS = Object.freeze({
  miniapp: {
    file: "miniapp/src/pages/chat/index.tsx",
    fns: ["linesFromTurns", "readChatCache", "writeChatCache", "cacheAgeLabel", "offlineBannerText"],
    banner: "mp-chat-offline",
    summary: "派生缓存 + 断网只读展示 + 重连提示",
  },
  app: {
    file: "app/src/app/(tabs)/index.tsx",
    fns: [
      "beginSend",
      "resolveSend",
      "mergeTranscript",
      "readChatCache",
      "writeChatCache",
      "cacheAgeLabel",
      "offlineBannerText",
    ],
    retry: 'testID="chat-retry"',
    restored: 'testID="chat-restored"',
    banner: 'testID="chat-offline"',
    summary: "发送中/未发出三态 + 转写缓存 + 失败重试",
  },
});

/** Evaluate the chat-transcript contract. Pure. */
export function evaluateMobileChat({ coreSource, clients = {} } = {}) {
  const problems = [];
  const states = {};

  if (!coreSource) {
    problems.push(`对话内核缺失（${MOBILE_CHAT_CORE_REL}）——两端会各写一套「发失败怎么显示」`);
  } else {
    const exported = parseCoreExports(coreSource);
    for (const name of MOBILE_CHAT_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}`);
    }
    const src = stripComments(coreSource);
    if (!/["']failed["']/.test(src)) problems.push("内核没有 failed 发送态——发不出去的提示会被说成已发");
    if (!/["']pending["']/.test(src)) problems.push("内核没有 pending 发送态——发送中与已发无法区分");
    if (/navigator\.onLine|@tarojs|async-storage/.test(src)) {
      problems.push("对话内核里出现了传输/存储耦合——应该由适配层注入");
    }
    if (!/MOBILE_CHAT_SCOPE/.test(src)) problems.push("内核没有给对话一个独立缓存作用域");
  }

  for (const [client, decl] of Object.entries(MOBILE_CHAT_CLIENTS)) {
    const source = clients[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 对话页缺失（${decl.file}）`);
      states[client] = { wired: false, missing: ["页面缺失"] };
      continue;
    }
    const src = stripComments(source);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("没有从 @platform/core 引入");
    for (const fn of decl.fns ?? []) {
      if (!new RegExp(`\\b${fn}\\b`).test(src)) missing.push(`没有调用 ${fn}`);
    }
    if (decl.retry && !src.includes(decl.retry)) missing.push(`没有「未发出 · 重试」入口（缺 ${decl.retry}）`);
    if (decl.restored && !src.includes(decl.restored)) missing.push(`没有恢复提示（缺 ${decl.restored}）`);
    if (decl.banner && !src.includes(decl.banner)) missing.push(`没有离线横幅（缺 ${decl.banner}）`);
    if (/role: "assistant"/.test(src) && !/resolveSend|linesFromTurns/.test(src)) {
      missing.push("对话行直接拼进列表而不经过 resolveSend/linesFromTurns——失败时会伪造回复");
    }
    states[client] = { wired: missing.length === 0, missing, summary: decl.summary ?? "" };
    for (const m of missing) problems.push(`${client}: ${m}`);
  }

  return {
    schema: MOBILE_CHAT_PARITY_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_CHAT_CORE_REL,
    clients: states,
    openGaps: [
      "miniapp: 缓存是 runtime turns 的派生（只存服务端已确认的行），断网时只读展示，不冒充在线会话；本地未发出的 prompt 仍只有草稿保留 + 重连提示",
    ],
    problems,
  };
}

/** Render the chat-transcript section of the parity report. */
export function renderMobileChatMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机对话不丢话（发失败留在气泡里可重试 + 转写带时间戳恢复）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`），存储由适配层注入`);
  lines.push(`- 覆盖：小程序（派生缓存 + 断网只读展示）与原生（本地转写 + 失败重试）`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const [client, st] of Object.entries(section.clients ?? {})) {
    lines.push(`- ${client}：${st.wired ? `已接内核（${st.summary || "发送状态 + 转写缓存"}）` : `缺 ${st.missing.length} 项`}`);
  }
  for (const gap of section.openGaps ?? []) lines.push(`- 仍未做：${mdCell(gap)}`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone vocabulary + what a missing word says (S-mobile-locale-and-type A1)
//
// The failure this section exists for is small and real: the native app's zh
// bundle called the first tab 聊天 while the web bundles and the mini program's
// tabBar called it 对话. Each client looked fine on its own; together they read
// as two products. Nothing compared them, because a label is one string.
//
// The second rule is the honest half of A1: a missing key must be VISIBLE. The
// native i18n used to fall back to English inside Chinese (silently turning an
// unwritten string into an English one) or print the bare key. Now a shipped
// locale has no cross-language fallback, and a missing key renders as
// 「待补 · key」 through the kernel's label helper.

export const MOBILE_TERMS_PARITY_SCHEMA = "mobile-terms-parity/1";
export const MOBILE_TERMS_CORE_REL = "packages/core/src/mobile-terms.ts";
export const MOBILE_TERMS_REGISTRY_REL = "web/src/locales/registry.json";
export const MOBILE_TERMS_APP_I18N_REL = "app/src/i18n/index.ts";
export const MOBILE_TERMS_MINIAPP_REL = "miniapp/src/app.config.ts";
export const MOBILE_TERMS_KEYS = Object.freeze([
  "nav.chat",
  "nav.projects",
  "nav.machines",
  "nav.inbox",
  "nav.more",
]);

/**
 * Evaluate vocabulary parity across the three ends. Pure: every input is a
 * string or a parsed bundle handed in by the caller.
 */
export function evaluateMobileTerms({
  coreSource,
  registry,
  webLocales = {},
  appLocales = {},
  miniappSource,
  appI18nSource,
} = {}) {
  const problems = [];
  const notes = [];

  // 1. The kernel owns the key list and the missing-word policy.
  let shipped = ["zh-CN", "en"];
  if (!coreSource) {
    problems.push(`术语内核缺失（${MOBILE_TERMS_CORE_REL}）——缺键怎么说又会各端各写一套`);
  } else {
    const exported = parseCoreExports(coreSource);
    const src = stripComments(coreSource);
    for (const name of ["MOBILE_CHROME_KEYS", "MOBILE_MISSING_TERM_MARK", "missingTermLabel", "termFallbackLng"]) {
      // Consts and functions are exported through different shapes; a const is
      // not a function, so parseCoreExports alone would call it missing.
      const declared = exported.has(name) || new RegExp(`export\\s+const\\s+${name}\\b`).test(src);
      if (!declared) problems.push(`术语内核不再导出 ${name}`);
    }
    const shippedMatch = src.match(/MOBILE_SHIPPED_LOCALES\s*=\s*\[([^\]]*)\]/);
    if (shippedMatch) {
      shipped = [...shippedMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    } else {
      problems.push("术语内核没有声明 MOBILE_SHIPPED_LOCALES——没人说得清手机到底上了几种语言");
    }
    if (!/待补/.test(src)) problems.push("术语内核的缺键标记不是「待补」——缺键会被当成已翻译");
    if (/i18next|react-i18next|@tarojs/.test(src)) problems.push("术语内核出现了 i18n/平台耦合——应该只做纯文本策略");
  }

  // 2. Every locale the WEB ships must carry the chrome keys.
  const locales = Array.isArray(registry?.locales) ? registry.locales : [];
  if (!locales.length) problems.push(`语言注册表读不到（${MOBILE_TERMS_REGISTRY_REL}）`);
  for (const entry of locales) {
    const code = entry?.code;
    const bundle = webLocales[code] ?? {};
    const nav = bundle.nav ?? {};
    for (const key of MOBILE_TERMS_KEYS) {
      const leaf = key.split(".")[1];
      const value = nav[leaf];
      if (typeof value !== "string" || !value.trim()) {
        problems.push(`${code}: 缺术语 ${key}——该语言下这一格会空白`);
      }
    }
  }
  const webZh = (webLocales["zh-CN"] ?? {}).nav ?? {};

  // 3. The native app must say the same thing as the web, per shipped locale.
  for (const locale of shipped) {
    const appBundle = appLocales[locale];
    if (!appBundle) {
      problems.push(`原生没有 ${locale} 的文案包——手机上会整屏缺字`);
      continue;
    }
    const webNav = (webLocales[locale] ?? {}).nav ?? {};
    for (const key of MOBILE_TERMS_KEYS) {
      const leaf = key.split(".")[1];
      const want = webNav[leaf];
      const got = appBundle.tabs?.[leaf];
      if (typeof want !== "string" || !want.trim()) continue;
      if (got !== want) {
        problems.push(`${locale}: 原生「${leaf}」写的是 ${JSON.stringify(got ?? null)}，桌面/小程序是 ${JSON.stringify(want)}`);
      }
    }
  }
  for (const code of Object.keys(appLocales)) {
    if (!shipped.includes(code)) notes.push(`原生多带了一个未登记为已上线的语言 ${code}`);
  }

  // 4. The mini program's static tabBar must match the same words, same order.
  const parsedTabBar = parseMiniappTabBar(miniappSource);
  const tabBar = Array.isArray(parsedTabBar?.entries) ? parsedTabBar.entries : [];
  if (parsedTabBar?.error) {
    problems.push(`小程序 tabBar 读不到（${MOBILE_TERMS_MINIAPP_REL}）：${parsedTabBar.error}`);
  } else if (!tabBar.length) {
    problems.push(`小程序 tabBar 是空的（${MOBILE_TERMS_MINIAPP_REL}）`);
  } else {
    const primary = ["chat", "projects", "machines", "inbox"];
    if (tabBar.length !== primary.length) {
      problems.push(`小程序 tabBar 有 ${tabBar.length} 格，主入口是 ${primary.length} 个`);
    }
    for (const [i, slug] of primary.entries()) {
      const want = webZh[slug];
      const got = tabBar[i]?.text;
      if (typeof want === "string" && got !== want) {
        problems.push(`小程序第 ${i + 1} 格写的是 ${JSON.stringify(got ?? null)}，桌面是 ${JSON.stringify(want)}`);
      }
    }
  }

  // 5. A missing key must be visible in the native client, not silently English.
  if (!appI18nSource) {
    problems.push(`原生 i18n 引导读不到（${MOBILE_TERMS_APP_I18N_REL}）`);
  } else {
    const src = stripComments(appI18nSource);
    if (!/parseMissingKeyHandler/.test(src)) {
      problems.push("原生没有 parseMissingKeyHandler——缺键会显示成裸 key 或空白");
    }
    if (!/missingTermLabel/.test(src)) problems.push("原生的缺键文案没有走内核 missingTermLabel");
    if (!/termFallbackLng/.test(src)) {
      problems.push('原生 fallbackLng 仍是固定值——已上线语言里缺键会被英文顶替');
    }
    if (/fallbackLng:\s*"en"/.test(src)) problems.push('原生 fallbackLng 写死 "en"——中文页面缺键会悄悄变英文');
  }

  return {
    schema: MOBILE_TERMS_PARITY_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_TERMS_CORE_REL,
    locales: locales.map((entry) => entry?.code).filter(Boolean),
    shipped,
    miniappTabBar: tabBar,
    notes,
    openGaps: [
      "原生只上了 zh-CN / en 两种语言，桌面已注册 es / fr / ja：手机切换这三种语言时显示英文（不是翻译），A1 的语言覆盖仍未补齐",
      "深色模式（A2）本轮未做：web 侧尚无深色主题，三端对比度下限仍无实测",
    ],
    problems,
  };
}

/** Render the vocabulary section of the parity report. */
export function renderMobileTermsMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机术语与缺键诚实（三端同一套词 + 缺键显示待补）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`），词本身留在各语言包里`);
  lines.push(`- 桌面注册语言：${(section.locales ?? []).join(" / ") || "未知"}；手机已上线：${(section.shipped ?? []).join(" / ")}`);
  const bar = (section.miniappTabBar ?? []).map((x) => x.text).join(" / ");
  if (bar) lines.push(`- 小程序 tabBar：${bar}`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const gap of section.openGaps ?? []) lines.push(`- 仍未做：${mdCell(gap)}`);
  for (const n of section.notes ?? []) lines.push(`- 备注：${mdCell(n)}`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── dark mode, three clients (S-mobile-locale-and-type A2) ───────────────────
//
// The failure this section exists to catch: 「手机上系统是深色，客户端还是白底」.
// It hides extremely well — every screenshot in evidence was taken in the OS
// light scheme, so a permanently-white client looks perfect in the audit and
// blinding at 23:00. On 2026-12-31 the web SPA already resolved the OS
// preference (`light-dark()` + `color-scheme`), while the mini program was
// 458 hard-coded hexes with no `darkmode` flag and the native palette was
// documented as "v1 light-only". Nothing compared them, so nothing saw it.
//
// Judgement, per client:
//   web      — must keep the OS-following mechanism (`color-scheme: light dark`
//              + a `light-dark()` pair per token) and the contrast test script.
//   miniapp  — must declare `darkmode: true`, ship a theme.json with the SAME
//              key set in both halves (tabBar is drawn by WeChat, not by CSS),
//              and its app.css variable block must equal the token table
//              byte-for-byte. Body hexes are forbidden: one hand-written
//              `#fff` is a white rectangle in dark mode.
//   native   — not themed yet; reported as a gap, never as a pass.
//
// Contrast is arithmetic, not taste: dark must clear 4.5:1 body / 3:1 secondary,
// light must not drop below the frozen baseline (changing light changes the
// shipping look, so it is a separate decision).

export const MOBILE_DARK_SCHEMA = "mobile-dark-parity/1";
export const MOBILE_DARK_WEB_CSS_REL = "web/src/styles/globals.css";
export const MOBILE_DARK_WEB_HTML_REL = "web/index.html";
export const MOBILE_DARK_WEB_CONTRAST_REL = "scripts/test-palette-contrast.mjs";
export const MOBILE_DARK_MINIAPP_CSS_REL = "miniapp/src/app.css";
export const MOBILE_DARK_MINIAPP_THEME_REL = "miniapp/src/theme.json";
export const MOBILE_DARK_MINIAPP_CONFIG_REL = "miniapp/src/app.config.ts";
export const MOBILE_DARK_NATIVE_PALETTE_REL = "app/src/components/palette.ts";
export const MOBILE_DARK_NATIVE_APPJSON_REL = "app/app.json";

/* 原生写死颜色的豁免只有一处：`app/src/lib/vendor/` 里的第三方 echarts 源。
 * 其余任何 6 位 hex 都不许出现——颜色只有一个来源（palette.ts）。 */
export const NATIVE_HEX_EXEMPT = ["app/src/lib/vendor/"];

/* 崩溃屏是故意不跟配色的：整屏黑底白字，深色下同样能读。它有 style 但
 * 不该进「按配色现算」这套——把它算成冷样式是误报，不是欠账。 */
export const NATIVE_COLD_STYLE_EXEMPT = ["app/src/components/AppErrorBoundary.tsx"];

/* 原生对比度要算的每一对。深浅两套都算，档位与小程序同源：
 * 正文 4.5:1、次要/主色/状态色 3:1、细线只要求「看得见」。 */
export const NATIVE_CONTRAST_PAIRS = [
  { fg: "ink", bg: "paper", need: 4.5 },
  { fg: "ink", bg: "card", need: 4.5 },
  { fg: "muted", bg: "paper", need: 3.0 },
  { fg: "muted", bg: "card", need: 3.0 },
  { fg: "primary", bg: "card", need: 3.0 },
  { fg: "danger", bg: "card", need: 3.0 },
  { fg: "good", bg: "card", need: 3.0 },
  { fg: "ink", bg: "codeBg", need: 4.5 },
  { fg: "line", bg: "paper", need: 1.0 },
  { fg: "line", bg: "card", need: 1.0 },
  { fg: "onPrimary", bg: "primary", need: 3.0 },
  { fg: "ink", bg: "dangerSoft", need: 4.5 },
  { fg: "ink", bg: "dangerSoftAlt", need: 4.5 },
  { fg: "ink", bg: "primarySoft", need: 4.5 },
  { fg: "ink", bg: "primarySoftAlt", need: 4.5 },
  { fg: "ink", bg: "primarySoftFaint", need: 4.5 },
  { fg: "ink", bg: "warnSoft", need: 4.5 },
  { fg: "warnInk", bg: "warnSoft", need: 3.0 },
  { fg: "ink", bg: "goodSoft", need: 4.5 },
  { fg: "ink", bg: "bubbleSoft", need: 4.5 },
  { fg: "primary", bg: "primarySoft", need: 3.0 },
];

/** `app/src/components/palette.ts` 的浅/深两半 → { light, dark } 或 null。 */
export function parseNativePalette(src = "") {
  const half = (name) => {
    const m = new RegExp(`export const ${name}\\s*[^=]*=\\s*\\{([\\s\\S]*?)\\};`).exec(src);
    if (!m) return null;
    const out = {};
    for (const kv of m[1].matchAll(/([a-zA-Z]\w*)\s*:\s*(?:"([^"]*)"|'([^']*)')/g)) out[kv[1]] = kv[2] ?? kv[3];
    return out;
  };
  return { light: half("lightPalette"), dark: half("darkPalette") };
}
const PALETTE_MIRROR_REL = "miniapp/src/lib/theme.ts";
const DARK_THEME_BEGIN = "@mp-theme-begin";
const DARK_THEME_END = "@mp-theme-end";

/** `--token: value;` pairs inside a CSS media block → map. */
export function parseCssVarBlock(css = "") {
  const out = {};
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** Everything outside the generated theme block that still hard-codes a color. */
export function findHardcodedColors(css = "") {
  const begin = css.indexOf(DARK_THEME_BEGIN);
  const end = css.indexOf(DARK_THEME_END);
  const body = begin >= 0 && end > begin ? css.slice(css.indexOf("*/", end) + 2) : css;
  const hits = [];
  // Block comments span lines (`/* … */` over a palette description lives right
  // at the top of this file and quotes every hex). Strip with state, not per line.
  let inBlock = false;
  for (const raw of body.split("\n")) {
    let line = raw;
    let out = "";
    while (line.length) {
      if (inBlock) {
        const close = line.indexOf("*/");
        if (close < 0) {
          line = "";
          break;
        }
        inBlock = false;
        line = line.slice(close + 2);
      } else {
        const open = line.indexOf("/*");
        if (open < 0) {
          out += line;
          line = "";
        } else {
          out += line.slice(0, open);
          inBlock = true;
          line = line.slice(open + 2);
        }
      }
    }
    const cleaned = out.replace(/\/\/.*$/, "");
    if (!cleaned.trim()) continue;
    if (/#[0-9a-fA-F]{3,8}\b/.test(cleaned)) hits.push(cleaned.trim());
  }
  return hits;
}

/** `miniapp/src/lib/theme.ts` 的 MP_RUNTIME_PALETTE → { token: {light,dark} }。 */
export function parsePaletteMirror(src = "") {
  const out = {};
  for (const m of src.matchAll(/"(--mp-[a-z0-9-]+)"\s*:\s*\{\s*light:\s*"([^"]+)"\s*,\s*dark:\s*"([^"]+)"\s*\}/g)) {
    out[m[1]] = { light: m[2], dark: m[3] };
  }
  return out;
}

/** TS/TSX 里写死的颜色（注释不算）。内联 style 与 canvas 都到不了 WXSS 变量。 */
export function findHardcodedHexInTs(src = "") {
  const hits = [];
  for (const [i, raw] of stripComments(src).split("\n").entries()) {
    for (const m of raw.matchAll(/#[0-9a-fA-F]{6}\b/g)) hits.push({ line: i + 1, hex: m[0], text: raw.trim().slice(0, 100) });
  }
  return hits;
}

export function evaluateMobileDark({
  webCss = "",
  webHtml = "",
  webContrastScript = "",
  miniappCss = "",
  miniappThemeRaw = "",
  miniappConfig = "",
  miniappPalette = "",
  miniappInlineSources = [],
  nativePalette = "",
  nativeAppJson = "",
  nativeSources = [],
  theme = miniappTheme,
} = {}) {
  const problems = [];
  const notes = [];
  const gaps = [];
  const themeTokens = theme.MINIAPP_TOKENS ?? [];

  // ── web ────────────────────────────────────────────────────────────────
  const web = { client: "web", state: "absent" };
  if (!webCss) {
    problems.push(`桌面壳层样式读不到（${MOBILE_DARK_WEB_CSS_REL}）——无法判断深色是否跟着系统走`);
  } else {
    const pairs = (webCss.match(/light-dark\(/g) || []).length;
    const followsOs = /color-scheme\s*:\s*light\s+dark/.test(webCss);
    web.state = followsOs && pairs >= 10 ? "done" : "partial";
    web.lightDarkPairs = pairs;
    web.followsOs = followsOs;
    if (!followsOs) problems.push("web 的 :root 不再声明 `color-scheme: light dark`——系统深色不会被跟随");
    if (pairs < 10) problems.push(`web 的 light-dark() 配对只剩 ${pairs} 处（应 ≥10）——有一批 token 变成了单一颜色`);
    if (!/platform-theme/.test(webHtml)) problems.push("index.html 不再在首屏前应用显式主题——选择会闪一下");
    if (!webContrastScript) problems.push(`对比度测试脚本不见了（${MOBILE_DARK_WEB_CONTRAST_REL}）——深浅两套颜色没人算过比值`);
  }

  // ── miniapp ────────────────────────────────────────────────────────────
  const mini = { client: "miniapp", state: "absent" };
  if (!miniappConfig) {
    problems.push(`小程序配置读不到（${MOBILE_DARK_MINIAPP_CONFIG_REL}）`);
  } else {
    // Comments must go first: this very file documents `darkmode: true` in prose,
    // so a comment-aware check would pass even after the real flag was deleted.
    const cfg = stripComments(miniappConfig);
    const darkmode = /darkmode\s*:\s*true/.test(cfg);
    const themeLocation = (cfg.match(/themeLocation\s*:\s*"([^"]+)"/) || [])[1] ?? null;
    mini.darkmode = darkmode;
    mini.themeLocation = themeLocation;
    if (!darkmode) problems.push("小程序没开 `darkmode: true`——WXSS 里的深色媒体查询在真机上完全不生效");
    if (!themeLocation) problems.push("小程序没有 themeLocation——原生 tabBar 的颜色只能写死，深色下是一条白底栏");
    const tabBarBlock = cfg.slice(cfg.indexOf("tabBar"), cfg.indexOf("list:"));
    if (/#[0-9a-fA-F]{3,8}\b/.test(tabBarBlock)) {
      problems.push("小程序 tabBar 颜色又写成了 hex——深色模式下微信自己绘制的底栏不会跟着变，改回 @… 引用");
    }
  }

  let themeJson = null;
  try {
    themeJson = miniappThemeRaw ? JSON.parse(miniappThemeRaw) : null;
  } catch {
    themeJson = null;
  }
  if (!themeJson) {
    problems.push(`小程序 theme.json 缺失或不是合法 JSON（${MOBILE_DARK_MINIAPP_THEME_REL}）`);
  } else {
    const lightKeys = Object.keys(themeJson.light ?? {}).sort();
    const darkKeys = Object.keys(themeJson.dark ?? {}).sort();
    mini.themeKeys = lightKeys.length;
    const onlyLight = lightKeys.filter((k) => !darkKeys.includes(k));
    const onlyDark = darkKeys.filter((k) => !lightKeys.includes(k));
    if (!lightKeys.length) problems.push("theme.json 的 light 半套是空的");
    if (onlyLight.length || onlyDark.length) {
      problems.push(`theme.json 两半的键不一致（只有浅色：${onlyLight.join(",") || "无"}；只有深色：${onlyDark.join(",") || "无"}）——缺键的那半会退回微信默认色`);
    }
    for (const key of ["tabBarColor", "tabBarSelectedColor", "tabBarBackgroundColor"]) {
      if (!lightKeys.includes(key)) problems.push(`theme.json 缺 ${key}`);
    }
    for (const half of ["light", "dark"]) {
      for (const [k, v] of Object.entries(themeJson[half] ?? {})) {
        if (typeof v !== "string" || !v.trim()) problems.push(`theme.json.${half}.${k} 是空的`);
      }
    }
  }

  if (!miniappCss) {
    problems.push(`小程序全局样式读不到（${MOBILE_DARK_MINIAPP_CSS_REL}）`);
  } else {
    const block = theme.parseThemeBlock(miniappCss);
    mini.vars = Object.keys(block.light ?? {}).length;
    if (block.error) {
      problems.push(`小程序 app.css 的主题变量块有问题：${block.error}`);
    } else {
      const want = theme.renderThemeCss ? theme.renderThemeCss() : "";
      const wantBlock = want ? parseCssVarBlock(want.slice(0, want.indexOf("@media (prefers-color-scheme: dark)"))) : {};
      const wantDark = want ? parseCssVarBlock(want.slice(want.indexOf("@media (prefers-color-scheme: dark)"))) : {};
      for (const [k, v] of Object.entries(wantBlock)) {
        if (block.light[k] !== v) problems.push(`app.css 浅色 ${k} = ${block.light[k] ?? "缺失"}，表里是 ${v}——浅色观感被悄悄改了`);
      }
      for (const [k, v] of Object.entries(wantDark)) {
        if (block.dark[k] !== v) problems.push(`app.css 深色 ${k} = ${block.dark[k] ?? "缺失"}，表里是 ${v}`);
      }
      mini.darkVars = Object.keys(block.dark ?? {}).length;
      if (!mini.darkVars) problems.push("app.css 没有深色变量块——深色下所有颜色都会停在浅色值");
    }
    const stray = findHardcodedColors(miniappCss);
    mini.hardcoded = stray.length;
    if (stray.length) {
      problems.push(`小程序样式里还有 ${stray.length} 处写死颜色（深色下会留白/留黑）：${stray.slice(0, 3).join(" | ")}`);
    }
  }

  // ── 内联 style 与 canvas：WXSS 变量到不了的两处 ─────────────────────────
  // 这一轮把 458 个 WXSS 颜色搬进变量块之后，页面里还留着 33 个写死的 hex：
  // Taro 的 style={{…}} 与 canvas 的 setFillStyle()。它们比 CSS 更坏——CSS 里
  // 漏一个是一条边，内联里漏一个是一整块背景/一整行字。
  if (!miniappPalette) {
    problems.push(`小程序运行期配色读不到（${PALETTE_MIRROR_REL}）——内联 style 与 canvas 没有取色来源`);
  } else {
    const mirror = parsePaletteMirror(miniappPalette);
    const table = new Map(themeTokens.map((t) => [t.token, t]));
    mini.paletteTokens = Object.keys(mirror).length;
    if (!mini.paletteTokens) problems.push("运行期配色表是空的——取色函数无从谈起");
    for (const [token, pair] of Object.entries(mirror)) {
      const row = table.get(token);
      if (!row) {
        problems.push(`运行期配色用了表里没有的 token ${token}（颜色只允许一个来源）`);
        continue;
      }
      if (row.light !== pair.light) problems.push(`运行期配色 ${token} 浅色 ${pair.light} ≠ 表里 ${row.light}——浅色观感被悄悄改了`);
      if (row.dark !== pair.dark) problems.push(`运行期配色 ${token} 深色 ${pair.dark} ≠ 表里 ${row.dark}——深色只改了 JS 没改 CSS（或反过来）`);
    }
    if (!/export function watchScheme\s*\(/.test(miniappPalette)) {
      problems.push("运行期配色没有 watchScheme——系统切换深色时已画好的 canvas 不会重画");
    }
  }
  {
    const hits = [];
    for (const src of miniappInlineSources) {
      for (const h of findHardcodedHexInTs(src.text)) hits.push(`${src.file}:${h.line} ${h.hex}`);
    }
    mini.inlineHexes = hits.length;
    if (hits.length) {
      problems.push(`小程序页面/组件里还有 ${hits.length} 处写死颜色（深色下是一块亮斑或一行看不见的字）：${hits.slice(0, 4).join(" | ")}`);
    }
  }

  // ── contrast (both halves) ─────────────────────────────────────────────
  const contrast = { light: { failures: [] }, dark: { failures: [] } };
  if (typeof theme.auditContrast === "function" && themeTokens.length) {
    for (const themeName of ["light", "dark"]) {
      const r = theme.auditContrast(themeName);
      contrast[themeName] = { failures: r.failures, checked: r.rows.length };
      for (const f of r.failures) {
        problems.push(`${themeName === "dark" ? "深色" : "浅色"}对比度不足：${f.token} 在 ${f.on} 上 ${f.ratio}:1（需 ${f.need}:1）`);
      }
    }
  }
  mini.contrastChecked = contrast.dark.checked ?? 0;

  // ── native ─────────────────────────────────────────────────────────────
  //
  // 原生这一端比 web/小程序多一个坑：`StyleSheet.create()` 在模块求值就把颜色
  // 烤进对象，所以「导出了深色常量」并不等于「系统切深色会变」。判红三条：
  // 页面是否还静态 import palette（＝还在用烤死的颜色）、是否真读 useColorScheme()、
  // app.json 是否允许跟随（userInterfaceStyle 不是 automatic 时 iOS/Android 会把
  // 系统深色锁成浅色，useColorScheme() 永远返回 light——这条最容易漏，代码全对也白屏）。
  const native = { client: "app", state: "absent" };
  if (!nativePalette) {
    gaps.push(`原生客户端调色板读不到（${MOBILE_DARK_NATIVE_PALETTE_REL}），未判断`);
  } else {
    const before = problems.length;
    const halves = parseNativePalette(nativePalette);
    const lightKeys = Object.keys(halves.light ?? {}).sort();
    const darkKeys = Object.keys(halves.dark ?? {}).sort();
    native.tokens = lightKeys.length;
    native.darkTokens = darkKeys.length;
    if (!halves.light) problems.push("原生调色板没有 lightPalette 半套——浅色观感失去唯一来源");
    if (!halves.dark) problems.push("原生调色板没有 darkPalette 半套——系统深色下原生客户端仍整屏白");
    if (halves.light && halves.dark) {
      const onlyLight = lightKeys.filter((k) => !darkKeys.includes(k));
      const onlyDark = darkKeys.filter((k) => !lightKeys.includes(k));
      if (onlyLight.length || onlyDark.length) {
        problems.push(`原生调色板两半的键不一致（只有浅色：${onlyLight.join(",") || "无"}；只有深色：${onlyDark.join(",") || "无"}）——缺键的那半页面会取到 undefined`);
      }
      const same = lightKeys.filter((k) => (halves.light[k] ?? "").toUpperCase() === (halves.dark[k] ?? "").toUpperCase());
      if (!onlyLight.length && same.length) {
        problems.push(`原生调色板深色有 ${same.length} 个 token 与浅色完全相同（${same.slice(0, 6).join(",")}）——那是「声明了深色」而不是深色`);
      }
    }
    for (const name of ["light", "dark"]) {
      for (const [k, v] of Object.entries(halves[name] ?? {})) {
        if (!/^#[0-9a-fA-F]{6}$/.test(v)) problems.push(`原生调色板 ${name}.${k} 不是 6 位 hex（${v}）——对比度算不了，深浅也没得比`);
      }
    }
    if (!/useColorScheme\s*\(/.test(nativePalette)) {
      problems.push("原生调色板不再读系统配色（没有 useColorScheme()）——页面拿不到深色值，切系统不会重算");
    }
    if (nativeAppJson) {
      let cfg = null;
      try {
        cfg = JSON.parse(nativeAppJson);
      } catch {
        cfg = null;
      }
      const style = cfg?.expo?.userInterfaceStyle;
      native.userInterfaceStyle = style ?? "(missing)";
      if (!cfg) problems.push(`app.json 不是合法 JSON（${MOBILE_DARK_NATIVE_APPJSON_REL}）`);
      else if (style !== "automatic") {
        problems.push(`app.json 的 userInterfaceStyle 是 ${JSON.stringify(style ?? null)}——不是 automatic 时 iOS/Android 会把系统深色锁成浅色，useColorScheme() 永远返回 light`);
      }
    } else {
      problems.push(`app.json 读不到（${MOBILE_DARK_NATIVE_APPJSON_REL}）——无法确认原生是否被允许跟随系统配色`);
    }
    // 「样式按当前配色现算」是这一端的机制本身：有 StyleSheet.create 的文件必须
    // 走 useThemedStyles(makeStyles)（工厂形参遮蔽 palette），否则那份样式在模块
    // 求值时就被烤死，切系统不会重算——静态 import 检查拦不住这种写法。
    const coldStyles = [];
    let computed = 0;
    for (const src of nativeSources) {
      if (!/StyleSheet\.create\s*\(/.test(src.text)) continue;
      if (NATIVE_COLD_STYLE_EXEMPT.some((rel) => src.file === rel || src.file.endsWith(rel))) continue;
      const themed = /useThemedStyles\s*\(\s*makeStyles\s*\)/.test(src.text) && /const makeStyles\s*=\s*\(\s*palette\s*:?/.test(src.text);
      if (themed) computed += 1;
      else coldStyles.push(src.file);
    }
    native.computedStyles = computed;
    if (coldStyles.length) {
      problems.push(
        `原生还有 ${coldStyles.length} 个文件的样式表在模块求值时就定死（没有 useThemedStyles(makeStyles)）：${coldStyles.slice(0, 5).join("、")}`,
      );
    }
    const staticImports = [];
    for (const src of nativeSources) {
      if (/\bimport\s*\{[^}]*\bpalette\b[^}]*\}\s*from/.test(src.text)) staticImports.push(src.file);
    }
    native.staticPaletteImports = staticImports.length;
    native.files = nativeSources.length;
    if (staticImports.length) {
      problems.push(
        `原生还有 ${staticImports.length} 个文件静态 import palette（模块求值就把颜色烤死，切系统不重算）：${staticImports.slice(0, 5).join("、")}`,
      );
    }
    const hexHits = [];
    for (const src of nativeSources) {
      if (NATIVE_HEX_EXEMPT.some((prefix) => src.file.startsWith(prefix))) continue;
      for (const h of findHardcodedHexInTs(src.text)) hexHits.push(`${src.file}:${h.line} ${h.hex}`);
    }
    native.hardcoded = hexHits.length;
    if (hexHits.length) {
      problems.push(
        `原生页面/组件里还有 ${hexHits.length} 处写死颜色（深色下是一块亮斑或一行看不见的字）：${hexHits.slice(0, 4).join(" | ")}`,
      );
    }
    const rows = [];
    if (typeof theme.contrastRatio === "function") {
      for (const name of ["light", "dark"]) {
        const half = halves[name];
        if (!half) continue;
        for (const pair of NATIVE_CONTRAST_PAIRS) {
          if (!half[pair.fg] || !half[pair.bg]) continue;
          const ratio = theme.contrastRatio(half[pair.fg], half[pair.bg]);
          rows.push({ scheme: name, fg: pair.fg, bg: pair.bg, ratio, need: pair.need });
          if (ratio < pair.need) {
            problems.push(
              `${name === "dark" ? "深色" : "浅色"}对比度不足：原生 ${pair.fg} 在 ${pair.bg} 上 ${ratio}:1（需 ${pair.need}:1）`,
            );
          }
        }
      }
    }
    native.contrastChecked = rows.length;
    native.contrast = rows;
    native.state = problems.length === before ? "done" : "partial";
  }

  if (mini.state !== "missing" && mini.darkmode && mini.darkVars) mini.state = "done";
  else if (mini.state !== "missing") mini.state = mini.darkmode || mini.darkVars ? "partial" : "missing";

  return {
    schema: MOBILE_DARK_SCHEMA,
    ok: problems.length === 0,
    web,
    miniapp: mini,
    native,
    tokens: themeTokens.length,
    contrast,
    problems,
    notes,
    openGaps: gaps,
  };
}

/** Render the dark-mode section of the parity report. */
export function renderMobileDarkMarkdown(section) {
  if (!section) return [];
  const label = { done: "已做", partial: "部分", missing: "未做", absent: "读不到" };
  const lines = ["", "## 手机深色模式（跟着系统走，不是另做一个开关）", ""];
  lines.push(
    `- 三端状态：web ${label[section.web?.state] ?? "?"}（${section.web?.lightDarkPairs ?? 0} 对 light-dark，跟系统 ` +
      `${section.web?.followsOs ? "是" : "否"}）· 小程序 ${label[section.miniapp?.state] ?? "?"}（darkmode ` +
      `${section.miniapp?.darkmode ? "开" : "关"}，${section.miniapp?.vars ?? 0} 个变量 / 深色 ${section.miniapp?.darkVars ?? 0} 个）· 原生 ${label[section.native?.state] ?? "?"}（${section.native?.tokens ?? 0} 个 token / 深色 ${section.native?.darkTokens ?? 0} 个，跟系统配色 userInterfaceStyle=${section.native?.userInterfaceStyle ?? "?"}）`,
  );
  lines.push(
    `- 颜色表：${section.tokens} 个 token；对比度实算 ${section.contrast?.dark?.checked ?? 0} 对（深色失败 ${section.contrast?.dark?.failures?.length ?? 0}，浅色失败 ${section.contrast?.light?.failures?.length ?? 0}）`,
  );
  lines.push(
    `- 内联 style 与 canvas：页面/组件里写死颜色 ${section.miniapp?.inlineHexes ?? "?"} 处（应为 0），运行期配色 ${section.miniapp?.paletteTokens ?? 0} 个 token（与表逐项相同）`,
  );
  lines.push(
    `- 原生取色：扫了 ${section.native?.files ?? 0} 个文件，静态 import palette 的 ${section.native?.staticPaletteImports ?? "?"} 个（应为 0——否则切系统不重算），对比度实算 ${section.native?.contrastChecked ?? 0} 对（深浅两套）`,
  );
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const gap of section.openGaps ?? []) lines.push(`- 仍未做：${mdCell(gap)}`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone back semantics + tab bar wiring (S-mobile-shell-one-nav A2/A4) ─────
//
// Two phone-only failure modes this section exists to catch:
//   1. a screen calls the router's back directly. With an empty stack (cold
//      start from a share card / notification) expo-router has no GO_BACK
//      handler: the ‹ button does nothing and the screen looks frozen. On the
//      mini-program `Taro.navigateBack` fails silently without a `fail:`.
//   2. a client's tab bar is a hand-written list again. Last round the app
//      still hard-coded seven Tabs.Screen entries (5 work tabs, 6 with the
//      智语 pack) while lib/mobile-entries.ts sat unread — "the kernel owns
//      the primary entries" was declared but not in effect.
//
// The kernel's own decisions are pinned by test/mobile-back.test.mjs; this
// section pins that the clients actually go through it.

export const MOBILE_BACK_SCHEMA = "mobile-back-parity/1";
export const MOBILE_BACK_CORE_REL = "packages/core/src/lib/mobile-back.ts";
export const MOBILE_BACK_EXPORTS = Object.freeze([
  "MOBILE_BACK_PARENTS",
  "normalizeMobileRoute",
  "mobileTabRoots",
  "isMobileTabRoot",
  "mobileBackHome",
  "mobileBackTarget",
  "resolveMobileBack",
]);
export const MOBILE_BACK_ADAPTERS = Object.freeze({
  miniapp: "miniapp/src/lib/nav.ts",
  app: "app/src/lib/back.ts",
});
/** The app tab bar must render from the kernel entries (not its own list). */
export const APP_TABBAR_LAYOUT_REL = "app/src/app/(tabs)/_layout.tsx";
/** Screens that must stay hidden (reachable through 「更多」), never bar slots. */
const APP_NEVER_A_BAR_SLOT = ["cron", "zhiyu"];

/** Parse `MOBILE_BACK_PARENTS = { miniapp: {…}, app: {…} }` out of the kernel. */
export function parseMobileBackParents(source) {
  const src = stripComments(source ?? "");
  const at = src.indexOf("MOBILE_BACK_PARENTS");
  if (at === -1) return { miniapp: null, app: null, error: "找不到 MOBILE_BACK_PARENTS（返回落点表必须显式）" };
  const rootOpen = src.indexOf("{", at);
  const root = rootOpen >= 0 ? readBalanced(src, rootOpen) : null;
  if (!root) return { miniapp: null, app: null, error: "MOBILE_BACK_PARENTS 括号不平衡" };
  const readTable = (name) => {
    const m = new RegExp(`\\b${name}\\s*:\\s*\\{`).exec(root);
    if (!m) return null;
    const open = root.indexOf("{", m.index);
    const block = readBalanced(root, open);
    if (!block) return null;
    const out = {};
    for (const mm of block.matchAll(/(?:"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*"([^"]*)"/g)) out[mm[1] ?? mm[2]] = mm[3];
    return out;
  };
  return { miniapp: readTable("miniapp"), app: readTable("app"), error: null };
}

/** Parse the mini program's native tabBar list (pagePath + text, in order). */
export function parseMiniappTabBar(source) {
  const src = stripComments(source ?? "");
  const idx = src.search(/\btabBar\s*:\s*\{/);
  if (idx === -1) return { entries: [], error: "app.config 里没有 tabBar 块（小程序底栏不存在）" };
  const block = readBalanced(src, src.indexOf("{", idx));
  if (!block) return { entries: [], error: "app.config 的 tabBar 块括号不平衡" };
  const listIdx = block.search(/\blist\s*:\s*\[/);
  if (listIdx === -1) return { entries: [], error: "app.config 的 tabBar 没有 list" };
  const list = readBalanced(block, block.indexOf("[", listIdx));
  if (!list) return { entries: [], error: "app.config 的 tabBar.list 括号不平衡" };
  const entries = [];
  let i = 0;
  while (i < list.length) {
    const open = list.indexOf("{", i);
    if (open === -1) break;
    const obj = readBalanced(list, open);
    if (!obj) break;
    entries.push({
      pagePath: /\bpagePath\s*:\s*"([^"]+)"/.exec(obj)?.[1] ?? null,
      text: /\btext\s*:\s*"([^"]+)"/.exec(obj)?.[1] ?? null,
    });
    i = open + obj.length;
  }
  return { entries, error: null };
}

/**
 * Scan client sources for back calls that bypass the adapter.
 * app: any `.back(` outside lib/back.ts.
 * miniapp: any `Taro.navigateBack(` outside lib/nav.ts whose argument object
 * has no `fail:` landing.
 */
export function scanRawBackCalls({ app = [], miniapp = [] } = {}) {
  const problems = [];
  const norm = (f) => String(f).replace(/\\/g, "/").replace(/^\.\//, "");
  for (const { file, source } of app) {
    if (norm(file) === norm(MOBILE_BACK_ADAPTERS.app)) continue;
    const src = stripComments(source ?? "");
    if (/\.back\s*\(/.test(src)) {
      problems.push(`app: ${norm(file)} 直接调用了 .back()——栈空（深链/冷启动）时 expo-router 无 GO_BACK 处理器，点了没反应；改用 lib/back.ts 的 appSafeBack`);
    }
  }
  for (const { file, source } of miniapp) {
    if (norm(file) === norm(MOBILE_BACK_ADAPTERS.miniapp)) continue;
    const src = stripComments(source ?? "");
    let at = 0;
    while (at < src.length) {
      const idx = src.indexOf("Taro.navigateBack", at);
      if (idx === -1) break;
      at = idx + "Taro.navigateBack".length;
      const paren = src.indexOf("(", idx);
      const argStart = paren >= 0 ? src.indexOf("{", paren) : -1;
      const between = paren >= 0 && argStart >= 0 ? src.slice(paren + 1, argStart) : "";
      if (paren === -1 || argStart === -1 || between.trim() !== "") {
        problems.push(`miniapp: ${norm(file)} 的 Taro.navigateBack 没有参数对象——深链进入（栈长 1）时没有落点；改用 lib/nav.ts 的 safeBack`);
        continue;
      }
      const block = readBalanced(src, argStart);
      if (!block || !/\bfail\s*:/.test(block)) {
        problems.push(`miniapp: ${norm(file)} 的 Taro.navigateBack 没有 fail 落点——从分享卡片/二维码直接进入时按返回没有任何反应；改用 lib/nav.ts 的 safeBack 或补 fail`);
      }
    }
  }
  return problems;
}

/** Evaluate the back-landing + tab-bar wiring contract. Pure. */
export function evaluateMobileBack({
  coreSource,
  entriesSource = "",
  adapters = {},
  miniappSource = "",
  appLayoutSource = "",
  miniappPages = [],
  appRoutes = [],
  rawBackProblems = [],
}) {
  const problems = [...rawBackProblems];
  const exported = parseCoreExports(coreSource ?? "");
  if (!coreSource) {
    problems.push(`返回落点内核缺失（${MOBILE_BACK_CORE_REL}）——没有单一真源，两端会各写一套返回规则`);
  } else {
    const coreText = stripComments(coreSource);
    for (const name of MOBILE_BACK_EXPORTS) {
      // Functions come from parseCoreExports; the table/enum consts need the
      // `export const NAME` form checked directly.
      const asConst = new RegExp(`export\\s+const\\s+${name}\\b`).test(coreText);
      if (!exported.has(name) && !asConst) problems.push(`内核不再导出 ${name}`);
    }
  }
  for (const [client, rel] of Object.entries(MOBILE_BACK_ADAPTERS)) {
    const source = adapters[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 返回适配层缺失（${rel}）`);
      continue;
    }
    if (!/from\s+"@platform\/core"/.test(source)) problems.push(`${client}: 返回适配层没有从 @platform/core 引入内核规则（${rel}）`);
    if (!/resolveMobileBack\s*\(/.test(source)) problems.push(`${client}: 返回适配层没有调用 resolveMobileBack（${rel}）`);
  }

  // Tab roots come from the entries table (mobile-entries.ts), passed in as
  // entriesSource; the parents table lives in mobile-back.ts.
  const { declarations } = parseMobileEntryDeclarations(entriesSource ?? "");
  const rootsFor = (client) =>
    new Set(
      declarations
        .filter((d) => d[client]?.ready)
        .map((d) => (client === "miniapp" ? d[client].target : String(d[client].target ?? "").replace(/^\/+/, ""))),
    );
  const miniappRoots = rootsFor("miniapp");
  const appRoots = rootsFor("app");
  const miniappSet = new Set(miniappPages);
  const appSet = new Set(appRoutes.map((r) => String(r).replace(/^\/+/, "")));

  const parents = parseMobileBackParents(coreSource ?? "");
  if (parents.error) problems.push(parents.error);
  else {
    for (const [client, table] of [
      ["miniapp", parents.miniapp],
      ["app", parents.app],
    ]) {
      if (!table) {
        problems.push(`${client}: MOBILE_BACK_PARENTS 里没有 ${client} 表`);
        continue;
      }
      const roots = client === "miniapp" ? miniappRoots : appRoots;
      const inventory = client === "miniapp" ? miniappSet : appSet;
      for (const [key, target] of Object.entries(table)) {
        if (roots.has(key)) problems.push(`${client}: 返回表把 tab 根 ${key} 当成了有父级的页面（tab 根不该有返回）`);
        if (!inventory.has(key)) problems.push(`${client}: 返回表的 key ${key} 不是该端已注册的页面/路由`);
        const t = client === "miniapp" ? target : String(target).replace(/^\/+/, "");
        if (!inventory.has(t)) problems.push(`${client}: ${key} 的返回落点 ${target || "(空)"} 不在该端已注册的页面/路由里`);
      }
    }
  }

  // Tab bar wiring: the app bar renders the kernel entries; 定时任务/智语 are
  // not bar slots any more; the mini program's native tabBar matches the kernel.
  if (!/appReadyEntries\s*\(/.test(appLayoutSource)) {
    problems.push("app: (tabs)/_layout.tsx 没有用 appReadyEntries() 渲染底栏——底栏又变成了自己手写的一套");
  }
  for (const name of APP_NEVER_A_BAR_SLOT) {
    if (new RegExp(`name="${name}"`).test(appLayoutSource)) {
      problems.push(`app: (tabs)/_layout.tsx 把 ${name} 又写成了显式底栏项——它该藏在「更多」里，底栏固定四格+更多`);
    }
  }
  if (!/tabs\.more/.test(appLayoutSource)) {
    problems.push("app: (tabs)/_layout.tsx 没有「更多」那一格（tabs.more）");
  }
  const tabBar = parseMiniappTabBar(miniappSource);
  if (tabBar.error) problems.push(`miniapp: ${tabBar.error}`);
  else {
    const want = declarations.filter((d) => d.miniapp?.ready).map((d) => d.miniapp.target);
    const got = tabBar.entries.map((e) => e.pagePath);
    if (want.join("|") !== got.join("|")) {
      problems.push(`miniapp: tabBar.list 与内核主入口不一致（内核 ${want.join(" → ")}；实际 ${got.join(" → ")}）`);
    }
    for (const e of tabBar.entries) {
      if (!e.text) problems.push(`miniapp: tabBar 项 ${e.pagePath} 没有 text（微信要求纯文字也要有）`);
    }
  }

  return {
    schema: MOBILE_BACK_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_BACK_CORE_REL,
    adapters: { ...MOBILE_BACK_ADAPTERS },
    parents: { miniapp: parents.miniapp ? Object.keys(parents.miniapp).length : 0, app: parents.app ? Object.keys(parents.app).length : 0 },
    tabBar: tabBar.error ? [] : tabBar.entries.map((e) => e.pagePath ?? ""),
    problems,
  };
}

/** Render the back-landing + tab bar section of the parity report. */
export function renderMobileBackMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机返回落点与底栏接线", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`）`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  lines.push(`- 返回落点表：miniapp ${section.parents.miniapp} 条 · app ${section.parents.app} 条（另有 tab 根不画返回）`);
  lines.push(`- 小程序原生 tabBar：${section.tabBar.length ? section.tabBar.map((p) => `\`${p}\``).join(" → ") : "—"}`);
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

// ── phone inbox decide semantics (S-mobile-inbox-decide A1/A2) ───────────────
//
// The read half of the inbox lives in packages/core/src/inbox.ts. The DECIDE
// half used to be copied per client: web inlined the choice precedence, the
// mini program kept lib/inbox-choice.ts, and the native app had no option
// picker at all (always recommendation ?? options[0]); failures were printed
// as raw "HTTP 409" / "HTTP 403" instead of "already decided by someone else"
// vs "no permission"; and a card with no executable action rendered an empty
// button row instead of a read-only reason.
//
// This section pins that all three clients go through the kernel's
// inbox-decide.ts for choice/body/failure meaning, that the two phone clients
// render the read-only reason, and that no client grew a local copy of the
// choice rule again. The kernel's own rules are pinned by test/mobile-inbox-decide.test.mjs.

export const MOBILE_INBOX_SCHEMA = "mobile-inbox-decide-parity/1";
export const MOBILE_INBOX_CORE_REL = "packages/core/src/inbox-decide.ts";
export const MOBILE_INBOX_EXPORTS = Object.freeze([
  "resolveInboxChoice",
  "inboxActionBody",
  "classifyInboxFailure",
  "inboxExecutableActions",
  "inboxIsReadonly",
]);
export const MOBILE_INBOX_CLIENTS = Object.freeze({
  web: { file: "web/src/pages/InboxPage.tsx", readonly: false },
  miniapp: { file: "miniapp/src/pages/inbox/index.tsx", readonly: true },
  app: { file: "app/src/app/(tabs)/inbox.tsx", readonly: true },
});
/** Old per-client copies of the choice rule; must stay deleted. */
export const MOBILE_INBOX_STRAY_RULES = Object.freeze(["miniapp/src/lib/inbox-choice.ts"]);

/** Evaluate the inbox-decide contract across kernel + three clients. Pure. */
export function evaluateMobileInbox({ coreSource, clients = {}, strayFiles = [] } = {}) {
  const problems = [];
  const exported = parseCoreExports(coreSource ?? "");
  if (!coreSource) {
    problems.push(`待办拍板内核缺失（${MOBILE_INBOX_CORE_REL}）——三端又会各写一套 choice/失败语义`);
  } else {
    for (const name of MOBILE_INBOX_EXPORTS) {
      if (!exported.has(name)) problems.push(`内核不再导出 ${name}`);
    }
  }
  const states = {};
  for (const [client, decl] of Object.entries(MOBILE_INBOX_CLIENTS)) {
    const source = clients[client];
    if (typeof source !== "string") {
      problems.push(`${client}: 待办页缺失（${decl.file}）`);
      states[client] = { wired: false, missing: ["页面缺失"] };
      continue;
    }
    const src = stripComments(source);
    const missing = [];
    if (!/from\s+"@platform\/core"/.test(src)) missing.push("没有从 @platform/core 引入");
    for (const fn of ["inboxActionBody", "resolveInboxChoice", "classifyInboxFailure"]) {
      if (!new RegExp(`\\b${fn}\\s*\\(`).test(src)) missing.push(`没有调用 ${fn}`);
    }
    if (decl.readonly && !/\binboxIsReadonly\s*\(/.test(src)) {
      missing.push("没有把无动作卡片判成只读（inboxIsReadonly）——A2 要求显示只读与原因");
    }
    for (const kind of ["conflict", "forbidden"]) {
      if (!new RegExp(`["']${kind}["']`).test(src)) missing.push(`没有区分 ${kind} 语义（409 已被别人裁定 / 403 无权限）`);
    }
    if (/body\.choice\s*=/.test(src) || /\brecommendation\s*\?\?\s*[^\n]*options/.test(src)) {
      missing.push("仍在页面里自己拼 choice/recommendation 优先级（应走 inboxActionBody / resolveInboxChoice）");
    }
    states[client] = { wired: missing.length === 0, missing };
    for (const m of missing) problems.push(`${client}: ${m}`);
  }
  for (const f of strayFiles) {
    problems.push(`仍有第二份选项规则副本 ${f}（应统一走内核 resolveInboxChoice）`);
  }
  return {
    schema: MOBILE_INBOX_SCHEMA,
    ok: problems.length === 0,
    core: MOBILE_INBOX_CORE_REL,
    strayRules: [...MOBILE_INBOX_STRAY_RULES],
    clients: states,
    problems,
  };
}

/** Render the inbox-decide section of the parity report. */
export function renderMobileInboxMarkdown(section) {
  if (!section) return [];
  const lines = ["", "## 手机待办拍板（选项 / 冲突语义 / 只读说明三端一套）", ""];
  lines.push(`- 规范源：\`${section.core}\`（schema \`${section.schema}\`）`);
  lines.push(`- 结论：**${section.ok ? "PASS" : "FAIL"}** — 问题 ${section.problems.length} 条`);
  for (const [client, st] of Object.entries(section.clients ?? {})) {
    lines.push(`- ${client}：${st.wired ? "已接内核（choice/body/失败语义/只读）" : `缺 ${st.missing.length} 项`}`);
  }
  if (section.problems.length) {
    lines.push("");
    for (const p of section.problems) lines.push(`- ❌ ${mdCell(p)}`);
  }
  return lines;
}

/**
 * Pure classification evaluation. Inputs are the parsed inventories plus the
 * manifest object. Returns items/problems/unclassified/candidates.
 */
export function evaluateParity({ webRoutes, miniapp, appRoutes, classification, now, maxPlannedAgeDays }) {
  const entries = Array.isArray(classification?.entries) ? classification.entries : [];
  const problems = [];
  const unclassified = [];
  const candidates = [];
  const agedPlanned = [];
  const nowMs = resolveNowMs(now);
  const plannedMaxAgeDays = resolvePlannedMaxAgeDays(maxPlannedAgeDays);
  const miniappInventory = new Set(miniapp.pages);
  const appInventory = new Set(appRoutes);
  const webPagePatterns = new Set(webRoutes.pageRoutes.map((r) => r.pattern));
  const webAllPatterns = new Set(webRoutes.all.map((r) => r.pattern));

  if (classification?.schema && classification.schema !== PARITY_CLASSIFICATION_SCHEMA) {
    problems.push(`classification.schema must be ${PARITY_CLASSIFICATION_SCHEMA} (got ${classification.schema})`);
  }

  const byWeb = new Map();
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    const web = typeof e?.web === "string" ? e.web.trim() : "";
    if (!web) {
      problems.push(`entries[${i}]: missing web route`);
      continue;
    }
    if (byWeb.has(web)) {
      problems.push(`entries[${i}]: duplicate classification for ${web}`);
      continue;
    }
    byWeb.set(web, e);
  }

  const statusCounts = Object.fromEntries(MOBILE_STATUSES.map((s) => [s, 0]));
  const items = [];
  for (const route of webRoutes.pageRoutes) {
    const web = route.pattern;
    const entry = byWeb.get(web);
    if (!entry) {
      const reason = "未分类：web 可达路由在 scripts/mobile-parity-classification.json 中没有条目";
      unclassified.push({ web, reason });
      items.push({
        web,
        capability: null,
        source: route.source,
        miniapp: null,
        app: null,
        verdict: "unclassified",
        problems: [reason],
      });
      candidates.push({
        id: `mobile-drift-${slug(web)}`,
        kind: "mobile-parity-drift",
        title: `移动端能力对账缺口：${web} 尚未分类（已有/计划中/明确不做）`,
        source: "mobile-parity-gate",
        webRoute: web,
        missing: ["miniapp", "app"],
        evidence: [
          "product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate",
          "evidence/mobile-audit/out/parity-report.md",
          "scripts/mobile-parity-classification.json",
        ],
        suggestedScope: ["scripts/mobile-parity-classification.json", "miniapp", "app"],
      });
      continue;
    }
    const itemProblems = [
      ...validateStatusObject("miniapp", entry.miniapp, miniappInventory).map((p) => `${web} ${p}`),
      ...validateStatusObject("app", entry.app, appInventory).map((p) => `${web} ${p}`),
    ];
    const verdict = itemProblems.length === 0 ? "classified" : "invalid";
    if (verdict === "invalid") {
      unclassified.push({ web, reason: itemProblems.join("; ") });
      problems.push(...itemProblems);
      candidates.push({
        id: `mobile-drift-${slug(web)}`,
        kind: "mobile-parity-drift",
        title: `移动端能力对账缺口：${web} 分类不完整或引用失效`,
        source: "mobile-parity-gate",
        webRoute: web,
        missing: itemProblems,
        evidence: [
          "product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate",
          "evidence/mobile-audit/out/parity-report.md",
          "scripts/mobile-parity-classification.json",
        ],
        suggestedScope: ["scripts/mobile-parity-classification.json"],
      });
    } else {
      for (const client of ["miniapp", "app"]) {
        const st = entry[client];
        statusCounts[st.status] += 1;
        if (st.status !== "计划中") continue;
        const ageDays = plannedAgeDays(st.since, nowMs);
        if (ageDays === null || ageDays < plannedMaxAgeDays) continue;
        agedPlanned.push({
          web,
          client,
          capability: typeof entry.capability === "string" ? entry.capability : null,
          since: st.since,
          ageDays,
          maxPlannedAgeDays: plannedMaxAgeDays,
        });
        candidates.push({
          id: `mobile-parity-aged-planned-${slug(web)}-${client}`,
          kind: AGED_PLANNED_CANDIDATE_KIND,
          title: `移动端「计划中」老化：${web}（${client}）自 ${st.since} 起已登记 ${ageDays} 天（阈值 ${plannedMaxAgeDays} 天）——排期落地或改判已有/明确不做`,
          source: "mobile-parity-gate",
          webRoute: web,
          client,
          since: st.since,
          ageDays,
          maxPlannedAgeDays: plannedMaxAgeDays,
          missing: [`${client}: 计划中已登记 ${ageDays} 天（since ${st.since}，阈值 ${plannedMaxAgeDays} 天）`],
          evidence: [
            "product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate",
            "evidence/mobile-audit/out/parity-report.md",
            "scripts/mobile-parity-classification.json",
          ],
          suggestedScope: ["scripts/mobile-parity-classification.json", client],
        });
      }
    }
    items.push({
      web,
      capability: typeof entry.capability === "string" ? entry.capability : null,
      source: route.source,
      miniapp: entry.miniapp ?? null,
      app: entry.app ?? null,
      verdict,
      problems: itemProblems,
    });
  }

  // Manifest entries that no longer correspond to a reachable page route.
  for (const [web] of byWeb) {
    if (webPagePatterns.has(web)) continue;
    const note = webAllPatterns.has(web)
      ? " (route is now a redirect/wildcard, not a page route)"
      : " (route is no longer reachable in web)";
    problems.push(`stale classification: ${web}${note}`);
  }

  // Mobile-only inventory (pages/routes not claimed as a ref by any entry).
  const usedMiniapp = new Set(entries.map((e) => e?.miniapp?.ref).filter((r) => typeof r === "string" && r));
  const usedApp = new Set(entries.map((e) => e?.app?.ref).filter((r) => typeof r === "string" && r));
  const miniappOnly = miniapp.pages.filter((p) => !usedMiniapp.has(p));
  const appOnly = appRoutes.filter((r) => !usedApp.has(r));

  return {
    ok: problems.length === 0 && unclassified.length === 0,
    items,
    redirectRoutes: webRoutes.redirectRoutes,
    problems,
    unclassified,
    candidates,
    agedPlanned,
    counts: {
      webPageRoutes: webRoutes.pageRoutes.length,
      webRedirectRoutes: webRoutes.redirectRoutes.length,
      miniappPages: miniapp.pages.length,
      appRoutes: appRoutes.length,
      classified: items.filter((i) => i.verdict === "classified").length,
      unclassified: unclassified.length,
      statusCounts,
      candidates: candidates.length,
      agedPlanned: agedPlanned.length,
    },
    mobileOnly: { miniapp: miniappOnly, app: appOnly },
  };
}

// ── report rendering ─────────────────────────────────────────────────────────

function mdCell(v) {
  return String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function statusCell(obj) {
  if (!obj || typeof obj !== "object") return "—";
  if (obj.status === "已有" && obj.ref) return `已有（\`${mdCell(obj.ref)}\`）`;
  return mdCell(obj.status ?? "—");
}

export function renderParityMarkdown(report) {
  const lines = [];
  lines.push("# 移动端三端能力对账报告（机器生成）");
  lines.push("");
  lines.push("> 由 `scripts/mobile-parity-gate.mjs` 生成，勿手改。故事：`product-blueprints/mobile-clients.yaml#S-mobile-version-drift-gate`。");
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 来源 commit：\`${report.sourceCommit}\``);
  lines.push(`- 对账清单：\`${report.inputs.classification.file}\`（schema \`${report.inputs.classification.schema ?? "missing"}\`）`);
  lines.push(`- 三端页面清单：web \`${report.inputs.web.file}\` · miniapp \`${report.inputs.miniapp.file}\` · app \`${report.inputs.app.dir}\``);
  lines.push(`- 生产实测证据（r27 两批，随仓可追踪）：\`${MOBILE_R27_EVIDENCE_REL}/\`（prod-ff04373 / prod-38eb4f8 的 .md + .json）`);
  lines.push(
    `- 结论：**${report.verdict === "pass" ? "PASS" : "FAIL"}** — 未分类 ${report.counts.unclassified} 项，手机主入口 ${report.mobileEntries ? (report.mobileEntries.ok ? "PASS" : "FAIL") : "未检查"}，控制面 ${report.mobileControlPlane ? (report.mobileControlPlane.ok ? "PASS" : "FAIL") : "未检查"}，返回落点 ${report.mobileBack ? (report.mobileBack.ok ? "PASS" : "FAIL") : "未检查"}，待办拍板 ${report.mobileInbox ? (report.mobileInbox.ok ? "PASS" : "FAIL") : "未检查"}，机群 ${report.mobileFleet ? (report.mobileFleet.ok ? "PASS" : "FAIL") : "未检查"}，蓝图故事 ${report.mobileBlueprints ? (report.mobileBlueprints.ok ? "PASS" : "FAIL") : "未检查"}，离线诚实 ${report.mobileOffline ? (report.mobileOffline.ok ? "PASS" : "FAIL") : "未检查"}，对话不丢话 ${report.mobileChat ? (report.mobileChat.ok ? "PASS" : "FAIL") : "未检查"}，术语缺键 ${report.mobileTerms ? (report.mobileTerms.ok ? "PASS" : "FAIL") : "未检查"}，深色模式 ${report.mobileDark ? (report.mobileDark.ok ? "PASS" : "FAIL") : "未检查"}，看板可读 ${report.mobileTideBoard ? (report.mobileTideBoard.ok ? "PASS" : "FAIL") : "未检查"}，看板分页 ${report.mobileTideBoardPaging ? (report.mobileTideBoardPaging.ok ? "PASS" : "FAIL") : "未检查"}，页面态 ${report.mobilePageState ? (report.mobilePageState.ok ? "PASS" : "FAIL") : "未检查"}，问题 ${report.problems.length} 条，生成候选 ${report.candidates.length} 条`,
  );
  lines.push(...renderMobileEntriesMarkdown(report.mobileEntries));
  lines.push(...renderMobileControlPlaneMarkdown(report.mobileControlPlane));
  lines.push(...renderMobileBackMarkdown(report.mobileBack));
  lines.push(...renderMobileInboxMarkdown(report.mobileInbox));
  lines.push(...renderMobileFleetMarkdown(report.mobileFleet));
  lines.push(...renderMobileBlueprintsMarkdown(report.mobileBlueprints));
  lines.push(...renderMobileOfflineMarkdown(report.mobileOffline));
  lines.push(...renderMobileChatMarkdown(report.mobileChat));
  lines.push(...renderMobileTermsMarkdown(report.mobileTerms));
  lines.push(...renderMobileDarkMarkdown(report.mobileDark));
  lines.push(...renderMobileTideBoardMarkdown(report.mobileTideBoard));
  lines.push(...renderMobileTideBoardPagingMarkdown(report.mobileTideBoardPaging));
  lines.push(...renderMobilePageStateMarkdown(report.mobilePageState));
  lines.push("");
  lines.push("## 汇总");
  lines.push("");
  lines.push("| 指标 | 数量 |");
  lines.push("|---|---|");
  lines.push(`| web 可达页面路由 | ${report.counts.webPageRoutes} |`);
  lines.push(`| web 重定向路由（不需要单独分类） | ${report.counts.webRedirectRoutes} |`);
  lines.push(`| miniapp 页面（主包+分包） | ${report.counts.miniappPages}（主包 ${report.inputs.miniapp.mainPages} + 分包 ${report.counts.miniappPages - report.inputs.miniapp.mainPages}） |`);
  lines.push(`| app 路由（expo-router） | ${report.counts.appRoutes} |`);
  lines.push(`| 已分类 | ${report.counts.classified} |`);
  lines.push(`| 未分类（必须为 0） | ${report.counts.unclassified} |`);
  lines.push(`| 老化「计划中」（超阈值产候选，不判红） | ${report.counts.agedPlanned ?? 0} |`);
  lines.push(`| 状态分布（miniapp+app 合计） | 已有 ${report.counts.statusCounts["已有"]} · 计划中 ${report.counts.statusCounts["计划中"]} · 明确不做 ${report.counts.statusCounts["明确不做"]} |`);
  lines.push("");
  lines.push("## 逐项判定（web 可达页面路由 → 移动端分类）");
  lines.push("");
  lines.push("| # | web 可达路由 | 能力 | miniapp | app | 判定 | 说明 |");
  lines.push("|---|---|---|---|---|---|---|");
  report.items.forEach((item, idx) => {
    const notes = [
      item.miniapp?.reason ? `miniapp: ${item.miniapp.reason}` : "",
      item.app?.reason ? `app: ${item.app.reason}` : "",
      ...(item.problems ?? []),
    ]
      .filter(Boolean)
      .join("；");
    const verdict = item.verdict === "classified" ? "已分类" : item.verdict === "unclassified" ? "**未分类**" : "**无效**";
    lines.push(
      `| ${idx + 1} | \`${mdCell(item.web)}\` | ${mdCell(item.capability ?? "—")} | ${statusCell(item.miniapp)} | ${statusCell(item.app)} | ${verdict} | ${mdCell(notes || "—")} |`,
    );
  });
  lines.push("");
  if (report.redirectRoutes.length) {
    lines.push("## web 重定向路由（归并到目标页，不要求单独分类）");
    lines.push("");
    lines.push("| web 路由 | 重定向到 |");
    lines.push("|---|---|");
    for (const r of report.redirectRoutes) {
      lines.push(`| \`${mdCell(r.pattern)}\` | ${r.redirectTo ? `\`${mdCell(r.redirectTo)}\`` : "重定向"} |`);
    }
    lines.push("");
  }
  lines.push("## 移动端独有页面（无对应 web 页面路由）");
  lines.push("");
  lines.push(`- miniapp（${report.mobileOnly.miniapp.length}）：${report.mobileOnly.miniapp.map((p) => `\`${p}\``).join("、") || "—"}`);
  lines.push(`- app（${report.mobileOnly.app.length}）：${report.mobileOnly.app.map((p) => `\`${p}\``).join("、") || "—"}`);
  lines.push("");
  if ((report.agedPlanned ?? []).length) {
    lines.push("## 老化「计划中」清单（超阈值，仅产 Tide 候选，不判红）");
    lines.push("");
    lines.push(`- 阈值：${report.agedPlanned[0].maxPlannedAgeDays} 天（\`MOBILE_PLANNED_MAX_AGE_DAYS\` 可覆盖）；分类本身合法，verdict 不因老化翻转`);
    lines.push("");
    lines.push("| web 可达路由 | 能力 | 端 | since | 已登记天数 | 候选 |");
    lines.push("|---|---|---|---|---|---|");
    for (const a of report.agedPlanned) {
      lines.push(`| \`${mdCell(a.web)}\` | ${mdCell(a.capability ?? "—")} | ${a.client} | ${a.since} | ${a.ageDays} | \`mobile-parity-aged-planned-${slug(a.web)}-${a.client}\` |`);
    }
    lines.push("");
  }
  if (report.problems.length) {
    lines.push("## 问题（判红）");
    lines.push("");
    for (const p of report.problems) lines.push(`- ${p}`);
    lines.push("");
  }
  if (report.candidates.length) {
    lines.push("## 生成的 Tide 候选（未分类/失效/老化计划中条目）");
    lines.push("");
    for (const c of report.candidates) {
      lines.push(`- \`${c.id}\` ${c.title} — 涉及：${c.missing.join("；")}`);
    }
    lines.push("");
  }
  lines.push("## 复跑");
  lines.push("");
  lines.push("```bash");
  lines.push("node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out");
  lines.push("node --test scripts/test-mobile-parity-gate.mjs");
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

/** Assemble the JSON report object from evaluation + metadata. */
export function buildParityReport({ evaluation, generatedAt, sourceCommit, inputs }) {
  return {
    schema: PARITY_REPORT_SCHEMA,
    generatedAt,
    sourceCommit,
    verdict: evaluation.ok ? "pass" : "fail",
    inputs,
    counts: evaluation.counts,
    items: evaluation.items,
    redirectRoutes: evaluation.redirectRoutes,
    mobileOnly: evaluation.mobileOnly,
    problems: evaluation.problems,
    unclassified: evaluation.unclassified,
    agedPlanned: evaluation.agedPlanned ?? [],
    candidates: evaluation.candidates,
  };
}

function gitHead(workspace) {
  try {
    return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

/** Run the gate against a workspace; returns { report, evaluation, written }. */
export function runParityGate({
  workspace = ROOT,
  outDir = null,
  classificationRel = DEFAULT_CLASSIFICATION_REL,
  commit = null,
  generatedAt = new Date().toISOString(),
  write = true,
  now = null,
  maxPlannedAgeDays = null,
} = {}) {
  const ws = path.resolve(workspace);
  const webFile = path.join(ws, "web", "src", "App.tsx");
  const miniappFile = path.join(ws, "miniapp", "src", "app.config.ts");
  const appDir = path.join(ws, "app", "src", "app");
  const classificationFile = path.resolve(ws, classificationRel);
  for (const [what, p] of [
    ["web/src/App.tsx", webFile],
    ["miniapp/src/app.config.ts", miniappFile],
    ["app/src/app", appDir],
    ["classification", classificationFile],
  ]) {
    if (!existsSync(p)) {
      const err = new Error(`missing input (${what}): ${p}`);
      err.code = "ENOENT_INPUT";
      throw err;
    }
  }
  const webRoutes = parseWebRoutes(readFileSync(webFile, "utf8"));
  const miniapp = parseMiniappConfig(readFileSync(miniappFile, "utf8"));
  const appRoutes = parseAppRoutes(appDir);
  let classification;
  try {
    classification = JSON.parse(readFileSync(classificationFile, "utf8"));
  } catch (err) {
    const e = new Error(`classification manifest is not valid JSON: ${err?.message ?? err}`);
    e.code = "BAD_CLASSIFICATION";
    throw e;
  }
  const evaluation = evaluateParity({
    webRoutes,
    miniapp,
    appRoutes,
    classification,
    now: now ?? generatedAt,
    maxPlannedAgeDays,
  });
  // Phone primary entries: one list owned by the kernel, adapted per client.
  // Read as text (the kernel file is TS) — the section is fail-closed on parse
  // errors, so a reformat that breaks the parser turns the gate red, never green.
  const coreFile = path.join(ws, MOBILE_ENTRIES_CORE_REL);
  const coreSource = existsSync(coreFile) ? readFileSync(coreFile, "utf8") : "";
  const adapters = {};
  for (const [client, rel] of Object.entries(MOBILE_ENTRY_ADAPTERS)) {
    const abs = path.join(ws, rel);
    adapters[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const mobileEntries = evaluateMobileEntries({
    coreSource,
    adapters,
    miniappPages: miniapp.pages,
    appRoutes,
  });
  // Control plane: the phone's read-only Tide rounds / ability catalog faces.
  const cpCoreFile = path.join(ws, MOBILE_CONTROL_PLANE_CORE_REL);
  const cpCoreSource = existsSync(cpCoreFile) ? readFileSync(cpCoreFile, "utf8") : "";
  const cpClients = {};
  for (const [client, decl] of Object.entries(MOBILE_CONTROL_PLANE_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    cpClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const timeCoreFile = path.join(ws, MOBILE_TIME_CORE_REL);
  const timeCoreSource = existsSync(timeCoreFile) ? readFileSync(timeCoreFile, "utf8") : undefined;
  const liveSampleFile = path.join(ws, MOBILE_TIME_LIVE_SAMPLE_REL);
  let liveSample;
  if (existsSync(liveSampleFile)) {
    try {
      liveSample = JSON.parse(readFileSync(liveSampleFile, "utf8"));
    } catch {
      liveSample = null;
    }
  }
  const mobileControlPlane = evaluateMobileControlPlane({
    coreSource: cpCoreSource,
    clients: cpClients,
    miniappPages: miniapp.pages,
    appRoutes,
    timeSource: timeCoreSource,
    liveSample,
  });
  // Back landing + tab bar wiring: the stackless-back adapter and proof that
  // both tab bars are fed by the kernel entries rather than a hand-written list.
  const backCoreFile = path.join(ws, MOBILE_BACK_CORE_REL);
  const backCoreSource = existsSync(backCoreFile) ? readFileSync(backCoreFile, "utf8") : "";
  const backAdapters = {};
  for (const [client, rel] of Object.entries(MOBILE_BACK_ADAPTERS)) {
    const abs = path.join(ws, rel);
    backAdapters[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const layoutFile = path.join(ws, APP_TABBAR_LAYOUT_REL);
  const appLayoutSource = existsSync(layoutFile) ? readFileSync(layoutFile, "utf8") : "";
  const readTree = (dir) => {
    const out = [];
    const walk = (d) => {
      if (!existsSync(d)) return;
      for (const ent of readdirSync(d, { withFileTypes: true })) {
        const abs = path.join(d, ent.name);
        if (ent.isDirectory()) walk(abs);
        else if (/\.(tsx|ts|jsx|js)$/.test(ent.name)) {
          out.push({ file: path.relative(ws, abs).split(path.sep).join("/"), source: readFileSync(abs, "utf8") });
        }
      }
    };
    walk(dir);
    return out;
  };
  const rawBackProblems = scanRawBackCalls({
    app: readTree(path.join(ws, "app", "src")),
    miniapp: readTree(path.join(ws, "miniapp", "src")),
  });
  const mobileBack = evaluateMobileBack({
    coreSource: backCoreSource,
    entriesSource: coreSource,
    adapters: backAdapters,
    miniappSource: readFileSync(miniappFile, "utf8"),
    appLayoutSource,
    miniappPages: miniapp.pages,
    appRoutes,
    rawBackProblems,
  });
  // Inbox decide semantics: choice/body/failure meaning from the kernel.
  const inboxCoreFile = path.join(ws, MOBILE_INBOX_CORE_REL);
  const inboxCoreSource = existsSync(inboxCoreFile) ? readFileSync(inboxCoreFile, "utf8") : "";
  const inboxClients = {};
  for (const [client, decl] of Object.entries(MOBILE_INBOX_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    inboxClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const strayInbox = MOBILE_INBOX_STRAY_RULES.filter((rel) => existsSync(path.join(ws, rel)));
  const mobileInbox = evaluateMobileInbox({ coreSource: inboxCoreSource, clients: inboxClients, strayFiles: strayInbox });
  // Fleet status: kernel + gateway threshold agreement + both phone control pages.
  const fleetCoreFile = path.join(ws, MOBILE_FLEET_CORE_REL);
  const fleetCoreSource = existsSync(fleetCoreFile) ? readFileSync(fleetCoreFile, "utf8") : "";
  const gatewayFile = path.join(ws, MOBILE_FLEET_GATEWAY_REL);
  const gatewaySource = existsSync(gatewayFile) ? readFileSync(gatewayFile, "utf8") : "";
  const fleetClients = {};
  for (const [client, decl] of Object.entries(MOBILE_FLEET_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    fleetClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const mobileFleet = evaluateMobileFleet({ coreSource: fleetCoreSource, gatewaySource, clients: fleetClients });
  // Blueprint stories: kernel + the read-only server face (mounted?) + both phone control pages.
  const bpCoreFile = path.join(ws, MOBILE_BLUEPRINTS_CORE_REL);
  const bpCoreSource = existsSync(bpCoreFile) ? readFileSync(bpCoreFile, "utf8") : "";
  const bpRouteFile = path.join(ws, MOBILE_BLUEPRINTS_ROUTE_REL);
  const bpRouteSource = existsSync(bpRouteFile) ? readFileSync(bpRouteFile, "utf8") : "";
  const bpServerFile = path.join(ws, MOBILE_BLUEPRINTS_SERVER_REL);
  const bpServerSource = existsSync(bpServerFile) ? readFileSync(bpServerFile, "utf8") : "";
  const bpClients = {};
  for (const [client, decl] of Object.entries(MOBILE_BLUEPRINTS_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    bpClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const mobileBlueprints = evaluateMobileBlueprints({
    coreSource: bpCoreSource,
    routeSource: bpRouteSource,
    serverSource: bpServerSource,
    clients: bpClients,
  });
  // Offline honesty: kernel + both storage adapters + both inbox pages.
  const offCoreFile = path.join(ws, MOBILE_OFFLINE_CORE_REL);
  const offCoreSource = existsSync(offCoreFile) ? readFileSync(offCoreFile, "utf8") : "";
  const offAdapters = {};
  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_ADAPTERS)) {
    const abs = path.join(ws, decl.file);
    offAdapters[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const offClients = {};
  for (const [client, decl] of Object.entries(MOBILE_OFFLINE_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    offClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const mobileOffline = evaluateMobileOffline({ coreSource: offCoreSource, adapters: offAdapters, clients: offClients });
  // Chat never loses a word: kernel + the native chat screen.
  const chatCoreFile = path.join(ws, MOBILE_CHAT_CORE_REL);
  const chatCoreSource = existsSync(chatCoreFile) ? readFileSync(chatCoreFile, "utf8") : "";
  const chatClients = {};
  for (const [client, decl] of Object.entries(MOBILE_CHAT_CLIENTS)) {
    const abs = path.join(ws, decl.file);
    chatClients[client] = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  }
  const mobileChat = evaluateMobileChat({ coreSource: chatCoreSource, clients: chatClients });
  // Vocabulary: the same words on all three ends, and a visible marker for a
  // word that was never written.
  const termsCoreFile = path.join(ws, MOBILE_TERMS_CORE_REL);
  const termsCoreSource = existsSync(termsCoreFile) ? readFileSync(termsCoreFile, "utf8") : "";
  let termsRegistry = null;
  const termsRegistryFile = path.join(ws, MOBILE_TERMS_REGISTRY_REL);
  if (existsSync(termsRegistryFile)) {
    try {
      termsRegistry = JSON.parse(readFileSync(termsRegistryFile, "utf8"));
    } catch {
      termsRegistry = null;
    }
  }
  const termsWebLocales = {};
  for (const entry of Array.isArray(termsRegistry?.locales) ? termsRegistry.locales : []) {
    const code = entry?.code;
    if (!code) continue;
    const bundle = path.join(ws, "web/src/locales", code, "common.json");
    if (!existsSync(bundle)) continue;
    try {
      termsWebLocales[code] = JSON.parse(readFileSync(bundle, "utf8"));
    } catch {
      termsWebLocales[code] = {};
    }
  }
  const termsAppLocales = {};
  for (const code of ["zh-CN", "en"]) {
    const bundle = path.join(ws, "app/src/i18n", `${code}.json`);
    if (!existsSync(bundle)) continue;
    try {
      termsAppLocales[code] = JSON.parse(readFileSync(bundle, "utf8"));
    } catch {
      termsAppLocales[code] = {};
    }
  }
  const termsAppI18nFile = path.join(ws, MOBILE_TERMS_APP_I18N_REL);
  const termsMiniappFile = path.join(ws, MOBILE_TERMS_MINIAPP_REL);
  const mobileTerms = evaluateMobileTerms({
    coreSource: termsCoreSource,
    registry: termsRegistry,
    webLocales: termsWebLocales,
    appLocales: termsAppLocales,
    miniappSource: existsSync(termsMiniappFile) ? readFileSync(termsMiniappFile, "utf8") : "",
    appI18nSource: existsSync(termsAppI18nFile) ? readFileSync(termsAppI18nFile, "utf8") : "",
  });
  const sourceCommit = commit || gitHead(ws);
  // Dark mode: three clients, one question — 系统是深色时这块屏还是白的吗。
  const darkRead = (rel) => {
    const abs = path.join(ws, rel);
    return existsSync(abs) ? readFileSync(abs, "utf8") : "";
  };
  // 内联 style 与 canvas 的颜色散在页面里，逐文件读源码：门只能看见文本，
  // 而「有人又写了一行 color:"#fff"」正是这套检查要拦的那种改动。
  const inlineSources = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (/\.(tsx?|jsx?)$/.test(ent.name) && !/\.d\.ts$/.test(ent.name)) {
        const rel = path.relative(ws, abs);
        if (rel === PALETTE_MIRROR_REL) continue; // 取色来源本身当然有 hex
        inlineSources.push({ file: rel, text: readFileSync(abs, "utf8") });
      }
    }
  };
  walk(path.join(ws, "miniapp/src"));
  // 原生同理：谁还在静态 import palette，就是谁的颜色在模块求值时被烤死。
  const nativeSources = [];
  const walkNative = (dir) => {
    if (!existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walkNative(abs);
      else if (/\.(tsx?|jsx?)$/.test(ent.name) && !/\.d\.ts$/.test(ent.name)) {
        const rel = path.relative(ws, abs).split(path.sep).join("/");
        if (rel === MOBILE_DARK_NATIVE_PALETTE_REL) continue;
        nativeSources.push({ file: rel, text: readFileSync(abs, "utf8") });
      }
    }
  };
  walkNative(path.join(ws, "app/src"));
  const mobileDark = evaluateMobileDark({
    webCss: darkRead(MOBILE_DARK_WEB_CSS_REL),
    webHtml: darkRead(MOBILE_DARK_WEB_HTML_REL),
    webContrastScript: darkRead(MOBILE_DARK_WEB_CONTRAST_REL),
    miniappCss: darkRead(MOBILE_DARK_MINIAPP_CSS_REL),
    miniappThemeRaw: darkRead(MOBILE_DARK_MINIAPP_THEME_REL),
    miniappConfig: darkRead(MOBILE_DARK_MINIAPP_CONFIG_REL),
    miniappPalette: darkRead(PALETTE_MIRROR_REL),
    miniappInlineSources: inlineSources,
    nativePalette: darkRead(MOBILE_DARK_NATIVE_PALETTE_REL),
    nativeAppJson: darkRead(MOBILE_DARK_NATIVE_APPJSON_REL),
    nativeSources,
  });
  const inputs = {
    web: { file: "web/src/App.tsx", pageRoutes: webRoutes.pageRoutes.length, redirectRoutes: webRoutes.redirectRoutes.length },
    miniapp: { file: "miniapp/src/app.config.ts", mainPages: miniapp.mainPages.length, subPackages: miniapp.subPackages.length },
    app: { dir: "app/src/app", routes: appRoutes.length },
    classification: {
      file: path.relative(ws, classificationFile).split(path.sep).join("/"),
      schema: classification?.schema ?? null,
      entries: Array.isArray(classification?.entries) ? classification.entries.length : 0,
    },
  };
  const report = buildParityReport({ evaluation, generatedAt, sourceCommit, inputs });
  report.mobileEntries = mobileEntries;
  if (!mobileEntries.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileEntries.problems];
  }
  report.mobileControlPlane = mobileControlPlane;
  if (!mobileControlPlane.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileControlPlane.problems];
  }
  report.mobileBack = mobileBack;
  if (!mobileBack.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileBack.problems];
  }
  report.mobileInbox = mobileInbox;
  if (!mobileInbox.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileInbox.problems];
  }
  report.mobileFleet = mobileFleet;
  if (!mobileFleet.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileFleet.problems];
  }
  report.mobileBlueprints = mobileBlueprints;
  if (!mobileBlueprints.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileBlueprints.problems];
  }
  report.mobileOffline = mobileOffline;
  if (!mobileOffline.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileOffline.problems];
  }
  // Tide board row view: status/verdict words + time label + filter list.
  {
    const tbCoreFile = path.join(ws, MOBILE_TIDE_BOARD_CORE_REL);
    const tbPageFile = path.join(ws, MOBILE_TIDE_BOARD_PAGE_REL);
    const tbLocales = {};
    for (const loc of MOBILE_TIDE_BOARD_LOCALES) {
      const f = path.join(ws, "web/src/locales", loc, "common.json");
      if (existsSync(f)) {
        try {
          tbLocales[loc] = JSON.parse(readFileSync(f, "utf8"));
        } catch {
          tbLocales[loc] = null;
        }
      }
    }
    report.mobileTideBoard = evaluateMobileTideBoard({
      coreSource: existsSync(tbCoreFile) ? readFileSync(tbCoreFile, "utf8") : "",
      pageSource: existsSync(tbPageFile) ? readFileSync(tbPageFile, "utf8") : "",
      locales: tbLocales,
    });
    // Round 22: this section printed PASS/FAIL but never flipped the verdict
    // (and its problems never reached report.problems) — a section that cannot
    // fail the gate is a section nobody is protected by. Same for paging below.
    if (!report.mobileTideBoard.ok) {
      report.verdict = "fail";
      report.problems = [...(report.problems ?? []), ...report.mobileTideBoard.problems];
    }
    const tbServerFile = path.join(ws, MOBILE_TIDE_BOARD_PAGING_SERVER_REL);
    report.mobileTideBoardPaging = evaluateMobileTideBoardPaging({
      coreSource: existsSync(tbCoreFile) ? readFileSync(tbCoreFile, "utf8") : "",
      pageSource: existsSync(tbPageFile) ? readFileSync(tbPageFile, "utf8") : "",
      serverSource: existsSync(tbServerFile) ? readFileSync(tbServerFile, "utf8") : "",
      locales: tbLocales,
    });
    if (!report.mobileTideBoardPaging.ok) {
      report.verdict = "fail";
      report.problems = [...(report.problems ?? []), ...report.mobileTideBoardPaging.problems];
    }
    // Round 23: the viewport gate must wait for real data and the states must
    // declare themselves. Reads the gate + the two state sources + /tide.
    const psFile = (rel) => {
      const f = path.join(ws, rel);
      return existsSync(f) ? readFileSync(f, "utf8") : "";
    };
    report.mobilePageState = evaluateMobilePageState({
      gateSource: psFile(MOBILE_PAGE_STATE_FILES.gate),
      skeletonSource: psFile(MOBILE_PAGE_STATE_FILES.skeleton),
      statesKitSource: psFile(MOBILE_PAGE_STATE_FILES.statesKit),
      tidePageSource: psFile(MOBILE_PAGE_STATE_FILES.tidePage),
      appShellSource: psFile(MOBILE_PAGE_STATE_FILES.appShell),
      inboxSource: psFile(MOBILE_PAGE_STATE_FILES.inboxPage),
      projectsSource: psFile(MOBILE_PAGE_STATE_FILES.projectsPage),
      machinesSource: psFile(MOBILE_PAGE_STATE_FILES.machinesPage),
      domainsSource: psFile(MOBILE_PAGE_STATE_FILES.domainsPage),
      abilityCatalogSource: psFile(MOBILE_PAGE_STATE_FILES.abilityCatalog),
      abilityDetailSource: psFile(MOBILE_PAGE_STATE_FILES.abilityDetail),
      fleetSource: psFile(MOBILE_PAGE_STATE_FILES.fleetPage),
    });
    if (!report.mobilePageState.ok) {
      report.verdict = "fail";
      report.problems = [...(report.problems ?? []), ...report.mobilePageState.problems];
    }
  }
  report.mobileTerms = mobileTerms;
  if (!mobileTerms.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileTerms.problems];
  }
  report.mobileChat = mobileChat;
  if (!mobileChat.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileChat.problems];
  }
  report.mobileDark = mobileDark;
  if (!mobileDark.ok) {
    report.verdict = "fail";
    report.problems = [...(report.problems ?? []), ...mobileDark.problems];
  }

  let written = null;
  if (write) {
    const dir = path.resolve(ws, outDir || DEFAULT_OUT_REL);
    mkdirSync(dir, { recursive: true });
    const jsonPath = path.join(dir, "parity-report.json");
    const mdPath = path.join(dir, "parity-report.md");
    const candPath = path.join(dir, "parity-candidates.json");
    writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(mdPath, renderParityMarkdown(report));
    writeFileSync(
      candPath,
      `${JSON.stringify(
        {
          schema: PARITY_CANDIDATES_SCHEMA,
          generatedAt,
          sourceCommit,
          count: report.candidates.length,
          candidates: report.candidates,
        },
        null,
        2,
      )}\n`,
    );
    written = { dir, jsonPath, mdPath, candidatesPath: candPath };
  }
  return { report, evaluation, written };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) out[key] = true;
      else {
        out[key] = val;
        i += 1;
      }
    }
  }
  return out;
}

function usage() {
  return [
    "usage: node scripts/mobile-parity-gate.mjs [--out <dir>] [--workspace <dir>]",
    "       [--classification <file>] [--commit <sha>] [--json]",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const workspace = path.resolve(args.workspace || ROOT);
  let result;
  try {
    result = runParityGate({
      workspace,
      outDir: args.out || DEFAULT_OUT_REL,
      classificationRel: args.classification || DEFAULT_CLASSIFICATION_REL,
      commit: typeof args.commit === "string" ? args.commit : null,
    });
  } catch (err) {
    console.error(`[mobile-parity-gate] ${err?.message ?? err}`);
    return err?.code === "ENOENT_INPUT" || err?.code === "BAD_CLASSIFICATION" ? 2 : 1;
  }
  const { report, written } = result;
  console.log(
    `[mobile-parity-gate] web page routes=${report.counts.webPageRoutes} miniapp pages=${report.counts.miniappPages} app routes=${report.counts.appRoutes} classified=${report.counts.classified} unclassified=${report.counts.unclassified} verdict=${report.verdict}`,
  );
  console.log(`[mobile-parity-gate] commit=${report.sourceCommit}`);
  if (report.problems.length) {
    for (const p of report.problems) console.error(`  ✖ ${p}`);
  }
  if (report.unclassified.length) {
    for (const u of report.unclassified) console.error(`  ✖ 未分类 ${u.web} — ${u.reason}`);
  }
  if (report.candidates.length) {
    for (const c of report.candidates) console.error(`  → 候选 ${c.id}: ${c.title}`);
  }
  if (written) {
    console.log(`[mobile-parity-gate] wrote ${written.jsonPath}`);
    console.log(`[mobile-parity-gate] wrote ${written.mdPath}`);
    console.log(`[mobile-parity-gate] wrote ${written.candidatesPath}`);
  }
  if (args.json) console.log(JSON.stringify(report, null, 2));
  return report.verdict === "pass" ? 0 : 1;
}

if (isEntrypoint(import.meta.url)) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`[mobile-parity-gate] fatal: ${err?.stack ?? err}`);
      process.exit(1);
    });
}