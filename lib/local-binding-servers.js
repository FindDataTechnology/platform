// Local-binding MCP servers known to a market/cell process: bundled starters
// plus the platform's built-in dsh rows. These names are valid pack references
// even when the market registry does not carry them, so capability resolution
// must treat them as resolved rather than "server-unavailable".
//
// NOT included here: a user's own installed MCP rows (extension_configs in the
// user's cell). The market process (gateway/index.js) holds no per-user data
// and cells are isolated — the gateway cannot read another cell's SQLite. So an
// index miss for such a row is reported as LOCAL_UNVERIFIED ("unknown"), never
// as definite absence. See docs/capability-check.md.
//
// Authority for the built-in names is dsh-profile's startup core set (actions,
// fleet, library, cron, delegation, input-request, fd-memory). The bundled
// starters come from platform.bundle.json so there is one source, not a copy.

import { resolveBundleSafe } from "../bundle-manifest.js";
import { MCP_STARTUP_CORE_NAMES } from "../dsh-profile.js";

let cache = null;

export function localBindingServerNames() {
  if (cache) return cache;
  const bundle = resolveBundleSafe({ log: () => {} });
  cache = new Set([
    ...Object.keys(bundle?.mcpServers ?? {}),
    ...MCP_STARTUP_CORE_NAMES,
  ]);
  return cache;
}
