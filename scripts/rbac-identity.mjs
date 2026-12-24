#!/usr/bin/env node
// RBAC 短期身份凭证工具。复跑/联调：
//   RBAC_IDENTITY_SECRET=... node scripts/rbac-identity.mjs sign --kind agent --id legal-bot --team team-1
//   RBAC_IDENTITY_SECRET=... node scripts/rbac-identity.mjs verify <token>
//   node scripts/rbac-identity.mjs show   # 只看当前环境是否配置了 secret/require，不打印密钥
import { identityConfigFromEnv, RBAC_IDENTITY_LIMITS, signIdentity, verifyIdentityToken } from "../lib/rbac-identity.js";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] != null && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

const cmd = process.argv[2] || "help";
const secret = process.env.RBAC_IDENTITY_SECRET || "";
const cfg = identityConfigFromEnv(process.env);

if (cmd === "show") {
  console.log(
    JSON.stringify(
      {
        configured: Boolean(cfg.secret),
        require: cfg.require,
        expectedAudience: cfg.expectedAudience,
        limits: RBAC_IDENTITY_LIMITS,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (cmd === "sign") {
  try {
    const principal = {
      kind: arg("kind", "agent"),
      id: arg("id"),
      ...(arg("team") ? { teamId: arg("team") } : {}),
      ...(arg("role") ? { roleId: arg("role") } : {}),
      ...(arg("owner") ? { ownerId: arg("owner") } : {}),
      ...(arg("persona") ? { persona: arg("persona") } : {}),
      ...(arg("fleet") ? { fleetId: arg("fleet") } : {}),
      ...(arg("member") ? { memberId: arg("member") } : {}),
    };
    const ttlSec = arg("ttl") ? Number(arg("ttl")) : RBAC_IDENTITY_LIMITS.DEFAULT_TTL_SEC;
    const token = signIdentity(principal, {
      secret,
      ttlSec,
      audience: arg("audience", null),
      issuer: arg("issuer", "facet"),
    });
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify({ token, principal: { kind: principal.kind, id: principal.id }, ttlSec }));
    } else {
      console.log(token);
    }
  } catch (e) {
    console.error(`sign failed: ${e.message}`);
    process.exit(2);
  }
  process.exit(0);
}

if (cmd === "verify") {
  const token = process.argv[3] || arg("token");
  const out = verifyIdentityToken(token, {
    secret,
    expectedAudience: cfg.expectedAudience,
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}

console.log("usage: rbac-identity.mjs <sign|verify|show>");
console.log("  sign --kind agent --id <id> [--team t] [--role r] [--fleet f] [--member m] [--ttl 900] [--audience aud]");
console.log("  verify <token>");
console.log("  show");