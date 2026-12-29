#!/usr/bin/env node
// Seed RBAC role policies into a running Facet from its service manifests.
//
//   RBAC_ENTRY_ISSUER_TOKEN=... node scripts/rbac-policy-seed.mjs \
//       --base https://facet.finddatatech.cloud --services acp-chat,facet-host
//   RBAC_ENTRY_ISSUER_TOKEN=... node scripts/rbac-policy-seed.mjs \
//       --base https://facet.finddatatech.cloud --services ability --team finddata [--reconcile]
//
// The script mints a short-lived admin agent credential through the entry issuer
// endpoint, then creates every missing service policy template returned by
// `rbac-onboarding plan`.
//
// --team <teamId>:
//   The RBAC policy store requires role principals to be team-scoped
//   (`<teamId>:<roleId>` plus request-body teamId) and validates that the role
//   declaration stays within its team grant. With --team the script first
//   ensures one team policy `team-<teamId>-<service>` (resource api:<service>/*,
//   actions = union of the service policy templates) and then creates/updates
//   role policies with the team prefix.
//
// --reconcile:
//   Existing non-revoked policy ids are otherwise left untouched (idempotent,
//   never resurrect a revoked policy). With --reconcile, a live policy whose
//   definition drifted from the current template (principal / resource /
//   actions / effect / mode) is updated in place via POST upsert.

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
const TEAM = String(argValue("--team", "") || "").trim();
const DRY_RUN = args.includes("--dry-run");
const RECONCILE = args.includes("--reconcile");
const ISSUER_TOKEN = process.env.RBAC_ENTRY_ISSUER_TOKEN || "";
if (!ISSUER_TOKEN) {
  console.error("RBAC_ENTRY_ISSUER_TOKEN is required (do not pass it as a CLI argument)");
  process.exit(2);
}
if (args.includes("--team") && !TEAM) {
  console.error("--team requires a non-empty team id");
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

function roleIdOf(template) {
  if (template.role) return String(template.role);
  const id = String(template.principal?.id ?? "");
  const idx = id.indexOf(":");
  return idx >= 0 ? id.slice(idx + 1) : id;
}

/** Shape a policy template for POST /api/rbac/policies (team-scoped when TEAM is set). */
function shapePolicy(template) {
  const base = {
    id: template.id,
    principal: template.principal,
    resource: template.resource,
    actions: template.actions,
    effect: template.effect || "allow",
    mode: template.mode || "enforce",
    note: template.note || template.title || template.id,
  };
  if (!TEAM || base.principal?.kind !== "role") return base;
  return {
    ...base,
    principal: { kind: "role", id: `${TEAM}:${roleIdOf(template)}` },
    teamId: TEAM,
  };
}

function teamPolicyFor(service, templates) {
  if (!TEAM) return null;
  const actions = [...new Set((templates || []).flatMap((t) => (Array.isArray(t.actions) ? t.actions : [])))].sort();
  return {
    id: `team-${TEAM}-${service}`,
    principal: { kind: "team", id: TEAM },
    resource: `api:${service}/*`,
    actions: actions.length ? actions : ["call"],
    effect: "allow",
    mode: "enforce",
    note: `${TEAM} 团队：${service} 服务授权（岗位策略再收窄）`,
  };
}

function sameSet(a, b) {
  const x = [...new Set(a || [])].map(String).sort();
  const y = [...new Set(b || [])].map(String).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function drifted(existing, wanted) {
  if (!existing) return false;
  return existing.principal?.kind !== wanted.principal?.kind
    || existing.principal?.id !== wanted.principal?.id
    || existing.resource !== wanted.resource
    || !sameSet(existing.actions, wanted.actions)
    || (existing.effect || "allow") !== (wanted.effect || "allow")
    || (existing.mode || "enforce") !== (wanted.mode || "enforce");
}

async function main() {
  const token = await mintAdminToken();
  const headers = { "content-type": "application/json", "x-rbac-identity": token };
  const listRes = await fetch(`${BASE}/api/rbac/policies`, { headers });
  const listBody = await listRes.json().catch(() => ({}));
  if (!listRes.ok) throw new Error(`list policies failed: ${listRes.status} ${JSON.stringify(listBody).slice(0, 200)}`);
  const liveById = new Map((listBody.policies || []).filter((p) => !p.revokedAt).map((p) => [p.id, p]));
  const stats = { added: 0, present: 0, updated: 0, failed: 0 };

  async function ensurePolicy(policy) {
    const existing = liveById.get(policy.id);
    if (existing) {
      if (!RECONCILE || !drifted(existing, policy)) {
        stats.present++;
        return;
      }
      if (!DRY_RUN) {
        const res = await fetch(`${BASE}/api/rbac/policies`, { method: "POST", headers, body: JSON.stringify(policy) });
        if (!res.ok) {
          stats.failed++;
          const text = await res.text().catch(() => "");
          console.error(`FAILED ${policy.id}: ${res.status} ${text.slice(0, 160)}`);
          return;
        }
        liveById.set(policy.id, { ...existing, ...policy });
      }
      stats.updated++;
      return;
    }
    if (!DRY_RUN) {
      const res = await fetch(`${BASE}/api/rbac/policies`, { method: "POST", headers, body: JSON.stringify(policy) });
      if (!res.ok) {
        stats.failed++;
        const text = await res.text().catch(() => "");
        console.error(`FAILED ${policy.id}: ${res.status} ${text.slice(0, 160)}${/ROLE_TEAM_REQUIRED/.test(text) ? "（岗位策略需要团队前缀，请加 --team <teamId>）" : ""}`);
        return;
      }
      liveById.set(policy.id, { ...policy });
    }
    stats.added++;
  }

  for (const service of SERVICES) {
    const plan = planFor(service);
    const templates = plan.policyTemplates || [];
    // Team grant must exist before role declarations so validation can pass.
    const teamPolicy = teamPolicyFor(service, templates);
    if (teamPolicy) await ensurePolicy(teamPolicy);
    for (const tpl of templates) await ensurePolicy(shapePolicy(tpl));
  }
  console.log(`RBAC_POLICY_SEED ${DRY_RUN ? "dry-run " : ""}services=${SERVICES.join(",")}${TEAM ? ` team=${TEAM}` : ""}${RECONCILE ? " reconcile" : ""} added=${stats.added} present=${stats.present} updated=${stats.updated} failed=${stats.failed}`);
  if (stats.failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`RBAC_POLICY_SEED_ERROR ${e.message}`);
  process.exit(1);
});