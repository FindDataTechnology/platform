// Console view-model types (add-pack-console).
//
// The wire shape the platform's `GET /api/fleets/:id/console` returns. Both
// hosts (the 壹座 page and the facet share page) read this same object — the
// surface cut already happened server-side, so a host never has to decide what
// it is allowed to show.
//
// `data` is intentionally `unknown` per block: each block renderer narrows its
// own shape. That keeps a new block from having to widen every other block's
// type, and it keeps an older client able to degrade an unknown block instead
// of crashing the page.

export type ConsoleSurface = "platform" | "share";

export interface ConsoleBlockBase {
  block: string;
  state: "ready" | "absent";
  /** Present when state === "absent" — a machine-readable reason, not prose. */
  absentReason?: string;
  // sync-fleet-organization 6.1: which domain authors this block, so the
  // renderer can mark it read-only / not-deployed honestly.
  authority?: "local" | "run-domain";
  /** Run-domain block absent because the fleet was never deployed to it. */
  notDeployed?: boolean;
}

export interface ConsoleBlockView extends ConsoleBlockBase {
  data?: unknown;
}

export interface ConsoleHeadline {
  block: string;
  field: string;
  value: string | number | null;
}

export interface ConsoleFleetSummary {
  id: string;
  name: string;
  state: string;
  /** Owner-side publication state (absent on responses from older servers). */
  published?: boolean;
  slug?: string | null;
}

/** The declared contract (surface-team-contract-on-console) — what the source
 *  pack froze at publish time, NOT a reading. Both halves are optional: a pack
 *  may declare acceptance without monitoring or vice versa, and a pack
 *  declaring neither yields no `contract` field at all on the view model. */
export interface ConsoleContract {
  acceptance?: { id: string; kind: string; target: string | null; expect: number | null }[];
  /** The manifest's own monitoring shape (minus the server-stripped `notify`
   *  on the share surface). Reusing it keeps the two renderers' contracts
   *  identical — a looser copy here would let the console accept a payload the
   *  market page rejects. */
  monitoring?: {
    anomaly_criteria: string[];
    escalate: { threshold: string; severity_default: "low" | "normal" | "high" };
    /** Platform surface only — stripped server-side on `share`. */
    notify?: string;
  };
}

export interface ConsoleViewModel {
  v: number;
  fleet: ConsoleFleetSummary;
  surface: ConsoleSurface;
  headline: ConsoleHeadline | null;
  blocks: ConsoleBlockView[];
  /** Absent on older servers and on teams whose pack declares neither half. */
  contract?: ConsoleContract;
  // Facet-only: whether this team is linked to a run domain (its run blocks are
  // a live readout) and, if not, why. A facet team with no executor must not
  // render as "running" (facet-agui-run-and-review).
  runDomain?: {
    linked?: boolean;
    reason?: string;
    /** Run-domain team state when linked (never the local state). */
    state?: string | null;
    /** The team declares a source pack but the run domain could not be read. */
    linkedCandidate?: boolean;
  } | null;
  sampledAt: number;
}

// ── block payloads (what each renderer narrows to) ──────────────────────────

export interface ConsoleMemberRow {
  id: string;
  title: string;
  parentId?: string | null;
  targetKind?: string | null;
  status: string;
  statusReason?: string | null;
  kpiSlots?: Array<{ key: string; label: string; unit?: string | null }>;
  latestReportAt?: number | null;
  missedRounds?: number;
  skippedRounds?: number;
  // Provenance badges (facet-fleet-console-cards D2): 'source' | 'owner', and
  // whether the current source dropped this post. The shared renderer shows
  // these so both hosts (facet + 壹座 cockpit) look the same.
  origin?: string;
  sourceRemoved?: boolean;
  /** How the run-domain post was paired (merge-member-status-into-linked-
   *  console 2.2): title / title+parent / unaligned / run_only. */
  alignment?: { by: string; reason?: string };
}

export interface ConsoleTeamData {
  fleet: ConsoleFleetSummary;
  statusCounts: Record<string, number>;
  members: ConsoleMemberRow[];
  /** False when no run domain is attached — posts are "no executor", never
   *  "vacant" (merge-member-status-into-linked-console 3.1). */
  executorAttached?: boolean;
  sampledAt: number;
}

export interface ConsoleStreamEntry {
  memberId: string;
  title: string;
  status: string;
  report: { at: number; summary?: string | null; source?: string | null } | null;
}

export interface ConsoleStreamData {
  entries: ConsoleStreamEntry[];
  sampledAt: number;
}

export interface ConsoleKpiSlot {
  key: string;
  label: string;
  unit?: string | null;
  posts: Array<{ memberId: string; title: string; value: string | number; trend: number | null }>;
}

export interface ConsoleKpiData {
  slots: ConsoleKpiSlot[];
  sampledAt: number;
}

export interface ConsoleDecisionItem {
  id: string;
  severity: string;
  memberId: string;
  memberTitle: string | null;
  summary: string | null;
  // Answerable choices (run-domain approve needs the picked value); empty/absent
  // means a binary decision.
  options?: Array<{ value: string; label?: string }>;
  submittedAt: number;
  expiresAt: number | null;
}

export interface ConsoleDecisionsData {
  open: number;
  items: ConsoleDecisionItem[];
  sampledAt: number;
}

// ── wave (潮汐波次泳道, add-tide-coding-domain 4.5) ─────────────────────────
export interface ConsoleWaveReview {
  changeId?: string;
  round: number;
  verdict: string;
  reasons: string[];
  reviewer?: string;
  at?: number;
}

export interface ConsoleWaveCluster {
  clusterId: string;
  changeIds: string[];
  sharedFiles: string[];
  width: number;
  status: string;
  holder: string | null;
  holderRole: string | null;
  holderBranch?: string | null;
  holderStartedAt?: number | null;
  holderRunningMs?: number | null;
  /** Rounds this cluster's changes were sent back — readable "第 N 轮 + 理由". */
  reviews?: ConsoleWaveReview[];
}

export interface ConsoleWaveEscalation {
  id: number;
  category: string;
  severity: string;
  clusterId: string | null;
  onEscalation: string;
  createdAt: number;
}

export interface ConsoleWavePost {
  memberId: string;
  title: string;
  state: "running" | "idle";
  clusterId: string | null;
  runningMs: number | null;
  lastActiveAt: number | null;
  // Stripped on the share surface; absent there rather than null.
  harness?: string | null;
  tokens?:
    | { status: "unknown"; note?: string }
    | { input: number | null; output: number | null };
}

export interface ConsoleWaveCompleted {
  clusterId: string;
  changeIds: string[];
  /** The wave ledger never carries a CI verdict — "unknown" is the honest read. */
  ci: { status: string; note?: string };
}

export interface ConsoleWaveMetrics {
  reviewRounds: { zero: number; one: number; twoPlus: number };
  /** Sum of the distribution — must equal the number of changes in the wave. */
  reviewRoundsTotal: number;
}

export interface ConsoleWaveStale {
  lastActivityMs: number;
  isStale: boolean;
}

export interface ConsoleWaveData {
  waveId: string | null;
  capacity: number;
  wipLimit: number;
  status: string;
  openEscalations: number;
  blockingEscalations: number;
  clusters: ConsoleWaveCluster[];
  escalations: ConsoleWaveEscalation[];
  // Full projection (proposer-dashboard-display-optimization 2.2). Optional so
  // a host that only builds the older, narrower wave lane (facet) still renders.
  wipUsed?: number;
  clusterCount?: number;
  mergedCount?: number;
  startedAt?: number;
  posts?: ConsoleWavePost[];
  completed?: ConsoleWaveCompleted[];
  metrics?: ConsoleWaveMetrics;
  stale?: ConsoleWaveStale;
  sampledAt: number;
}

export interface ConsoleSpendData {
  window: "24h" | "7d" | "30d";
  runs: number;
  turns: number;
  usageInput: number | null;
  usageOutput: number | null;
  costUsd: number | null;
  pricedTurns: number;
  baseline?: string;
  sampledAt: number;
}

export interface ConsoleOrchestrationData {
  declared: { edges?: Array<{ kind?: string; from?: string; to?: string }> } | null;
  expanded: Array<{ kind?: string; from?: string; to?: string; derived?: boolean }> | null;
  sampledAt: number;
}

// The status vocabulary the fleet read face uses. Colour never speaks alone
// (web-design-system): every status maps to a StatusKind AND keeps its text.
export const MEMBER_STATUS_KIND: Record<string, "running" | "paused" | "failed" | "waiting" | "neutral"> = {
  on_duty: "running",
  paused: "paused",
  failing: "failed",
  missing: "waiting",
  vacant: "waiting",
  passive: "neutral",
};
