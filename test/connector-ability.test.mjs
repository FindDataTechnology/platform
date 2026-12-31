import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import {
  CONNECTOR_ABILITY_ID,
  CONNECTOR_PROVIDER_CONTRACT,
  DEFAULT_CONNECTOR_PROVIDER,
  connectorAbilityDescriptor,
  getConnectorProvider,
  listConnectorProviders,
  registerConnectorProvider,
} from "../lib/connector-ability.js";

const manifestUrl = new URL("../abilities/connector/connector.json", import.meta.url);
const manifest = JSON.parse(readFileSync(fileURLToPath(manifestUrl), "utf8"));

test("connector ability manifest is valid ability/1 and owns the contract + skill", () => {
  const verdict = validateAbilityManifest(manifest);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.errors));
  assert.equal(manifest.id, CONNECTOR_ABILITY_ID);
  assert.equal(manifest.owner, "finddata/facet");
  assert.equal(manifest.domain, "facet");
  assert.ok(manifest.skills.some((skill) => skill.name === "connector" && skill.content.includes("OpenConnector")));
  assert.ok(manifest.contract.boundary.includes("Apache-2.0"));
});

test("connector ability defaults to OpenConnector provider with contract status", () => {
  assert.equal(DEFAULT_CONNECTOR_PROVIDER, "open-connector");
  const descriptor = connectorAbilityDescriptor({ providerId: "open-connector" });
  assert.equal(descriptor.schema, "connector-ability/1");
  assert.equal(descriptor.abilityId, CONNECTOR_ABILITY_ID);
  assert.equal(descriptor.providerContract, CONNECTOR_PROVIDER_CONTRACT);
  assert.equal(descriptor.selectedProvider, "open-connector");
  assert.equal(descriptor.status.id, "open-connector");
  assert.equal(descriptor.status.implementation, "open-connector-mt");
  assert.equal(descriptor.status.license, "Apache-2.0");
  assert.equal(typeof descriptor.status.configured, "boolean");
  assert.equal(descriptor.providers.length >= 1, true);
  assert.equal(typeof descriptor.status.origin === "string" || descriptor.status.origin === null, true);
});

test("unknown provider fails closed and custom providers can plug in without changing the ability", () => {
  assert.throws(
    () => getConnectorProvider("missing-provider"),
    (err) => err?.code === "CONNECTOR_PROVIDER_UNKNOWN",
  );
  registerConnectorProvider({
    id: "test-provider",
    name: "Test Provider",
    implementation: "test-impl",
    license: "Apache-2.0",
    upstream: "https://example.invalid/test",
    contract: CONNECTOR_PROVIDER_CONTRACT,
    capabilities: ["credentials"],
    getStatus() {
      return { configured: false, origin: null, mcpEndpoint: null, credentialRef: "connector" };
    },
  });
  const providers = listConnectorProviders();
  assert.ok(providers.some((provider) => provider.id === "open-connector" && provider.default === true));
  assert.ok(providers.some((provider) => provider.id === "test-provider" && provider.default === false));
  const descriptor = connectorAbilityDescriptor({ providerId: "test-provider" });
  assert.equal(descriptor.selectedProvider, "test-provider");
  assert.equal(descriptor.status.configured, false);
});