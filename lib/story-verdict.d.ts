// Types for lib/story-verdict.js (the story aggregator the dashboard renders).
//
// The module is plain ESM with zero deps so the CLI, the unit lane and the
// browser all import the same file; `web/tsconfig.json` has `allowJs: false`,
// so the browser-side type surface lives here — exactly like
// lib/object-kinds.d.ts does for object-links.ts.

export type StoryVerdict = "verified" | "blocked" | "ready" | "draft";

export interface BoardStoryChange {
  changeId: string;
  gateVerdict: string | null;
  failingChecks: string[];
}

export interface BoardEvidenceLink {
  path: string | null;
  changeId: string | null;
  kind: string | null;
  at: string | number | null;
}

export interface BoardScenario {
  id: string;
  covered: boolean;
  evidence: BoardEvidenceLink[];
}

export interface BoardReason {
  code: string;
  message: string;
  changeId?: string;
  changeIds?: string[];
  scenarioIds?: string[];
}

export interface BoardStory {
  id: string;
  title: string | null;
  asA: string | null;
  iWant: string | null;
  soThat: string | null;
  roles: string[];
  domains: string[];
  verdict: StoryVerdict;
  declaredStatus: string | null;
  tampered: boolean;
  changes: BoardStoryChange[];
  scenarios: BoardScenario[];
  missingEvidence: string[];
  reasons: BoardReason[];
}

export interface BoardKpis {
  total: number;
  verified: number;
  blocked: number;
  ready: number;
  draft: number;
  verifiedRatio: number;
}

export interface BoardDocument {
  schema: string;
  generatedAt: string | null;
  product: { id: string | null; name: string | null; vision: string | null; version: number | null };
  kpis: BoardKpis;
  stories: BoardStory[];
}

export declare const BOARD_SCHEMA: string;
export declare const VERDICTS: readonly StoryVerdict[];

export declare function summarizeBoard(stories: readonly BoardStory[]): BoardKpis;
export declare function filterStories(
  rows: readonly BoardStory[],
  filters?: { status?: string; role?: string; domain?: string },
): BoardStory[];
export declare function resolveViewState(input?: {
  connected?: boolean;
  loading?: boolean;
  error?: string | null;
  board?: { stories?: readonly unknown[] } | null;
}): "not_connected" | "error" | "loading" | "empty" | "ready";
