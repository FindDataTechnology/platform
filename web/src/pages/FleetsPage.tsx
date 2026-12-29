// FleetsPage.tsx — agent fleet management surface (spec: agent-fleet-core).
//
// Fleet list + org-tree of post cards + the composer (编队器) + lifecycle
// actions (restaff/pause/resume/archive/dissolve). All state is server-owned:
// reads hit /api/fleets, every write re-reads the detail (the response's
// derived statuses are computed server-side and never cached here). Post
// status badges (on_duty/missing/vacant/passive/paused) carry their evidence
// in the title attribute — "why is this post missing" is one hover away.

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Blocks, ChevronDown, ChevronRight } from "lucide-react";
import { ErrorState, Skeleton, SkeletonList } from "@/components/ui/states-kit";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
// Supply-domain Studio origin (add-supply-studio-migration 2.3): the source-
// blueprint chip links to the facet-hosted document. Shape lives in
// @/lib/studio-origin — this file kept its own copy with an empty default,
// which pointed the chip at the platform domain and dead-ended on the
// catch-all face (live 2026-11-08).
import { useCronStore, useChatStore } from "@platform/core";
import { studioDocHref, isCrossOrigin } from "@/lib/studio-origin";
import { useFleetStore } from "@/store/fleet-store";
import { useListCache } from "@/hooks/useListCache";
import { TeamsOverviewBoard } from "@/components/fleet/TeamsOverviewBoard";
import { TeamsManagementView } from "@/components/fleet/TeamsManagementView";
import { STATE_STYLES } from "@/components/fleet/stateStyles";
import {
  type FleetCadenceView,
  cadenceFailReason,
  cadenceOutcomeKey,
  formatCadenceTrigger,
} from "@/components/fleet/fleetCadence";
import { objectUrl, parseFocus } from "@/lib/object-links";
import { ObjectSummary } from "@/components/fleet/ObjectSummary";
import { PublishTeamCardDialog } from "@/components/fleet/PublishTeamCardDialog";
import { TeamApprovalsDialog } from "@/components/fleet/TeamApprovalsDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input";;
import { Button } from "@/components/ui/button";
import { showToast } from "@/components/ui/toast";
import { OwnerBoardStrip } from "@/components/fleet/OwnerBoardStrip";
import { CopilotDockTrigger } from "@/components/CopilotDock";
import { FleetCredentialPack } from "@/components/fleet/FleetCredentialPack";
import { FleetGeneralView } from "@/components/fleet/FleetGeneralView";
import { FleetRoleTrail } from "@/components/fleet/FleetRoleTrail";
import { FleetCapabilityPanel } from "@/components/fleet/FleetCapabilityPanel";
import { TeamProfileRail } from "@/components/fleet/TeamProfileRail";
import { FleetStructureTree } from "@/components/fleet/FleetStructureTree";
import { FleetOrchestrationPanel } from "@/components/fleet/FleetOrchestrationPanel";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

// ── shapes (mirror server/routes/fleets.js memberView) ─────────────────────

interface KpiSlot {
  key: string;
  label: string;
  unit?: string;
  showDelta?: boolean;
  target?: number;
}

interface Cadence {
  cron: string;
  tz: string | null;
  promptTemplate: string;
  enabled: boolean;
}

interface LatestSlot {
  key: string;
  label: string;
  unit: string | null;
  value: string | number;
  note: string | null;
  trend: { direction: "up" | "down" | "flat" | "changed"; deltaValue: number | null } | null;
}

interface LatestReport {
  id: string;
  at: number;
  summary: string;
  source: "self" | "derived";
  sessionId: string | null;
  slots: LatestSlot[];
  undeclaredKeys: string[];
  blockers: string[];
}

interface ReportEntry {
  id: string;
  at: number;
  summary: string;
  metrics: Record<string, { value: string | number; delta?: string }>;
  blockers: string[];
  resources: { name: string; kind: string; url?: string }[];
  source: "self" | "derived";
  sessionId: string | null;
}

interface MemberView {
  id: string;
  fleetId: string;
  title: string;
  parentId: string | null;
  target: { kind: "persona" | "cluster" | "a2a" | "tool" | "bot"; id: string; label: string };
  kpiSlots: KpiSlot[];
  cadence: Cadence | null;
  // Post model (add-fleet-post-model): declared values plus the advisory
  // effective model (what the next turn would run on) and, when a declared
  // hop already fell out of the roster, the notice naming it.
  model: string | null;
  fallbackModel: string | null;
  effort: string | null;
  contextBudget: number | null;
  // fleet-ops-canvas: newest real turn's usage (drives the config bar's
  // budget histogram) and the bot sidecar for bot-kind posts.
  latestTurnUsage?: { input: number | null; output: number | null } | null;
  bot?: { type: string; enabled: boolean; lastInboundAt: string | null; lastOutboundAt: string | null; lastError: string | null } | null;
  effectiveModel: string | null;
  modelNotice: string | null;
  status: "on_duty" | "paused" | "missing" | "vacant" | "passive" | "failing";
  statusReason: string;
  evidence: {
    lastRunAt: string | null;
    nextRunAt: string | null;
    staleWindowMs: number | null;
    latestReportAt: number | null;
    hitWindow: string | null;
  };
  latestReport: LatestReport | null;
  reportTimeline: ReportEntry[];
  // Turn outcome (add-fleet-turn-events): a second dimension next to the
  // presence status — the last finished turn's facts, never merged into it.
  lastTurn: {
    status: "ok" | "failed" | "interrupted" | "skipped";
    errorKind: string | null;
    error: string | null;
    endedAt: number;
    sessionId: string | null;
  } | null;
  consecutiveFailures: number;
  // Failure diagnosis (fleet-failure-actionable): the same server-read object
  // the inspector's turn timeline consumes. null when the last turn did not fail.
  diagnosis?: {
    covered: boolean;
    kind: string | null;
    verdict: string | null;
    evidence: Record<string, unknown>;
    action: { op: string; hint: string } | null;
  } | null;
  /** Newest failure kind in the streak (server-derived; present on `failing`). */
  lastErrorKind?: string | null;
  // In-window skipped rounds (fix-fleet-turn-veracity): the post card badge's
  // 「本轮未执行 ×k」 count; sustained skips show up in `status`, not here.
  skippedRounds: number;
}

interface FleetRow {
  id: string;
  name: string;
  state: "active" | "paused" | "archived";
  memberCount?: number;
  statusCounts?: Record<string, number>;
  // Team duty cadence readout (us-yz-fleet-cadence-visible): next trigger +
  // latest round outcome + consecutive-failure mark, folded server-side.
  cadence?: FleetCadenceView | null;
  openDecisions?: number;
  // Row-level quick-edit fields (agent-teams-first-class 3.1, only-additive).
  defaultModel?: string | null;
  effort?: string | null;
  contextBudget?: number | null;
  // Fleet-level shared disk (land-fleet-workspace-on-run-domain): the declared
  // root; null/absent = this fleet declares no shared disk.
  workspace?: { root: string; members?: string[] } | null;
  spend?: { windows: Record<string, { runs: number; turns: number }> } | null;
}

interface FleetDetail {
  fleet: FleetRow & { ownerEmail?: string; createdAt?: number; sourceTemplate?: { packId: string; version: string | null } | null };
  members: MemberView[];
  statusCounts: Record<string, number>;
  openDecisions?: number;
  // Source-blueprint back-link (add-agent-builder-workspace 7.2): read from the
  // installed pack's casting provenance server-side; null when absent.
  blueprintId?: string | null;
  // Cockpit aggregate (agent-fleet-templates): the rest of the one-round-trip.
  decisions?: DecisionItem[];
  stream?: { memberId: string; title: string; status: MemberView["status"]; latestReport: LatestReport | null }[];
  health?: { onDuty: number; paused: number; missing: number; vacant: number; passive: number; failing?: number; total: number; budgetPressure?: { members: number; failures: number; since: number | null; windowHours: number } | null;
    failureGroups?: { budget: number; timeout: number; model_upstream: number; other: number; total: number; fallbackGap: { members: number; missingFallback: number } | null } | null };
  // Orchestration read view (agent-fleet-orchestration): mode/constraints +
  // the read-time edge set (supervisor's implicit edges are marked).
  orchestration?: {
    mode: string | null;
    constraints: { maxChainDepth?: number; spanMax?: number; budgetPerEdgeMin?: number; concurrency?: number; workbench?: string } | null;
    edges: Array<{
      kind: string;
      from?: string;
      to?: string;
      targets?: string[];
      aggregate?: { kind: string; judge?: string };
      rounds?: number;
      cron?: string;
      implicit?: boolean;
    }>;
    implicitDispatch?: string | null;
  } | null;
  // Edge traffic (agent-fleet-runs): hops in the last 24h grouped by
  // (from, to, kind) — the canvas weighs edges by it.
  edgeTraffic?: { from: string; to: string; kind: string; turns: number; ok: number; failed: number }[];
  template?: { packId: string; instantiatedVersion: string | null; latestVersion: string; updateAvailable: boolean } | null;
  // us-yz-workspace-lifecycle: archived workspaces carry an explicit notice.
  archived?: boolean;
  code?: string;
  notice?: string;
}

// The published team card as the directory drew it (add-agent-team-directory).
// Read-only — the cockpit's 表现 section renders the SAME fields in the SAME
// shared sheet (AgentSpecSheet compact), so one team has one look.
interface PublishedTeamCard {
  name: string;
  description: string;
  skills: { id: string; name: string }[];
  posts: { id: string; title: string }[];
  pricing?: { callsPerDay: number; tokensPerDay: number; usdPerDay: number; currency: string } | null;
  availability?: { state: string; accepting: boolean } | null;
}

// The live canvas rides its own lazy chunk (@xyflow/react is canvas-only).
const FleetCanvas = lazy(() => import("@/components/fleet/FleetCanvas"));
// The run timeline (face 2) rides its own chunk too (trace join + waterfall).
const RunTimeline = lazy(() => import("@/components/fleet/RunTimeline"));
// The read-only config aggregate bar rides the canvas's chunk family (ops-canvas).
const FleetConfigBar = lazy(() => import("@/components/fleet/FleetConfigBar").then((m) => ({ default: m.FleetConfigBar })));
// The inspector drawer (face 3) — member tabs + edge inspector.
const MemberInspector = lazy(() => import("@/components/fleet/InspectorDrawer").then((m) => ({ default: m.MemberInspector })));
const EdgeInspector = lazy(() => import("@/components/fleet/InspectorDrawer").then((m) => ({ default: m.EdgeInspector })));
const FleetMemoryDrawer = lazy(() => import("@/components/fleet/MemoryDrawer").then((m) => ({ default: m.MemoryDrawer })));
// The team's public card is drawn by the SAME sheet the market/directory use
// (one team, one look); lazy so the sheet's section components stay off the
// cockpit's first paint.
const AgentSpecSheet = lazy(() => import("@/components/packs/AgentSpecSheet").then((m) => ({ default: m.AgentSpecSheet })));

// 「这条是代理裁决的吗」。裁决者从 `"deputy"` 变成了成员坐标
// （`agent:<fleet>/<member>`，agent-decided-learning-loop 4.1），历史行仍是老字面量
// ——只比对旧值会让坐标形态在界面上静默消失。
const isAgentRuling = (resolvedBy: string | null | undefined): boolean =>
  resolvedBy === "deputy" || (typeof resolvedBy === "string" && resolvedBy.startsWith("agent:"));

interface DecisionItem {
  id: string;
  fleetId: string;
  memberId: string;
  memberTitle: string | null;
  memberDeleted: boolean;
  pendingDelivery: boolean;
  question: string;
  options: { value: string; label: string }[];
  severity: "low" | "normal" | "high";
  suggestedDeadline: string | null;
  recommendation: string | null;
  state: "open" | "approved" | "rejected" | "expired" | "delivered";
  resolution: { kind: string; choice: string | null; note: string | null; by: string | null; at: number | null } | null;
  sourceSessionId: string | null;
  submittedAt: number;
  resolvedAt: number | null;
  deliveredAt: number | null;
  // 委托扩展 (add-deputy-decision-delegate)
  route?: "owner" | "deputy";
  category?: string | null;
  // 裁决者是坐标（`agent:<fleet>/<member>`）或 `owner`，不再是 "deputy" 字面量
  // (agent-decided-learning-loop 4.1) — 判断「是不是代理裁决」走 isAgentRuling。
  resolvedBy?: string | null;
  resolvedByModel?: string | null;
  rulingEvidence?: string | null;
  rulingEvidenceParsed?: { verdictRef: string | null; rulerDigest: string | null; outcome: string | null; text: string | null; kind: "verdict" | "no-verdict-ref" | "text" | null } | null;
  precedentGrade?: string | null;
  escalations?: number;
  executedAt?: number | null;
  // 撤销窗 (agent-decided-learning-loop 5.4)：revocableUntil 非空且未过期时，
  // 代理裁决可被撤销；revokedAt 非空表示已被撤销（原记录不改写）。
  revocableUntil?: number | null;
  revokedAt?: number | null;
  // 迭代回路 / 自迭代扩展 (openspec: owner-inbox 3.1)：这两列服务端一直在存、
  // 一直在返回（fleets-db 的 deserializeDecision），但类型里没有 ⇒ 任何界面都
  // 读不到 ⇒ 配置改动与承载变更等于盲批。补上即消掉那个盲区。
  itemType?: string;
  detail?: Record<string, unknown> | null;
}

interface CatalogTarget {
  id: string;
  name: string;
  kind: "persona" | "cluster" | "a2a";
}

const STATUS_STYLES: Record<MemberView["status"], string> = {
  on_duty: "bg-success/15 text-success",
  paused: "bg-muted text-muted-foreground",
  missing: "bg-warning/15 text-warning",
  vacant: "bg-destructive/15 text-destructive",
  passive: "bg-muted text-muted-foreground",
  failing: "bg-destructive/15 text-destructive",
};

const LAST_FLEET_KEY = "fleets.lastSelectedId";

// Same "last turn failed" reading the canvas uses — the failure filter and the
// node highlight must select the same posts, not two definitions of failing.
const memberFailing = (m: MemberView): boolean => m.status === "failing" || (m.lastTurn ? m.lastTurn.status !== "ok" : false);

function rememberFleet(id: string | null): void {
  try {
    if (id) localStorage.setItem(LAST_FLEET_KEY, id);
    else localStorage.removeItem(LAST_FLEET_KEY);
  } catch {
    /* storage blocked — the selection just stops persisting */
  }
}

async function fetchFleets(): Promise<{ fleets?: FleetRow[] }> {
  // us-yz-workspace-lifecycle: default list hides archived; the rail asks for
  // the archived group explicitly so it can sit collapsed (and be restored).
  const r = await fetch("/api/fleets?includeArchived=1");
  if (!r.ok) throw new Error(`list ${r.status}`);
  return r.json();
}

export function FleetsPage() {
  const { t, i18n } = useTranslation();
  // Cached list read (openspec: polish-web-surfaces, web-list-surfaces): the
  // list paints from cache on re-entry and revalidates in the background, so a
  // revisit never flashes「还没有集群」. The selection is remembered across
  // navigations too, so the detail pane does not reset to its empty state.
  const listCache = useListCache("fleets", fetchFleets);
  const fleets = listCache.data?.fleets ?? [];
  const fleetsLoading = listCache.status === "loading";
  // Archived teams are history, not workload: they collapse under their own
  // header in the list rail so they never crowd the teams still running.
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [fleetQuery, setFleetQuery] = useState("");
  const [detail, setDetail] = useState<FleetDetail | null>(null);
  // No remembered init (agent-teams-first-class D1): with no deep link the
  // overview board IS the face; the remembered localStorage value stays
  // written for other consumers but no longer forces a cockpit on return.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listError = error ?? listCache.error;
  const [createOpen, setCreateOpen] = useState(false);
  // Themed destructive confirmation (web-design-system): dissolving a fleet is
  // a DELETE and archiving freezes writes — both go through ConfirmDialog with
  // focus on the safe side, replacing the two native window.confirm calls.
  const [confirmOps, setConfirmOps] = useState<{ kind: "archive" | "dissolve" | "upgrade"; id: string; label: string } | null>(null);
  const [composerFor, setComposerFor] = useState<string | null>(null); // fleet id
  // 目录卡片 (add-agent-team-directory): publishing is a cockpit action on the
  // selected team, and the dialog is the only write door.
  const [publishOpen, setPublishOpen] = useState(false);
  // 待批准调用 (add-team-as-a2a-agent 7.2): the queue a `needs_approval` refusal
  // pointed the caller at. It needs the published handle, so it opens from the
  // same cockpit action row as publishing.
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [publishedHandle, setPublishedHandle] = useState<string | null>(null);
  const [publishedCard, setPublishedCard] = useState<PublishedTeamCard | null>(null);
  // Footer (回合/报数) folds to one summary line by default; the cockpit's
  // first screen belongs to the canvas and the team profile.
  const [cockpitFooterOpen, setCockpitFooterOpen] = useState(false);
  // Team-scope memory (d/<packId> shared project): the same drawer, scoped to
  // the pack instead of one member.
  const [teamMemoryOpen, setTeamMemoryOpen] = useState(false);
  // 4.1: export the live fleet as a template manifest (the endpoint has
  // existed since agent-fleet-templates; nothing in the UI ever called it).
  const exportTemplate = useCallback(async (fleetId: string) => {
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/export`);
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error ?? `export failed (${r.status})`);
      }
      const manifest = await r.json();
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fleet-${fleetId}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast({ severity: "success", title: t("fleets.ops.exportOk") });
    } catch (e) {
      showToast({ severity: "error", title: t("fleets.ops.exportFailed"), description: (e as Error).message });
    }
  }, [t]);

  // 4.2: promote the live fleet into a supply-domain Studio draft. The server's
  // honest boundary codes are surfaced verbatim — a misconfigured channel must
  // read as "not configured", never as success.
  const promoteFleet = useCallback(async (fleetId: string) => {
    setPromoteBusy(true);
    setPromoteError(null);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/promote`, { method: "POST" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        const code = body.code as string | undefined;
        const key = code === "promote_channel_unconfigured" ? "fleets.promote.notConfigured" : code === "promote_no_origin" ? "fleets.promote.noOrigin" : null;
        setPromoteError(key ? t(key) : (body.error ?? `promote failed (${r.status})`));
        return;
      }
      setPromoteOpen(false);
      showToast({ severity: "success", title: t("fleets.promote.ok") });
    } catch (e) {
      setPromoteError((e as Error).message);
    } finally {
      setPromoteBusy(false);
    }
  }, [t]);

  // 4.2: promotion confirm dialog (fork scope is shown BEFORE the write).
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteBusy, setPromoteBusy] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [swapFor, setSwapFor] = useState<MemberView | null>(null);
  const [drawerFor, setDrawerFor] = useState<MemberView | null>(null);
  // Failure filter (fleet-failure-actionable): clicking the failure aggregate
  // narrows the structure tree to failing posts and rings them on the canvas.
  const [failuresOnly, setFailuresOnly] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the filter when the selected fleet changes (selectedId is the trigger, not a read)
  useEffect(() => {
    setFailuresOnly(false);
  }, [selectedId]);
  // 万星 console 部署者记忆浏览（add-unified-memory-and-outputs 4.1）
  const [memoryFor, setMemoryFor] = useState<MemberView | null>(null);
  const [decisionsOpen, setDecisionsOpen] = useState(false);
  // object-lens-foundation: ?focus=<kind>:<id> resolves to one object address.
  const [focusMissing, setFocusMissing] = useState(false);
  // Inspector drawer (v2 face 3): the one place for a post's detail + actions.
  const [inspectorFor, setInspectorFor] = useState<MemberView | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"overview" | "config" | "turns" | "reports" | "decisions">("overview");
  const [edgeInspectorFor, setEdgeInspectorFor] = useState<{ kind: string; from?: string; to?: string; targets?: string[]; aggregate?: { kind: string; judge?: string }; cron?: string; rounds?: number } | null>(null);
  // Design mode (v2 face 4): draft edges ride the architect dry-run lane —
  // nothing lands before an explicit confirm on a passing draft.
  const [design, setDesign] = useState(false);
  const [newEdgeKind, setNewEdgeKind] = useState("handoff");
  const [draftEdges, setDraftEdges] = useState<{ kind: string; from: string; to: string }[]>([]);
  const [removedEdgeKeys, setRemovedEdgeKeys] = useState<string[]>([]);
  const [dryRun, setDryRun] = useState<{ ok: boolean; errors?: { error: string }[]; warnings?: { warning: string }[]; diff?: unknown[] } | null>(null);
  const [applying, setApplying] = useState(false);
  const [designError, setDesignError] = useState<string | null>(null);
  // 舰队级并行默认（fleet-run-concurrency 5.2）：岗位未声明时继承这两个值。
  // 与编导边走同一条 draft → dry-run → confirm 车道——那既是既有唯一的舰队级
  // 写入口，也意味着交叉闸（并行必须隔离）由服务端同一份校验判定，不新开第二扇门。
  const [fleetConcDraft, setFleetConcDraft] = useState<string | null>(null);
  const [fleetWbDraft, setFleetWbDraft] = useState<string | null>(null);
  const navigate = useNavigate();

  // The cockpit aggregate (agent-fleet-templates): one round-trip carrying
  // the tree + slots + statuses + decisions + daily stream + health + template
  // notice — the field contracts are the previous knives' read faces verbatim.
  // Self-heal (add-cockpit-ux-polish): a failed fetch (session re-cast, network
  // blip) retries on a 2s/4s ladder, at most twice; the retry is guarded by the
  // still-selected fleet so a fleet/account switch cancels it. A hone stale
  // empty state (the walkthrough papercut) never needs a manual reload again.
  const selectedRef = useRef<string | null>(null);
  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  // Which card (if any) this team published — the approvals queue needs the
  // handle, and the owner must not have to open the publish dialog first.
  useEffect(() => {
    setPublishedHandle(null);
    setPublishedCard(null);
    if (!selectedId) return;
    let alive = true;
    void (async () => {
      try {
        const r = await fetch(`/api/teams/cards/for-fleet/${encodeURIComponent(selectedId)}`);
        if (!r.ok) return;
        const body = (await r.json()) as { publication?: { handle?: string } | null; card?: PublishedTeamCard | null };
        if (alive) {
          setPublishedHandle(body.publication?.handle ?? null);
          setPublishedCard(body.card ?? null);
        }
      } catch {
        /* no directory face (single-process deployment) — the queue stays empty */
      }
    })();
    return () => {
      alive = false;
    };
  }, [selectedId]);
  const loadDetail = useCallback(async (id: string, attempt = 0) => {
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(id)}/cockpit`);
      if (!r.ok) throw new Error(`cockpit ${r.status}`);
      const body = await r.json();
      if (selectedRef.current === id) setDetail(body);
    } catch (e) {
      if (selectedRef.current !== id) return;
      setError(String((e as Error).message ?? e));
      if (attempt < 2) {
        setTimeout(() => {
          if (selectedRef.current === id) void loadDetail(id, attempt + 1);
        }, attempt === 0 ? 2000 : 4000);
      }
    }
  }, []);

  // Deep link /:fleetId selects the fleet (the cockpit is THE fleet page, D6).
  // Selection is route-driven end to end (polish-agent-teams-hub-navigation):
  // every open goes through openFleet → navigate, so this effect is the single
  // writer of the selection. The clear runs on a route change back into bare
  // /fleets (switch click, back button, dissolve).
  const { fleetId: routeFleetId } = useParams();
  const prevRouteFleetId = useRef<string | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: route-change-only effect — manual selections ride an unchanged route and must not be cleared
  useEffect(() => {
    const hadRoute = prevRouteFleetId.current;
    prevRouteFleetId.current = routeFleetId;
    if (routeFleetId) {
      if (routeFleetId !== selectedId) setSelectedId(routeFleetId);
    } else if (hadRoute) {
      setSelectedId(null);
      // Back on the hub, the previous entry source is spent — a later deep
      // link must not inherit its highlight (polish-agent-teams-hub-navigation).
      try {
        sessionStorage.removeItem("fleets.hubSourceView");
      } catch {
        /* storage blocked */
      }
    }
  }, [routeFleetId]);

  // View switch inside the nav item (agent-teams-first-class D1): /fleets is
  // the overview board by default, ?view=manage the management table,
  // ?view=owner the owner board. The switch stays visible in EVERY state,
  // including the cockpit (polish-agent-teams-hub-navigation): selection is
  // route-driven — opening a fleet navigates to /fleets/:id, and the highlight
  // follows the hub view it was opened from (sessionStorage; a bare deep link
  // has no source and highlights nothing).
  const [searchParams, setSearchParams] = useSearchParams();
  const hubView = searchParams.get("view") === "manage" || searchParams.get("view") === "owner" ? searchParams.get("view") : null;
  const setHubView = (v: "manage" | "owner" | null) => {
    if (v) setSearchParams({ view: v });
    else setSearchParams({});
  };

  const focus = useMemo(() => parseFocus(searchParams.get("focus")), [searchParams]);
  // One resolver for every deep link: the object read face decides whether the
  // object still exists; the host page then opens its EXISTING surface. No
  // second detail fetch, no default list pretending the object is there.
  useEffect(() => {
    if (!focus || !selectedId) {
      setFocusMissing(false);
      return;
    }
    if (!focus.addressable) {
      setFocusMissing(true);
      return;
    }
    let alive = true;
    setFocusMissing(false);
    fetch(`/api/objects/${encodeURIComponent(focus.kind)}/${encodeURIComponent(focus.id)}`)
      .then((r) => {
        if (!alive) return;
        if (!r.ok) {
          setFocusMissing(true);
          return;
        }
        if (focus.kind === "decision") setDecisionsOpen(true);
        else if (focus.kind === "run") setCockpitFooterOpen(true);
      })
      .catch(() => { if (alive) setFocusMissing(true); });
    return () => { alive = false; };
  }, [focus, selectedId]);

  // Where the current cockpit was entered from — the team-state switch
  // highlight. undefined = no source (bare deep link) → nothing highlighted.
  const HUB_SOURCE_KEY = "fleets.hubSourceView";
  const sourceView = useMemo<"manage" | "owner" | null | undefined>(() => {
    if (!selectedId) return undefined;
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(HUB_SOURCE_KEY);
    } catch {
      /* storage blocked — deep-link semantics apply: no source, no highlight */
    }
    if (raw === "manage" || raw === "owner") return raw;
    if (raw === "overview") return null;
    return undefined;
  }, [selectedId]);

  // The hub scroll position survives the cockpit round-trip (back lands where
  // the card was). FleetsPage stays mounted across /fleets <-> /fleets/:id,
  // so an in-memory memo suffices — no storage needed.
  const detailPaneRef = useRef<HTMLDivElement>(null);
  const hubScrollMemo = useRef<Record<string, number>>({});
  const openFleet = (id: string) => {
    const el = detailPaneRef.current;
    if (!selectedId) {
      if (el) hubScrollMemo.current[hubView ?? "overview"] = el.scrollTop;
      try {
        sessionStorage.setItem(HUB_SOURCE_KEY, hubView ?? "overview");
      } catch {
        /* storage blocked — the switch just stops showing a source highlight */
      }
    }
    navigate(`/fleets/${encodeURIComponent(id)}`);
  };
  useEffect(() => {
    if (selectedId) return;
    const el = detailPaneRef.current;
    const saved = hubScrollMemo.current[hubView ?? "overview"];
    if (el && saved != null) el.scrollTop = saved;
  }, [selectedId, hubView]);

  // Remember the selection across navigations (the deep link above still wins).
  useEffect(() => {
    rememberFleet(selectedId);
  }, [selectedId]);
  // A remembered fleet that no longer exists is dropped rather than shown as a
  // broken selection — the loaded list is the source of truth.
  useEffect(() => {
    if (listCache.status !== "loaded") return;
    if (selectedId && !fleets.some((f) => f.id === selectedId)) navigate("/fleets");
  }, [listCache.status, fleets, selectedId, navigate]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Live refresh over the EXISTING WS lane: the cron store updates on every
  // cron_status/cron_completed broadcast (a fleet fire re-broadcasts its task)
  // — watching it refreshes the cockpit without any new polling loop.
  const cronJobsVersion = useCronStore((st) => st.jobs.map((j) => `${j.id}:${j.state ?? ""}:${j.paused ? 1 : 0}`).join("|"));
  // cronJobsVersion is the intentional refresh TRIGGER (any task broadcast
  // re-reads the cockpit), not a value this effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional external refresh signal
  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [cronJobsVersion, selectedId, loadDetail]);

  // Fleet run events (agent-fleet-runs): every fleet_turn_* bumps the live
  // store's version. The refetch is THROTTLED (≥2s) — a busy fleet fires many
  // turns a minute and the canvas already lit the node from the event itself;
  // this re-read only reconciles the durable facts (status, KPIs, health).
  const fleetEventsVersion = useFleetStore((st) => st.version);
  const lastFleetFetchRef = useRef(0);
  useEffect(() => {
    if (!selectedId || fleetEventsVersion === 0) return;
    const wait = 2000 - (Date.now() - lastFleetFetchRef.current);
    if (wait <= 0) {
      lastFleetFetchRef.current = Date.now();
      void loadDetail(selectedId);
      return;
    }
    const timer = setTimeout(() => {
      lastFleetFetchRef.current = Date.now();
      void loadDetail(selectedId);
    }, wait);
    return () => clearTimeout(timer);
  }, [fleetEventsVersion, selectedId, loadDetail]);

  // A revoked decision changes the open-decision counts on the cockpit and the
  // fleet rows; re-read both in-session instead of waiting for the next poll.
  useEffect(() => {
    const onRevoked = () => {
      void listCache.refresh();
      if (selectedRef.current) void loadDetail(selectedRef.current);
    };
    window.addEventListener("decision_revoked", onRevoked);
    return () => window.removeEventListener("decision_revoked", onRevoked);
  }, [listCache.refresh, loadDetail]);

  // In-flight turns of THIS fleet, for the canvas pulse/edge animation.
  // While a replay cursor is held, the timeline's synthesized replayTurns
  // take over instead (回放 = 换时钟, D7).
  const liveTurnsAll = useFleetStore((st) => st.liveTurns);
  const replayAt = useFleetStore((st) => st.replayAt);
  const replayTurns = useFleetStore((st) => st.replayTurns);
  const liveTurns = useMemo(() => {
    if (replayAt != null) return replayTurns.filter((lt) => lt.fleetId === detail?.fleet.id);
    return detail ? Object.values(liveTurnsAll).filter((lt) => lt.fleetId === detail.fleet.id) : [];
  }, [liveTurnsAll, replayAt, replayTurns, detail]);
  // Just-ended outcomes for the particle decay lane (fleet-ops-canvas); the
  // replay clock never produces results (回放不记结局), so feed it an empty lane.
  const recentResultsAll = useFleetStore((st) => st.recentResults);
  const recentResults = useMemo(() => {
    if (replayAt != null || !detail) return [];
    return Object.values(recentResultsAll).filter((r) => r.fleetId === detail.fleet.id);
  }, [recentResultsAll, replayAt, detail]);
  const memberTitles = useMemo(
    () => new Map((detail?.members ?? []).map((m) => [m.id, m.title])),
    [detail],
  );

  // ── design mode (v2 face 4): draft → dry-run → confirm → apply ────────────

  const hasDraftOps = draftEdges.length > 0 || removedEdgeKeys.length > 0
    || fleetConcDraft !== null || fleetWbDraft !== null;

  // The terminal orchestration a confirmation would land: the declared section
  // with the draft's removals applied and additions appended (first edge on an
  // undeclared fleet starts a pipeline section).
  const terminalOrchestration = useMemo(() => {
    if (!detail || !hasDraftOps) return null;
    const raw = (detail.fleet as { orchestration?: { mode?: string; constraints?: Record<string, number | string>; edges?: { kind: string; from?: string; to?: string; targets?: string[]; aggregate?: { kind: string; judge?: string }; cron?: string; rounds?: number }[] } | null }).orchestration ?? null;
    const kept = (raw?.edges ?? []).filter((e) => {
      if (e.kind === "fanout") return !(e.targets ?? []).every((t) => removedEdgeKeys.includes(`${e.from}→${t}:fanout`));
      return !removedEdgeKeys.includes(`${e.from ?? ""}→${e.to ?? ""}:${e.kind}`);
    });
    // 舰队级并行默认（fleet-run-concurrency 5.2）：只带被改过的字段，未改的
    // constraints 原样保留——不把没动过的声明写回去。
    const draftConstraints = { ...(raw?.constraints ?? {}) };
    if (fleetConcDraft !== null) {
      if (fleetConcDraft.trim() === "") delete draftConstraints.concurrency;
      else draftConstraints.concurrency = Number(fleetConcDraft.trim());
    }
    if (fleetWbDraft !== null) draftConstraints.workbench = fleetWbDraft;
    return {
      mode: raw?.mode ?? "pipeline",
      constraints: Object.keys(draftConstraints).length ? draftConstraints : raw?.constraints,
      edges: [...kept, ...draftEdges],
    };
  }, [detail, draftEdges, removedEdgeKeys, hasDraftOps, fleetConcDraft, fleetWbDraft]);

  // Dry-run whenever the draft changes (the same validator the architect NL
  // lane rides — two doors, one judgment).
  useEffect(() => {
    if (!selectedId || !design || !hasDraftOps || !terminalOrchestration) {
      setDryRun(null);
      return;
    }
    let alive = true;
    fetch(`/api/fleets/${encodeURIComponent(selectedId)}/orchestration/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fleet: { orchestration: terminalOrchestration } }),
    })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (alive) setDryRun(r.ok ? body : { ok: false, errors: [{ error: body.error ?? `draft ${r.status}` }] });
      })
      .catch((e) => alive && setDryRun({ ok: false, errors: [{ error: String(e?.message ?? e) }] }));
    return () => {
      alive = false;
    };
  }, [selectedId, design, hasDraftOps, terminalOrchestration]);

  const addDraftEdge = (from: string, to: string) => {
    setDraftEdges((prev) =>
      prev.some((e) => e.from === from && e.to === to && e.kind === newEdgeKind) ? prev : [...prev, { kind: newEdgeKind, from, to }],
    );
  };
  const removeDraftEdge = (from: string, to: string, kind: string) =>
    setDraftEdges((prev) => prev.filter((e) => !(e.from === from && e.to === to && e.kind === kind)));

  const confirmDesign = async () => {
    if (!selectedId || !terminalOrchestration || !dryRun?.ok) return;
    setApplying(true);
    setDesignError(null);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(selectedId)}/orchestration/apply`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fleet: { orchestration: terminalOrchestration } }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.ok === false) {
        setDesignError(body.errors?.map((e: { error: string }) => e.error).join("; ") ?? body.error ?? `apply ${r.status}`);
        return;
      }
      setDraftEdges([]);
      setRemovedEdgeKeys([]);
      setFleetConcDraft(null);
      setFleetWbDraft(null);
      setDesign(false);
      await refresh();
    } finally {
      setApplying(false);
    }
  };

  const exitDesign = () => {
    setDesign(false);
    setDraftEdges([]);
    setRemovedEdgeKeys([]);
    setFleetConcDraft(null);
    setFleetWbDraft(null);
    setDryRun(null);
    setDesignError(null);
  };

  const inspectorDecision = async (
    item: { id: string },
    op: "approve" | "reject",
    choice?: string,
  ) => {
    if (!selectedId) return;
    const r = await fetch(`/api/fleets/${encodeURIComponent(selectedId)}/decisions/${encodeURIComponent(item.id)}/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(choice !== undefined ? { body: JSON.stringify({ choice }) } : {}),
    });
    if (!r.ok) setError((await r.json().catch(() => ({}))).error ?? `${op} ${r.status}`);
    await refresh();
  };

  const openInspector = (member: MemberView, tab: typeof inspectorTab = "overview") => {
    setInspectorTab(tab);
    setInspectorFor(member);
  };

  // Bottom-up poll (add-cockpit-ops-loop): while the page is visible and a
  // fleet is selected, one full refetch a minute keeps the board convergent
  // even when the WS is down (event-driven self-heal needs events to fire).
  // Hidden tabs pause; returning to the tab refetches immediately.
  useEffect(() => {
    if (!selectedId) return;
    const tick = () => {
      if (document.visibilityState === "visible") void loadDetail(selectedId);
    };
    const timer = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [selectedId, loadDetail]);

  // (Autofollow removed, agent-teams-first-class D1: with no selection the
  // overview board IS the face — auto-picking the first fleet would push the
  // aggregate aside and re-create the "one team at a time" world.)

  const refresh = useCallback(async () => {
    await listCache.refresh();
    if (selectedId) await loadDetail(selectedId);
  }, [listCache.refresh, loadDetail, selectedId]);

  // ── fleet-level ops ───────────────────────────────────────────────────────

  // Run-domain write refusals (sync-fleet-organization 3.3): the server sends
  // a stable code; show the localized copy instead of the raw server sentence.
  const fleetRunDomainError = useCallback((body: { error?: string; code?: string }, fallback: string) => {
    const code = typeof body?.code === "string" ? body.code : "";
    if (code === "ORG_AUTHORITY_RUN_DOMAIN") return t("fleets.runDomain.authority");
    if (code === "run_domain_unreachable") return t("fleets.runDomain.unreachable");
    if (code === "run_domain_conflict") return t("fleets.runDomain.conflict");
    if (code === "run_member_unaligned") return t("fleets.runDomain.memberUnaligned");
    if (code === "EDGE_KIND_RUN_DOMAIN") return t("fleets.runDomain.edgeKindRunDomain");
    return body?.error ?? fallback;
  }, [t]);

  const patchFleet = async (id: string, body: Record<string, unknown>) => {
    const r = await fetch(`/api/fleets/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) setError(fleetRunDomainError((await r.json().catch(() => ({}))), `patch ${r.status}`));
    await refresh();
  };

  // us-yz-workspace-lifecycle A2: restore an archived workspace back to paused
  // (or active via the optional body). The server keeps all team/roster/run
  // history; a successful call re-reads the list and cockpit.
  const restoreFleet = async (id: string) => {
    setError(null);
    const r = await fetch(`/api/fleets/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!r.ok) {
      setError(fleetRunDomainError(await r.json().catch(() => ({})), `restore ${r.status}`));
      return;
    }
    await refresh();
  };

  // Management-face writes (agent-teams-management): per-row error contract —
  // an inline edit that fails reports in its row, never as a global error.
  const modelRoster = useChatStore((st) => st.models);

  const managePatch = useCallback(
    async (id: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
      const r = await fetch(`/api/fleets/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        return { ok: false, error: fleetRunDomainError((await r.json().catch(() => ({}))), `patch ${r.status}`) };
      }
      await listCache.refresh();
      return { ok: true };
    },
    [listCache.refresh, fleetRunDomainError],
  );

  const manageBatch = useCallback(
    async (action: string, ids: string[]) => {
      const r = await fetch("/api/fleets/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ids }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: body.error ?? `batch ${r.status}` };
      await listCache.refresh();
      return { ok: true, body };
    },
    [listCache.refresh],
  );

  const dissolveFleet = async (id: string) => {
    const r = await fetch(`/api/fleets/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!r.ok) setError((await r.json().catch(() => ({}))).error ?? `delete ${r.status}`);
    setDetail(null);
    navigate("/fleets");
    await listCache.refresh();
  };

  const memberAction = async (path: string, method: "POST" | "DELETE" | "PATCH", body?: Record<string, unknown>) => {
    const r = await fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!r.ok) setError(fleetRunDomainError((await r.json().catch(() => ({}))), `${method} ${r.status}`));
    await refresh();
    return r.ok;
  };

  // Explicit owner-confirmed template upgrade (upgrade-fleet-from-newer-
  // template 3.3). The server merges the newer template into the live fleet;
  // this is never automatic, so it is reached only through the confirm dialog.
  const upgradeTemplate = async (id: string) => {
    const r = await fetch(`/api/fleets/${encodeURIComponent(id)}/upgrade-template`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      setError(body.error ?? `upgrade ${r.status}`);
      return;
    }
    showToast({ severity: "success", title: t("fleets.tpl.upgraded") });
    await refresh();
  };

  // Org tree: members as a forest, children under parents, stable order.
  const tree = useMemo(() => {
    if (!detail) return [] as { member: MemberView; depth: number }[];
    const byParent = new Map<string | null, MemberView[]>();
    for (const m of detail.members) {
      const list = byParent.get(m.parentId) ?? [];
      list.push(m);
      byParent.set(m.parentId, list);
    }
    const out: { member: MemberView; depth: number }[] = [];
    const walk = (parent: string | null, depth: number, seen: Set<string>) => {
      for (const m of byParent.get(parent) ?? []) {
        // facet-fleet-integrity D3: a parent cycle (legacy corrupt data) must not
        // recurse forever — skip a node already placed in this walk.
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({ member: m, depth });
        walk(m.id, depth + 1, seen);
      }
    };
    walk(null, 0, new Set());
    return out;
  }, [detail]);

  const selected = fleets.find((f) => f.id === selectedId) ?? null;

  const liveFleets = fleets.filter((f) => f.state !== "archived");
  const archivedFleets = fleets.filter((f) => f.state === "archived");
  const fleetQ = fleetQuery.trim().toLowerCase();
  const matchFleet = (f: FleetRow) => !fleetQ || f.name.toLowerCase().includes(fleetQ);
  const visibleLive = liveFleets.filter(matchFleet);
  const visibleArchived = archivedFleets.filter(matchFleet);
  // A deep link into an archived team opens the group, so the selected card is
  // never hidden by the default fold.
  const archivedShown = archivedOpen || selected?.state === "archived";

  const fleetCard = (f: FleetRow) => {
    const cadence = f.cadence ?? null;
    const failing = cadence?.failing === true;
    const nextTrigger = formatCadenceTrigger(cadence, i18n.language);
    const outcomeKey = cadenceOutcomeKey(cadence);
    const failReason = cadenceFailReason(cadence);
    return (
      <Button
        variant="bare"
        key={f.id}
        type="button"
        data-testid={`fleet-card-${f.id}`}
        data-failing={failing ? "true" : undefined}
        onClick={() => openFleet(f.id)}
        className={`mb-2 w-full rounded-md border p-3 text-left ${
          failing
            ? "border-destructive bg-destructive/5 hover:bg-destructive/10"
            : f.id === selectedId
              ? "border-primary bg-primary/5"
              : "border-border hover:bg-muted"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{f.name}</span>
          <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${STATE_STYLES[f.state] ?? ""}`}>
            {t(`fleets.state.${f.state}`)}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          {t("fleets.membersCount", { count: f.memberCount ?? 0 })}
        </span>
        {cadence ? (
          <span
            className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
            data-testid={`fleet-card-cadence-${f.id}`}
          >
            <span data-testid={`fleet-card-next-trigger-${f.id}`}>
              {nextTrigger
                ? t("fleets.cadenceView.nextTrigger", { time: nextTrigger })
                : t("fleets.cadenceView.noNextTrigger")}
            </span>
            <span
              data-testid={`fleet-card-last-round-${f.id}`}
              className={cadence.lastRound?.outcome === "failed" ? "text-destructive" : undefined}
            >
              {t("fleets.cadenceView.lastRound", { outcome: t(`fleets.cadenceView.outcome.${outcomeKey}`) })}
            </span>
          </span>
        ) : null}
        {failing ? (
          <span
            className="mt-1 block truncate text-xs font-medium text-destructive"
            data-testid={`fleet-card-failing-${f.id}`}
          >
            {failReason
              ? t("fleets.cadenceView.failing", { count: cadence?.failureStreak ?? 0, reason: failReason })
              : t("fleets.cadenceView.failingNoReason", { count: cadence?.failureStreak ?? 0 })}
          </span>
        ) : null}
      </Button>
    );
  };

  // Hub context for the copilot dock (add-teams-hub-formation-board 3.1): the
  // dock (iframe, separate document) mirrors what the owner is looking at —
  // selected fleet id, null when browsing the hub faces. A CustomEvent, same
  // lane as the facet pack-inspection bridge.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("fleets:selection", { detail: { fleetId: selectedId ?? null } }));
  }, [selectedId]);

  return (
    <div className="flex h-full flex-col" data-testid="fleets-page">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 pb-3 pl-12 pt-4 md:px-6 md:pl-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-lg font-semibold">{t("fleets.title")}</h1>
          {/* View switch (agent-teams-first-class D1 + polish-agent-teams-hub-
              navigation): overview | manage | owner — visible in EVERY state,
              the cockpit included. In the team state the highlight shows the
              source view (a bare deep link highlights nothing) and clicking a
              tab leaves the fleet onto that hub view. */}
          <nav className="flex min-w-0 flex-wrap gap-1" data-testid="teams-view-switch">
            {/*
              The third view is the cross-user DIRECTORY (add-agent-team-
              directory 4.1). It is its own route (/teams/directory) rather than
              a `?view=` of this hub: it reads a different deployment surface
              (the gateway) and must keep working when this cell is not the one
              holding the card. `/fleets/:id` stays exactly as it was, so every
              existing bookmark still lands on the cockpit.
            */}
            {(
              [
                { key: "overview", view: null, testId: "teams-view-overview", label: "agentTeams.views.overview" },
                { key: "manage", view: "manage", testId: "teams-view-manage", label: "agentTeams.views.manage" },
                { key: "owner", view: "owner", testId: "teams-view-owner", label: "agentTeams.views.owner" },
                { key: "directory", to: "/teams/directory", testId: "teams-view-directory", label: "agentTeams.views.directory" },
              ] as const
            ).map((entry) => {
              const active = selectedId ? sourceView : hubView;
              const isActive = entry.key === "directory" ? false : active === entry.view;
              return (
                <Button variant="bare"
                  key={entry.key}
                  type="button"
                  data-testid={entry.testId}
                  onClick={() => {
                    if (entry.key === "directory") {
                      navigate("/teams/directory");
                      return;
                    }
                    if (selectedId) navigate(entry.view ? `/fleets?view=${entry.view}` : "/fleets");
                    else setHubView(entry.view);
                  }}
                  className={`inline-flex h-7 items-center rounded-md px-2 text-xs ${
                    isActive ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  {t(entry.label)}
                </Button>
              );
            })}
          </nav>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {/* The fleets hub resolves the fleets line, so it carries the dock's
              entry (scope-copilot-dock-to-line-surfaces). */}
          <CopilotDockTrigger />
          <Button variant="outline" size="sm" data-testid="fleet-create" onClick={() => setCreateOpen(true)}>
            {t("fleets.create")}
          </Button>
        </div>
      </div>
      {listError && fleets.length > 0 ? (
        <p className="px-4 py-2 text-sm text-destructive" data-testid="fleets-error">
          {listError}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* fleet list rail — hidden on the manage face (the table IS the list).
            Below lg the rail stacks above the detail pane instead of taking a
            fixed 256px column out of a narrow viewport (at 820px with the cloud
            rail the detail pane would only get ~324px); an empty hub below lg
            skips the rail entirely so the detail's empty state is not doubled. */}
        <div
          className={`overflow-y-auto border-b border-border p-3 lg:border-b-0 lg:border-r ${
            hubView === "manage" && !selected
              ? "hidden"
              : `w-full lg:w-64 lg:shrink-0 ${
                  fleets.length === 0 && !fleetsLoading && !listError
                    ? "max-lg:hidden"
                    : "max-h-64 lg:max-h-none"
                }`
          }`}
          data-testid="fleet-list"
        >
          {fleets.length > 0 ? (
            <>
              <Input recipe="field.xs"
                value={fleetQuery}
                onChange={(e) => setFleetQuery(e.target.value)}
                placeholder={t("fleets.searchPlaceholder")}
                aria-label={t("fleets.searchPlaceholder")}
                data-testid="fleet-search"
                className="mb-2"
              />
              {visibleLive.map((f) => fleetCard(f))}
              {fleetQ && visibleLive.length === 0 && visibleArchived.length === 0 ? (
                <p className="px-1 py-4 text-xs text-muted-foreground" data-testid="fleet-search-empty">{t("fleets.searchEmpty")}</p>
              ) : null}
              {visibleArchived.length > 0 ? (
                <div className="mt-2 border-t border-border pt-2" data-testid="fleets-archived-group">
                  <Button variant="bare"
                    type="button"
                    onClick={() => setArchivedOpen((v) => !v)}
                    aria-expanded={archivedShown}
                    data-testid="fleets-archived-toggle"
                    className="flex w-full items-center gap-1 rounded-md px-1 py-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {archivedShown ? (
                      <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{t("fleets.archivedGroup", { count: visibleArchived.length })}</span>
                  </Button>
                  {archivedShown ? <div className="mt-2">{visibleArchived.map((f) => fleetCard(f))}</div> : null}
                </div>
              ) : null}
            </>
          ) : fleetsLoading ? (
            // Cold load: placeholders instead of the empty copy, so the list
            // never claims "还没有集群" before the answer has landed.
            <div className="space-y-2 px-1 py-2" aria-hidden="true" data-testid="fleets-loading">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-md border border-border bg-muted/40" />
              ))}
            </div>
          ) : listError ? (
            // The read failed — we may not claim "no teams". Offer the retry
            // here instead of the creation empty state.
            <ErrorState
              message={t("fleets.loadFailed", { error: listError })}
              onRetry={() => void listCache.refresh()}
              retryLabel={t("common.retry")}
              data-testid="fleets-load-error"
            />
          ) : (
            <div className="px-1 py-4" data-testid="fleets-empty">
              <p className="text-sm text-muted-foreground">{t("fleets.empty")}</p>
              <Button
                size="sm"
                className="mt-2"
                data-testid="fleets-empty-ai-draft"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("copilot-dock:open", {
                      detail: {
                        prompt: t("fleets.aiDraftPrompt", {
                          defaultValue: "帮我起草一个智能体团队：先说目标，我来细化成员与分工。",
                        }),
                      },
                    }),
                  )
                }
              >
                {t("fleets.aiDraft")}
              </Button>
              <Button variant="outline" size="sm" className="ml-2 mt-2" data-testid="fleets-empty-manual" onClick={() => setCreateOpen(true)}>
                {t("fleets.create")}
              </Button>
            </div>
          )}
        </div>

        {/* detail — cockpit when a fleet is selected; otherwise the hub face
            (overview default, manage table, owner board) by query switch */}
        <div ref={detailPaneRef} className="min-w-0 flex-1 overflow-y-auto p-3 lg:p-4" data-testid="fleet-detail">
          {!selected && fleetsLoading && fleets.length === 0 ? (
            // Cold load with no cache: the hub faces would otherwise render
            // their empty copy ("还没有智能体团队") while the list is still in
            // flight — a false state when teams do exist (loading-state-sweep).
            <div className="space-y-3" data-testid="fleets-overview-loading" aria-busy="true">
              <Skeleton className="h-7 w-48" />
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-28 w-full" />
                ))}
              </div>
            </div>
          ) : hubView === "manage" && !selected ? (
            <TeamsManagementView
              fleets={fleets}
              modelRoster={modelRoster ?? []}
              onPatch={managePatch}
              onBatch={manageBatch}
              onOpenCockpit={openFleet}
              onCreate={() => setCreateOpen(true)}
            />
          ) : selectedId && !detail ? (
            // Selected, but the cockpit read has not landed (deep link or a
            // fresh selection). Claiming the hub here would show the overview
            // as if the fleet had nothing — a false state (openspec:
            // loading-state-sweep).
            <div className="space-y-3" data-testid="fleet-detail-loading" aria-busy="true">
              <Skeleton className="h-7 w-48" />
              <Skeleton className="h-4 w-72" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : !detail || !selected ? (
            hubView === "owner" ? (
              <OwnerBoardStrip onSelect={openFleet} />
            ) : (
              <TeamsOverviewBoard
                roster={fleets}
                rosterError={listError}
                onRetryRoster={() => void listCache.refresh()}
                onSelect={openFleet}
                onOpenManage={() => setHubView("manage")}
                onOpenOwner={() => setHubView("owner")}
              />
            )
          ) : (
            <>
              <div className="flex h-full flex-col gap-3" data-testid="cockpit">
                {/* ── ① 身份与状态 ─────────────────────────────────────── */}
                <header className="flex flex-wrap items-center justify-between gap-2" data-testid="cockpit-header">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">{detail.fleet.name}</h2>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${STATE_STYLES[detail.fleet.state]}`}>
                      {t(`fleets.state.${detail.fleet.state}`)}
                    </span>
                    {detail.fleet.defaultModel ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{detail.fleet.defaultModel}</span>
                    ) : null}
                    {/* Shared disk (land-fleet-workspace-on-run-domain 4.1): the
                        fleet-declared root plus its source, so the cockpit shows
                        a disk only when the fleet actually declares one. */}
                    {detail.fleet.workspace?.root ? (
                      <span
                        className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary"
                        data-testid="cockpit-workspace"
                        title={t("fleets.workspace.source")}
                      >
                        {t("fleets.workspace.shared", { path: detail.fleet.workspace.root })}
                      </span>
                    ) : null}
                    <span className="text-xs text-muted-foreground">{t("fleets.membersCount", { count: detail.members.length })}</span>
                    {/* The count is `openDecisions` — the same number the fleet
                        row carries. Keying the badge off `decisions?.[0]` made a
                        payload that reports N open but ships no rows read
                        "Queue clear" while claiming N open (object-lens changed
                        this condition; the count and the badge must not disagree).
                        The first row is only the deep-link target when present. */}
                    {(detail.openDecisions ?? detail.decisions?.length ?? 0) > 0 ? (
                      detail.decisions?.[0] ? (
                        <a
                          data-testid="decisions-open"
                          className="rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1 text-xs text-destructive"
                          href={objectUrl("decision", detail.decisions[0].id, { fleetId: selected.id }) ?? undefined}
                        >
                          {t("fleets.decisions.waitingBadge", { count: detail.openDecisions ?? detail.decisions.length })}
                        </a>
                      ) : (
                        <Button variant="bare"
                          type="button"
                          data-testid="decisions-open"
                          className="rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1 text-xs text-destructive"
                          onClick={() => setDecisionsOpen(true)}
                        >
                          {t("fleets.decisions.waitingBadge", { count: detail.openDecisions })}
                        </Button>
                      )
                    ) : (
                      <Button variant="bare"
                        type="button"
                        data-testid="decisions-open"
                        className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                        onClick={() => setDecisionsOpen(true)}
                      >
                        {t("fleets.decisions.cleared")}
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.fleet.state === "active" ? (
                      <Button variant="outline" size="sm" onClick={() => patchFleet(selected.id, { state: "paused" })}>
                        {t("fleets.ops.pause")}
                      </Button>
                    ) : detail.fleet.state === "paused" ? (
                      <Button variant="outline" size="sm" onClick={() => patchFleet(selected.id, { state: "active" })}>
                        {t("fleets.ops.resume")}
                      </Button>
                    ) : null}
                    {detail.fleet.state !== "archived" ? (
                      <>
                        <Button variant="outline" size="sm" data-testid="member-create" onClick={() => setComposerFor(selected.id)}>
                          {t("fleets.addMember")}
                        </Button>
                        <details className="relative" data-testid="cockpit-more">
                          <summary className="inline-flex h-8 cursor-pointer list-none items-center rounded-md border border-border px-3 text-xs hover:bg-muted">
                            {t("fleets.more")}
                          </summary>
                          <div className="absolute right-0 z-30 mt-1 flex w-56 flex-col rounded-md border border-border bg-background p-1 shadow-lg">
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" data-testid="fleet-publish-card" onClick={() => setPublishOpen(true)}>
                              {t("teamCard.open")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" data-testid="fleet-console-open" onClick={() => navigate(`/fleets/${encodeURIComponent(selected.id)}/console`)}>
                              {t("console.title")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" data-testid="fleet-call-approvals" onClick={() => setApprovalsOpen(true)}>
                              {t("teamApprovals.open")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" data-testid="fleet-export-template" onClick={() => void exportTemplate(selected.id)}>
                              {t("fleets.ops.export")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" data-testid="fleet-promote-to-studio" onClick={() => setPromoteOpen(true)}>
                              {t("fleets.ops.promote")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted" onClick={() => setConfirmOps({ kind: "archive", id: selected.id, label: selected.name ?? selected.id })}>
                              {t("fleets.ops.archive")}
                            </Button>
                            <Button variant="bare" type="button" className="rounded px-2 py-1.5 text-left text-xs text-destructive hover:bg-muted" onClick={() => setConfirmOps({ kind: "dissolve", id: selected.id, label: selected.name ?? selected.id })}>
                              {t("fleets.ops.dissolve")}
                            </Button>
                          </div>
                        </details>
                      </>
                    ) : null}
                  </div>
                </header>

                {/* us-yz-workspace-lifecycle A1/A2: an archived workspace is
                    readable (never a 404) with an explicit notice and a restore
                    door back to the live list. */}
                {detail.fleet.state === "archived" ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/60 p-3"
                    data-testid="fleet-archived-notice"
                    role="status"
                  >
                    <span className="text-sm" data-testid="fleet-archived-notice-text">
                      {t("fleets.archivedNotice", { name: detail.fleet.name, defaultValue: detail.notice ?? "该 workspace 已归档（archived）" })}
                    </span>
                    <Button size="sm" variant="outline" data-testid="fleet-restore" onClick={() => void restoreFleet(selected.id)}>
                      {t("fleets.ops.restore")}
                    </Button>
                  </div>
                ) : null}

                {/* Template birth banner: an all-paused fleet from a template awaits
                    the owner's explicit start (install never auto-runs, D3). */}
                {detail.fleet.state === "paused" && detail.fleet.sourceTemplate ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/50 bg-warning/10 p-3" data-testid="fleet-await-start">
                    <span className="text-sm">{t("fleets.tpl.awaitStart")}</span>
                    <Button size="sm" data-testid="fleet-start" onClick={() => void memberAction(`/api/fleets/${selected.id}/start`, "POST")}>
                      {t("fleets.tpl.start")}
                    </Button>
                  </div>
                ) : null}
                {detail.blueprintId ? (
                  <Link
                    to={studioDocHref(detail.blueprintId)}
                    {...(isCrossOrigin(studioDocHref(detail.blueprintId)) ? { target: "_blank", rel: "noopener" } : {})}
                    className="inline-flex w-fit items-center gap-1 rounded-full border border-border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    data-testid="fleet-source-blueprint"
                  >
                    <Blocks className="h-3.5 w-3.5" />
                    {t("fleets.sourceBlueprint")}
                  </Link>
                ) : null}
                {detail.template?.updateAvailable ? (
                  <div className="flex flex-wrap items-center gap-2" data-testid="fleet-template-newer">
                    <span className="text-xs text-warning">
                      {t("fleets.tpl.newer", { v: detail.template.latestVersion })}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="fleet-template-upgrade"
                      onClick={() => setConfirmOps({ kind: "upgrade", id: selected.id, label: selected.name ?? selected.id })}
                    >
                      {t("fleets.tpl.upgrade")}
                    </Button>
                  </div>
                ) : null}

                {focusMissing ? (
                  <p className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="object-focus-missing">
                    {t("fleets.objectMissing", { defaultValue: "该对象已不存在" })}
                  </p>
                ) : null}

                {/* Decision banner: the queue's top items inline (severity first),
                    one click from 刀3's operations in the drawer. */}
                {detail.decisions && detail.decisions.length > 0 ? (
                  <a
                    className="flex w-full flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-left"
                    data-testid="fleet-decision-banner"
                    href={objectUrl("decision", detail.decisions[0]!.id, { fleetId: detail.fleet.id }) ?? undefined}
                  >
                    <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-xs text-destructive">
                      {t("fleets.decisions.waitingBadge", { count: detail.openDecisions ?? detail.decisions.length })}
                    </span>
                    {detail.decisions.slice(0, 2).map((d) => (
                      <span key={d.id} className="truncate text-xs text-muted-foreground">
                        <ObjectSummary kind="decision" raw={d as unknown as Record<string, unknown>} />
                      </span>
                    ))}
                  </a>
                ) : null}

                {/* Health chips. */}
                {detail.health ? (
                  <div className="flex flex-wrap gap-2 text-xs" data-testid="fleet-health">
                    <span title={t("fleets.hints.on_duty")} className="rounded-full bg-success/15 px-2 py-0.5 text-success">{t("fleets.health.onDuty")}: {detail.health.onDuty}</span>
                    <span title={t("fleets.hints.paused")} className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">{t("fleets.health.paused")}: {detail.health.paused}</span>
                    <span title={t("fleets.hints.missing")} className="rounded-full bg-warning/15 px-2 py-0.5 text-warning">{t("fleets.health.missing")}: {detail.health.missing}</span>
                    <span title={t("fleets.hints.vacant")} className="rounded-full bg-destructive/15 px-2 py-0.5 text-destructive">{t("fleets.health.vacant")}: {detail.health.vacant}</span>
                    <span title={t("fleets.hints.passive")} className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">{t("fleets.health.passive")}: {detail.health.passive}</span>
                    {detail.health.failing ? (
                      <Button variant="bare"
                        type="button"
                        onClick={() => setFailuresOnly((v) => !v)}
                        title={t("fleets.health.failureGroups.jump")}
                        className={`rounded-full bg-destructive/15 px-2 py-0.5 text-destructive hover:bg-destructive/25 ${failuresOnly ? "ring-1 ring-destructive" : ""}`}
                        data-testid="fleet-health-failing"
                      >
                        {t("fleets.health.failing")}: {detail.health.failing}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {detail.health?.budgetPressure ? (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="fleet-budget-pressure">
                    {t("fleets.health.budgetPressure", {
                      members: detail.health.budgetPressure.members,
                      failures: detail.health.budgetPressure.failures,
                      hours: detail.health.budgetPressure.windowHours,
                    })}
                    {detail.health.budgetPressure.since ? (
                      <span className="ml-1 text-destructive/80">
                        {t("fleets.health.budgetSince", { time: new Date(detail.health.budgetPressure.since).toLocaleString() })}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {detail.health?.failureGroups ? (
                  (() => {
                    const canJump = (detail.health?.failing ?? 0) > 0;
                    return (
                      <div
                        className={`flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs ${canJump ? "cursor-pointer hover:border-destructive/50" : ""}`}
                        data-testid="fleet-failure-groups"
                        role={canJump ? "button" : undefined}
                        tabIndex={canJump ? 0 : undefined}
                        onClick={canJump ? () => setFailuresOnly((v) => !v) : undefined}
                        onKeyDown={canJump ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setFailuresOnly((v) => !v); } } : undefined}
                      >
                        <span className="font-medium">{t("fleets.health.failureGroups.title")}</span>
                        {(["model_upstream", "timeout", "budget", "other"] as const).map((k) =>
                          detail.health!.failureGroups![k] > 0 ? (
                            <span key={k} data-testid={`failure-group-${k}`} className="rounded-full bg-muted px-2 py-0.5">
                              {t(`fleets.health.failureGroups.${k}`)} {detail.health!.failureGroups![k]}
                            </span>
                          ) : null,
                        )}
                        {detail.health.failureGroups.total > 0 ? (
                          <span className="text-muted-foreground">
                            {t("fleets.health.failureGroups.total", { total: detail.health.failureGroups.total })}
                          </span>
                        ) : null}
                        {detail.health.failureGroups.fallbackGap && detail.health.failureGroups.fallbackGap.missingFallback > 0 ? (
                          <span className="text-warning" data-testid="failure-group-fallback-gap">
                            {t("fleets.health.failureGroups.fallbackGap", {
                              missing: detail.health.failureGroups.fallbackGap.missingFallback,
                              members: detail.health.failureGroups.fallbackGap.members,
                            })}
                          </span>
                        ) : null}
                        {canJump ? (
                          <span className="ml-auto text-muted-foreground">
                            {failuresOnly ? t("fleets.health.failureGroups.clear") : t("fleets.health.failureGroups.jump")}
                          </span>
                        ) : null}
                      </div>
                    );
                  })()
                ) : null}

                {/* ── ② 运行主位 + 团队档案 ─────────────────────────────── */}
                <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
                  <div className="order-2 min-w-0 flex-1 overflow-y-auto xl:order-1" data-testid="cockpit-main">
                    {/* Design mode controls (v2 face 4): draft edges ride the
                        architect dry-run lane — nothing lands before an explicit
                        confirm on a passing draft. The entry lives in the rail's
                        协作 section; the controls render here, above the canvas. */}
                    {design ? (
                      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/5 p-2 text-xs" data-testid="design-panel">
                        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-primary">{t("fleets.design.on")}</span>
                        <Select unstyled
                          aria-label={t("fleets.design.edgeKind")}
                          className="rounded-md border border-border bg-card px-2 py-1"
                          value={newEdgeKind}
                          onChange={(e) => setNewEdgeKind(e.target.value)}
                          data-testid="design-kind"
                        >
                          {["handoff", "dispatch", "report"].map((k) => (
                            <option key={k} value={k}>
                              {t(`fleets.orch.edge.${k}`)}
                            </option>
                          ))}
                        </Select>
                        {removedEdgeKeys.length > 0 ? (
                          <span className="text-muted-foreground">{t("fleets.design.removed", { n: removedEdgeKeys.length })}</span>
                        ) : null}
                        <Input unstyled
                          type="number"
                          min={1}
                          placeholder={t("fleets.inspector.concurrency")}
                          aria-label={t("fleets.inspector.concurrency")}
                          className="w-28 rounded-md border border-border bg-card px-2 py-1"
                          value={fleetConcDraft ?? ""}
                          onChange={(e) => setFleetConcDraft(e.target.value)}
                          data-testid="design-concurrency"
                        />
                        <Select unstyled
                          aria-label={t("fleets.inspector.workbench")}
                          className="rounded-md border border-border bg-card px-2 py-1"
                          value={fleetWbDraft ?? detail.orchestration?.constraints?.workbench ?? ""}
                          onChange={(e) => setFleetWbDraft(e.target.value || null)}
                          data-testid="design-workbench"
                        >
                          <option value="">{t("fleets.inspector.concurrencyInherit")}</option>
                          <option value="off">{t("fleets.inspector.workbenchOff")}</option>
                          <option value="auto">{t("fleets.inspector.workbenchAuto")}</option>
                        </Select>
                        {dryRun && !dryRun.ok ? (
                          <span className="text-destructive" data-testid="design-errors">
                            {(dryRun.errors ?? []).map((e) => e.error).join("; ")}
                          </span>
                        ) : null}
                        {designError ? <span className="text-destructive">{designError}</span> : null}
                        <Button size="sm" className="ml-auto" disabled={!hasDraftOps || !dryRun?.ok || applying} onClick={() => void confirmDesign()} data-testid="design-confirm">
                          {t("fleets.design.confirm")}
                        </Button>
                        <Button size="sm" variant="outline" onClick={exitDesign} data-testid="design-exit">
                          {t("fleets.design.exit")}
                        </Button>
                      </div>
                    ) : null}

                    {detail.orchestration ? (
                      <Suspense
                        fallback={
                          <div className="space-y-2 py-4" data-testid="fleet-canvas-loading" aria-busy="true">
                            <Skeleton className="h-40 w-full" />
                            <Skeleton className="h-3 w-1/2" />
                          </div>
                        }
                      >
                        <FleetCanvas
                          fleetId={detail.fleet.id}
                          members={detail.members.map((m) => ({
                            id: m.id,
                            title: m.title,
                            kind: m.target.kind,
                            status: m.status,
                            statusReason: m.statusReason,
                            slots: (m.latestReport?.slots ?? []).map((s) => ({
                              key: s.key,
                              label: s.label,
                              value: s.value,
                              unit: s.unit,
                              trend: s.trend ?? null,
                            })),
                            lastRunAt: m.evidence.lastRunAt,
                            nextRunAt: m.evidence.nextRunAt,
                            cadenceEnabled: m.cadence?.enabled ?? false,
                            effectiveModel: m.target.kind === "persona" ? m.effectiveModel : null,
                            modelNotice: m.modelNotice,
                            lastTurnFailed: m.lastTurn ? m.lastTurn.status !== "ok" : false,
                            consecutiveFailures: m.consecutiveFailures,
                            diagnosis: m.diagnosis ?? null,
                            lastErrorKind: m.lastErrorKind ?? m.lastTurn?.errorKind ?? null,
                            lastTurnSkipped: m.lastTurn ? m.lastTurn.status === "skipped" : false,
                            skippedRounds: m.skippedRounds ?? 0,
                            botType: m.target.kind === "bot" ? (m.bot?.type ?? null) : null,
                          }))}
                          edges={detail.orchestration.edges.filter((e) => !(e.kind === "dispatch" && e.implicit))}
                          traffic={detail.edgeTraffic ?? []}
                          liveTurns={liveTurns}
                          recentResults={recentResults}
                          designMode={design}
                          highlightFailures={failuresOnly}
                          draftEdges={draftEdges}
                          removedEdgeKeys={removedEdgeKeys}
                          onConnectEdge={addDraftEdge}
                          onDraftEdgeRemove={removeDraftEdge}
                          onEdgeSelect={(e) => setEdgeInspectorFor(e)}
                          onNodeSelect={(id) => {
                            const m = detail.members.find((x) => x.id === id);
                            if (m) openInspector(m);
                          }}
                        />
                      </Suspense>
                    ) : null}

                    <details className="mt-3">
                      <summary className="cursor-pointer select-none text-xs text-muted-foreground">
                        {t("fleets.terms.title")} · {t("fleets.terms.intro")}
                      </summary>
                      <div className="mt-2 grid grid-cols-[auto_auto_auto] items-center gap-x-3 gap-y-1 text-xs">
                        {(t("fleets.terms.rows", { returnObjects: true }) as Array<[string, string]>).map(([from, to]) => (
                          <span key={`${from}-${to}`} className="contents">
                            <span className="text-muted-foreground line-through decoration-muted">{from}</span>
                            <span className="text-muted-foreground">→</span>
                            <span>{to}</span>
                          </span>
                        ))}
                      </div>
                    </details>
                  </div>

                  <TeamProfileRail
                    sections={{
                      structure: (
                        <>
                          <FleetStructureTree
                            tree={failuresOnly ? tree.filter(({ member }) => memberFailing(member)) : tree}
                            fleetState={detail.fleet.state}
                            onInspect={(m) => openInspector(m as MemberView)}
                            onDiagnose={(m) => openInspector(m as MemberView, "turns")}
                            onMemory={(m) => setMemoryFor(m as MemberView)}
                            onReport={(m) => setDrawerFor(m as MemberView)}
                            onOpenSession={(sid) => navigate(`/chat/${encodeURIComponent(sid)}`)}
                          />
                          <FleetRoleTrail fleetId={detail.fleet.id} />
                        </>
                      ),
                      collab: detail.orchestration ? (
                        <>
                          <FleetOrchestrationPanel
                            orchestration={detail.orchestration}
                            members={detail.members.map((m) => ({ id: m.id, title: m.title }))}
                            canDesign={detail.fleet.state !== "archived"}
                            onEnterDesign={() => setDesign(true)}
                          />
                          <Suspense fallback={<div className="p-4"><SkeletonList rows={3} /></div>}>
                            <FleetConfigBar
                              members={detail.members.map((m) => ({
                                id: m.id,
                                title: m.title,
                                effectiveModel: m.effectiveModel,
                                effort: m.effort,
                                contextBudget: m.contextBudget,
                                latestTurnUsage: m.latestTurnUsage ?? null,
                              }))}
                              edges={detail.orchestration.edges.filter((e) => !(e.kind === "dispatch" && (e as { implicit?: boolean }).implicit))}
                              traffic={detail.edgeTraffic ?? []}
                            />
                          </Suspense>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground" data-testid="fleet-orchestration-undeclared">
                          {t("fleets.rail.noOrchestration")}
                        </p>
                      ),
                      resources: (
                        <>
                          <FleetCapabilityPanel fleetId={detail.fleet.id} />
                          <FleetCredentialPack fleetId={detail.fleet.id} />
                          <Button variant="bare"
                            type="button"
                            className="w-full rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-muted disabled:opacity-50"
                            data-testid="cockpit-team-memory"
                            disabled={!detail.fleet.sourceTemplate?.packId}
                            title={detail.fleet.sourceTemplate?.packId ? t("fleets.rail.memory") : t("fleets.rail.notPublished")}
                            onClick={() => setTeamMemoryOpen(true)}
                          >
                            {t("fleets.rail.memory")}
                          </Button>
                        </>
                      ),
                      showcase: (
                        <>
                          <FleetGeneralView fleetId={detail.fleet.id} />
                          {publishedCard ? (
                            <div className="space-y-2" data-testid="cockpit-team-card">
                              {publishedCard.description ? (
                                <p className="line-clamp-2 text-xs text-muted-foreground">{publishedCard.description}</p>
                              ) : null}
                              <Suspense fallback={<div className="p-4"><SkeletonList rows={3} /></div>}>
                                <AgentSpecSheet
                                  variant="compact"
                                  testIdPrefix="cockpit-team-card-sheet"
                                  roles={publishedCard.posts.map((p) => ({ id: p.id, name: p.title }))}
                                  skillCount={publishedCard.skills.length}
                                />
                              </Suspense>
                              {publishedCard.pricing ? (
                                <span className="block text-[11px] text-muted-foreground">
                                  {t("teamDirectory.pricing.compact", {
                                    calls: publishedCard.pricing.callsPerDay,
                                    usd: publishedCard.pricing.usdPerDay,
                                  })}
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground" data-testid="cockpit-team-card-unpublished">
                              {t("fleets.rail.notPublished")}
                            </p>
                          )}
                          <Button variant="bare"
                            type="button"
                            className="w-full rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-muted"
                            data-testid="cockpit-console-link"
                            onClick={() => navigate(`/fleets/${encodeURIComponent(detail.fleet.id)}/console`)}
                          >
                            {t("fleets.rail.console")}
                          </Button>
                        </>
                      ),
                    }}
                  />
                </div>

                {/* ── ③ 回合与产出（默认折叠为一行摘要） ───────────────── */}
                <footer className="shrink-0 border-t border-border pt-2" data-testid="cockpit-footer">
                  <Button variant="bare"
                    type="button"
                    className="flex w-full items-center justify-between text-left text-xs text-muted-foreground"
                    data-testid="cockpit-footer-toggle"
                    aria-expanded={cockpitFooterOpen}
                    onClick={() => setCockpitFooterOpen((v) => !v)}
                  >
                    <span>{t("fleets.cockpitFooter")}</span>
                    <span>{cockpitFooterOpen ? t("fleets.collapse") : t("fleets.expand")}</span>
                  </Button>
                  {cockpitFooterOpen ? (
                    <div className="mt-2 space-y-3">
                      <Suspense
                        fallback={
                          <div className="py-2" data-testid="fleet-runs-loading" aria-busy="true">
                            <SkeletonList rows={2} />
                          </div>
                        }
                      >
                        <RunTimeline fleetId={detail.fleet.id} memberTitles={memberTitles} />
                      </Suspense>
                      {detail.stream && detail.stream.length > 0 ? (
                        <div data-testid="fleet-stream">
                          <h3 className="text-sm font-semibold" title={t("fleets.hints.stream")}>{t("fleets.stream.title")}</h3>
                          <div className="mt-2 flex flex-col gap-1.5">
                            {detail.stream.map((row) => (
                              <div key={row.memberId} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1.5 text-xs" data-testid={`stream-${row.memberId}`}>
                                <span className={`rounded-full px-2 py-0.5 ${STATUS_STYLES[row.status]}`}>{t(`fleets.status.${row.status}`)}</span>
                                <span className="font-medium">{row.title}</span>
                                {row.latestReport?.source === "derived" ? (
                                  <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">{t("fleets.report.derivedBadge")}</span>
                                ) : null}
                                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                  {row.latestReport ? row.latestReport.summary : t("fleets.stream.noReport")}
                                </span>
                                {row.latestReport?.sessionId ? (
                                  <Button variant="bare"
                                    type="button"
                                    className="rounded-sm border border-border px-1.5 py-px hover:bg-muted"
                                    onClick={() => navigate(`/chat/${encodeURIComponent(row.latestReport!.sessionId!)}`)}
                                  >
                                    {t("fleets.report.openSession")}
                                  </Button>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </footer>
              </div>
            </>
          )}
        </div>
      </div>

      {createOpen ? (
        <CreateFleetDialog
          onClose={() => setCreateOpen(false)}
          onCreated={async (id) => {
            setCreateOpen(false);
            await listCache.refresh();
            openFleet(id);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirmOps != null}
        onOpenChange={(open) => {
          if (!open) setConfirmOps(null);
        }}
        title={
          confirmOps?.kind === "upgrade"
            ? t("fleets.tpl.confirmTitle")
            : confirmOps?.kind === "dissolve"
              ? t("fleets.ops.dissolve")
              : t("fleets.ops.archive")
        }
        description={
          confirmOps
            ? confirmOps.kind === "upgrade"
              ? t("fleets.tpl.confirmBody")
              : t(confirmOps.kind === "dissolve" ? "fleets.ops.confirmDissolve" : "fleets.ops.confirmArchive")
            : ""
        }
        confirmLabel={
          confirmOps?.kind === "upgrade"
            ? t("fleets.tpl.upgrade")
            : confirmOps?.kind === "dissolve"
              ? t("fleets.ops.dissolve")
              : t("fleets.ops.archive")
        }
        cancelLabel={t("common.cancel")}
        variant={confirmOps?.kind === "upgrade" ? "default" : "danger"}
        onConfirm={() => {
          if (!confirmOps) return;
          if (confirmOps.kind === "upgrade") void upgradeTemplate(confirmOps.id);
          else if (confirmOps.kind === "dissolve") void dissolveFleet(confirmOps.id);
          else void patchFleet(confirmOps.id, { state: "archived" });
          setConfirmOps(null);
        }}
      />
      {promoteOpen && selected ? (
        <Dialog open onOpenChange={(o) => (!o ? (setPromoteOpen(false), setPromoteError(null)) : undefined)}>
          <DialogContent className="max-w-md" data-testid="fleet-promote-dialog">
            <DialogHeader>
              <DialogTitle>{t("fleets.promote.title", { name: selected.name ?? selected.id })}</DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-sm">
              <p>{t("fleets.promote.body")}</p>
              {/* The v1 fork scope, stated as the contract states it — including
                  what is NOT carried (promotion is not a snapshot). */}
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground" data-testid="fleet-promote-scope">
                <li>{t("fleets.promote.forked")}</li>
                <li>{t("fleets.promote.notForked")}</li>
              </ul>
              {promoteError ? (
                <p className="text-xs text-destructive" data-testid="fleet-promote-error">
                  {promoteError}
                </p>
              ) : null}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => (setPromoteOpen(false), setPromoteError(null))}>
                {t("common.cancel")}
              </Button>
              <Button
                disabled={promoteBusy}
                data-testid="fleet-promote-confirm"
                onClick={() => void promoteFleet(selected.id)}
              >
                {t("fleets.promote.action")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {selected ? (
        <PublishTeamCardDialog
          open={publishOpen}
          onOpenChange={setPublishOpen}
          fleetId={selected.id}
          fleetName={selected.name ?? selected.id}
          onChanged={(handle?: string | null) => {
            if (handle !== undefined) setPublishedHandle(handle);
            void loadDetail(selected.id);
          }}
        />
      ) : null}
      {composerFor ? (
        <MemberComposerDialog
          fleetId={composerFor}
          members={detail?.members ?? []}
          onClose={() => setComposerFor(null)}
          onDone={async () => {
            setComposerFor(null);
            await refresh();
          }}
        />
      ) : null}
      {swapFor ? (
        <SwapDialog
          member={swapFor}
          onClose={() => setSwapFor(null)}
          onDone={async () => {
            setSwapFor(null);
            await refresh();
          }}
        />
      ) : null}
      {teamMemoryOpen ? (
        <Suspense fallback={<div className="fixed inset-y-0 right-0 z-50 w-[25rem] max-w-[calc(100vw-2px)] border-l border-border bg-card p-4"><Skeleton className="mb-3 h-5 w-2/5" /><Skeleton className="mb-2 h-3 w-full" /><Skeleton className="mb-2 h-3 w-5/6" /><Skeleton className="h-3 w-4/6" /></div>}>
          <div className="fixed inset-y-0 right-0 z-50 flex w-[25rem] max-w-[calc(100vw-2px)] flex-col overflow-y-auto border-l border-border bg-card">
            <FleetMemoryDrawer
              agentId={null}
              packId={((detail?.fleet as unknown as { sourceTemplate?: { packId?: string } | null } | null)?.sourceTemplate?.packId) ?? null}
              fleetId={detail?.fleet.id ?? null}
              onClose={() => setTeamMemoryOpen(false)}
            />
          </div>
        </Suspense>
      ) : null}
      {memoryFor ? (
        <Suspense fallback={<div className="fixed inset-y-0 right-0 z-50 w-[25rem] max-w-[calc(100vw-2px)] border-l border-border bg-card p-4"><Skeleton className="mb-3 h-5 w-2/5" /><Skeleton className="mb-2 h-3 w-full" /><Skeleton className="mb-2 h-3 w-5/6" /><Skeleton className="h-3 w-4/6" /></div>}>
          <div className="fixed inset-y-0 right-0 z-50 flex w-[25rem] max-w-[calc(100vw-2px)] flex-col overflow-y-auto border-l border-border bg-card">
            <FleetMemoryDrawer
              agentId={memoryFor.target?.id ?? null}
              packId={((detail?.fleet as unknown as { sourceTemplate?: { packId?: string } | null } | null)?.sourceTemplate?.packId) ?? null}
              fleetId={detail?.fleet.id ?? null}
              onClose={() => setMemoryFor(null)}
            />
          </div>
        </Suspense>
      ) : null}
      {drawerFor ? (
        <ReportDrawer
          member={drawerFor}
          onClose={() => setDrawerFor(null)}
          onRefresh={refresh}
        />
      ) : null}
      {decisionsOpen && selected ? (
        <DecisionsDrawer
          fleetId={selected.id}
          onClose={() => setDecisionsOpen(false)}
          onDecided={refresh}
        />
      ) : null}
      {inspectorFor && selected ? (
        <Suspense fallback={<div className="fixed inset-y-0 right-0 z-40 w-[25rem] max-w-[calc(100vw-2px)] border-l border-border bg-card p-4"><Skeleton className="mb-3 h-5 w-2/5" /><Skeleton className="mb-2 h-3 w-full" /><Skeleton className="mb-2 h-3 w-5/6" /><Skeleton className="h-3 w-4/6" /></div>}>
          <MemberInspector
            member={inspectorFor}
            initialTab={inspectorTab}
            onClose={() => setInspectorFor(null)}
            onSwap={() => setSwapFor(inspectorFor)}
            onAction={async (path, method, body) => {
              await memberAction(path, method, body);
            }}
            onDecision={(item, op, choice) => inspectorDecision(item, op, choice)}
            navigate={(to) => navigate(to)}
          />
        </Suspense>
      ) : null}
      {edgeInspectorFor ? (
        <Suspense fallback={<div className="fixed inset-y-0 right-0 z-40 w-[25rem] max-w-[calc(100vw-2px)] border-l border-border bg-card p-4"><Skeleton className="mb-3 h-5 w-2/5" /><Skeleton className="mb-2 h-3 w-full" /><Skeleton className="mb-2 h-3 w-5/6" /><Skeleton className="h-3 w-4/6" /></div>}>
          <EdgeInspector
            edge={edgeInspectorFor}
            memberTitles={memberTitles}
            constraints={detail?.orchestration?.constraints ?? null}
            traffic={detail?.edgeTraffic ?? []}
            onClose={() => setEdgeInspectorFor(null)}
          />
        </Suspense>
      ) : null}
      {selected ? (
        <TeamApprovalsDialog
          open={approvalsOpen}
          onOpenChange={setApprovalsOpen}
          handle={publishedHandle}
          teamName={selected.name ?? selected.id}
        />
      ) : null}
    </div>
  );
}

// ── decisions drawer ─────────────────────────────────────────────────────────

const SEVERITY_STYLES: Record<DecisionItem["severity"], string> = {
  low: "bg-muted text-muted-foreground",
  normal: "bg-muted text-foreground",
  high: "bg-destructive/15 text-destructive",
};

// 改动证据块 (openspec: owner-inbox 3.2)。`detail.changes` 是结构化改动摘要，
// `detail.diff` 是 dry-run diff；两者都可能缺席。渲染纪律：有就渲染，都无则
// 整块不出现——不留一个空的可展开块假装「已展示证据」。
function renderDecisionDetail(item: DecisionItem, t: TFunction) {
  const detail = (item.detail ?? null) as { changes?: unknown; diff?: unknown } | null;
  const changes = detail?.changes ?? null;
  const diff = detail?.diff ?? null;
  if (!changes && !diff) return null;
  const asText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));
  return (
    <details className="mt-1" data-testid={`decision-detail-${item.id}`}>
      <summary className="cursor-pointer select-none text-xs text-muted-foreground">
        {item.itemType ? `${item.itemType} · ` : ""}{t("fleets.decisions.changesAndDiff")}
      </summary>
      <div className="mt-1 space-y-1">
        {changes ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]" data-testid={`decision-changes-${item.id}`}>
            {asText(changes)}
          </pre>
        ) : null}
        {diff ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]" data-testid={`decision-diff-${item.id}`}>
            {asText(diff)}
          </pre>
        ) : null}
      </div>
    </details>
  );
}

function DecisionsDrawer({
  fleetId,
  onClose,
  onDecided,
}: {
  fleetId: string;
  onClose: () => void;
  onDecided: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const navigate = useNavigate();
  const [showAll, setShowAll] = useState(false);
  // 委托分视 (add-deputy-decision-delegate)：主人待办 / 常务岗队列。
  const [view, setView] = useState<"owner" | "deputy">("owner");
  const [items, setItems] = useState<DecisionItem[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [counts, setCounts] = useState({ owner: 0, deputy: 0 });
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Per-item draft: the chosen option value + note (approve/amend/reject).
  const [drafts, setDrafts] = useState<Record<string, { choice: string; note: string }>>({});

  const load = useCallback(async () => {
    try {
      // 常务岗视图要「裁决中/已裁决/跟踪中」三态都在（spec「角标只计需要主人
      // 的事项」），所以视图本身就把 state 放宽到 all——只拉 open 会让已裁决项
      // 在 deputy 视图里凭空消失，主人看不到常务岗到底判了什么。
      const state = showAll || view === "deputy" ? "all" : "open";
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/decisions?state=${state}`);
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `list ${r.status}`);
      setItems(body.decisions ?? []);
      setOpenCount(body.openCount ?? 0);
      setCounts({
        owner: body.ownerOpenCount ?? body.openCount ?? 0,
        deputy: body.deputyOpenCount ?? 0,
      });
      setError(null);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }, [fleetId, showAll, view]);

  useEffect(() => {
    void load();
  }, [load]);

  const draftFor = (item: DecisionItem) =>
    drafts[item.id] ?? { choice: item.recommendation ?? item.options[0]?.value ?? "", note: "" };

  const act = async (item: DecisionItem, op: string, extra: Record<string, unknown> = {}) => {
    setBusyId(item.id);
    setError(null);
    try {
      const r = await fetch(
        `/api/fleets/${encodeURIComponent(fleetId)}/decisions/${encodeURIComponent(item.id)}/${op}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(extra),
        },
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `${op} ${r.status}`);
      await load();
      await onDecided();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            <span title={t("fleets.hints.queue")}>{t("fleets.decisions.drawerTitle")}</span>
            {openCount > 0 ? ` · ${t("fleets.decisions.waitingBadge", { count: openCount })}` : ""}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2" data-testid="decisions-view-switch">
          <Button variant="bare"
            type="button"
            data-testid="decisions-view-owner"
            onClick={() => setView("owner")}
            className={`inline-flex h-7 items-center rounded-md border px-2 text-xs ${view === "owner" ? "border-primary bg-primary/10 font-medium" : "border-border"}`}
          >
            {t("fleets.decisions.viewOwner")} · {counts.owner}
          </Button>
          <Button variant="bare"
            type="button"
            data-testid="decisions-view-deputy"
            onClick={() => setView("deputy")}
            className={`inline-flex h-7 items-center rounded-md border px-2 text-xs ${view === "deputy" ? "border-primary bg-primary/10 font-medium" : "border-border"}`}
          >
            {t("fleets.decisions.viewDeputy")} · {counts.deputy}
          </Button>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox unstyled checked={showAll} onChange={(e) => setShowAll(e.target.checked)} data-testid="decisions-show-all" />
          {t("fleets.decisions.showAll")}
        </label>
        {error ? <p className="text-sm text-destructive" data-testid="decisions-error">{error}</p> : null}
        <div className="flex flex-col gap-3" data-testid="decisions-list">
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("fleets.decisions.empty")}</p>
          ) : (
            items
              .filter((item) => (showAll ? true : (item.route ?? "owner") === view))
              .map((item) => {
              const draft = draftFor(item);
              return (
                <div
                  key={item.id}
                  data-testid={`decision-${item.id}`}
                  className="rounded-md border border-border p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${SEVERITY_STYLES[item.severity]}`}>
                      {t(`fleets.decisions.severity.${item.severity}`)}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                      {t(`fleets.decisions.state.${item.state}`)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.memberTitle ?? t("fleets.decisions.memberGone")}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(item.submittedAt).toLocaleString(locale)}
                    </span>
                    {item.sourceSessionId ? (
                      <Button variant="bare"
                        type="button"
                        className="rounded-sm border border-border px-1.5 py-px text-xs hover:bg-muted"
                        onClick={() => navigate(`/chat/${encodeURIComponent(item.sourceSessionId!)}`)}
                      >
                        {t("fleets.report.openSession")}
                      </Button>
                    ) : null}
                  </div>
                  {item.route === "deputy" || isAgentRuling(item.resolvedBy) || (item.escalations ?? 0) > 0 || item.revocableUntil || item.revokedAt ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2" data-testid={`decision-meta-${item.id}`}>
                      {item.route === "deputy" ? (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                          {t("fleets.decisions.routedDeputy")}
                        </span>
                      ) : null}
                      {(item.escalations ?? 0) > 0 ? (
                        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs text-warning">
                          {t("fleets.decisions.escalatedTimes", { count: item.escalations })}
                        </span>
                      ) : null}
                      {/* 裁决者是坐标或 owner（4.1）——按「是不是代理裁决」判，
                          而不是比对 "deputy" 字面量（那会让坐标形态静默不显示）。 */}
                      {isAgentRuling(item.resolvedBy) ? (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
                          {t("fleets.decisions.ruledByDeputy")}
                          {item.resolvedByModel ? ` · ${item.resolvedByModel}` : ""}
                        </span>
                      ) : null}
                      {item.revokedAt ? (
                        <span className="rounded-full bg-destructive/15 px-2 py-1 text-xs text-destructive" data-testid={`decision-revoked-${item.id}`}>
                          {t("fleets.decisions.revoked")}
                        </span>
                      ) : item.revocableUntil && item.revocableUntil > Date.now() ? (
                        <Button variant="bare"
                          type="button"
                          className="rounded-full border border-destructive/40 px-2 py-1.5 text-xs text-destructive"
                          data-testid={`decision-revoke-${item.id}`}
                          onClick={() => void act(item, "revoke", { reason: "" })}
                        >
                          {t("fleets.decisions.revoke")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  <p className="mt-2 text-sm font-medium" data-testid={`decision-question-${item.id}`}>
                    <a href={objectUrl("decision", item.id, { fleetId: fleetId }) ?? undefined} className="underline" data-testid={`decision-link-${item.id}`}>
                      <ObjectSummary kind="decision" raw={item as unknown as Record<string, unknown>} />
                    </a>
                  </p>
                  {/* 改动证据 (openspec: owner-inbox 3.2)：配置改动与承载变更的
                      detail 一直跟着响应回来，此前没有任何界面渲染它——等于让主人
                      盲批。有证据才渲染，无证据不留空块。 */}
                  {renderDecisionDetail(item, t)}
                  {(() => {
                    // 判定引用读面 (bind-decision-verdict-ref-and-turn-artifacts §1.2):
                    // 结构化行渲染可读摘要（判定标识 + 尺子 digest + 说明），不把原始
                    // JSON 直接甩给主人；纯文本存量行逐字照旧（parsed.text 即原文）。
                    const p = item.rulingEvidenceParsed;
                    if (!p || p.kind == null) return null;
                    if (p.kind === "verdict") {
                      const digest = p.rulerDigest ? ` @${p.rulerDigest.slice(0, 12)}` : "";
                      const outcome = p.outcome ? ` (${p.outcome})` : "";
                      return (
                        <p className="mt-1 text-xs text-muted-foreground" data-testid={`decision-evidence-${item.id}`}>
                          {t("fleets.decisions.evidence")}: {t("fleets.decisions.verdictPrefix")} {p.verdictRef}{digest}{outcome}{p.text ? ` — ${p.text}` : ""}
                        </p>
                      );
                    }
                    if (p.kind === "no-verdict-ref") {
                      if (!p.text) return null; // 无判定引用且无说明 ⇒ 无可展示，不留空块
                      return (
                        <p className="mt-1 text-xs text-muted-foreground" data-testid={`decision-evidence-${item.id}`}>
                          {t("fleets.decisions.evidence")}: {p.text}
                        </p>
                      );
                    }
                    // text / 存量纯文本
                    return p.text ? (
                      <p className="mt-1 text-xs text-muted-foreground" data-testid={`decision-evidence-${item.id}`}>
                        {t("fleets.decisions.evidence")}: {p.text}
                      </p>
                    ) : null;
                  })()}
                  {/* 执行事实 (spec「委托裁决的执行进度可追踪」)：已裁决但未回填
                      executed_at = 批了还没执行，主人必须能一眼分辨，而不是去查库。 */}
                  {item.state !== "open" && item.state !== "expired" ? (
                    <p
                      className="mt-1 text-xs text-muted-foreground"
                      data-testid={`decision-execution-${item.id}`}
                    >
                      {item.executedAt
                        ? `${t("fleets.decisions.executed")}: ${new Date(item.executedAt).toLocaleString(locale)}`
                        : t("fleets.decisions.notExecuted")}
                    </p>
                  ) : null}
                  {item.suggestedDeadline ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("fleets.decisions.suggested")}: {item.suggestedDeadline}
                    </p>
                  ) : null}
                  {item.recommendation ? (
                    <p className="text-xs text-muted-foreground">
                      {t("fleets.decisions.recommendation")}: {item.options.find((o) => o.value === item.recommendation)?.label ?? item.recommendation}
                    </p>
                  ) : null}
                  {item.state === "open" && item.route === "deputy" ? (
                    <Button variant="bare"
                      type="button"
                      data-testid={`decision-recall-${item.id}`}
                      className="mt-2 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                      onClick={() => void act(item, "recall")}
                    >
                      {t("fleets.decisions.recall")}
                    </Button>
                  ) : null}
                  {item.state === "open" ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <Select recipe="field.md"
                        data-testid={`decision-choice-${item.id}`}
                        value={draft.choice}
                        onChange={(e) => setDrafts((d) => ({ ...d, [item.id]: { ...draftFor(item), choice: e.target.value } }))}
                      >
                        {item.options.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </Select>
                      <Input
                        placeholder={t("fleets.decisions.notePlaceholder")}
                        value={draft.note}
                        onChange={(e) => setDrafts((d) => ({ ...d, [item.id]: { ...draftFor(item), note: e.target.value } }))}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={busyId === item.id} data-testid={`decision-approve-${item.id}`} onClick={() => void act(item, "approve", { choice: draft.choice, note: draft.note || undefined })}>
                          {t("fleets.decisions.approve")}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busyId === item.id} onClick={() => void act(item, "reject", { note: draft.note || undefined })}>
                          {t("fleets.decisions.reject")}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busyId === item.id} onClick={() => void act(item, "amend", { choice: draft.choice, note: draft.note || undefined })}>
                          {t("fleets.decisions.amend")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {item.resolution ? (
                        <span className="text-xs text-muted-foreground" data-testid={`decision-resolution-${item.id}`}>
                          {(() => {
                            const r = item.resolution;
                            return r.kind === "reject"
                              ? t("fleets.decisions.rejectedAs", { note: r.note ?? "" })
                              : `${t("fleets.decisions.choicePrefix")} ${item.options.find((o) => o.value === r.choice)?.label ?? r.choice ?? "—"}${r.note ? ` · ${r.note}` : ""}`;
                          })()}
                        </span>
                      ) : null}
                      {item.state === "expired" ? (
                        <Button size="sm" variant="outline" disabled={busyId === item.id} onClick={() => void act(item, "reopen")}>
                          {t("fleets.decisions.reopen")}
                        </Button>
                      ) : null}
                      {item.state === "approved" && !item.deliveredAt ? (
                        <>
                          <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs text-warning">
                            {item.memberDeleted ? t("fleets.decisions.awaitMember") : t("fleets.decisions.awaitDelivery")}
                          </span>
                          {!item.memberDeleted ? (
                            <Button size="sm" variant="outline" disabled={busyId === item.id} data-testid={`decision-execute-${item.id}`} onClick={() => void act(item, "execute-now")}>
                              {t("fleets.decisions.executeNow")}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                      {item.state === "delivered" ? (
                        <span className="text-xs text-success">{t("fleets.decisions.delivered")}</span>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── report drawer ────────────────────────────────────────────────────────────

function ReportDrawer({
  member,
  onClose,
  onRefresh,
}: {
  member: MemberView;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const navigate = useNavigate();
  const [rows, setRows] = useState<ReportEntry[]>(member.reportTimeline ?? []);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (before?: number) => {
      setLoading(true);
      try {
        const q = new URLSearchParams();
        if (before != null) q.set("before", String(before));
        q.set("limit", "20");
        const r = await fetch(
          `/api/fleets/${encodeURIComponent(member.fleetId)}/members/${encodeURIComponent(member.id)}/reports?${q}`,
        );
        if (!r.ok) return;
        const body = await r.json();
        setRows((prev) => (before == null ? body.reports : [...prev, ...body.reports]));
        setNextBefore(body.nextBefore ?? null);
      } finally {
        setLoading(false);
      }
    },
    [member.fleetId, member.id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[80vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t("fleets.report.drawerTitle")} — {member.title}
          </DialogTitle>
        </DialogHeader>
        {member.latestReport ? (
          <div className="rounded-md border border-border p-3" data-testid="report-drawer-latest">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{new Date(member.latestReport.at).toLocaleString(locale)}</span>
              <span className="rounded-full bg-muted px-2 py-0.5">
                {member.latestReport.source === "derived" ? t("fleets.report.derivedBadge") : t("fleets.report.selfBadge")}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {member.latestReport.slots.map((s) => (
                <span key={s.key} className="rounded-md bg-muted px-2 py-1 text-xs">
                  {s.label}: <span className="font-medium">{String(s.value)}{s.unit || ""}</span>
                </span>
              ))}
            </div>
            <p className="mt-2 text-sm">{member.latestReport.summary}</p>
            {member.latestReport.blockers.length > 0 ? (
              <p className="mt-1 text-xs text-destructive">
                {t("fleets.report.blockers")}: {member.latestReport.blockers.join(t("common.listSeparator"))}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("fleets.report.noReports")}</p>
        )}
        <div className="flex flex-col gap-2" data-testid="report-timeline">
          {rows.map((r) => (
            <div key={r.id} className="rounded-md border border-border p-2 text-xs" data-testid={`report-row-${r.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{new Date(r.at).toLocaleString(locale)}</span>
                <span className="rounded-full bg-muted px-1.5 py-0.5">{r.source === "derived" ? t("fleets.report.derivedBadge") : t("fleets.report.selfBadge")}</span>
                {r.sessionId ? (
                  <Button variant="bare"
                    type="button"
                    className="rounded-sm border border-border px-1.5 py-px hover:bg-muted"
                    onClick={() => navigate(`/chat/${encodeURIComponent(r.sessionId!)}`)}
                  >
                    {t("fleets.report.openSession")}
                  </Button>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3">
                {Object.entries(r.metrics).map(([k, m]) => (
                  <span key={k}>
                    {k}: <span className="font-medium">{String(m.value)}</span>
                  </span>
                ))}
              </div>
              <p className="mt-1 line-clamp-2">{r.summary}</p>
            </div>
          ))}
        </div>
        {nextBefore != null ? (
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load(nextBefore)}>
            {t("fleets.report.loadMore")}
          </Button>
        ) : null}
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => void onRefresh()}>
            {t("fleets.report.refresh")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── dialogs ─────────────────────────────────────────────────────────────────

function CreateFleetDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/fleets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `create ${r.status}`);
      onCreated(body.fleet.id);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("fleets.create")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Label htmlFor="fleet-name">{t("fleets.nameLabel")}</Label>
          <Input
            id="fleet-name"
            data-testid="fleet-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("fleets.namePlaceholder")}
          />
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button data-testid="fleet-create-submit" disabled={busy || !name.trim()} onClick={() => void submit()}>
              {t("fleets.create")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Target universe for the pickers: catalog chat personas + a2a entries, plus
// the cell's dynamic clusters.
function useTargets() {
  const { i18n } = useTranslation();
  const [targets, setTargets] = useState<CatalogTarget[]>([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [catR, clustersR] = await Promise.all([
          fetch(`/api/catalog?locale=${encodeURIComponent(i18n.language || "zh")}`).then((r) => r.json()).catch(() => null),
          fetch("/api/clusters/mine").then((r) => r.json()).catch(() => null),
        ]);
        if (!alive) return;
        const out: CatalogTarget[] = [];
        for (const a of catR?.agents ?? []) {
          if (a?.mode === "chat") out.push({ id: a.id, name: a.name ?? a.id, kind: "persona" });
          else if (a?.mode === "a2a") out.push({ id: a.id, name: a.name ?? a.id, kind: "a2a" });
        }
        for (const c of clustersR?.clusters ?? []) {
          out.push({ id: c.clusterId, name: c.name, kind: "cluster" });
        }
        setTargets(out);
      } catch {
        /* an unreachable catalog leaves the picker empty; creation refuses */
      }
    })();
    return () => {
      alive = false;
    };
  }, [i18n.language]);
  return targets;
}

// 节奏换算与工作区岗位抽屉共用一套（complete-team-authoring-loop 2.1）：
// 同一份「每天 09:00 到底等于哪条 cron」的语义，两个建岗面不能各写一份。
import { emptyCadenceDraft, resolveCadence, type CadenceDraft } from "@/lib/cadence-draft";
import { Select } from "@/components/ui/select";

function MemberComposerDialog({
  fleetId,
  members,
  onClose,
  onDone,
}: {
  fleetId: string;
  members: MemberView[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const targets = useTargets();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<CatalogTarget["kind"]>("persona");
  const [targetId, setTargetId] = useState("");
  const [parentId, setParentId] = useState("");
  const [cadence, setCadence] = useState<CadenceDraft>(emptyCadenceDraft());
  const [denseConfirm, setDenseConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const kindTargets = targets.filter((x) => x.kind === kind);

  const submit = async (confirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title,
          targetKind: kind,
          targetId,
          parentId: parentId || null,
          cadence: resolveCadence(cadence),
          ...(confirmed ? { confirmed: true } : {}),
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (body.code === "cadence_confirmation_required") {
          setDenseConfirm(true);
          return;
        }
        throw new Error(body.error ?? `create ${r.status}`);
      }
      onDone();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("fleets.addMember")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div>
            <Label htmlFor="member-title">{t("fleets.member.titleLabel")}</Label>
            <Input id="member-title" data-testid="member-title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="member-kind">{t("fleets.member.kindLabel")}</Label>
              <Select recipe="field.md"
                id="member-kind"
                data-testid="member-kind-select"
                className="w-full"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as CatalogTarget["kind"]);
                  setTargetId("");
                }}
              >
                <option value="persona">{t("fleets.kind.persona")}</option>
                <option value="cluster">{t("fleets.kind.cluster")}</option>
                <option value="a2a">{t("fleets.kind.a2a")}</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="member-target">{t("fleets.member.target")}</Label>
              <Select recipe="field.md"
                id="member-target"
                data-testid="member-target-select"
                className="w-full"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                <option value="">{t("fleets.member.targetPlaceholder")}</option>
                {kindTargets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor="member-parent">{t("fleets.member.parent")}</Label>
            <Select recipe="field.md"
              id="member-parent"
              data-testid="member-parent-select"
              className="w-full"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
            >
              <option value="">{t("fleets.member.noParent")}</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </Select>
          </div>
          <div className="rounded-md border border-border p-3">
            <Label>{t("fleets.member.cadence")}</Label>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <Select recipe="field.md"
                data-testid="member-cadence-mode"
                className="w-full"
                value={cadence.mode}
                onChange={(e) => setCadence((c) => ({ ...c, mode: e.target.value as CadenceDraft["mode"] }))}
              >
                <option value="none">{t("fleets.member.passive")}</option>
                <option value="hourly">{t("fleets.cadence.hourlyMode")}</option>
                <option value="daily">{t("fleets.cadence.dailyMode")}</option>
                <option value="custom">{t("fleets.cadence.customMode")}</option>
              </Select>
              {cadence.mode === "daily" ? (
                <Input
                  type="time"
                  data-testid="member-cadence-time"
                  value={cadence.time}
                  onChange={(e) => setCadence((c) => ({ ...c, time: e.target.value }))}
                />
              ) : cadence.mode === "custom" ? (
                <Input
                  data-testid="member-cadence-cron"
                  placeholder="0 9 * * *"
                  value={cadence.cron}
                  onChange={(e) => setCadence((c) => ({ ...c, cron: e.target.value }))}
                />
              ) : null}
            </div>
            {cadence.mode !== "none" ? (
              <div className="mt-2 flex flex-col gap-2">
                <Input
                  data-testid="member-cadence-tz"
                  placeholder={t("fleets.cadence.tzPlaceholder")}
                  value={cadence.tz}
                  onChange={(e) => setCadence((c) => ({ ...c, tz: e.target.value }))}
                />
                <Textarea
                  data-testid="member-cadence-prompt"
                  rows={3}
                  placeholder={t("fleets.cadence.promptPlaceholder")}
                  value={cadence.promptTemplate}
                  onChange={(e) => setCadence((c) => ({ ...c, promptTemplate: e.target.value }))}
                />
              </div>
            ) : null}
          </div>
          {denseConfirm ? (
            <div className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm" data-testid="dense-confirm">
              {t("fleets.dense.confirm")}
              <div className="mt-2 flex justify-end">
                <Button size="sm" data-testid="dense-confirm-submit" onClick={() => void submit(true)}>
                  {t("fleets.dense.accept")}
                </Button>
              </div>
            </div>
          ) : null}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              data-testid="member-create-submit"
              disabled={busy || !title.trim() || !targetId}
              onClick={() => void submit(denseConfirm)}
            >
              {t("fleets.addMember")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SwapDialog({ member, onClose, onDone }: { member: MemberView; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const targets = useTargets();
  // tool/bot kinds (fleet-ops-canvas widened the MemberView union) aren't
  // swappable catalog targets — the dialog opens on the closest legal kind.
  const [kind, setKind] = useState<CatalogTarget["kind"]>(
    (["persona", "cluster", "a2a"].includes(member.target.kind) ? member.target.kind : "persona") as CatalogTarget["kind"],
  );
  const [targetId, setTargetId] = useState("");
  const [freshSession, setFreshSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const kindTargets = targets.filter((x) => x.kind === kind);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(member.fleetId)}/members/${member.id}/swap`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetKind: kind, targetId, freshSession }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `swap ${r.status}`);
      onDone();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("fleets.swap")} — {member.title}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="swap-kind">{t("fleets.member.kindLabel")}</Label>
              <Select recipe="field.md"
                id="swap-kind"
                data-testid="swap-kind-select"
                className="w-full"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as CatalogTarget["kind"]);
                  setTargetId("");
                }}
              >
                <option value="persona">{t("fleets.kind.persona")}</option>
                <option value="cluster">{t("fleets.kind.cluster")}</option>
                <option value="a2a">{t("fleets.kind.a2a")}</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="swap-target">{t("fleets.member.target")}</Label>
              <Select recipe="field.md"
                id="swap-target"
                data-testid="swap-target-select"
                className="w-full"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                <option value="">{t("fleets.member.targetPlaceholder")}</option>
                {kindTargets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox unstyled
              data-testid="swap-fresh-session"
              checked={freshSession}
              onChange={(e) => setFreshSession(e.target.checked)}
            />
            {t("fleets.swapLine.freshSession")}
          </label>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button data-testid="swap-submit" disabled={busy || !targetId} onClick={() => void submit()}>
              {t("fleets.swap")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
