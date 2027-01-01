// Type declarations for @finddatatechnology/facet-kernel.
// Hand-maintained; keep in sync with src/*.js. Zero runtime impact.

export type AdapterCapability =
  | "liveModel"
  | "cancel"
  | "stream"
  | "perSessionPreset"
  | "cohost"
  | "asks"
  | "resume"
  | "reset"
  | "sessionLayer";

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

export declare const SUBSTRATE_ROUTES: Readonly<Record<"harness" | "capability" | "memory" | "economic" | "work" | "session", string>>;
export declare function kernelCapabilities(): Record<string, { ok: boolean; degraded?: boolean; reason?: string; harnesses?: string[] }>;
export declare function kernelSummary(): { ok: boolean; routes: Record<string, boolean>; missing: string[]; degraded?: Record<string, string> };

export interface SessionInfo {
  name: string;
  capabilities: Record<string, boolean>;
  /** Which tier of the credential chain served the session — never the secret or endpoint. */
  provider: { kind: string; api: string; model: string | null };
}

/** One recorded turn (conversation-editor-replay): the fork cut line. */
export interface SessionTurnRecord {
  turnId: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}

/** `agent-fork-lineage`'s vocabulary, reused verbatim: where a fork came from. */
export interface SessionLineage {
  forkedFrom: { sessionId: string; turnId: string };
}

/** A turn in the conversation-contract shape a host renders directly. */
export type ForkTurn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; blocks: Array<{ kind: "text"; text: string }>; streaming: false };

export interface ForkSuccess {
  session: Session;
  /** Turns strictly BEFORE the fork point — never the edited turn itself. */
  historyPrefix: SessionTurnRecord[];
  lineage: SessionLineage;
  /** The user turn the fork edits (prefill) and the reply it replaces. */
  forkedTurn: { turnId: string; text: string };
  original: { turnId: string; text: string } | null;
}

/** An adapter that cannot inject a history prefix says so — it never returns
 *  an empty session (spec: kernel 层 fork 契约). */
export interface ForkUnsupported {
  ok: false;
  reason: "history_injection_not_supported" | "adapter_fork_failed";
  capability?: string;
  detail?: string;
}

export interface Session {
  turn(text: string, options?: { sessionId?: string } & Record<string, unknown>): Promise<{ text: string; stopReason: string; usage?: unknown; turnId: string }>;
  stop(): Promise<void>;
  info(): SessionInfo;
  getHistory(): SessionTurnRecord[];
  /** Null on a root session; the fork's own lineage on a forked handle. */
  getLineage(): SessionLineage | null;
  /** `forkSession(turnId)` or the kernel-level `forkSession(sessionId, turnId)`. */
  forkSession(turnId: string, options?: { sessionId?: string }): Promise<ForkSuccess | ForkUnsupported>;
  forkSession(sessionId: string, turnId: string, options?: { sessionId?: string }): Promise<ForkSuccess | ForkUnsupported>;
}

/** The `POST /api/session/:id/fork` body. */
export declare function projectForkResult(input: { sessionId: string; result: ForkSuccess }): {
  id: string;
  lineage: SessionLineage;
  turns: ForkTurn[];
  forkedTurn: { turnId: string; text: string } | null;
  original: { turnId: string; text: string } | null;
};
export declare function projectForkTurns(entries: SessionTurnRecord[] | null): ForkTurn[];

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
  acpAdapterFactory?: Function | null;
  workStore?: WorkStore;
  workSpace?: string;
  workHolder?: string;
  workExecutors?: WorkExecutor[];
  workLedger?: { append(row: Record<string, unknown>): unknown };
  workJudge?: ((rubric: unknown, evidence: unknown) => boolean) | null;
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
  work: WorkEngine;
};

// ── work route (facet-work-route) ────────────────────────────────────────────

export type WorkState =
  | "pending"
  | "leased"
  | "working"
  | "produced"
  | "committed"
  | "predicate_failed"
  | "abandoned"
  | "not_executed";

export type NotExecutedReason =
  | "when_false"
  | "when_unknown"
  | "guard_false"
  | "guard_unsettled"
  | "upstream_not_executed"
  | "no_executor"
  | "expired";

export type EvidenceKind =
  | "artifact-exists"
  | "command-succeeds"
  | "output-contains"
  | "file-contains"
  | "exit-code"
  | "llm-judged";

export interface AcceptanceCriterion {
  id: string;
  kind: EvidenceKind;
  target?: string;
  expect?: string | number;
  rubric?: string;
}

export type Cadence =
  | { kind: "cron"; expr: string; tz: string; maxRuns: number | null; missPolicy: "skip" | "catchUpOnce"; toleranceMs: number | null; paused: boolean }
  | { kind: "at"; at: string; maxRuns: number | null; missPolicy: "skip"; toleranceMs: null; paused: boolean }
  | { kind: "every"; every: { number: number; unit: "minute" | "hour" | "day" | "week" }; anchor: string; stepMs: number; maxRuns: number | null; missPolicy: "skip" | "catchUpOnce"; toleranceMs: number | null; paused: boolean };

export interface RunCard {
  schema?: "run-card/1";
  id?: string;
  title?: string;
  input: { prompt: string; arguments?: Record<string, unknown> };
  requires?: { capabilities?: string[]; kinds?: Array<"tool" | "harness"> } | string[];
  acceptance: AcceptanceCriterion[];
  budget?: Record<string, unknown>;
  deadline: { seconds_max: number };
  allowed_harnesses?: string[];
  abilityRefs?: Array<string | { id: string; range?: string; channel?: string }>;
  space?: string;
  workbench?: string;
  cadence?: unknown;
}

export interface WorkTask {
  id: string;
  space: string;
  card: RunCard;
  acceptance: AcceptanceCriterion[];
  state: WorkState;
  cadence: Cadence | null;
  nextAt: string | null;
  nextRun: string | null;
  createdAt: string;
  updatedAt: number;
  runs: number;
  lastRunAt: string | null;
  lastRunState: WorkState | null;
  stateReason: string | null;
  paused: boolean;
  missedTotal?: number;
}

export interface WorkStore {
  backend: "postgres" | "sqlite" | "jsonl" | "memory";
  path: string | null;
  putTask(task: WorkTask): void;
  getTask(id: string): WorkTask | null;
  listTasks(space: string): WorkTask[];
  /** Every space that holds at least one card (lane inventory). */
  listSpaces(): string[];
  /** All leases of one kind; `tick` keys are `<space>` (local) or `node:<id>:<space>`. */
  listLeases(kind: "task" | "tick"): Array<{ kind: string; key: string; holder: string; expiresAt: number; generation: number }>;
  deleteTask(id: string): boolean;
  getLease(kind: "task" | "tick", key: string): unknown;
  acquireLease(input: { kind: "task" | "tick"; key: string; holder: string; ttlMs: number; now: number }): { ok: boolean; code?: string; lease?: unknown };
  renewLease(input: { kind: "task" | "tick"; key: string; holder: string; ttlMs: number; now: number }): { ok: boolean; code?: string; lease?: unknown };
  releaseLease(input: { kind: "task" | "tick"; key: string; holder: string }): boolean;
  append(kind: "run" | "evidence" | "settlement" | "ledger" | "missed", row: Record<string, unknown>): number;
  listRecords(kind: string, options?: { taskId?: string | null }): Array<Record<string, unknown>>;
  close(): void;
}

export interface WorkExecutor {
  name: string;
  kind: "tool" | "harness";
  capabilities: string[];
  execute(task: WorkTask, lease: unknown): Promise<Record<string, unknown>>;
}

export interface WorkEngine {
  space: string;
  holder: string;
  store: WorkStore;
  executors: { register(executor: WorkExecutor): WorkExecutor; names(): string[]; match(input?: { kinds?: string[]; capabilities?: string[] }): WorkExecutor[] };
  ledger: { append(row: Record<string, unknown>): unknown };
  declare(card: RunCard, options?: { now?: number | Date | string; id?: string }): WorkTask;
  get(id: string, options?: { now?: number }): WorkTask | null;
  list(options?: { space?: string }): WorkTask[];
  transition(id: string, state: WorkState, options?: { now?: number; reason?: string; evidence?: unknown }): WorkTask;
  pause(id: string): WorkTask | null;
  resume(id: string, options?: { now?: number }): WorkTask | null;
  cancel(id: string, options?: { now?: number }): WorkTask | null;
  delete(id: string): boolean;
  runNow(id: string, options?: { now?: number; catchUp?: boolean }): Promise<Record<string, unknown>>;
  complete(id: string, options?: { evidence?: unknown; now?: number }): Promise<Record<string, unknown>>;
  tick(now?: number | Date | string): Promise<{
    ok: boolean;
    code?: string;
    holder?: string | null;
    triggers: Array<{ taskId: string; at: string; catchUp: boolean; missed: number }>;
    settled: Array<Record<string, unknown>>;
    skipped: Array<Record<string, unknown>>;
  }>;
  /** Lane health: pending/due/dead-window per space, who serves it, problems. */
  audit(options?: { now?: number | Date | string; spaces?: string[] | null }): {
    ok: boolean;
    now: string;
    node: string | null;
    spaces: Array<{
      space: string;
      served: boolean;
      servedBy: string[];
      pending: number;
      due: number;
      dead: number;
      working: number;
      failed: number;
      abandoned: number;
      nextAt: string | null;
      deadIds: string[];
      problems: Array<"pending_without_window" | "unserved_space">;
    }>;
    problems: unknown[];
  };
  summary(): Record<string, unknown>;
  close(): void;
}

export declare const WORK_STATES: readonly WorkState[];
export declare const NOT_EXECUTED_REASONS: readonly NotExecutedReason[];
export declare const EVIDENCE_KINDS: readonly EvidenceKind[];
export declare function createWorkStore(options?: { dir?: string; file?: string; backend?: "auto" | "sqlite" | "jsonl" | "memory" }): WorkStore;
export declare function createWorkEngine(options?: {
  store?: WorkStore;
  space?: string;
  /** Extra lanes this engine also serves (one worker per product line). */
  spaces?: string[];
  holder?: string;
  executors?: WorkExecutor[] | WorkEngine["executors"];
  ledger?: { append(row: Record<string, unknown>): unknown };
  judge?: ((rubric: unknown, evidence: unknown) => boolean) | null;
  tickTtlMs?: number;
  taskTtlMs?: number;
}): WorkEngine;
export declare function createExecutorRegistry(options?: { executors?: WorkExecutor[] }): WorkEngine["executors"];
export declare function createToolExecutor(options?: { name?: string; capabilities?: string[]; endpoint: string; toolName: string; fetchImpl?: typeof fetch; timeoutMs?: number; headers?: Record<string, string> }): WorkExecutor;
export declare function createHarnessExecutor(options?: { name?: string; capabilities?: string[]; harnessRegistry: unknown; harnessName?: string; options?: unknown }): WorkExecutor;
export declare function createSessionHarnessExecutor(options?: { openSession: (task: unknown) => unknown | Promise<unknown>; name?: string; capabilities?: string[] }): WorkExecutor;
export declare function assertExecutor(executor: unknown, options?: { name?: string }): WorkExecutor;
export declare function parseCadence(input: unknown): Cadence;
export declare function nextOccurrence(cadence: Cadence | null, afterMs: number | Date | string): number | null;
export declare function occurrencesBetween(cadence: Cadence, afterMs: number | Date | string, untilMs: number | Date | string, cap?: number): { count: number; capped: boolean };
export declare function dispatch(requires: unknown, listingsSnapshot: unknown, allowedHarnesses?: string[] | null): Array<{ id: string; type: string; harness: string | null; score: number }>;
export declare function evaluateEvidence(acceptance: AcceptanceCriterion[], evidence: unknown, options?: { judge?: ((rubric: unknown, evidence: unknown) => boolean) | null }): {
  outcome: "pass" | "fail" | "unknown";
  items: Array<{ id: string; kind: string; outcome: "pass" | "fail" | "unknown"; reason?: string }>;
  failed: Array<{ id: string }>;
  unknown: Array<{ id: string }>;
};
export declare function validateRunCard(card: unknown): RunCard;