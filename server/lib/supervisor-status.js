// The Dashboard's System Status payload (system-status-dashboard). Every count
// is read from its real source; a source that cannot be read answers
// `"unknown"` — never 0, which would be indistinguishable from "the store is
// empty". Health reports what this server actually supervises: itself (it is
// answering, so it is up) and the agent runtime child, whose readiness the
// bridge exposes — a red runtime turns the row red instead of sitting under a
// hardcoded green. Kept dependency-free so the contract is testable without a
// cluster (scripts/test-supervisor-status-counts.mjs).
export async function buildSupervisorStatus(ctx) {
  const UNKNOWN = "unknown";
  let documentCount = UNKNOWN;
  let documentByStatus = null;
  let collectionCount = UNKNOWN;
  if (ctx.db?.isDbReady?.()) {
    try {
      const docs = ctx.documents.listDocuments();
      documentCount = docs.length;
      documentByStatus = docs.reduce((acc, d) => {
        const k = d.status ?? "unknown";
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {});
    } catch (e) {
      console.warn(`[supervisor] document count failed: ${e?.message || e}`);
    }
    try {
      collectionCount = ctx.collections.listCollections().length;
    } catch (e) {
      console.warn(`[supervisor] collection count failed: ${e?.message || e}`);
    }
  }
  const currentAgent = typeof ctx.currentAgentId === "string" ? ctx.currentAgentId : UNKNOWN;

  // MCP tool count comes from the live child registry. Bound the wait so a
  // wedged runtime reports unknown instead of hanging the dashboard request.
  let mcpToolCount = UNKNOWN;
  if (ctx.dshBridge?.isReady?.()) {
    let timer = null;
    try {
      const registry = await Promise.race([
        ctx.dshBridge.toolRegistry(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("registry timeout")), 4000); }),
      ]);
      // The RPC answers `{ error, names: [] }` on internal failure — unknown, not zero.
      if (registry && !registry.error && Number.isFinite(registry.total)) mcpToolCount = registry.total;
    } catch (e) {
      console.warn(`[supervisor] MCP tool count failed: ${e?.message || e}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const servers = [
    {
      id: "server-js",
      name: "Platform backend",
      kind: "node",
      state: "healthy",
      pid: process.pid,
      port: ctx.PORT,
      url: `http://localhost:${ctx.PORT}`,
    },
  ];
  if (ctx.dshBridge) {
    const restarting = ctx.dshBridge.isRestarting?.() === true;
    const ready = ctx.dshBridge.isReady?.() === true;
    servers.push({
      id: "dsh-runtime",
      name: "Agent runtime",
      kind: "node",
      state: restarting ? "starting" : ready ? "healthy" : "unhealthy",
      url: null,
    });
  }

  return {
    servers,
    provider: ctx.defaultModel ? ctx.defaultModel.provider : null,
    currentModel: ctx.defaultModel ? ctx.defaultModel.id : null,
    currentAgent,
    documentCount,
    documentByStatus,
    collectionCount,
    mcpToolCount,
    uptimeMs: process.uptime() * 1000,
  };
}
