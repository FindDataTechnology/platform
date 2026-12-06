// Type declarations for @finddatatechnology/facet-kernel.
// Hand-maintained; keep in sync with src/*.js. Zero runtime impact.

export type AdapterCapability =
  | "liveModel"
  | "cancel"
  | "stream"
  | "perSessionPreset"
  | "cohost"
  | "asks";

export interface HarnessAdapter {
  name?: string;
  start(options?: unknown): Promise<unknown>;
  turn(sessionId: string, input: unknown, options?: unknown): Promise<unknown>;
  stop(sessionId?: string): Promise<void>;
  pid(): number;
  capabilities(): Record<string, boolean>;
  request?(method: string, params?: unknown): Promise<unknown>;
}

export declare const ADAPTER_CAPABILITIES: readonly AdapterCapability[];
export declare function unsupportedCapability(adapterName: string, capability: string): Error;
export declare function coldStartFailure(adapterName: string, cause: unknown): Error;
export declare function assertAdapter<T extends Partial<HarnessAdapter>>(
  adapter: T,
  options?: { name?: string },
): HarnessAdapter;
export declare function adapterRequest(adapter: HarnessAdapter, method: string, params?: unknown): Promise<unknown>;
export declare function unsupportedHarness(name: string): Error;
export declare function createHarnessRegistry(options?: {
  adapters?: Record<string, (options?: unknown) => HarnessAdapter>;
}): {
  names(): string[];
  register(name: string, factory: (options?: unknown) => HarnessAdapter): void;
  create(name: string, options?: unknown): HarnessAdapter;
};

export declare function slugFromName(name: string): string;
export declare function skillDirectoryName(name: string): string;
export declare function packIdFromName(name: string, fallback?: string): string;
export declare function resolvePackId(name: string, explicit?: string): string;
export interface PackFacts {
  name: string;
  id: string;
  skills: string[];
}
export declare function validatePackManifest(manifest: unknown): PackFacts;

export interface MemoryRoute {
  available: boolean;
  read(input?: { q?: string }): Promise<unknown>;
  write(entry?: { title?: string; body?: string; type?: string; tags?: string[] }): Promise<unknown>;
  mutate(entry?: { path?: string; op?: string; tier?: string; tags?: string[]; origin?: string }): Promise<unknown>;
  injectFor(...args: unknown[]): Promise<unknown>;
  importFrom(...args: unknown[]): Promise<unknown>;
}
export declare function createMemoryRoute(client?: unknown): MemoryRoute;
export declare function createHttpMemoryRoute(options?: {
  baseUrl?: string;
  token?: string;
  project?: string;
}): MemoryRoute;

export declare const CREDENTIAL_RESOLUTION_ORDER: readonly string[];
export declare function resolveCredential(
  request?: { credential?: unknown } | null,
  sources?: Record<string, unknown>,
): { kind: string; credential: unknown };
export declare function createEconomicRoute(options?: {
  provider?: unknown;
  sources?: Record<string, unknown>;
}): {
  available: boolean;
  resolve(request?: unknown): unknown;
  meter(usage: unknown, scope?: unknown): unknown;
  providerPlug(spec: unknown): unknown;
};

export declare const SUBSTRATE_ROUTES: Readonly<Record<"harness" | "capability" | "memory" | "economic", string>>;
export declare function kernelCapabilities(): Record<string, { ok: boolean }>;
export declare function kernelSummary(): { ok: boolean; routes: Record<string, boolean>; missing: string[] };
export declare function createKernel(options?: {
  adapters?: Record<string, (options?: unknown) => HarnessAdapter>;
  memoryClient?: unknown;
  economicProvider?: unknown;
  credentialSources?: Record<string, unknown>;
}): {
  harness: ReturnType<typeof createHarnessRegistry>;
  capability: unknown;
  memory: MemoryRoute;
  economic: ReturnType<typeof createEconomicRoute>;
};
