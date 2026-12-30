// ── Pack dashboard hosting (openspec: pack-native-dashboards D2–D3, task 3.x) ─
//
// `GET /api/pack-dashboard/:packId/<pack-relative asset path>` serves the static
// bytes an installed pack declared in its manifest `dashboard` section. It is
// the ONLY host surface that hands pack-authored executable content to a
// browser, so the safety properties are the feature:
//
//   · packId selects an INSTALLED pack — there is no "proxy an arbitrary URL"
//     shape and no way to address a pack that is not installed (404). This is
//     the structural difference from /external/:appId (which injects a token
//     to reach a third-party SaaS); here there is nothing to proxy.
//   · Only files the manifest declared are reachable: the request path must sit
//     inside the declared assetsDir AND resolve, after realpath, inside the
//     pack's own dashboard root. Lexical check first (a `..` attempt is 403 even
//     when the escaped path does not exist), then the realpath check (an
//     in-root symlink pointing outside is refused).
//   · CSP `sandbox allow-scripts` WITHOUT `allow-same-origin`: the document gets
//     an opaque origin, so pack code cannot read this origin's cookies, storage
//     or DOM. That is also why no credential is ever injected here — there is
//     nothing to inject, and a token in the response would be readable by the
//     pack itself.
//   · MIME goes through a safe-type allowlist; anything off it is served as an
//     opaque attachment, never inline (the files.js discipline).
//
// No auth gate on purpose: the bytes are public static files with zero data
// access, and the standalone channel must work without a session. The DATA the
// dashboard shows comes from read endpoints (which keep their own auth/CORS);
// this route never widens them.

import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  DASHBOARD_STORE_SUBDIR,
  dashboardRelPath,
  dashboardRootFor,
  materializePackDashboards,
  normalizeAssetsDir,
  normalizeDashboardDeclarations,
  planPackDashboards,
} from "../lib/pack-dashboard-spec.js";
import { safePackagePath } from "../lib/skill-files.js";
import { storeDir } from "../paths.js";
import { createDashboardAuthorizer } from "./dashboard-rbac.js";
import { dashboardGroupsAllow, dashboardResourceKey, requiredGroupsOf } from "../lib/dashboard-rbac.js";

export const DASHBOARD_ROUTE_PREFIX = "/api/pack-dashboard";

// The one CSP this host ever sends for pack code. `allow-scripts` lets the
// dashboard run; the absent `allow-same-origin` is the load-bearing part.
export const DASHBOARD_CSP = "sandbox allow-scripts";

// Types safe to serve inline. Mirrors server/routes/files.js's posture: an
// allowlist, not a denylist. HTML/JS/CSS are the dashboard's own code — they
// are only ever delivered under the sandbox CSP above. Everything else
// (archives, wasm, unknown extensions) becomes an opaque attachment.
const INLINE_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".txt", "text/plain; charset=utf-8"],
]);

/** { type, inline } for one asset path. Unknown ⇒ octet-stream, attachment. */
export function dashboardContentType(relPath) {
  const ext = path.extname(String(relPath ?? "")).toLowerCase();
  const type = INLINE_TYPES.get(ext);
  return type ? { type, inline: true } : { type: "application/octet-stream", inline: false };
}

/**
 * Resolve a request path to a pack-relative asset path.
 *
 * `urlPath` is what follows `/api/pack-dashboard/<packId>/` (already URL-
 * decoded by the router), and it addresses the pack the same way the manifest
 * does: "web/index.html". Empty ⇒ the declared entry (ac-pnd-1: opening the
 * bare pack URL shows the dashboard's first page).
 *
 * Returns { ok: true, path, rel } or { ok: false, status, code }. Every refusal
 * is 403 (the caller tried to leave the declared tree) or 404 (there is nothing
 * there) — never a directory listing and never a byte of an undeclared file.
 */
export function resolveDashboardAssetPath({ urlPath, assetsDir, entry }) {
  const dir = normalizeAssetsDir(assetsDir);
  if (!dir) return { ok: false, status: 404, code: "dashboard_misconfigured" };

  const raw = typeof urlPath === "string" && urlPath.trim() !== "" ? urlPath : entry;
  if (typeof raw !== "string" || raw === "") return { ok: false, status: 404, code: "dashboard_entry_missing" };
  if (raw.includes("\0") || raw.includes("\\")) return { ok: false, status: 403, code: "dashboard_path_unsafe" };
  if (path.posix.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, status: 403, code: "dashboard_path_unsafe" };
  }
  // Dotfiles are refused by name before any fs call: an installed pack has no
  // business serving `.env`/`.git/**`, and the refusal is uniform whether or
  // not the file happens to exist.
  if (raw.split("/").some((seg) => seg.startsWith("."))) {
    return { ok: false, status: 403, code: "dashboard_dotfile" };
  }

  const clean = safePackagePath(raw);
  if (!clean) return { ok: false, status: 403, code: "dashboard_path_unsafe" };
  if (clean !== dir && !clean.startsWith(`${dir}/`)) {
    // In-root but outside the declared assetsDir (e.g. another skill's file):
    // the dashboard may only ever address its own tree.
    return { ok: false, status: 403, code: "dashboard_outside_assets" };
  }
  const rel = dashboardRelPath(clean, dir);
  if (!rel) return { ok: false, status: 404, code: "dashboard_not_found" };
  return { ok: true, path: clean, rel };
}

/**
 * Resolve a request to one declared dashboard board and its root.
 *
 * URL shapes:
 *   · legacy single board (or bare root): `/api/pack-dashboard/<packId>/...`
 *     keeps the original pack-relative path semantics (`web/index.html`).
 *   · multi board (and the canonical catalog href):
 *     `/api/pack-dashboard/<packId>/<dashboardId>/...`, where the remainder is
 *     relative to that board's declared `assetsDir` (`app.js` → `web/app.js`).
 *     A pack-relative remainder (`web/app.js`) is also accepted.
 *
 * Returns { ok:true, declaration, rootKey, resolved } or { ok:false, status }.
 */
export function resolvePackDashboardRequest({ manifest, urlPath, rootDir, packId }) {
  const decls = normalizeDashboardDeclarations(manifest);
  if (decls.length === 0) return { ok: false, status: 404, code: "dashboard_undeclared" };

  const raw = typeof urlPath === "string" ? urlPath : "";
  const first = raw.split("/")[0] ?? "";
  const matchedById = first ? decls.find((d) => d.id === first) : null;
  const legacy = decls.find((d) => d.legacy) ?? null;
  let declaration = matchedById;
  let idPrefixed = false;
  let rest = raw;

  if (matchedById) {
    idPrefixed = true;
    rest = raw.slice(first.length).replace(/^\/+/, "");
  } else if (legacy) {
    declaration = legacy;
  } else {
    // A pack that declares only `dashboards[]` still answers the bare root
    // (and old bare-root links) with its first board.
    declaration = decls[0];
  }

  const assetsDir = normalizeAssetsDir(declaration.section.assetsDir);
  const entry = declaration.section.entry;
  let mappedPath = rest;
  if (idPrefixed || !legacy) {
    if (rest === "") mappedPath = entry;
    else if (assetsDir && (rest === assetsDir || rest.startsWith(`${assetsDir}/`))) mappedPath = rest;
    else mappedPath = assetsDir ? `${assetsDir}/${rest}` : rest;
  }
  const resolved = resolveDashboardAssetPath({
    urlPath: mappedPath,
    assetsDir: declaration.section.assetsDir,
    entry,
  });
  if (!resolved.ok) return resolved;

  const root = dashboardRootFor(rootDir, packId, declaration.legacy ? null : declaration.id);
  return {
    ok: true,
    declaration,
    dashboardId: declaration.id,
    legacy: declaration.legacy === true,
    rootKey: declaration.legacy ? null : declaration.id,
    resolved,
    root,
  };
}

/** The response headers every hosted asset carries. No credential, ever. */
export function dashboardAssetHeaders(relPath) {
  const { type, inline } = dashboardContentType(relPath);
  const filename = encodeURIComponent(path.basename(String(relPath ?? "")));
  return {
    "Content-Security-Policy": DASHBOARD_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-cache",
    // The bytes are public static assets with zero data access; letting any
    // origin read them is what makes a module-script dashboard work inside an
    // opaque-origin sandbox (module fetches are CORS-gated).
    "Access-Control-Allow-Origin": "*",
    "Content-Type": type,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${filename}`,
  };
}

/**
 * Double containment on the resolved filesystem path. Returns
 * { ok: true, root, file } or { ok: false, status }.
 */
export async function resolveDashboardFile({ root, relPath }) {
  const lexicalRoot = path.resolve(root);
  const lexical = path.resolve(lexicalRoot, relPath);
  if (lexical !== lexicalRoot && !lexical.startsWith(lexicalRoot + path.sep)) {
    return { ok: false, status: 403 };
  }
  let realRoot;
  let real;
  try {
    realRoot = await realpath(lexicalRoot);
    real = await realpath(lexical);
  } catch {
    return { ok: false, status: 404 };
  }
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    return { ok: false, status: 403 };
  }
  const info = await stat(real).catch(() => null);
  if (!info?.isFile()) return { ok: false, status: 404 };
  return { ok: true, root: realRoot, file: real };
}

/**
 * Mount the hosting route. Both postures mount it (local and hosted): the
 * bytes are public static files, so there is no operator data to protect
 * behind a local-only gate — the DATA endpoints keep their own gates.
 *
 * `getInstalledPack(packId)` is injected (facet passes db.getInstalledPack) so
 * this module never imports the database.
 */
export function registerPackDashboardRoutes(app, { getInstalledPack, rootDir = storeDir(DASHBOARD_STORE_SUBDIR), resolveUser = null, rbacStore = null } = {}) {
  if (typeof getInstalledPack !== "function") {
    throw new TypeError("registerPackDashboardRoutes requires getInstalledPack(packId)");
  }
  const authorizer = rbacStore && typeof resolveUser === "function"
    ? createDashboardAuthorizer({ store: rbacStore, channel: "facet-pack-dashboard" })
    : null;

  const handler = async (req, res) => {
    const packId = String(req.params?.packId ?? "");
    if (!packId) return res.status(404).end();

    // Unknown / uninstalled pack: the same 404 as a missing file. A dashboard
    // that outlives its pack would be exactly the "uninstall still reachable"
    // defect the acceptance story forbids (ac-pnd-2).
    let installed = null;
    try {
      installed = getInstalledPack(packId);
    } catch {
      installed = null;
    }
    const urlPath = req.params?.[0] ?? "";
    const route = resolvePackDashboardRequest({
      manifest: installed?.manifest,
      urlPath,
      rootDir,
      packId,
    });
    if (!route.ok) return res.status(route.status).end();
    const { resolved, root, declaration } = route;
    const requiredGroups = requiredGroupsOf(declaration?.section ?? {});
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    const dashboardKey = declaration?.legacy ? `pack:${packId}` : `pack:${packId}:${declaration?.id ?? "default"}`;
    const dashboardEntry = { key: dashboardKey, requiredGroups };
    if (requiredGroups.length > 0) {
      if (!user || !dashboardGroupsAllow(dashboardEntry, user)) {
        return res.status(403).json({ ok: false, error: "dashboard_forbidden", reason: "required_groups_not_met" });
      }
    }
    if (authorizer && user) {
      const gate = await authorizer.authorize({
        req,
        resolveUser,
        action: "read",
        resource: dashboardResourceKey(dashboardEntry),
        dashboard: dashboardEntry,
        audit: true,
      });
      if (!gate.allowed) {
        return res.status(403).json({ ok: false, error: "dashboard_forbidden", reason: gate.reason });
      }
    }
    let onDisk = await resolveDashboardFile({ root, relPath: resolved.path });
    if (!onDisk.ok && onDisk.status === 404) {
      // 装完还没来得及物化（进程启动时才物化的那些 pack 之外）：按 manifest 的
      // `dashboards[].files` 当场落盘一次再重试，安装即生效、不必重启服务。
      // 落盘只写 PLATFORM_DATA_DIR/pack-dashboards/<packId>/，重试仍 404 就照实 404。
      try {
        const plan = planPackDashboards(installed?.manifest);
        if (plan.ok && plan.dashboards.length > 0) {
          materializePackDashboards({ baseDir: rootDir, packId, plans: plan.dashboards });
          onDisk = await resolveDashboardFile({ root, relPath: resolved.path });
        }
      } catch {
        /* 物化失败不改变结论：下面照实 404 */
      }
    }
    if (!onDisk.ok) return res.status(onDisk.status).end();

    for (const [name, value] of Object.entries(dashboardAssetHeaders(resolved.path))) {
      res.setHeader(name, value);
    }
    // Send the path RELATIVE to the served root (files.js's dotfile lesson:
    // an absolute path makes a dot in the root's own prefix look like a
    // forbidden dotfile, and sendFile would 403 every asset).
    res.sendFile(path.relative(onDisk.root, onDisk.file), { root: onDisk.root, dotfiles: "deny" });
  };

  app.get(`${DASHBOARD_ROUTE_PREFIX}/:packId`, handler);
  app.get(`${DASHBOARD_ROUTE_PREFIX}/:packId/*`, handler);
  return handler;
}
