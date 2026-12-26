// ── bench facet plugin: the local bench capability face ─────────────────────
// (openspec: bench-as-facet-pack, task 1.2)
//
// What this file is: `packs/bench`'s facet-plugin entry. Installing the pack adds
// two read-only routes — `/bench/status` (which store this bench is bound to, as a
// state from the closed set in lib/pack-bench.js) and `/bench/assets` (the four
// asset classes, each with a version and a digest). Uninstalling drops both; the
// ledger under the plugin's injected stateDir survives and a reinstall reads the
// same versions back.
//
// Four shape decisions worth knowing before editing:
//
//   1. **The read face only reads a local file.** No network client, no store
//      client: `/bench/assets` is offline-readable by construction, not by a
//      retry/timeout policy. The ledger is seeded once, from the pack's own
//      `bench` declaration, at activation time. Syncing new versions from the
//      platform store is the platform's job, not this face's.
//   2. **`store.home=customer` without a binding does NOT fall back.** The seed is
//      skipped entirely, so nothing new lands in the platform store and the status
//      says `awaiting-store-binding`. Falling back would send a customer's assets
//      exactly where they said they must not go (lib/bench-store.js makes the same
//      call: a missing binding is reported as missing).
//   3. **The binding is resolved the way lib/bench-store.js resolves it** — the env
//      pair `BENCH_STORE_URL` + `BENCH_STORE_HOME` (default home `platform`). This
//      module cannot import that one: the host copies the pack into
//      `plugins/<id>/<hash>/` outside the repo, and a relative import would escape
//      the package. Same variable names, same default, so the two cannot drift.
//   4. **One digest, four classes.** The declaration pins ONE source
//      (`bench.source.digest`) and all four classes share that pin. A per-class
//      hash would be a number nobody can verify, so it is not invented here.
//
// State is module-level because the host runs one instance per (root, plugin) and
// hands the instance its stateDir in `activate(ctx)` — the same shape audit-ledger
// uses. Nothing here writes outside that directory.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The ledger file, inside the plugin's own stateDir (never in the core tree). */
export const LEDGER_BASENAME = "bench-assets.json";
export const LEDGER_VERSION = 1;

/** The four classes this face promises — the same list `lib/pack-bench.js` publishes. */
export const BENCH_ASSETS = Object.freeze(["ontology", "ruler", "gold", "eval-suite"]);

/**
 * `BENCH_REPORT_STATES`, copied.
 *
 * Why a copy: the copied pack cannot import `lib/pack-bench.js` (decision 3 above).
 * `test/bench-pack-plugin.test.mjs` compares this list against the real module, so
 * the copy cannot silently drift — editing one without the other turns the test red.
 */
export const BENCH_REPORT_STATES = Object.freeze([
  "bound",
  "missing",
  "awaiting-store-binding",
  "unreachable",
  "conformance-failed",
  "forked",
  "published",
  "enrolled",
  "already-enrolled",
]);

/** Where the pack's declaration sits, relative to this entry (copied along with it). */
const DECLARATION_URL = new URL("../manifest.json", import.meta.url);

// Activated instance state: `{ bench, stateDir, seedError }`.
let live = { bench: null, stateDir: null, seedError: null };

// ── Pure helpers (no disk, no network — the unit tests call these directly) ───

/**
 * Read the `bench` block out of a pack manifest document. Returns `null` when the
 * document carries no declaration (the face then reports `missing`, not `bound`).
 */
export function benchBlockOf(doc) {
  const block = doc && typeof doc === "object" ? doc.bench : null;
  return block && typeof block === "object" && !Array.isArray(block) ? block : null;
}

/**
 * The ledger a declaration seeds.
 *
 * `version`/`digest` come from `bench.source` — the declaration's own pin. They are
 * copied, not computed: recomputing a hash of bytes we do not hold would fabricate
 * a value. `seededAt` is bookkeeping only and is never compared as an asset fact.
 */
export function ledgerFromDeclaration(bench, { seededAt = null } = {}) {
  const source = bench?.source ?? {};
  const classes = Array.isArray(bench?.assets) ? bench.assets : [];
  return {
    version: LEDGER_VERSION,
    surface: "bench-assets",
    source: {
      tier: typeof source.tier === "string" ? source.tier : null,
      name: typeof source.name === "string" ? source.name : null,
      version: Number.isInteger(source.version) ? source.version : null,
      digest: typeof source.digest === "string" ? source.digest : null,
    },
    assets: classes.map((assetClass) => ({
      class: assetClass,
      version: Number.isInteger(source.version) ? source.version : null,
      digest: typeof source.digest === "string" ? source.digest : null,
    })),
    seededAt,
  };
}

/** The `{ class, version, digest }` rows a reader gets, dropping incomplete ones. */
export function assetRows(ledger) {
  const rows = Array.isArray(ledger?.assets) ? ledger.assets : [];
  return rows
    .filter((row) => row && typeof row.class === "string" && row.version !== null && row.version !== undefined && row.digest)
    .map((row) => ({ class: row.class, version: row.version, digest: row.digest }));
}

/** True when the ledger carries at least one complete asset row. */
export function ledgerReady(ledger) {
  return assetRows(ledger).length > 0;
}

/**
 * Does the deployment expose a store binding for this home?
 *
 * Same rule as `lib/bench-store.js::resolveStore`'s env path: `BENCH_STORE_URL`
 * must be present and `BENCH_STORE_HOME` (default `platform`) must name the home
 * being asked for. A binding for `platform` is NOT a binding for `customer` — that
 * is the whole point of the function.
 */
export function envStoreBinding({ home, env = process.env } = {}) {
  const url = String(env?.BENCH_STORE_URL ?? "").trim();
  const envHome = String(env?.BENCH_STORE_HOME ?? "").trim() || "platform";
  const bound = Boolean(url) && envHome === home;
  return { bound, resolvedBy: bound ? "env" : null, envHome };
}

/**
 * The report state for this instance. Closed set only — every return is a member of
 * BENCH_REPORT_STATES, and an unreadable declaration is `missing`, never `bound`.
 *
 * @param {{ benchmark?: object }} input
 */
export function benchState({ bench, storeBound = false, hasAssets = false } = {}) {
  if (!bench) return "missing";
  const home = bench?.store?.home;
  if (home === "customer") {
    // No fallback: an unbound customer home stays unbound even though a platform
    // store exists on this machine.
    if (!storeBound) return "awaiting-store-binding";
    return hasAssets ? "bound" : "missing";
  }
  if (home === "platform") return hasAssets ? "bound" : "unreachable";
  return "missing";
}

// ── Disk: one small JSON file inside the injected stateDir ───────────────────

/** Read the ledger. Missing file = no ledger yet (`null`), not an error. */
export function readLedger(stateDir) {
  if (typeof stateDir !== "string" || !stateDir) return null;
  const file = path.join(stateDir, LEDGER_BASENAME);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  try {
    const doc = JSON.parse(text);
    return doc && typeof doc === "object" ? doc : null;
  } catch {
    // A half-written ledger reads as "no ledger" — the seed below will rewrite it.
    return null;
  }
}

function writeLedger(stateDir, ledger) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path.join(stateDir, LEDGER_BASENAME), `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  return ledger;
}

/**
 * Seed the ledger from the declaration — ONLY when the declared home is `platform`.
 *
 * This is the "no fallback" boundary in code: for `customer` this function writes
 * nothing at all, so a customer deployment that has not bound a store gains zero
 * assets in the platform store. Returns `{ ledger, seeded, error }`.
 */
export function ensureLedger({ bench, stateDir, env = process.env, now = () => new Date() } = {}) {
  const existing = readLedger(stateDir);
  if (existing && ledgerReady(existing)) return { ledger: existing, seeded: false, error: null };
  const home = bench?.store?.home;
  if (home !== "platform") {
    return { ledger: existing, seeded: false, error: null };
  }
  try {
    const ledger = writeLedger(stateDir, ledgerFromDeclaration(bench, { seededAt: now().toISOString() }));
    return { ledger, seeded: true, error: null };
  } catch (err) {
    return { ledger: existing, seeded: false, error: String(err?.message ?? err) };
  }
}

// ── Responses ───────────────────────────────────────────────────────────────

function respond(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

/** Recompute the whole picture from disk on every request: no cached answers. */
function report(env = process.env) {
  const bench = live.bench;
  const ledger = readLedger(live.stateDir);
  const home = bench?.store?.home ?? null;
  const binding = home ? envStoreBinding({ home, env }) : { bound: false, resolvedBy: null };
  // The platform home is served by the declaration's own assets, so its "binding"
  // is the local ledger. A customer home is served by the deployment's binding.
  const storeBound = home === "platform" ? ledgerReady(ledger) : binding.bound;
  const state = live.seedError && home === "platform" ? "unreachable" : benchState({ bench, storeBound, hasAssets: ledgerReady(ledger) });
  return {
    plugin: "bench",
    surface: "bench-assets",
    state,
    store: { home, bound: storeBound, resolvedBy: home === "platform" ? "declaration" : binding.resolvedBy },
    source: ledger?.source ?? bench?.source ?? null,
    assets: assetRows(ledger),
    ...(live.seedError ? { error: `bench ledger could not be seeded: ${live.seedError}` } : {}),
  };
}

function readManifest() {
  try {
    return JSON.parse(readFileSync(DECLARATION_URL, "utf8"));
  } catch {
    return null;
  }
}

// Lazy proxy module: the read face above never loads it (no network module in
// this entry), and only requests under `/bench/kernel/*` reach the local
// zhiyantai kernel configured by BENCH_KERNEL_URL.
let kernelProxyModule = null;
async function proxyKernelRoute(req, res) {
  if (!kernelProxyModule) kernelProxyModule = await import("./kernel-proxy.mjs");
  await kernelProxyModule.proxyKernel(req, res);
}

// Same lazy-import shape for the unified workbench page: the offline read face
// (`/bench/status`, `/bench/assets`) still loads zero extra modules, and the
// workbench page itself is only read from disk on an actual page request.
let workbenchPageModule = null;
async function serveWorkbenchRoute(req, res) {
  if (!workbenchPageModule) workbenchPageModule = await import("./workbench-page.mjs");
  workbenchPageModule.serveWorkbench(req, res);
}

export const plugin = {
  // Plugin id — the route namespace `/bench/`. The pack id (`bench` too) is a
  // separate name; here they happen to coincide.
  id: "bench",

  // Both handlers sit inside `/bench/`, which the declaration's `provides.routes`
  // covers (`/bench/*`). The host re-checks that mapping at install time.
  routes: [
    {
      method: "GET",
      path: "/bench/status",
      handler: (_req, res) => {
        try {
          respond(res, 200, report());
        } catch (err) {
          respond(res, 500, { error: `bench status unreadable: ${err?.message ?? err}` });
        }
      },
    },
    {
      method: "GET",
      path: "/bench/assets",
      handler: (_req, res) => {
        try {
          const body = report();
          // 200 even when the list is empty: the read face stays readable and `state`
          // says why. A 5xx here would make "no binding" look like "face broken".
          respond(res, 200, body);
        } catch (err) {
          respond(res, 500, { error: `bench assets unreadable: ${err?.message ?? err}` });
        }
      },
    },
    {
      // Unified workbench entry inside FACET: same-origin page reading the
      // kernel through `/bench/kernel/*` and the offline asset ledger. Requires
      // a FACET identity (`req.facetUser`); never renders for anonymous callers.
      method: "GET",
      path: "/bench/workbench",
      handler: async (req, res) => {
        try {
          await serveWorkbenchRoute(req, res);
        } catch (err) {
          if (!res.headersSent) respond(res, 500, { error: `bench workbench failed: ${err?.message ?? err}` });
          else if (!res.writableEnded) res.destroy();
        }
      },
    },
    {
      // Optional local kernel face: FACET session -> trusted identity headers
      // -> zhiyantai kernel (`AUTH_MODE=facet`). Returns 503 when no kernel is
      // configured; never proxies anonymously.
      method: "*",
      path: "/bench/kernel/*",
      handler: async (req, res) => {
        try {
          await proxyKernelRoute(req, res);
        } catch (err) {
          if (!res.headersSent) {
            respond(res, 502, { error: `zhiyantai kernel proxy failed: ${err?.message ?? err}` });
          } else if (!res.writableEnded) {
            res.destroy();
          }
        }
      },
    },
  ],

  /**
   * The host hands over `{ pluginId, stateDir, events, onAuditEvent }`. We use
   * `stateDir` only: the ledger lives there, so uninstall (which GCs the content
   * tree but not `state/`) keeps it, and a reinstall reads the same versions back.
   *
   * Never throws: a bench face that cannot seed reports `unreachable` from the read
   * routes instead of taking the whole host's activation down.
   */
  activate(ctx = {}) {
    const { stateDir } = ctx;
    if (typeof stateDir !== "string" || !stateDir) throw new Error("bench plugin needs a stateDir (host injects it)");
    mkdirSync(stateDir, { recursive: true });
    const bench = benchBlockOf(readManifest());
    const { error } = ensureLedger({ bench, stateDir });
    live = { bench, stateDir, seedError: error };
    if (!existsSync(stateDir)) live.seedError = "state dir is not writable";
  },
};

export default plugin;
