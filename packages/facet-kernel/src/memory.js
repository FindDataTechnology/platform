// ── Memory routing (substrate-kernel-package) ──────────────────────────────
//
// Memory is user-rooted and harness-neutral: the content lives on a user root
// (plain markdown), and this route is the host-agnostic seam over a memory
// client the host supplies (e.g. @finddatatechnology/yongyi-client). Zero
// dependency here, degrade-open: without a client the route is unavailable and
// every call returns null, never throws.

/**
 * @param {{ read?: Function, write?: Function, injectFor?: Function, importFrom?: Function } | null} client
 * @returns {{ available: boolean, read: Function, write: Function, injectFor: Function, importFrom: Function }}
 */
export function createMemoryRoute(client = null) {
  const has = Boolean(client) && typeof client.read === "function" && typeof client.write === "function";
  return {
    available: has,
    read: has ? client.read.bind(client) : async () => null,
    write: has ? client.write.bind(client) : async () => null,
    injectFor: typeof client?.injectFor === "function" ? client.injectFor.bind(client) : async () => ({}),
    importFrom: typeof client?.importFrom === "function" ? client.importFrom.bind(client) : async () => null,
  };
}
