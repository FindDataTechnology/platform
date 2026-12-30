// ── ACP chat model credential provider ──────────────────────────────────────
//
// ACP chat spawns local agent harnesses (claude-code today) that authenticate
// through the Anthropic wire env. Production already has an LLM gateway (sub2api)
// and a scoped mint key for the ACP-compatible group, but the chat session had
// no per-user credential; claude-code therefore stopped at "Authentication
// required". This provider bridges that gap: resolve the signed-in user in the
// gateway and mint (once per user per process) an ACP-group key, then return
// the env overlay for the child process. Credentials are never logged and are
// only read from the gateway admin port / deployment environment.

import { createGatewayAdmin } from "../fd-payments/src/index.js";

const ANTHROPIC_HARNESSES = new Set(["claude-code", "claude", "claude-acp"]);

export function createAcpCredentialProvider({ env = process.env, gateway = null, log = console } = {}) {
  const groupId = Number.parseInt(String(env.SUB2API_MINT_GROUP_ID_ACP ?? ""), 10) || null;
  const baseUrl = String(env.SUB2API_BASE_URL || env.LLM_BASE_URL || "http://127.0.0.1:32080").replace(/\/+$/, "");
  const defaultModel = String(env.LLM_MODEL || env.DEFAULT_MODEL || "").trim() || null;
  const standing = Boolean(String(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || "").trim());
  const mintConfigured = Boolean(String(env.SUB2API_MINT_KEY || env.SUB2API_ADMIN_KEY || "").trim());
  const enabled = !standing && Boolean(groupId) && mintConfigured;
  const cache = new Map();

  async function mintKey(admin, email) {
    const user = await admin.findUserByEmail(email);
    if (!user?.userId) {
      log?.warn?.(`[facet-acp-credentials] no gateway account for ${email}; ACP harness will use its own credentials`);
      return null;
    }
    const minted = await admin.createUserApiKey({ userId: user.userId, name: "facet-acp-chat", groupId });
    return minted?.key ? String(minted.key) : null;
  }

  async function resolveFor({ email = null, harness = null, model = null } = {}) {
    if (!enabled) return null;
    const harnessId = String(harness || "").trim();
    if (harnessId && !ANTHROPIC_HARNESSES.has(harnessId)) return null;
    const owner = String(email || "").trim().toLowerCase();
    if (!owner) return null;
    let pending = cache.get(owner);
    if (!pending) {
      const admin = gateway || createGatewayAdmin({ baseUrl });
      pending = mintKey(admin, owner)
        .catch((err) => {
          log?.warn?.(`[facet-acp-credentials] mint failed for ${owner}: ${err?.message || err}`);
          return null;
        })
        .then((token) => {
          if (!token) cache.delete(owner);
          return token;
        });
      cache.set(owner, pending);
    }
    const token = await pending;
    if (!token) return null;
    const wantedModel = String(model || defaultModel || "").trim();
    return {
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_API_KEY: token,
      ...(wantedModel ? { ANTHROPIC_MODEL: wantedModel } : {}),
    };
  }

  return {
    enabled,
    resolveFor,
    describe: () => ({ enabled, baseUrl, groupId, defaultModel }),
  };
}