// ── Substrate kernel seam (openspec: facet-substrate-kernel) ──────────────────
//
// The explicit, harness-agnostic interface 壹座 consumes. This module is a pure
// descriptor plus lazy resolvers: importing it must not start a process, open a
// socket, or require a host to exist. Kernel-side route implementations live
// here by reference; host-specific wiring stays in each host's adapter (dsh,
// Claude Code, ACP) and MUST NOT be pulled into this file.
//
// Direction of dependency: hosts depend on the kernel, never the reverse. If a
// route below ever needs a host's private concept (a dsh process model, a
// Claude Code home layout), it belongs in that host's adapter, not here.
//
// Health is HONEST (openspec: make-substrate-kernel-health-honest): every route
// must both ship its contract file AND resolve that file to a callable contract.
// A route that cannot be imported or whose minimal call fails is reported
// degraded with a reason; no route is ever assumed present.

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// Five independent routes (spec: 五路由各自独立成接口). Each names the files the
// shipped image must carry, the module to import, and a minimal call proving the
// contract is callable — not merely that a path exists. `work` is the scheduling
// seam (facet-work-route): the kernel owns the clock contract and the host only
// supplies executors, so its health check asserts the closed state set and the
// cadence parser rather than a timer.
export const SUBSTRATE_ROUTES = Object.freeze({
  harness: Object.freeze({
    files: ["agent-runner/harness/adapter.js"],
    module: "agent-runner/harness/adapter.js",
    check: (m) =>
      typeof m.createHarnessRegistry === "function" &&
      typeof m.assertAdapter === "function" &&
      Array.isArray(m.createHarnessRegistry({ adapters: {} }).names()),
  }),
  capability: Object.freeze({
    // The kernel-side pack format. The installer is a host tool and is
    // intentionally NOT required here (it is not in every distribution —
    // requiring it produced a false "not ok" in the hosted image, 2026-12-01).
    // The check targets the kernel file, not the host re-export seam, so a
    // kernel-side gap surfaces in /api/config instead of a passing proxy.
    files: ["packages/facet-kernel/src/capability.js"],
    module: "packages/facet-kernel/src/capability.js",
    check: (m) => typeof m.resolvePackId === "function" && m.resolvePackId("Health Probe") === "health-probe",
  }),
  memory: Object.freeze({
    // The declaration format is kernel-side and pure; the client is host-side.
    // Both must ship, but the callable assertion runs on the pure format module
    // so a health check never imports the DB/client stack.
    files: ["server/memory-refs.js", "lib/pack-memory.js"],
    module: "lib/pack-memory.js",
    check: (m) => typeof m.validateMemoryBlock === "function" && m.validateMemoryBlock({ bogus: 1 }).length > 0,
  }),
  economic: Object.freeze({
    // The kernel interface — only createEconomicRoute is exported.
    // The internal credential chain (resolveCredential/CREDENTIAL_RESOLUTION_ORDER)
    // is reference-only and not part of the host route (host uses lib/credential-resolve.js).
    files: ["packages/facet-kernel/src/economic.js"],
    module: "packages/facet-kernel/src/economic.js",
    check: (m) => typeof m.createEconomicRoute === "function",
  }),
  work: Object.freeze({
    // Task + cadence engine. Both files must ship: the engine is useless without
    // its store, and a half-shipped route is a route that lies in /api/config.
    // The check proves the closed state set and the cadence vocabulary are callable
    // WITHOUT opening a store or starting a clock — the health probe must stay pure.
    files: ["packages/facet-kernel/src/work.js", "packages/facet-kernel/src/work-store.js"],
    module: "packages/facet-kernel/src/work.js",
    check: (m) =>
      typeof m.createWorkEngine === "function" &&
      typeof m.parseCadence === "function" &&
      Array.isArray(m.WORK_STATES) && m.WORK_STATES.length === 8 &&
      m.WORK_STATES.includes("not_executed") &&
      m.parseCadence({ every: { number: 1, unit: "minute" }, anchor: "2026-01-01T00:00:00Z" }).kind === "every",
  }),
});

// Full report for the probe/self-check. Carries paths; not for public surfaces.
export async function kernelCapabilities() {
  const routes = {};
  for (const [route, spec] of Object.entries(SUBSTRATE_ROUTES)) {
    const filesPresent = spec.files.every((f) => existsSync(path.resolve(ROOT, f)));
    let callable = false;
    let reason = null;
    if (!filesPresent) {
      reason = "contract file missing";
    } else {
      try {
        const mod = await import(pathToFileURL(path.resolve(ROOT, spec.module)).href);
        callable = Boolean(spec.check(mod));
        if (!callable) reason = "contract call failed shape assertion";
      } catch (err) {
        // Path-free reason: `err.code` only, never `err.message` (it embeds paths).
        reason = `contract not importable${err?.code ? ` (${err.code})` : ""}`;
      }
    }
    const ok = filesPresent && callable;
    routes[route] = {
      ok,
      present: { files: filesPresent, callable },
      ...(ok ? {} : { reason: reason ?? "route degraded" }),
    };
  }
  return routes;
}

// Safe summary for public surfaces (GET /api/config): no file paths leak.
// `degraded` names why a route is not ok (path-free reasons only).
export async function kernelSummary() {
  const routes = await kernelCapabilities();
  const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k]) => k);
  const degraded = Object.fromEntries(missing.map((k) => [k, routes[k].reason]));
  return {
    ok: missing.length === 0,
    routes: Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.ok])),
    missing,
    ...(missing.length ? { degraded } : {}),
  };
}
