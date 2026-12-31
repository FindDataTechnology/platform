/**
 * Provider registry — `widget type → view builder`.
 *
 * The six provider types ship registered by default (`src/workbench/providers.mjs`).
 * A host that adds a seventh type registers it here; a widget whose type is not
 * registered renders as `unsupported` in `<Workbench>` (never silently dropped).
 */

import { PROVIDER_TYPES, providerView } from "../workbench/providers.mjs";

export type ProviderContext = {
  widget: Record<string, unknown>;
  data?: unknown;
  state?: { loading?: boolean; error?: unknown; empty?: unknown } | null;
  sources?: readonly string[];
};

export type ProviderView = { type: string; status: "loading" | "empty" | "error" | "ready"; [key: string]: unknown };
export type ProviderFn = (context: ProviderContext) => ProviderView | null;

const registry = new Map<string, ProviderFn>();

for (const type of PROVIDER_TYPES) {
  registry.set(type, (context) => providerView(type, context) as ProviderView | null);
}

export function registerProvider(type: string, provider: ProviderFn): void {
  if (!type) throw new Error("registerProvider: type is required");
  registry.set(type, provider);
}

export function unregisterProvider(type: string): boolean {
  return registry.delete(type);
}

export function getProvider(type: string): ProviderFn | null {
  return registry.get(type) ?? null;
}

export function listProviders(): string[] {
  return [...registry.keys()];
}

export function hasProvider(type: string): boolean {
  return registry.has(type);
}

/** Isolated registry (tests / embedded hosts that do not want the global one). */
export function createProviderRegistry(providers: Record<string, ProviderFn> = {}) {
  const map = new Map<string, ProviderFn>();
  for (const type of PROVIDER_TYPES) map.set(type, (context) => providerView(type, context) as ProviderView | null);
  for (const [type, fn] of Object.entries(providers)) map.set(type, fn);
  return {
    get: (type: string) => map.get(type) ?? null,
    has: (type: string) => map.has(type),
    list: () => [...map.keys()],
    register: (type: string, fn: ProviderFn) => void map.set(type, fn),
  };
}
