// Shared reader for the FACET work-node registry (`facet work nodes`).
//
// The registry is the single source of machine identity for node dispatch and
// monitoring. Reads open and close the shared work store per call so a
// long-lived host never retains a second connection pool.

import os from "node:os";
import path from "node:path";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function readWorkNodes({ env = process.env, now = Date.now() } = {}) {
  const root = str(env?.FACET_ROOT) ?? path.join(os.homedir(), ".facet");
  const storeUrl = str(env?.FACET_WORK_STORE_URL);
  const explicitRoot = Boolean(str(env?.FACET_ROOT));
  const backend = str(env?.FACET_WORK_STORE_BACKEND)
    ? (storeUrl ? "postgres" : explicitRoot ? str(env.FACET_WORK_STORE_BACKEND) : "auto")
    : storeUrl ? "postgres" : "auto";
  const space = str(env?.FACET_WORK_SPACE) ?? "default";
  const store = createWorkStore({ dir: path.join(root, "work"), backend, url: storeUrl });
  try {
    const engine = createWorkEngine({ store, space });
    return engine.nodes({ now });
  } finally {
    try { store.close(); } catch { /* best-effort */ }
  }
}