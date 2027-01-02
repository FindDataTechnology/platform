import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  DOMAIN_OWNER_SCHEMA,
  loadDomainOwnerRegistry,
  normalizeDomainOwnerRegistry,
  resolveAbilityOwner,
  unownedDomains,
} from "./ability-owner-registry.js";

test("normalize accepts object and string domain entries", () => {
  const result = normalizeDomainOwnerRegistry({
    schema: DOMAIN_OWNER_SCHEMA,
    domains: {
      "serious-text": { owner: "finddata/serious-text" },
      erp: "finddata/erp",
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.owners, {
    "serious-text": "finddata/serious-text",
    erp: "finddata/erp",
  });
});

test("normalize rejects wrong schema or missing owner", () => {
  const result = normalizeDomainOwnerRegistry({
    schema: "wrong",
    domains: { erp: { owner: "" }, ok: { owner: "finddata/ok" } },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("schema")));
  assert.ok(result.errors.some((e) => e.includes("domains.erp")));
});

test("resolveAbilityOwner prefers explicit manifest owner, then domain registry", () => {
  const registry = { owners: { "serious-text": "finddata/serious-text", platform: "finddata/platform" } };
  const override = resolveAbilityOwner({ domain: "platform", owner: "finddata/fd-knowledge" }, registry);
  assert.equal(override.owner, "finddata/fd-knowledge");
  assert.equal(override.source, "manifest");

  const fallback = resolveAbilityOwner({ domain: "serious-text" }, registry);
  assert.equal(fallback.owner, "finddata/serious-text");
  assert.equal(fallback.source, "domain_registry");
  assert.equal(fallback.explicit, false);

  const missing = resolveAbilityOwner({ domain: "unknown-domain" }, registry);
  assert.equal(missing.owner, null);
  assert.equal(missing.source, null);
});

test("unownedDomains only reports domains absent from the registry", () => {
  const registry = { "serious-text": "finddata/serious-text" };
  assert.deepEqual(unownedDomains(["serious-text", "erp", "erp", ""], registry), ["erp"]);
});

test("checked-in registry loads and covers every domain in the ability manifests", () => {
  const loaded = loadDomainOwnerRegistry();
  assert.equal(loaded.ok, true, loaded.errors.join("; "));
  assert.ok(Object.keys(loaded.owners).length >= 20);

  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const domains = new Set();
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".json")) {
        try {
          const doc = JSON.parse(fs.readFileSync(full, "utf8"));
          if (doc && doc.schema === "ability/1" && typeof doc.domain === "string" && doc.domain.trim()) {
            domains.add(doc.domain.trim());
          }
        } catch { /* ignore unrelated malformed JSON */ }
      }
    }
  };
  walk(path.join(root, "abilities"));
  walk(path.join(root, "docs/ability-portfolio/ability-manifests"));
  assert.deepEqual(unownedDomains([...domains], loaded), []);
});
