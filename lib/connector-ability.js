// ── Connector Ability provider registry ─────────────────────────────────────
//
// Connector is a FACET global versioned Ability (`connector`). The Ability owns
// the contract and the skill; the actual connection platform is a pluggable
// provider behind it. OpenConnector (`open-connector-mt`, Apache-2.0) is the
// default provider/runtime; no product line (Wanxing, Base, Facet, Tide, packs)
// owns the capability or reaches into provider credentials directly.
//
// This module is intentionally small: it names the provider contract, exposes
// provider status for the visible surface, and lets hosts select a provider via
// FACET_CONNECTOR_PROVIDER without rewriting callers. Existing connector
// modules (connector-credentials.js / connector-bindings.js / connector-grants.js
// / lib/connector-mediation.js) are the OpenConnector adapter implementation.

import { connectorOrigin } from "../connector-bindings.js";

export const CONNECTOR_ABILITY_ID = "connector";
export const CONNECTOR_ABILITY_VERSION = "1.0.0";
export const CONNECTOR_PROVIDER_CONTRACT = "facet-connector-provider/1";
export const DEFAULT_CONNECTOR_PROVIDER = "open-connector";

const OPEN_CONNECTOR_CAPABILITIES = Object.freeze([
  "credentials",
  "bindings",
  "grants",
  "mediated-mcp",
  "tenant-catalog",
  "multi-tenancy",
  "provider-onboarding",
]);

function createOpenConnectorProvider({ readOrigin = connectorOrigin } = {}) {
  const getOrigin = () => {
    try {
      return readOrigin() || null;
    } catch {
      return null;
    }
  };
  return Object.freeze({
    id: "open-connector",
    name: "OpenConnector",
    implementation: "open-connector-mt",
    license: "Apache-2.0",
    upstream: "https://github.com/oomol-lab/open-connector",
    contract: CONNECTOR_PROVIDER_CONTRACT,
    capabilities: OPEN_CONNECTOR_CAPABILITIES,
    credentialRef: "connector",
    getOrigin,
    getStatus() {
      const origin = getOrigin();
      return {
        configured: Boolean(origin),
        origin,
        mcpEndpoint: origin ? `${origin}/mcp` : null,
        credentialRef: "connector",
      };
    },
  });
}

const defaultProvider = createOpenConnectorProvider();
const providerRegistry = new Map([[defaultProvider.id, defaultProvider]]);

/** Register a connector provider implementation (used by hosts/tests). */
export function registerConnectorProvider(provider) {
  if (!provider || typeof provider.id !== "string" || !provider.id.trim()) {
    throw new TypeError("connector provider requires a non-empty id");
  }
  if (provider.contract !== CONNECTOR_PROVIDER_CONTRACT) {
    throw new TypeError(`connector provider must declare contract ${CONNECTOR_PROVIDER_CONTRACT}`);
  }
  providerRegistry.set(provider.id.trim(), provider);
  return provider;
}

/** Resolve a provider by id; defaults to FACET_CONNECTOR_PROVIDER or open-connector. */
export function getConnectorProvider(id = process.env.FACET_CONNECTOR_PROVIDER || DEFAULT_CONNECTOR_PROVIDER) {
  const provider = providerRegistry.get(String(id || "").trim());
  if (!provider) {
    const err = new Error(`unknown connector provider '${id}'`);
    err.code = "CONNECTOR_PROVIDER_UNKNOWN";
    throw err;
  }
  return provider;
}

function providerSummary(provider) {
  return {
    id: provider.id,
    name: provider.name,
    implementation: provider.implementation,
    license: provider.license,
    upstream: provider.upstream,
    contract: provider.contract,
    capabilities: [...(provider.capabilities || [])],
    default: provider.id === DEFAULT_CONNECTOR_PROVIDER,
    ...provider.getStatus(),
  };
}

/** JSON-safe view of every registered connector provider. */
export function listConnectorProviders() {
  return [...providerRegistry.values()].map(providerSummary);
}

/**
 * Read-only descriptor for the `connector` Ability visible surface.
 * No credentials or tokens are included; `origin` is deployment configuration
 * already exposed by the connection-center routes.
 */
export function connectorAbilityDescriptor({ providerId = process.env.FACET_CONNECTOR_PROVIDER || DEFAULT_CONNECTOR_PROVIDER } = {}) {
  const selected = getConnectorProvider(providerId);
  const summary = providerSummary(selected);
  return {
    schema: "connector-ability/1",
    abilityId: CONNECTOR_ABILITY_ID,
    version: CONNECTOR_ABILITY_VERSION,
    providerContract: CONNECTOR_PROVIDER_CONTRACT,
    defaultProvider: DEFAULT_CONNECTOR_PROVIDER,
    selectedProvider: selected.id,
    status: summary,
    providers: listConnectorProviders(),
  };
}