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

/** @deprecated Kernel provider fallback chain (reference only). Use host's lib/credential-resolve.js instead. */
export declare function createEconomicRoute(options?: {
  provider?: unknown;
  sources?: Record<string, unknown>;
}): {
  available: boolean;
  resolve(request?: unknown): unknown;
  meter(usage: unknown, scope?: unknown): unknown;
  providerPlug(spec: unknown): unknown;
};

export declare const SUBSTRATE_ROUTES: Readonly<Record<"harness" | "capability" | "memory" | "economic" | "session", string>>;
export declare function kernelCapabilities(): Record<string, { ok: boolean; degraded?: boolean; reason?: string; harnesses?: string[] }>;
export declare function kernelSummary(): { ok: boolean; routes: Record<string, boolean>; missing: string[]; degraded?: Record<string, string> };

export interface SessionInfo {
  name: string;
  capabilities: Record<string, boolean>;
  /** Which tier of the credential chain served the session — never the secret or endpoint. */
  provider: { kind: string; api: string; model: string | null };
}

export interface Session {
  turn(text: string, options?: { sessionId?: string } & Record<string, unknown>): Promise<{ text: string; stopReason: string; usage?: unknown }>;
  stop(): Promise<void>;
  info(): SessionInfo;
}

export declare function createSession(options: {
  harness: ReturnType<typeof createHarnessRegistry>;
  key: string;
  spawnSpec: Record<string, unknown>;
  provider?: Record<string, unknown> | null;
  sources?: Record<string, unknown>;
  economicRoute?: unknown;
  /** Host transport seam for runtime-spawning harnesses (dsh): `({args, cwd, env}) => client`. */
  clientFactory?: Function | null;
  sessionId?: string;
}): Session;
export declare function createSessionFromAdapters(options: {
  adapters: Record<string, (options?: unknown) => HarnessAdapter>;
  key: string;
  spawnSpec: Record<string, unknown>;
  provider?: Record<string, unknown> | null;
  sources?: Record<string, unknown>;
  economicRoute?: unknown;
  clientFactory?: Function | null;
  sessionId?: string;
}): Session;
export declare function resolveProviderEnv(options?: {
  provider?: Record<string, unknown> | null;
  sources?: Record<string, unknown>;
  economicRoute?: unknown;
}): { kind: string; credential: Record<string, unknown>; env: Record<string, string> };
export declare function providerEnv(provider: Record<string, unknown>): Record<string, string>;

/** Built-in dsh harness: the kernel ships the profile and the turn adapter; the host ships the transport. */
export declare const DSH_PROFILE_BUNDLE: "@deepseek-ai/dsh-sdk-minimal";
export declare const DSH_DEFAULT_PROFILE: string;
export declare const DSH_DEFAULT_PROVIDER: string;
export declare const DSH_PROFILE_SOURCE: string;
export declare function materializeDshProfile(options?: {
  home: string;
  name?: string;
  modulesDir?: string | null;
  force?: boolean;
}): { profile: string; home: string; profileDir: string; moduleDir: string | null };
export declare class DshSessionAdapter {
  name: "dsh";
  activeTurns: number;
  constructor(options: { key?: string; spawnSpec: Record<string, unknown>; clientFactory: Function; log?: object; turnTimeoutMs?: number });
  start(options?: unknown): Promise<unknown>;
  turn(sessionId: string, input: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  stop(): Promise<void>;
  pid(): number | null;
  capabilities(): Record<string, boolean>;
}
export declare function createDshAdapterFactory(options?: {
  clientFactory?: Function | null;
  log?: object;
  turnTimeoutMs?: number;
}): (options?: Record<string, unknown>) => DshSessionAdapter;

/** The executable turn contract both built-in harnesses are held to. */
export declare function assertTurnContract(contract: {
  session: Session;
  adapter: { pid(): number | null; activeTurns?: number };
  key: string;
  prompt?: string;
  expectText: string;
  observe?: Function;
}): Promise<{ text: string; stopReason: string }>;

export declare function createKernel(options?: {
  adapters?: Record<string, (options?: unknown) => HarnessAdapter>;
  memoryClient?: unknown;
  economicProvider?: unknown;
  credentialSources?: Record<string, unknown>;
  /** Registers the built-in dsh harness under "dsh" (an explicit adapters.dsh wins). */
  dshClientFactory?: Function | null;
}): {
  harness: ReturnType<typeof createHarnessRegistry>;
  capability: unknown;
  memory: MemoryRoute;
  economic: ReturnType<typeof createEconomicRoute>;
  session: {
    createSession(options: Omit<Parameters<typeof createSession>[0], "harness">): Session;
    createSessionFromAdapters(options: Omit<Parameters<typeof createSessionFromAdapters>[0], "adapters">): Session;
    materializeDshProfile: typeof materializeDshProfile;
  };
};
