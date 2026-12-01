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

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// Four independent routes (spec: 四路由各自独立成接口). Each maps to the real
// kernel-side implementation; `#` entries are contract anchors in docs, not code.
export const SUBSTRATE_ROUTES = Object.freeze({
  harness: Object.freeze({
    contract: "agent-runner/harness/adapter.js",
    registry: "agent-runner/harness/registry.js",
  }),
  capability: Object.freeze({
    // The kernel-side pack format. The installer (facet CLI / server pack route)
    // is a host tool and is intentionally NOT required here: it is not part of
    // every distribution, and requiring it produced a false "not ok" in the
    // hosted server image (2026-12-01, caught on the live rollout).
    format: "lib/pack-identity.js",
  }),
  memory: Object.freeze({
    client: "server/memory-refs.js",
    declaration: "lib/pack-memory.js",
  }),
  economic: Object.freeze({
    // Interface contract; the concrete provider wiring lands in P3. Kept as a
    // literal so the check does not depend on a docs file shipping in the image.
    contract: "contract",
  }),
});

function _fromRoot(rel) {
  if (rel.includes("#")) return rel.split("#")[0];
  return rel;
}

function _exists(rel) {
  // "contract" marks an interface-only slot (no file yet); treat as present.
  if (rel === "contract") return true;
  return existsSync(path.resolve(ROOT, _fromRoot(rel)));
}

// Full report for the probe/self-check. Carries paths; not for public surfaces.
export function kernelCapabilities() {
  const routes = {};
  for (const [route, spec] of Object.entries(SUBSTRATE_ROUTES)) {
    const present = {};
    for (const [slot, rel] of Object.entries(spec)) present[slot] = _exists(rel);
    routes[route] = { ok: Object.values(present).every(Boolean), present };
  }
  return routes;
}

// Safe summary for public surfaces (GET /api/config): no file paths leak.
export function kernelSummary() {
  const routes = kernelCapabilities();
  const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k]) => k);
  return {
    ok: missing.length === 0,
    routes: Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.ok])),
    missing,
  };
}
