#!/usr/bin/env node
// The mini-program's package gate (openspec: add-zhiyu-mobile-clients 3.1,
// ship-miniprogram-inside-wechat-limit 2.3/3.1/3.3).
//
// `app.config.ts` is a config file, and a page can be listed there and still
// not ship — a bad import, a path typo, or a Taro template that never gets
// generated all look fine in `src/` and produce a package where the page
// cannot be opened. This gate judges the ARTIFACT, not the source tree:
//
//   1. zhiyu: both pages exist in `dist/app.json`, their three emitted files
//      are on disk, their testid markers survive into the bundle (Taro compiles
//      to ONE generic template, so the markers live in the page JS, not wxml),
//      and a bundle OTHER than app.js / the pages themselves links to the list.
//   2. every registered page (main + subpackages): route in `dist/app.json`,
//      and `<route>.{js,json,wxml}` emitted. A page that is registered but
//      absent is shipped-and-dead.
//   3. the subpackage split is the registry's split: each business page lives
//      in a `subPackages` root (never in main), each subpackage page belongs to
//      a page set, and the main package holds only the launch/core allowlist.
//   4. reachability: every registered page is reachable from an entry page
//      through real navigation calls. This is a ROUTE GRAPH over the source
//      navigation wiring, not a bundle-string search: Taro hoists
//      `pagesets/registry.ts` into a shared chunk, so "some bundle contains the
//      route string" is true for every page set the moment it is registered —
//      the route table itself would count as its own door. The graph counts:
//        · literal/template URLs inside navigateTo/redirectTo/reLaunch/
//        · route literals in a file that renders links (the ops home's LINKS
//          table drives `navigateTo({ url })` from an array)
//        · the page-set home grid: a home that renders useVisiblePagesets()
//          links to every page of its set
//        · an authorized page-set portal on another surface (the command
//          page's 业务台): one navigateTo per set, its URL built from homePath
//        · the drawer's page-set portal (pagesets/portal.ts), when present and
//          actually rendered — a home-only page with no inbound navigation is
//          exactly the "registered but unreachable" shape this gate exists for
//      Back-button fallbacks (`navigateBack({ fail: () => reLaunch(...) })`)
//      are NOT doors: the spec says a fallback is not an entry.
//
//   node scripts/verify-miniapp-zhiyu-pages.mjs [--no-build]
//
// Exit 0 = every registered page ships and is reachable. Exit 1 = it is not,
// with the page and the missing item named.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const MINIAPP = path.join(ROOT, "miniapp");
const SRC = path.join(MINIAPP, "src");
const DEFAULT_DIST = path.join(MINIAPP, "dist");

/** The zhiyu pages this gate started life guarding (add-zhiyu-mobile-clients 3.1).
 *  mobile-control-plane-tier2 appends the legal pages and the ability detail page:
 *  they ship with markers too, so the artifact check covers them as well. */
export const PAGES = [
  "pages/zhiyu/list/index",
  "pages/zhiyu/room/index",
  "pages/legal/terms/index",
  "pages/legal/privacy/index",
  "pages/ability-detail/index",
];

/** The markers each page must carry into the bundle. */
const MARKERS = {
  "pages/zhiyu/list/index": ["mp-zhiyu-list", "mp-zhiyu-room-item-"],
  "pages/zhiyu/room/index": [
    "mp-zhiyu-room",
    "mp-zy-msg-",
    "mp-zy-load-earlier",
    "mp-zy-composer",
    "mp-zy-send",
    "mp-zy-talk",
    "mp-zy-presence",
    "mp-zy-connection-note",
    "mp-zy-handoff-",
    // Room attachments (zhiyu-room-attachments-and-voice): the entry and the
    // per-state chip. Their ABSENCE is the failure mode this gate exists for —
    // a picker that compiles but never reaches the package looks identical to
    // one that works, on every machine except a phone.
    "mp-zy-attach",
    "mp-zy-attachment-",
  ],
  // mobile-control-plane-tier2：协议/隐私与能力详情页的根标记，缺一个就是没打进包。
  "pages/legal/terms/index": ["mp-legal-terms"],
  "pages/legal/privacy/index": ["mp-legal-privacy"],
  "pages/ability-detail/index": ["mp-ability-detail"],
};

/** The only pages the main package may hold (spec: launch + core). */
export const CORE_ROUTES = [
  "pages/chat/index",
  "pages/login/index",
  "pages/bind-guide/index",
  "pages/share/index",
  "pages/cron/index",
  "pages/resources/index",
  "pages/command/index",
  "pages/inbox/index",
  "pages/zhiyu/list/index",
  "pages/zhiyu/room/index",
  "pages/facet-work/index",
  // mobile-clients（S-mobile-shell-one-nav / S-mobile-control-plane）：手机壳的固定
  // 四格主入口（对话/项目/机器/待办）与机器页下的控制面二级页——首屏就要在，随主包走。
  "pages/projects/index",
  "pages/control/index",
  // mobile-control-plane-tier1：/tide 与 /abilities/board 的可寻址独立页，
  // 都是只读控制面，从控制面下钻进去，随主包走。
  "pages/tide/index",
  "pages/abilities-board/index",
  // mobile-control-plane-tier2：协议/隐私（审核要求可见）与能力详情页，只读二级面。
  "pages/legal/terms/index",
  "pages/legal/privacy/index",
  "pages/ability-detail/index",
];

/** App entry (first registered page) and the share-card page (external scene). */
const ENTRY_ROOTS = ["pages/chat/index", "pages/share/index"];

const FORWARD_APIS = new Set(["navigateTo", "redirectTo", "reLaunch", "switchTab"]);

/** Strip // and block comments, leaving string/template contents alone. */
export function stripComments(text) {
  let out = "";
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl - 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Index of the parenthesis closing the one at `open` (quotes/comments aware). */
export function matchParen(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

/** "/pages/x/y?z=1" (or a template prefix) → "/pages/x/y". */
export function normalizeRoute(raw) {
  let url = raw;
  const cut = url.indexOf("${");
  if (cut >= 0) url = url.slice(0, cut);
  url = url.split("?")[0].split("#")[0];
  return url.replace(/\/+$/, "");
}

/** Blank out the given `[start, end]` spans, preserving offsets (spaces for chars). */
function blankSpans(text, spans) {
  let out = "";
  let cursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    out += text.slice(cursor, span.start);
    out += " ".repeat(Math.max(0, span.end - span.start + 1));
    cursor = span.end + 1;
  }
  return out + text.slice(cursor);
}

/**
 * One source file's navigation facts:
 *   forward      — literal/template URLs of forward navigation calls (fallbacks excluded);
 *   navCallCount — how many forward calls the file has at all (a table-driven
 *                  `navigateTo({ url })` has no literal URL, but it IS a renderer);
 *   literals     — route strings in the file with the back-button fallbacks
 *                  blanked out, so a `reLaunch({ fail: … })` home target can
 *                  never become a door.
 */
export function scanSource(rel, text) {
  const clean = stripComments(text);
  const calls = [];
  for (const match of clean.matchAll(/\b(navigateTo|redirectTo|reLaunch|switchTab|navigateBack)\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = matchParen(clean, open);
    calls.push({ name: match[1], start: match.index, end, span: clean.slice(open, end + 1) });
  }

  const backSpans = calls.filter((call) => call.name === "navigateBack");
  const inFallback = (call) =>
    backSpans.some(
      (back) => back.start < call.start && call.end < back.end && /\bfail\s*:/.test(clean.slice(back.start, call.start)),
    );
  const forward = [];
  for (const call of calls) {
    if (!FORWARD_APIS.has(call.name)) continue;
    if (inFallback(call)) continue;
    const urlMatch = call.span.match(/url\s*:\s*(["'`])([^"'`]*)/);
    if (!urlMatch) continue;
    const url = normalizeRoute(urlMatch[2]);
    if (!url.startsWith("/pages/")) continue;
    forward.push({ to: url, api: call.name });
  }

  const withoutFallbacks = blankSpans(clean, backSpans);
  const literals = new Set();
  for (const match of withoutFallbacks.matchAll(/(["'`])(\/pages\/[a-z0-9-]+(?:\/[a-z0-9-]+)*)/g)) {
    literals.add(normalizeRoute(match[2]));
  }

  return {
    rel,
    text: clean,
    calls,
    forward,
    navCallCount: calls.filter((call) => FORWARD_APIS.has(call.name) && !inFallback(call)).length,
    literals: [...literals],
  };
}

/** Route a source file renders, or null when it is not a registered page. */
export function routeOfSource(rel, routeSet) {
  const noExt = rel.replace(/\.(tsx|ts|jsx|js)$/, "");
  if (routeSet.has(noExt)) return noExt;
  if (noExt.endsWith("/index") && routeSet.has(noExt.slice(0, -"/index".length))) {
    return noExt.slice(0, -"/index".length);
  }
  return null;
}

/** Which page owns each source file (page files own themselves; components own their first page host). */
export function pageOwners(sources, routeSet) {
  const owners = new Map();
  const pages = [];
  for (const source of sources) {
    const route = routeOfSource(source.rel, routeSet);
    if (route) {
      owners.set(source.rel, route);
      pages.push({ source, route });
    }
  }
  for (const source of sources) {
    if (source.rel.startsWith("pages/")) continue;
    if (!source.rel.startsWith("components/")) continue;
    const base = path.basename(source.rel).replace(/\.(tsx|ts|jsx|js)$/, "");
    const host = pages.find(({ source: page }) => new RegExp(`from "@/components/${base}"`).test(page.text));
    if (host) owners.set(source.rel, host.route);
  }
  return owners;
}

/**
 * Build the route graph `from route → Set<routes>`.
 *
 * `pagesets` is the registry (`[{ key, homePath, pages: [{ path }] }]`);
 * `portalUrls` is the drawer portal's entry URLs when the module exists AND is
 * actually rendered, else null.
 */
export function buildRouteGraph({ sources, pagesets, routeSet, portalUrls = null }) {
  const graph = new Map();
  const add = (from, to) => {
    if (!from || !to) return;
    const target = to.replace(/^\/+/, "");
    if (!routeSet.has(target)) return;
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(target);
  };
  const owners = pageOwners(sources, routeSet);

  for (const source of sources) {
    const owner = owners.get(source.rel);
    if (!owner) continue;
    for (const edge of source.forward) add(owner, edge.to);
    // A file that renders links from an array/table has no literal inside the
    // call (`navigateTo({ url })`), but its route literals ARE the tap targets
    // (ops home's LINKS). Fallback literals were blanked in scanSource.
    if (source.navCallCount > 0) {
      for (const literal of source.literals) add(owner, literal);
    }
  }

  // The page-set home grid: `selfEntries(useVisiblePagesets())` renders one
  // link per page of the set, `navigateTo({ url: "/" + e.path })`. The grid
  // must actually build its URL from a page's `path`; merely using the hook (or
  // an unrelated navigateTo elsewhere on the page) is not a door — otherwise
  // deleting the grid would still leave the gate green.
  for (const def of pagesets) {
    const home = sources.find((source) => source.rel === `${def.homePath}/index.tsx`);
    if (!home || !home.text.includes("useVisiblePagesets")) continue;
    const gridNav = home.calls.some(
      (call) => FORWARD_APIS.has(call.name) && /url\s*:\s*[^,}]*\.path\b/.test(call.span),
    );
    if (!gridNav) continue;
    for (const page of def.pages) add(def.homePath, page.path);
  }

  // An authorized page-set portal rendered from any OTHER surface (the command
  // page's 业务台) enumerates sets with a navigation call: every row is a real
  // navigateTo to that set's home, its URL BUILT from the homePath
  // (`{ url: "/" + def.homePath }`). This is the entry the six homes lacked
  // while the drawer portal did not exist yet. A file that shows the hook but
  // only navigates elsewhere is NOT a portal.
  const homeRels = new Set(pagesets.map((def) => `${def.homePath}/index.tsx`));
  for (const source of sources) {
    if (homeRels.has(source.rel)) continue;
    if (!source.text.includes("useVisiblePagesets")) continue;
    const portalNav = source.calls.some(
      (call) => FORWARD_APIS.has(call.name) && /url\s*:\s*[^,}]*\.homePath\b/.test(call.span),
    );
    if (!portalNav) continue;
    const owner = owners.get(source.rel);
    if (!owner) continue;
    for (const def of pagesets) add(owner, def.homePath);
  }

  // The drawer portal: one row per authorized page set, each navigating home.
  if (portalUrls) {
    for (const url of portalUrls) add("pages/chat/index", url);
  }

  return graph;
}

/** Walk the graph from the entry pages; return the registered routes it cannot reach. */
export function unreachableFrom({ routes, graph, roots = ENTRY_ROOTS }) {
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const next of graph.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return routes.filter((route) => !seen.has(route));
}

/** Every route a built `app.json` registers (main pages + subpackages). */
export function registeredRoutes(appJson) {
  const routes = [...(appJson.pages ?? [])];
  for (const sp of appJson.subPackages ?? appJson.subpackages ?? []) {
    for (const page of sp.pages ?? []) routes.push(`${sp.root}/${page}`);
  }
  return routes;
}

/** Subpackage split MUST be the registry's split (spec: 分包划分与注册表一致). */
export function subpackageShapeProblems({ appJson, routes, pagesets }) {
  const problems = [];
  const mainPages = new Set(appJson.pages ?? []);
  const subRoutes = new Set();
  const subRoots = new Set();
  for (const sp of appJson.subPackages ?? appJson.subpackages ?? []) {
    subRoots.add(String(sp.root).replace(/\/+$/, ""));
    for (const page of sp.pages ?? []) subRoutes.add(`${sp.root}/${page}`);
  }
  const registryRoutes = new Set(pagesets.flatMap((def) => def.pages.map((page) => page.path)));

  for (const route of mainPages) {
    if (!CORE_ROUTES.includes(route)) {
      problems.push(`[主包越界] ${route} 在主包 pages[]，但主包只允许启动/核心页（见 CORE_ROUTES）`);
    }
  }
  for (const route of CORE_ROUTES) {
    if (!mainPages.has(route)) problems.push(`[核心页缺失] ${route} 应在主包 pages[]，实际不在`);
  }
  for (const route of registryRoutes) {
    if (!routes.includes(route)) problems.push(`[分包缺失] 页面集页 ${route} 未出现在 dist/app.json`);
    else if (mainPages.has(route)) problems.push(`[主包越界] 页面集页 ${route} 仍在主包 pages[]`);
    else if (!subRoutes.has(route)) problems.push(`[分包缺失] 页面集页 ${route} 不在任何 subPackages 里`);
  }
  for (const route of subRoutes) {
    if (!registryRoutes.has(route)) problems.push(`[孤立分包页] ${route} 在 subPackages 里但不属于任何页面集`);
  }
  for (const root of subRoots) {
    if (!pagesets.some((def) => def.homePath === `${root}/home`)) {
      problems.push(`[分包 root] ${root} 没有对应的页面集（root 必须等于 pages/<surface>）`);
    }
  }
  for (const route of mainPages) {
    if ([...subRoots].some((root) => route.startsWith(`${root}/`))) {
      problems.push(`[主包越界] ${route} 落在分包 root 下`);
    }
  }
  return problems;
}

function walk(dir, predicate, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(abs, predicate, rel));
    else if (predicate(entry.name)) out.push({ rel, abs });
  }
  return out;
}

function sourceFiles() {
  return walk(SRC, (name) => /\.(tsx|ts)$/.test(name)).map(({ rel, abs }) => ({
    rel,
    text: fs.readFileSync(abs, "utf8"),
  }));
}

async function loadPagesets() {
  const registry = path.join(SRC, "pagesets", "registry.ts");
  const mod = await import(pathToFileURL(registry).href);
  return mod.PAGESETS;
}

/**
 * The drawer portal, if this tree has one. `pagesetPortal("ready", grants)` is
 * pure (no Taro/React), so the gate can call it directly and require one row
 * for every registered page set. Returns `{ exists, urls, problem }`.
 */
async function loadPortal(pagesets, drawer) {
  const portalPath = path.join(SRC, "pagesets", "portal.ts");
  if (!fs.existsSync(portalPath)) return { exists: false, urls: null, problem: null };
  try {
    const mod = await import(pathToFileURL(portalPath).href);
    const grants = Object.fromEntries(pagesets.map((def) => [def.key, []]));
    const view = mod.pagesetPortal("ready", grants);
    const urls = (view.entries ?? []).map((entry) => entry.url);
    const missing = pagesets.filter((def) => !urls.includes(`/${def.homePath}`)).map((def) => def.key);
    if (missing.length > 0) {
      return { exists: true, urls, problem: `pagesets/portal.ts 没有覆盖这些页面集：${missing.join(", ")}` };
    }
    if (!drawer) {
      return { exists: true, urls, problem: "pagesets/portal.ts 存在但 components/HistoryDrawer.tsx 不存在——门户没有渲染面" };
    }
    if (!/usePagesetPortal|pagesetPortal/.test(drawer.text)) {
      return {
        exists: true,
        urls,
        problem: "pagesets/portal.ts 存在但 components/HistoryDrawer.tsx 没有使用它——门户不渲染，入口等于不存在",
      };
    }
    if (drawer.navCallCount === 0) {
      return { exists: true, urls, problem: "HistoryDrawer 引用了页面集门户，但没有 navigateTo 调用——点不动" };
    }
    return { exists: true, urls, problem: null };
  } catch (error) {
    return { exists: true, urls: null, problem: `pagesets/portal.ts 无法加载：${error.message}` };
  }
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

/**
 * Taro emits a page's files in one of two shapes depending on the route:
 *   route "pages/chat/index"  → dist/pages/chat/index.{js,json,wxml}
 *   route "pages/ue/home"     → dist/pages/ue/home.{js,wxml} + dist/pages/ue/home/index.json
 * Both are real packages; the gate must accept either, or every page whose
 * folder IS the route (all page-set pages) reads as missing.
 */
export function emittedFile(distDir, route, ext) {
  const flat = path.join(distDir, `${route}.${ext}`);
  if (fs.existsSync(flat)) return flat;
  const nested = path.join(distDir, route, `index.${ext}`);
  return fs.existsSync(nested) ? nested : null;
}

function checkArtifact(distDir) {
  const appJsonPath = path.join(distDir, "app.json");
  if (!fs.existsSync(appJsonPath)) {
    console.error(`[verify] no build artifact at ${distDir}/app.json — run the build first`);
    return null;
  }
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
  const problems = [];
  const shipped = new Set(appJson.pages ?? []);

  // 1. zhiyu pages: registration, emitted files, markers, artifact door.
  for (const page of PAGES) {
    if (!shipped.has(page)) problems.push(`${page}: not in dist/app.json`);
    for (const ext of ["js", "json", "wxml"]) {
      if (!emittedFile(distDir, page, ext)) problems.push(`${page}.${ext}: missing from the artifact`);
    }
    const jsPath = emittedFile(distDir, page, "js");
    if (jsPath) {
      const js = fs.readFileSync(jsPath, "utf8");
      for (const marker of MARKERS[page] ?? []) {
        if (!js.includes(marker)) problems.push(`${page}.js: marker "${marker}" not shipped`);
      }
    }
  }
  const jsChunks = walk(distDir, (name) => name.endsWith(".js"));
  const notADoorway = new Set([
    path.join(distDir, "app.js"),
    path.join(distDir, `${PAGES[0]}.js`),
    path.join(distDir, `${PAGES[1]}.js`),
  ]);
  const doors = jsChunks.filter(({ abs }) => {
    if (notADoorway.has(abs)) return false;
    return fs.readFileSync(abs, "utf8").includes(PAGES[0]);
  });
  if (doors.length === 0) {
    problems.push(`no bundle outside the zhiyu pages links to ${PAGES[0]} — the pages ship but are unreachable`);
  }

  // 2. every registered page ships its three emitted files.
  const routes = registeredRoutes(appJson);
  for (const route of routes) {
    for (const ext of ["js", "json", "wxml"]) {
      if (!emittedFile(distDir, route, ext)) problems.push(`${route}.${ext}: missing from the artifact`);
    }
  }

  return { appJson, routes, problems, doors };
}

async function run() {
  const distDir = path.resolve(argValue("--dist") ?? DEFAULT_DIST);
  if (!process.argv.includes("--no-build")) {
    console.log("[verify] building the mini program (npm run build:weapp)…");
    execFileSync("npm", ["run", "build:weapp"], { cwd: MINIAPP, stdio: "inherit" });
  }

  const built = checkArtifact(distDir);
  if (!built) process.exit(1);
  const { appJson, routes, problems, doors } = built;

  let pagesets;
  try {
    pagesets = await loadPagesets();
  } catch (error) {
    problems.push(`pagesets/registry.ts 无法加载，分包对账与可达闸无法执行：${error.message}`);
  }

  let roots = ENTRY_ROOTS;
  if (pagesets) {
    problems.push(...subpackageShapeProblems({ appJson, routes, pagesets }));

    const sources = sourceFiles().map((source) => scanSource(source.rel, source.text));
    const routeSet = new Set(routes);
    const drawerSource = sources.find((source) => source.rel === "components/HistoryDrawer.tsx");
    const drawer = drawerSource ? scanSource(drawerSource.rel, drawerSource.text) : null;
    const portal = await loadPortal(pagesets, drawer);
    if (portal.problem) problems.push(portal.problem);
    const portalUrls = portal.exists && !portal.problem ? portal.urls : null;

    const graph = buildRouteGraph({ sources, pagesets, routeSet, portalUrls });
    // 原生 tabBar 的每一格本身就是微信界面给的入站门（switchTab 由微信绘制，不经源码
    // 里的 navigateTo），所以 tabBar 页与启动页/分享页一样是可达性遍历的根。
    const tabRoutes = (appJson.tabBar?.list ?? [])
      .map((item) => String(item.pagePath ?? "").replace(/^\/+/, ""))
      .filter(Boolean);
    roots = [...new Set([...ENTRY_ROOTS, ...tabRoutes])];
    const unreachable = unreachableFrom({ routes, graph, roots });
    for (const route of unreachable) {
      problems.push(
        `[不可达] ${route} 注册在 app.json，但没有真实入站导航（字面量门 / 页面集网格 / drawer 门户都没有指向它；返回失败兜底不算入口）`,
      );
    }
  }

  if (problems.length > 0) {
    console.error(`✖ ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  • ${problem}`);
    process.exit(1);
  }

  const subpackageCount = (appJson.subPackages ?? appJson.subpackages ?? []).length;
  console.log(
    `✔ ${routes.length} registered pages ship (${appJson.pages.length} main / ${routes.length - appJson.pages.length} in ${subpackageCount} subpackages), ` +
      `${PAGES.length} zhiyu pages carry ${Object.values(MARKERS).flat().length} markers (reachable from ${doors
        .map((door) => path.relative(distDir, door.abs))
        .join(", ")}), every route reachable from ${roots.join(" / ")}`,
  );
}

if (isEntrypoint(import.meta.url)) {
  await run();
}
