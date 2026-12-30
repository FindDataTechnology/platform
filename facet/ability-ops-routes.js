// ── GET /api/ability-ops/:ability/:op ───────────────────────────────────────
//
// The generic ability-op read face: resolves a provider for `<ability>/<op>`
// and answers with the read envelope `{data, sources, sampledAt, reason?}`
// (`ok:false` + `code` on failure). Hosts never fetch upstreams directly; the
// envelope is the contract between server and `<Workbench>` widgets.

import { defaultAbilityOpsProviders, readEnvelope, readEnvelopeError } from "../lib/ability-ops.js";

export function registerAbilityOpsRoutes(app, { providers = defaultAbilityOpsProviders, now = () => new Date().toISOString() } = {}) {
  const registry = new Map(Object.entries(providers || {}));

  app.get("/api/ability-ops/:ability/:op", async (req, res) => {
    res.setHeader("cache-control", "no-store");
    const key = `${String(req.params?.ability ?? "").trim()}/${String(req.params?.op ?? "").trim()}`;
    const sampledAt = now();
    const provider = registry.get(key);
    if (!provider) {
      return res.status(404).json(readEnvelopeError({ reason: `op 未实现：${key}`, code: "OP_NOT_IMPLEMENTED", sampledAt }));
    }
    try {
      let args = null;
      if (typeof req.query?.args === "string" && req.query.args.trim()) {
        try {
          args = JSON.parse(req.query.args);
        } catch {
          return res.status(400).json(readEnvelopeError({ reason: "args 不是合法 JSON", code: "OP_ARGS_INVALID", sampledAt }));
        }
      }
      const out = (await provider({ req, args, now, sampledAt })) || {};
      if (out.ok === false) {
        return res.status(502).json(
          readEnvelopeError({ reason: out.reason || "upstream failed", code: out.code || "OP_UPSTREAM_ERROR", sources: out.sources, sampledAt: out.sampledAt || sampledAt }),
        );
      }
      if (out.empty === true) {
        return res.json(
          readEnvelope({ data: Array.isArray(out.data) ? out.data : [], sources: out.sources, sampledAt: out.sampledAt || sampledAt, reason: out.reason || "empty" }),
        );
      }
      return res.json(
        readEnvelope({ data: out.data, sources: out.sources, sampledAt: out.sampledAt || sampledAt, ...(out.reason ? { reason: out.reason } : {}) }),
      );
    } catch (err) {
      return res.status(502).json(
        readEnvelopeError({ reason: String(err?.message ?? err), code: "OP_UPSTREAM_ERROR", sampledAt }),
      );
    }
  });
}
