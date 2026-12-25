#!/usr/bin/env node
// Seed RBAC role policies into a running Facet from its service manifests.
//
//   RBAC_ENTRY_ISSUER_TOKEN=... node scripts/rbac-policy-seed.mjs \
//       --base https://facet.finddatatech.cloud --services acp-chat,facet-host
//
// The script mints a short-lived admin agent credential through the entry issuer
// endpoint, then creates every missing service policy template returned by
// `rbac-onboarding plan`. Existing non-revoked policy ids are left untouched so
// repeated runs are idempotent and never resurrect a revoked policy.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const BASE = argValue("--base", "http://127.0.0.1:8080").replace(/\/+$/, "");
const SERVICES = argValue("--services", "acp-chat").split(",").map((s) => s.trim()).filter(Boolean);
const DRY_RUN = args.includes("--dry-run");
const ISSUER_TOKEN = process.env.RBAC_ENTRY_ISSUER_TOKEN || "";
if (!ISSUER_TOKEN) {
  console.error("RBAC_ENTRY_ISSUER_TOKEN is required (do not pass it as a CLI argument)");
  process.exit(2);
}

function planFor(service) {
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", service, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return JSON.parse(out);
}

async function mintAdminToken() {
  const res = await fetch(`${BASE}/api/rbac/identity/sign`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-rbac-issuer-token": ISSUER_TOKEN },
    body: JSON.stringify({ principal: { kind: "agent", id: "rbac-policy-seed", roleId: "admin" }, ttlSec: 600 }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.token) throw new Error(`sign failed: ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
  return body.token;
}

async function main() {
  const token = await mintAdminToken();
  const headers = { "content-type": "application/json", "x-rbac-identity": token };
  const listRes = await fetch(`${BASE}/api/rbac/policies`, { headers });
  const listBody = await listRes.json().catch(() => ({}));
  if (!listRes.ok) throw new Error(`list policies failed: ${listRes.status} ${JSON.stringify(listBody).slice(0, 200)}`);
  const active = new Set((listBody.policies || []).filter((p) => !p.revokedAt).map((p) => p.id));
  let added = 0;
  let present = 0;
  let failed = 0;
  for (const service of SERVICES) {
    const plan = planFor(service);
    for (const tpl of plan.policyTemplates || []) {
      if (active.has(tpl.id)) {
        present++;
        continue;
      }
      if (DRY_RUN) {
        added++;
        continue;
      }
      const body = {
        id: tpl.id,
        principal: tpl.principal,
        resource: tpl.resource,
        actions: tpl.actions,
        effect: tpl.effect || "allow",
        mode: "enforce",
        note: tpl.title || tpl.id,
      };
      const res = await fetch(`${BASE}/api/rbac/policies`, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) {
        failed++;
        const text = await res.text().catch(() => "");
        console.error(`FAILED ${tpl.id}: ${res.status} ${text.slice(0, 160)}`);
        continue;
      }
      active.add(tpl.id);
      added++;
    }
  }
  console.log(`RBAC_POLICY_SEED ${DRY_RUN ? "dry-run " : ""}services=${SERVICES.join(",")} added=${added} present=${present} failed=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`RBAC_POLICY_SEED_ERROR ${e.message}`);
  process.exit(1);
});