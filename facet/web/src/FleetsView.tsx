// FleetsView — the facet's own fleet organization surface (facet-owns-its-fleets
// 3.2). Reads and writes the facet's own `/api/fleets*` (no platform proxy).
//
// Two panes: the fleet list (left) and one fleet's organization detail
// (right). The detail reuses the SHARED `ConsoleBody` renderer over the facet
// console view model, so a team's organization renders identically on both
// hosts; the owner-side management actions (rename, pause, cadence edit,
// publish, answer a decision) live in this file and nowhere else.
//
// Organization + local dispatch: the fleet list, one fleet's organization, and
// — on a LOCAL board (openspec: facet-local-board) — two write faces over the
// tide ledger: wave dispatch (POST /api/fleets/:id/wave/dispatch) and one-post
// assignment (POST /api/fleets/:id/assign), plus the task-level panel
// (GET /api/fleets/:id/tasks).
//
// The outward read-only posture is unchanged: a HOSTED facet has login and no
// dispatch routes at all, and its `executor: null` still renders explicitly as
// "no executor attached". Every write result here is the ledger's own verdict —
// a refused/failed turn renders as such, never as a green "dispatched".

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConsoleBody } from "@platform/core/shared/components/console/ConsoleBody";
import { Button } from "@platform/core/shared/components/ui/button";
import { Card } from "@platform/core/shared/components/ui/card";
import { EmptyState, ErrorState, SkeletonList } from "@platform/core/shared/components/ui/states-kit";
import { StatusPill } from "@platform/core/shared/components/ui/status-pill";
import type { ConsoleViewModel } from "@platform/core/shared/components/console/console-types";
import { HumanBoardView, type FleetView as HumanFleetView } from "./HumanBoardView";
import {
  packDashboardHref,
  projectBoardHub,
} from "./lib/board-hub-model.mjs";
// `boards` is the pack-board hub; this widening keeps HumanBoardView's own
// union unchanged while the fleets deep-link accepts the new sub-view.
type FleetView = HumanFleetView | "boards";

// Shapes the hub reads off the same-origin installed-pack list.
type BoardHubPack = {
  packId?: string;
  name?: string;
  version?: number;
  manifest?: { dashboard?: unknown } | null;
};
import { EXECUTE_HARNESS_IDS } from "./cliFacts";
import { lt } from "./local-i18n";

interface TideOverviewWave {
  waveId: string;
  fleetId: string | null;
  status: string;
  startedAt: number | null;
  ageMs: number | null;
  counts: Record<string, number>;
  tasks: Array<{ taskId: string; changeId: string | null; status: string; gateVerdict: string | null }>;
}

interface TideOverview {
  ok: boolean;
  db: string | null;
  sampledAt: number;
  waves: TideOverviewWave[];
  empty?: { reason: string; path?: string; detail?: string } | null;
}

interface FleetSummary {
  id: string;
  name: string;
  state: string;
  origin: "facet";
  consoleSlug?: string | null;
  // facet-fleet-source-tracking: where the fleet came from (pack id + the cast
  // version it was landed from; null version = unknown for old rows).
  sourcePackId?: string | null;
  sourcePackVersion?: number | null;
}

interface FleetDetailPayload {
  fleet: FleetSummary;
  executor: null;
  members: Array<{ id: string; title: string; cadence: unknown; kpiSlots: unknown[]; harness: string | null; ref?: string | null; sourceRemoved?: boolean; origin?: string; parentId?: string | null; updatedAt?: number | null }>;
  edges: Array<{ id: string; kind: string; from: string; to: string }>;
  decisions: Array<{ id: string; question: string; severity: string; state: string }>;
  // Present when a re-cast left the source ahead of this fleet.
  staleSource?: { fleetPackVersion: number; latestPackVersion: number } | null;
  // Back-link target: the blueprint the fleet's pack was cast from, if known.
  sourceBlueprintId?: string | null;
}

const STATE_KIND: Record<string, "running" | "paused" | "neutral"> = {
  active: "running",
  paused: "paused",
  archived: "neutral",
};

// Run-domain post status → shared pill kind (merge-member-status-into-linked-
// console 4.1). Unknown / unreadable get the dashed "could not read" pill, not
// an ordinary grey, so an outage never reads as "nothing special".
const MEMBER_STATUS_KIND: Record<string, "running" | "paused" | "failed" | "waiting" | "neutral" | "unknown"> = {
  on_duty: "running",
  paused: "paused",
  missing: "waiting",
  failing: "failed",
  passive: "neutral",
  vacant: "neutral",
  no_executor: "neutral",
  run_unreadable: "unknown",
  unknown: "unknown",
};
const memberKind = (s: string) => MEMBER_STATUS_KIND[s] ?? "unknown";

// Role state is a run-domain fact (expose-role-state-to-facet 2.1). Only a
// summary crosses domains — never charter/memory text. Empty organs are
// reported as 未取得, not as an empty healthy roster.
interface FacetRoleState {
  genome?: { packId?: string | null; version?: number | null } | null;
  status?: string | null;
  statusBasis?: string | null;
  organs?: Record<string, unknown> | null;
}
interface RunMemberOverlay {
  title?: string;
  status?: string;
  alignment?: { by?: string; reason?: string };
  roleState?: FacetRoleState | null;
  roleReadable?: boolean;
  roleUnreadableReason?: string;
}
const ROLE_STATUS_KIND: Record<string, "running" | "waiting" | "failed" | "unknown"> = {
  producing: "running",
  idle: "waiting",
  down: "failed",
};
const ROLE_ORGANS = ["charter", "memory", "senses", "objective", "hands"] as const;

// An AG-UI run-lifecycle frame from the run domain (via this host's
// `/api/fleets/:id/stream` proxy). Transient: it never enters the fleet detail
// or any store — it is a live overlay and disappears on reload.
interface LiveRunFrame {
  type: "RUN_STARTED" | "RUN_FINISHED" | "RUN_ERROR";
  memberId?: string | null;
  message?: string | null;
  at?: number | null;
  // Local monotonic key: wire frames carry no stable unique id, and the list is
  // capped/transient, so a render key must not be the array index.
  _k?: number;
}
const LIVE_FRAME_TYPES = new Set(["RUN_STARTED", "RUN_FINISHED", "RUN_ERROR"]);

// ── Board payloads (openspec: facet-local-board 4.x) ────────────────────────
// These mirror the shapes facet/board-dispatch.js answers with. Optional fields
// are optional on purpose: an older host must not make this view throw.
interface BoardTaskResult {
  taskId: string | null;
  changeId: string | null;
  ok: boolean;
  status: string | null;
  gate?: { verdict: string; checks?: Array<{ id: string; status: string; reason?: string | null }>; missing?: string[] } | null;
  reason?: string | null;
  stopReason?: string | null;
}
interface WaveDispatchResult {
  ok: boolean;
  waveId: string | null;
  dispatched?: number;
  pending?: number;
  results?: BoardTaskResult[];
  rejected?: Array<{ change: string; taskId: string | null; reason: string }>;
}
interface AssignResult {
  memberId?: string;
  ok: boolean;
  text?: string | null;
  stopReason?: string | null;
  error?: string | null;
  code?: string | null;
  agentId?: string | null;
  packId?: string | null;
}
interface TaskPanel {
  v: number;
  waveIds: string[];
  counts: Record<string, number>;
  tasks: Array<{
    taskId: string | null;
    changeId: string | null;
    waveId: string | null;
    status: string | null;
    gateVerdict: "pass" | "fail" | "unknown" | "pending";
    gate?: { checks?: Array<{ id: string; status: string; reason?: string | null }> } | null;
    blocked: { isBlocked: boolean; reasons: string[] };
  }>;
  empty?: { reason: string; hint?: string } | null;
}

export function FleetsView({
  initialFleetId = null,
  onOpenStudio,
  view = "attention",
}: {
  initialFleetId?: string | null;
  onOpenStudio?: (blueprintId: string | null) => void;
  /** Human-board screen from `#/fleets?view=…` (App.tsx derives it from the hash). */
  view?: FleetView;
} = {}) {
  const { t } = useTranslation();
  const [fleets, setFleets] = useState<FleetSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(initialFleetId);
  const [detail, setDetail] = useState<FleetDetailPayload | null>(null);
  const [consoleView, setConsoleView] = useState<ConsoleViewModel | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Fleet rename (facet-fleet-from-cast 4.1): inline edit, committed on 保存.
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  // Member edit (4.2): which post is expanded, and its JSON drafts. Drafts are
  // parsed before send — a malformed JSON is refused in place, never sent.
  const [editingMember, setEditingMember] = useState<string | null>(null);
  const [cadenceDraft, setCadenceDraft] = useState("");
  const [slotsDraft, setSlotsDraft] = useState("");
  const [harnessDraft, setHarnessDraft] = useState("");
  const [editErr, setEditErr] = useState<string | null>(null);
  // staffing (facet-fleet-staffing): title/parent drafts + add-post input.
  const [titleDraft, setTitleDraft] = useState("");
  const [parentDraft, setParentDraft] = useState<string>("");
  // remember the updatedAt of the member whose editor is open, for the
  // optimistic-lock token (facet-fleet-integrity D5).
  const [openedUpdatedAt, setOpenedUpdatedAt] = useState<number | null>(null);
  const [newPostTitle, setNewPostTitle] = useState("");
  // edge add form: kind + from + to (post ids)
  const [edgeKind, setEdgeKind] = useState("handoff");
  const [edgeFrom, setEdgeFrom] = useState("");
  const [edgeTo, setEdgeTo] = useState("");
  // Live run-lifecycle overlay (facet-agui-run-and-review 2.2/7.x). Only
  // subscribed when the team is linked to a run domain; frames are transient.
  const [liveFrames, setLiveFrames] = useState<LiveRunFrame[]>([]);
  const liveSeq = useRef(0);
  const [liveStatus, setLiveStatus] = useState<"idle" | "connecting" | "live" | "unavailable">("idle");
  // ACP preference plane: the editor moved to the settings surface
  // (facet-settings-surface D4 — one editing implementation, two doors). The
  // board keeps only a deep link to #/settings/prefs.
  // Tide progress (user: "tide 的看板看不到进度"): the tide ledger is a SEPARATE
  // file (~/.facet/tide.db) — projected read-only by /api/tide/overview.
  const [tideOverview, setTideOverview] = useState<TideOverview | null>(null);
  const [tideErr, setTideErr] = useState<string | null>(null);
  // Pack board hub (tide-board-multi-pack-hub): installed packs come from the
  // same origin the pack-dashboard host uses; a failed read stays an error,
  // never an empty board that reads like "no pack has dashboards".
  const [hubPacks, setHubPacks] = useState<BoardHubPack[] | null>(null);
  const [hubErr, setHubErr] = useState<string | null>(null);
  // Board write faces (facet-local-board 4.1): wave dispatch form + result,
  // one-post assignment, and the task-level panel.
  const [waveOpen, setWaveOpen] = useState(false);
  const [waveChanges, setWaveChanges] = useState("");
  const [waveLimit, setWaveLimit] = useState("1");
  const [waveResult, setWaveResult] = useState<WaveDispatchResult | null>(null);
  const [waveErr, setWaveErr] = useState<string | null>(null);
  const [assignFor, setAssignFor] = useState<string | null>(null);
  const [assignPrompt, setAssignPrompt] = useState("");
  const [assignResult, setAssignResult] = useState<AssignResult | null>(null);
  const [assignErr, setAssignErr] = useState<string | null>(null);
  const [taskPanel, setTaskPanel] = useState<TaskPanel | null>(null);
  const [taskErr, setTaskErr] = useState<string | null>(null);
  const [cancellingTask, setCancellingTask] = useState<string | null>(null);
  const [cancelErr, setCancelErr] = useState<string | null>(null);
  const [cancelResult, setCancelResult] = useState<{ taskId: string; noop?: boolean; message?: string } | null>(null);

  const loadList = useCallback(async () => {
    setListError(null);
    try {
      const r = await fetch("/api/fleets?includeArchived=1");
      if (r.status === 401) {
        setListError("forbidden");
        return;
      }
      if (!r.ok) {
        setListError("unavailable");
        return;
      }
      const body = (await r.json()) as { fleets: FleetSummary[] };
      setFleets(body.fleets ?? []);
      setSelected((cur) => cur ?? body.fleets?.[0]?.id ?? null);
    } catch {
      setListError("unavailable");
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // Task-level panel (design D4): the ledger's own task rows for this fleet.
  // A 401/404/500 is reported as unreadable — never as an empty board that
  // reads like "nothing is assigned".
  const loadTasks = useCallback(async (id: string) => {
    setTaskErr(null);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(id)}/tasks`);
      if (!r.ok) {
        setTaskPanel(null);
        setTaskErr(r.status === 404 ? "absent" : "unavailable");
        return;
      }
      setTaskPanel((await r.json()) as TaskPanel);
    } catch {
      setTaskPanel(null);
      setTaskErr("unavailable");
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailError(null);
    setDetail(null);
    setConsoleView(null);
    setEditingMember(null);
    setRenaming(false);
    setEditErr(null);
    // Board state is per-fleet: a stale wave/assign result from the previous
    // fleet must not follow the selection.
    setWaveResult(null);
    setWaveErr(null);
    setAssignFor(null);
    setAssignResult(null);
    setAssignErr(null);
    setTaskPanel(null);
    setTaskErr(null);
    void loadTasks(id);
    try {
      const [detailRes, consoleRes] = await Promise.all([
        fetch(`/api/fleets/${encodeURIComponent(id)}`),
        fetch(`/api/fleets/${encodeURIComponent(id)}/console?surface=platform`),
      ]);
      if (!detailRes.ok) {
        setDetailError(detailRes.status === 401 ? "forbidden" : "unavailable");
        return;
      }
      const d = (await detailRes.json()) as FleetDetailPayload;
      setDetail(d);
      if (consoleRes.ok) setConsoleView((await consoleRes.json()) as ConsoleViewModel);
    } catch {
      setDetailError("unavailable");
    }
  }, [loadTasks]);

  useEffect(() => {
    if (selected) void loadDetail(selected);
  }, [selected, loadDetail]);

  // A team is "linked" only when the console read actually returned run facts
  // from a run domain. Absent/unreachable is NOT linked — write controls must
  // stay disabled rather than guess (facet-agui-run-and-review D6).
  const runLinked = consoleView?.runDomain?.linked === true;

  // Titles for run-domain members, read from the overlaid team block. The run
  // domain's member ids differ from this host's, so a live frame's memberId is
  // resolved here before falling back to "unknown".
  const runMemberTitles = (() => {
    const team = consoleView?.blocks?.find((b) => b.block === "team");
    const members = (team?.data as { members?: Array<{ id?: string; title?: string }> } | undefined)?.members;
    const map = new Map<string, string>();
    if (Array.isArray(members)) for (const m of members) if (m?.id && m?.title) map.set(m.id, m.title);
    return map;
  })();

  // Run-domain status per post, read from the merged team block. Lookup is by
  // title (the alignment key); posts the run domain could not be paired with
  // are reported, never shown with a guessed status.
  const runMemberByTitle = (() => {
    const team = consoleView?.blocks?.find((b) => b.block === "team");
    const members = (team?.data as { members?: RunMemberOverlay[] } | undefined)?.members;
    const map = new Map<string, RunMemberOverlay>();
    if (Array.isArray(members)) for (const m of members) if (m?.title) map.set(m.title, m);
    return map;
  })();

  // Subscribe to the run domain's AG-UI lifecycle stream (proxied by this host).
  // Transient by design: frames are never written back to the detail/store, and
  // a failed stream degrades to "unavailable" without touching the snapshot.
  useEffect(() => {
    if (!selected || !runLinked) {
      setLiveFrames([]);
      setLiveStatus("idle");
      return;
    }
    let es: EventSource;
    setLiveFrames([]);
    setLiveStatus("connecting");
    try {
      es = new EventSource(`/api/fleets/${encodeURIComponent(selected)}/stream`);
    } catch {
      setLiveStatus("unavailable");
      return;
    }
    es.onopen = () => setLiveStatus("live");
    es.onmessage = (ev: MessageEvent) => {
      let frame: LiveRunFrame | null = null;
      try {
        frame = JSON.parse(ev.data) as LiveRunFrame;
      } catch {
        return;
      }
      if (!frame || !LIVE_FRAME_TYPES.has(frame.type)) return;
      liveSeq.current += 1;
      const frameKey = liveSeq.current;
      setLiveFrames((cur) => [...cur, { ...frame, _k: frameKey } as LiveRunFrame].slice(-20));
    };
    es.onerror = () => {
      // Close so the browser does not reconnect-hammer a down run domain; the
      // snapshot above stays readable.
      setLiveStatus("unavailable");
      es.close();
    };
    return () => es.close();
  }, [selected, runLinked]);

  const loadTide = useCallback(async () => {
    setTideErr(null);
    try {
      const r = await fetch("/api/tide/overview");
      const body = (await r.json().catch(() => null)) as (TideOverview & { error?: string }) | null;
      if (!r.ok || !body) {
        setTideErr(body?.error ?? `HTTP ${r.status}`);
        return;
      }
      setTideOverview(body);
    } catch {
      setTideErr("network");
    }
  }, []);

  useEffect(() => {
    if (view !== "boards" || hubPacks !== null || hubErr !== null) return;
    let alive = true;
    fetch("/api/mypacks")
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = (await r.json()) as { packs?: BoardHubPack[] };
        if (alive) setHubPacks(Array.isArray(d?.packs) ? d.packs : []);
      })
      .catch((e: unknown) => {
        if (alive) setHubErr(e instanceof Error ? e.message : "network");
      });
    return () => {
      alive = false;
    };
  }, [view, hubPacks, hubErr]);

  useEffect(() => {
    void loadTide();
  }, [loadTide]);

  // ── Board writes (facet-local-board 4.1) ──────────────────────────────────
  // Both POSTs are long by nature (an ACP turn can run minutes). The button
  // stays busy, and the RESULT is rendered from the server's own payload:
  // ok / stopReason / gate verdict. Nothing here turns "HTTP 200" into "done".
  const dispatchWave = async (fleetId: string) => {
    const changes = waveChanges
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setWaveErr(null);
    setWaveResult(null);
    if (changes.length === 0) {
      setWaveErr(t("facetFleets.board.waveNothing"));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/wave/dispatch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changes, limit: Math.max(1, Number(waveLimit) || 1) }),
      });
      const body = (await r.json().catch(() => null)) as (WaveDispatchResult & { error?: string }) | null;
      if (!r.ok) {
        setWaveErr(body?.error ?? `HTTP ${r.status}`);
        return;
      }
      setWaveResult(body as WaveDispatchResult);
      await loadTasks(fleetId);
    } catch {
      setWaveErr(t("facetFleets.board.waveFailed", { error: "network" }));
    } finally {
      setBusy(false);
    }
  };

  const assignPost = async (fleetId: string, memberId: string) => {
    const prompt = assignPrompt.trim();
    setAssignErr(null);
    setAssignResult(null);
    if (!prompt) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/assign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ memberId, prompt }),
      });
      const body = (await r.json().catch(() => null)) as AssignResult | null;
      if (!body) {
        setAssignErr(t("facetFleets.board.assignFailed", { stopReason: `HTTP ${r.status}` }));
        return;
      }
      setAssignResult({ ...body, memberId });
    } catch {
      setAssignErr(t("facetFleets.board.assignFailed", { stopReason: "network" }));
    } finally {
      setBusy(false);
    }
  };

  const cancelTask = async (fleetId: string, taskId: string) => {
    setCancelErr(null);
    setCancelResult(null);
    setCancellingTask(taskId);
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const body = (await r.json().catch(() => null)) as { ok: boolean; noop?: boolean; message?: string; error?: string; code?: string; task?: unknown } | null;
      if (!r.ok || !body?.ok) {
        setCancelErr(body?.error ?? `HTTP ${r.status}`);
        return;
      }
      setCancelResult({ taskId, noop: body.noop, message: body.message });
      await loadTasks(fleetId);
    } catch {
      setCancelErr(t("facetFleets.board.cancelFailed", { error: "network" }));
    } finally {
      setCancellingTask(null);
      setBusy(false);
    }
  };

  const gateLabel = (v: TaskPanel["tasks"][number]["gateVerdict"]): string =>
    v === "pass"
      ? t("facetFleets.board.gatePass")
      : v === "fail"
        ? t("facetFleets.board.gateFail")
        : v === "unknown"
          ? t("facetFleets.board.gateUnknown")
          : t("facetFleets.board.gatePending");

  const createFleet = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/fleets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: t("facetFleets.newFleetName") }),
      });
      const body = await r.json().catch(() => ({}));
      if (r.ok && body.fleet?.id) {
        await loadList();
        setSelected(body.fleet.id);
      }
    } finally {
      setBusy(false);
    }
  };

  // PATCH a fleet row; a 409 is a run-domain authority refusal — surface it.
  const patchFleet = async (id: string, updates: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(updates),
      });
      const body = await r.json().catch(() => ({}));
      if (r.status === 409) {
        setDetailError(body.error ?? "readonly");
        return;
      }
      if (r.ok) {
        await loadList();
        await loadDetail(id);
      }
    } finally {
      setBusy(false);
    }
  };

  // us-yz-workspace-lifecycle A2: restore an archived workspace (and its run
  // domain counterpart for linked teams); server preserves team/roster/runs.
  const restoreFleet = async (id: string) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(id)}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setDetailError(body.error ?? `restore ${r.status}`);
        return;
      }
      await loadList();
      await loadDetail(id);
    } finally {
      setBusy(false);
    }
  };

  // A post's declaration edits (cadence/kpiSlots/harness/title). organization
  // only — same routes the fleet PATCH uses, one member row at a time.
  const patchMember = async (fleetId: string, memberId: string, updates: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/members/${encodeURIComponent(memberId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(updates),
      });
      const body = await r.json().catch(() => ({}));
      if (r.status === 409) {
        // A lock conflict carries currentUpdatedAt; a readonly fleet does not.
        if (body.currentUpdatedAt != null) {
          setEditErr(t("facetFleets.editConflict"));
        } else {
          setDetailError(body.error ?? "readonly");
        }
        return false;
      }
      if (r.ok) { await loadDetail(fleetId); return true; }
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Staffing (facet-fleet-staffing): add/delete posts, add/delete edges.
  const addMember = async (fleetId: string, title: string) => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: title.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (r.status === 409) { setDetailError(body.error ?? "readonly"); return; }
      if (r.ok) await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };
  const deleteMember = async (fleetId: string, memberId: string) => {
    if (!window.confirm(t("facetFleets.confirmDeleteMember"))) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/members/${encodeURIComponent(memberId)}`, { method: "DELETE" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 409) { setDetailError(body.error ?? "readonly"); return; }
      if (r.ok) await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };
  const addEdge = async (fleetId: string, kind: string, from: string, to: string) => {
    if (!from || !to || from === to) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/edges`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, from, to }),
      });
      const body = await r.json().catch(() => ({}));
      if (r.status === 409) { setDetailError(body.error ?? "readonly"); return; }
      if (!r.ok) { setDetailError(body.error ?? "add edge failed"); return; }
      await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };
  const deleteEdge = async (fleetId: string, edgeId: string) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/edges/${encodeURIComponent(edgeId)}`, { method: "DELETE" });
      if (r.ok) await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };

  // Answer a decision item (records the ruling; nothing dispatches).
  const answerDecision = async (fleetId: string, decisionId: string, choice: string) => {    setBusy(true);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(fleetId)}/decisions/${encodeURIComponent(decisionId)}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice }),
      });
      if (r.ok) await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };

  // Answer a RUN-DOMAIN decision (facet-agui-run-and-review 3.2): forward to the
  // run domain through this host's route, then re-read — never set local state
  // optimistically. 400/502 surface as errors.
  const answerRunDecision = async (decisionId: string, op: "approve" | "reject", choice?: string) => {
    if (!selected) return;
    setBusy(true);
    setDetailError(null);
    try {
      const r = await fetch(`/api/fleets/${encodeURIComponent(selected)}/decisions/${encodeURIComponent(decisionId)}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // approve carries the picked option value; the run domain requires it.
        body: JSON.stringify(choice != null ? { op, choice } : { op }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        setDetailError(body.error ?? t("facetFleets.answerFailed"));
        return;
      }
      await loadDetail(selected);
    } catch {
      setDetailError(t("facetFleets.answerUnreachable"));
    } finally {
      setBusy(false);
    }
  };

  // Rebuild structure from the source pack's newest version (facet-fleet-source-
  // tracking D2): explicit, destructive — replaces members/edges, keeps id/
  // state/slug. Only offered when the detail carries a staleSource.
  // Rebuild = ref-aligned merge (facet-fleet-iteration-depth): dry-run first to
  // show what changes, then the owner confirms. Keeps their post edits, adds new
  // posts, marks dropped posts "removed from source" (never silently deletes).
  const rebuildFromSource = async (fleetId: string) => {
    if (!detail?.fleet.sourcePackId) return;
    setBusy(true);
    try {
      const preview = await fetch("/api/fleets/from-pack", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId: detail.fleet.sourcePackId, rebuild: true, dryRun: true }),
      });
      const pv = await preview.json().catch(() => ({}));
      if (!preview.ok) {
        setDetailError(pv.error ?? "preview failed");
        return;
      }
      const d = pv.preview ?? { added: [], removed: [], keptEdits: [] };
      const line = (arr: unknown[]) =>
        arr.length ? arr.join(t("facetFleets.listSeparator")) : t("facetFleets.none");
      const ok = window.confirm(
        t("facetFleets.rebuildConfirm", {
          added: line(d.added),
          kept: line(d.keptEdits),
          removed: line(d.removed),
        }),
      );
      if (!ok) return;
      const r = await fetch("/api/fleets/from-pack", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId: detail.fleet.sourcePackId, rebuild: true }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setDetailError(body.error ?? "rebuild failed");
        return;
      }
      await loadDetail(fleetId);
    } finally {
      setBusy(false);
    }
  };

  // Pack board hub (tide-board-multi-pack-hub): `#/fleets?view=boards`.
  // The hub is its own page — pack boards and the tide human board are two
  // labelled blocks, never a retitled single board.
  if (view === "boards") {
    return (
      <div className="space-y-4" data-testid="facet-board-hub">
        <h1 className="text-2xl font-semibold tracking-tight">{t("facetFleets.board.hubTitle", { defaultValue: "看板总览" })}</h1>
        {hubErr ? (
          <ErrorState message={hubErr} onRetry={() => { setHubErr(null); setHubPacks(null); }} retryLabel={t("common.retry")} />
        ) : hubPacks === null ? (
          <SkeletonList rows={3} />
        ) : (
          <>
            <Card title={t("facetFleets.board.hubPackTitle", { defaultValue: "功能集看板（按 pack 分组）" })} data-testid="facet-board-hub-packs">
              {(() => {
                const hub = projectBoardHub(hubPacks);
                return hub.packBoards.length === 0 ? (
                  <EmptyState title={t("facetFleets.board.hubNoPacks", { defaultValue: "暂无已安装且带看板的功能集" })} />
                ) : (
                  <ul className="space-y-2">
                    {hub.packBoards.map((b) => (
                      <li key={b.packId} className="flex items-center justify-between gap-3 text-sm" data-testid={`facet-board-hub-pack-${b.packId}`}>
                        <span>
                          <span className="font-medium">{b.title}</span>
                          <span className="ml-2 font-mono text-xs text-muted-foreground">{b.packId} · {String(b.version ?? "—")}</span>
                          <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">pack: {b.source}</span>
                        </span>
                        <a className="inline-flex h-7 items-center justify-center rounded-md border border-input bg-background px-2 text-xs hover:bg-accent" href={packDashboardHref(b)} target="_blank" rel="noreferrer" data-testid={`facet-board-hub-open-${b.packId}`}>{t("facetFleets.board.hubOpen", { defaultValue: "打开看板" })}</a>
                      </li>
                    ))}
                  </ul>
                );
              })()}
            </Card>
            <Card title={t("facetFleets.board.hubHumanTitle", { defaultValue: "tide 人工看板（非 pack 来源）" })} data-testid="facet-board-hub-human">
              <p className="text-xs text-muted-foreground">{lt("来源：")}{projectBoardHub(hubPacks).humanBoard.source}</p>
              <ul className="mt-2 space-y-1">
                {projectBoardHub(hubPacks).humanBoard.subViews.map((s) => (
                  <li key={s.key}>
                    <a className="inline-flex min-h-7 items-center text-sm underline" href={s.hash} data-testid={`facet-board-hub-human-${s.key}`}>{lt(s.label)}</a>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>
    );
  }

  if (listError === "forbidden") {
    return <EmptyState title={t("console.states.forbidden")} />;
  }
  if (listError === "unavailable") {
    return <ErrorState message={t("console.states.unavailable")} onRetry={loadList} retryLabel={t("common.retry")} />;
  }
  if (fleets === null) return <SkeletonList rows={4} />;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t("facetFleets.title")}</h1>
      {/* 人看板（add-human-tide-board 2.1）：attention 作首屏，故事全景与系统
          活动走 `?view=` 深链。三屏的次序与判词全部来自服务端响应——这一层
          不重排、不重算；介入按钮的可见性也只读 intervention.available。 */}
      <HumanBoardView view={view} />
      {/* Tide progress panel — the wave/task ledger the whole workspace runs on.
          Separate file from fleets.db, so this is its own read face. */}
      {tideErr ? (
        <Card data-testid="facet-tide-overview">
          <p className="text-xs text-destructive">tide: {tideErr}</p>
        </Card>
      ) : tideOverview ? (
        <Card
          title={t("facetFleets.tide.title")}
          actions={<Button size="xs" variant="outline" onClick={() => void loadTide()} data-testid="facet-tide-refresh">{t("facetFleets.board.taskRefresh")}</Button>}
          data-testid="facet-tide-overview"
        >
          {tideOverview.waves.length === 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="facet-tide-empty">
              {tideOverview.empty?.reason === "tide_db_missing"
                ? t("facetFleets.tide.missing", { path: tideOverview.empty.path ?? "" })
                : t("facetFleets.tide.none")}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {tideOverview.waves.map((w) => {
                const parts = Object.entries(w.counts).map(([k, n]) => `${k}=${n}`).join(" · ");
                const done = Object.keys(w.counts).length === 0;
                return (
                  <li key={w.waveId} className="text-xs">
                    <span className={`mr-2 inline-block rounded px-1.5 py-0.5 ${w.status === "open" ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>
                      {w.status}
                    </span>
                    <span className="font-mono">{w.tasks.map((t) => t.changeId).filter(Boolean).join(", ") || w.waveId}</span>
                    <span className="ml-2 text-muted-foreground">{done ? t("facetFleets.tide.noTasks") : parts}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[18rem_1fr]" data-testid="facet-fleets-view">
      <Card
        actions={
          <Button size="xs" onClick={() => void createFleet()} disabled={busy} data-testid="facet-fleets-create">
            {t("facetFleets.create")}
          </Button>
        }
      >
        {fleets.length === 0 ? (
          <EmptyState
            title={t("facetFleets.empty")}
            hint={t("facetFleets.emptyNextHint")}
            action={
              <a
                href="#/packs"
                className="inline-flex min-h-7 items-center text-xs underline underline-offset-2 hover:text-foreground"
                data-testid="facet-fleets-empty-next"
              >
                {t("facetFleets.emptyNext")}
              </a>
            }
          />
        ) : (
          <>
            {fleets.some((f) => f.state !== "archived") ? (
              <ul className="space-y-1" data-testid="facet-fleets-list">
                {fleets.filter((f) => f.state !== "archived").map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(f.id)}
                      aria-current={selected === f.id ? "true" : undefined}
                      data-testid={`facet-fleet-row-${f.id}`}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors ${
                        selected === f.id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"
                      }`}
                    >
                      <span className="min-w-0 truncate">{f.name}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{t(`facetFleets.origin.${f.origin}`)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {fleets.some((f) => f.state === "archived") ? (
              <details className="mt-2 border-t border-border pt-2" data-testid="facet-fleets-archived-group">
                <summary className="cursor-pointer px-1 py-1 text-xs font-medium text-muted-foreground">
                  {t("fleets.archivedGroup", { count: fleets.filter((f) => f.state === "archived").length, defaultValue: `已归档（${fleets.filter((f) => f.state === "archived").length}）` })}
                </summary>
                <ul className="mt-1 space-y-1">
                  {fleets.filter((f) => f.state === "archived").map((f) => (
                    <li key={f.id}>
                      <button
                        type="button"
                        onClick={() => setSelected(f.id)}
                        aria-current={selected === f.id ? "true" : undefined}
                        data-testid={`facet-fleet-row-${f.id}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors ${
                          selected === f.id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"
                        }`}
                      >
                        <span className="min-w-0 truncate">{f.name}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">{t("fleets.state.archived", { defaultValue: "已归档" })}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}
      </Card>

      <div className="space-y-4" data-testid="facet-fleet-detail">
        {!selected ? (
          <EmptyState title={t("fleetPlane.detail.empty")} />
        ) : detailError ? (
          <ErrorState
            message={detailError === "forbidden" ? t("console.states.forbidden") : detailError}
            onRetry={() => selected && void loadDetail(selected)}
            retryLabel={t("common.retry")}
          />
        ) : !detail ? (
          <SkeletonList rows={3} />
        ) : (
          <>
            <Card
              title={detail.fleet.name}
              actions={
                <div className="flex items-center gap-2">
                  {(() => {
                    // A team with no executor must NOT read as "running" (spec:
                    // 未接入执行方 is its own state). Linked = the console view
                    // got run facts from a run domain; otherwise an active team
                    // is merely "enabled".
                    // Linked → the header states the RUN domain's state; an
                    // unreachable linked team says so instead of borrowing the
                    // local state (merge-member-status 4.2).
                    const linked = consoleView?.runDomain?.linked === true;
                    const unreadable = !linked && consoleView?.runDomain?.linkedCandidate === true;
                    const runState = consoleView?.runDomain?.state ?? null;
                    const activeNoExecutor = detail.fleet.state === "active" && !linked && !unreadable;
                    const shownState = linked ? runState : detail.fleet.state;
                    const status = unreadable
                      ? "unknown"
                      : activeNoExecutor
                        ? "neutral"
                        : (STATE_KIND[shownState] ?? "neutral");
                    const label = unreadable
                      ? t("facetFleets.runUnreadable")
                      : activeNoExecutor
                        ? t("fleets.state.active_unlinked", { defaultValue: t("fleets.state.active") })
                        : shownState
                          ? t(`fleets.state.${shownState}`, { defaultValue: shownState })
                          : t("fleets.state.unknown", { defaultValue: "—" });
                    return <StatusPill status={status} label={label} />;
                  })()}
                    <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setNameDraft(detail.fleet.name);
                          setRenaming((v) => !v);
                        }}
                        data-testid="facet-fleet-rename-toggle"
                      >
                        {t("facetFleets.rename")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || !runLinked}
                        title={runLinked ? undefined : t("facetFleets.runGateTitle")}
                        onClick={() =>
                          void patchFleet(detail.fleet.id, { state: detail.fleet.state === "active" ? "paused" : "active" })
                        }
                        data-testid="facet-fleet-toggle-state"
                      >
                        {detail.fleet.state === "active" ? t("fleets.ops.pause") : t("fleets.ops.resume")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void patchFleet(detail.fleet.id, { published: !detail.fleet.consoleSlug })}
                        data-testid="facet-fleet-toggle-publish"
                      >
                        {detail.fleet.consoleSlug ? t("console.publish.unpublish") : t("console.publish.action")}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || detail.fleet.state === "archived"}
                        onClick={() => void patchFleet(detail.fleet.id, { state: "archived" })}
                        data-testid="facet-fleet-archive"
                      >
                        {t("fleets.ops.archive")}
                      </Button>
                      {detail.fleet.state === "archived" ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void restoreFleet(detail.fleet.id)}
                          data-testid="facet-fleet-restore"
                        >
                          {t("fleets.ops.restore", { defaultValue: "恢复" })}
                        </Button>
                      ) : null}
                </div>
              }
            >
              {/* Explicit "no executor attached" (spec: 只管不跑) — never a
                  running state. */}
              <p className="text-xs text-muted-foreground" data-testid="facet-fleet-executor">
                {t("fleetPlane.executor.none")}
              </p>
              {detail.fleet.state === "archived" ? (
                <p
                  className="mt-2 rounded-md border border-border bg-muted/60 p-2 text-xs"
                  data-testid="facet-fleet-archived-notice"
                  role="status"
                >
                  {t("fleets.archivedNotice", { name: detail.fleet.name, defaultValue: `Workspace「${detail.fleet.name}」已归档（archived），团队、编制与历史运行记录均已保留，可随时恢复。` })}
                </p>
              ) : null}
              {/* Write controls (start/pause, decision answers) are gated on a
                  live link to a run domain; say why instead of a silent disable. */}
              {!runLinked ? (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="facet-fleet-run-gate">
                  {t("facetFleets.runGateNotice")}
                </p>
              ) : null}
              {renaming ? (
                <div className="mt-2 flex items-center gap-2" data-testid="facet-fleet-rename">
                  <input
                    className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-sm"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    aria-label={t("fleets.nameLabel")}
                  />
                  <Button
                    size="xs"
                    disabled={busy || !nameDraft.trim()}
                    onClick={async () => {
                      await patchFleet(detail.fleet.id, { name: nameDraft.trim() });
                      setRenaming(false);
                    }}
                    data-testid="facet-fleet-rename-save"
                  >
                    {t("common.save")}
                  </Button>
                </div>
              ) : null}
              {detail.fleet.consoleSlug ? (
                <a
                  className="mt-1 inline-block text-xs text-primary underline-offset-4 hover:underline"
                  href={`/t/${encodeURIComponent(detail.fleet.consoleSlug)}`}
                >
                  {t("fleetPlane.shareLink")}: /t/{detail.fleet.consoleSlug}
                </a>
              ) : null}
              {/* 来源回链 (facet-fleet-source-tracking 3.1/3.2): where this fleet
                  came from, and a path back to the source document. Unknown
                  version / no blueprint renders honestly, never a fake link. */}
              {detail.fleet.sourcePackId ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="facet-fleet-source">
                  <span className="text-muted-foreground">
                    {t("facetFleets.sourcePrefix")}<code className="font-mono text-foreground">{detail.fleet.sourcePackId}</code>{" "}
                    {Number.isFinite(detail.fleet.sourcePackVersion) ? `v${detail.fleet.sourcePackVersion}` : t("facetFleets.versionUnknown")}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onOpenStudio?.(detail.sourceBlueprintId ?? null)}
                    data-testid="facet-fleet-open-studio"
                  >
                    {t("facetFleets.openStudio")}
                  </Button>
                </div>
              ) : null}
              {/* 漂移提示 (3.3): the source has a newer version; the owner chooses
                  explicitly — keep edits (default) or rebuild. Never silent. */}
              {detail.staleSource ? (
                <div
                  className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-foreground"
                  data-testid="facet-fleet-stale"
                >
                  <p>
                    {t("facetFleets.staleSource", { latest: detail.staleSource.latestPackVersion, current: detail.staleSource.fleetPackVersion })}
                  </p>
                  <div className="mt-1 flex gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void rebuildFromSource(detail.fleet.id)}
                      data-testid="facet-fleet-rebuild"
                    >
                      {t("facetFleets.rebuildAction")}
                    </Button>
                    <span className="self-center text-muted-foreground">{t("facetFleets.keepEditsHint")}</span>
                  </div>
                </div>
              ) : null}
              {detail.fleet.origin !== "platform" ? (
                <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="facet-fleet-board-entry">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setWaveOpen((v) => !v);
                      setWaveErr(null);
                      setWaveResult(null);
                    }}
                    data-testid="facet-fleet-wave-toggle"
                  >
                    {t("facetFleets.board.waveTitle")}
                  </Button>
                  <span className="text-[11px] text-muted-foreground">{t("facetFleets.board.waveHint")}</span>
                  {/* The ACP preference editor lives on the settings surface
                      (facet-settings-surface D4): one implementation, two doors. */}
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      window.location.hash = "#/settings/prefs";
                    }}
                    data-testid="facet-fleet-prefs-link"
                  >
                    {t("facetFleets.board.prefsTitle")}
                  </Button>
                </div>
              ) : null}
            </Card>

            {consoleView ? (
              <ConsoleBody
                // facet-fleet-console-cards: the team + orchestration blocks are
                // rendered exactly once below by the rich (editable, badge-aware)
                // cards. Filter them out of the shared console view so it does
                // NOT render a second read-only copy of the same posts/edges.
                view={{ ...consoleView, blocks: (consoleView.blocks ?? []).filter((b) => b.block !== "team" && b.block !== "orchestration") }}
                // Only a linked team may answer; an unlinked one keeps the block
                // read-only and the gate notice above explains why.
                onAnswerDecision={runLinked ? (id, op, choice) => void answerRunDecision(id, op, choice) : undefined}
              />
            ) : null}

            {/* 波次派发 (facet-local-board 4.1): one POST into the tide ledger.
                Shown only when the owner opened the form; the result block is
                the server's per-task verdict, not a summary this view invented. */}
            {waveOpen || waveResult || waveErr ? (
              <Card title={t("facetFleets.board.waveTitle")} data-testid="facet-fleet-wave">
                <div className="space-y-2">
                  <label className="block text-[11px] font-medium text-muted-foreground">
                    {t("facetFleets.board.waveChanges")}
                    <input
                      className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs"
                      value={waveChanges}
                      placeholder={t("facetFleets.board.wavePlaceholder")}
                      onChange={(e) => setWaveChanges(e.target.value)}
                      data-testid="facet-fleet-wave-changes"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      {t("facetFleets.board.waveLimit")}
                      <input
                        type="number"
                        min={1}
                        max={8}
                        className="ml-2 w-16 rounded border border-border bg-background px-2 py-1 text-xs"
                        value={waveLimit}
                        onChange={(e) => setWaveLimit(e.target.value)}
                        data-testid="facet-fleet-wave-limit"
                      />
                    </label>
                    <Button
                      size="xs"
                      disabled={busy}
                      onClick={() => void dispatchWave(detail.fleet.id)}
                      data-testid="facet-fleet-wave-submit"
                    >
                      {busy ? t("facetFleets.board.waveRunning") : t("facetFleets.board.waveSubmit")}
                    </Button>
                  </div>
                  {waveErr ? (
                    <p className="text-xs text-destructive" data-testid="facet-fleet-wave-error">
                      {waveErr}
                    </p>
                  ) : null}
                  {waveResult ? (
                    <div className="space-y-1" data-testid="facet-fleet-wave-result">
                      <p className="text-xs text-foreground">
                        {t("facetFleets.board.waveDone", {
                          waveId: waveResult.waveId ?? "—",
                          n: waveResult.dispatched ?? 0,
                          pending: waveResult.pending ?? 0,
                        })}
                      </p>
                      <ul className="space-y-0.5">
                        {(waveResult.results ?? []).map((r) => (
                          <li
                            key={r.taskId ?? r.changeId ?? "row"}
                            className="text-[11px] text-muted-foreground"
                            data-testid={`facet-fleet-wave-row-${r.taskId ?? r.changeId ?? "row"}`}
                          >
                            {r.changeId ?? r.taskId ?? "—"} · {r.status ?? "—"} ·{" "}
                            {r.gate?.verdict ?? t("facetFleets.board.gatePending")}
                            {r.ok ? "" : ` · ${r.reason ?? r.stopReason ?? "not ok"}`}
                          </li>
                        ))}
                      </ul>
                      {(waveResult.rejected ?? []).length ? (
                        <ul className="space-y-0.5">
                          {(waveResult.rejected ?? []).map((r) => (
                            <li key={r.change} className="text-[11px] text-amber-600">
                              · {r.change}: {r.reason}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </Card>
            ) : null}

            {/* 任务面板 (design D4): the ledger's rows — status + gate verdict +
                blocking reasons. Unreadable is said out loud; an empty panel is
                only shown as empty when the read actually succeeded. */}
            <Card
              title={t("facetFleets.board.taskTitle")}
              data-testid="facet-fleet-tasks"
              actions={
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void loadTasks(detail.fleet.id)}
                  data-testid="facet-fleet-tasks-refresh"
                >
                  {t("facetFleets.board.taskRefresh")}
                </Button>
              }
            >
              {taskErr ? (
                <p className="text-xs text-muted-foreground" data-testid="facet-fleet-tasks-unreadable">
                  {taskErr === "absent" ? t("facetFleets.board.taskAbsent") : t("facetFleets.board.taskUnreadable")}
                </p>
              ) : taskPanel === null ? (
                <SkeletonList rows={2} />
              ) : taskPanel.tasks.length === 0 ? (
                <p className="text-xs text-muted-foreground" data-testid="facet-fleet-tasks-empty">
                  {t("facetFleets.board.taskEmpty")}
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {taskPanel.tasks.map((x) => {
                    const taskId = x.taskId ?? `${x.waveId ?? "wave"}:${x.changeId ?? "change"}`;
                    const canCancel = ["running", "ready", "offered", "leased"].includes(x.status ?? "");
                    const isCancelling = cancellingTask === taskId;
                    return (
                      <li
                        key={taskId}
                        className="py-2 text-xs first:pt-0 last:pb-0"
                        data-testid={`facet-fleet-task-${taskId}`}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-foreground">
                            <code className="font-mono">{x.changeId ?? x.taskId ?? "—"}</code>
                            <span className="ml-2 text-muted-foreground">{x.status ?? "—"}</span>
                          </span>
                          <span className="flex items-center shrink-0 gap-2">
                            <span className="text-muted-foreground">{gateLabel(x.gateVerdict)}</span>
                            {canCancel ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                className="text-destructive"
                                disabled={busy}
                                onClick={() => {
                                  if (window.confirm(t("facetFleets.board.cancelConfirm"))) {
                                    void cancelTask(detail.fleet.id, taskId);
                                  }
                                }}
                                data-testid={`facet-fleet-task-cancel-${taskId}`}
                              >
                                {isCancelling ? t("facetFleets.board.cancelRunning") : t("facetFleets.board.cancel")}
                              </Button>
                            ) : null}
                          </span>
                        </div>
                        {cancelResult?.taskId === taskId ? (
                          <p className="mt-1 text-[11px] text-emerald-600" data-testid={`facet-fleet-task-cancel-result-${taskId}`}>
                            {cancelResult.message ?? t("facetFleets.board.cancelDone")}
                          </p>
                        ) : null}
                        {cancelErr ? (
                          <p className="mt-1 text-[11px] text-destructive" data-testid={`facet-fleet-task-cancel-err-${taskId}`}>
                            {cancelErr}
                          </p>
                        ) : null}
                        {x.blocked.reasons.length ? (
                          <ul className="mt-1 space-y-0.5" data-testid={`facet-fleet-task-blocked-${taskId}`}>
                            {x.blocked.reasons.map((r) => (
                              <li key={r} className="text-[11px] text-amber-600">
                                · {r}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>

            {/* Live run-lifecycle overlay (transient). Only meaningful for a
                linked team; a failed stream says so instead of pretending. */}
            {runLinked ? (
              <Card title={t("facetFleets.liveTitle")} data-testid="facet-fleet-live">
                {liveStatus === "unavailable" ? (
                  <p className="text-xs text-muted-foreground" data-testid="facet-fleet-live-unavailable">
                    {t("facetFleets.liveUnavailable")}
                  </p>
                ) : liveFrames.length === 0 ? (
                  <p className="text-xs text-muted-foreground" data-testid="facet-fleet-live-empty">
                    {liveStatus === "live" ? t("facetFleets.liveConnected") : t("facetFleets.liveConnecting")}
                  </p>
                ) : (
                  <ul className="space-y-1" data-testid="facet-fleet-live-frames">
                    {liveFrames.map((f) => {
                      const title = f.memberId
                        ? detail.members.find((m) => m.id === f.memberId)?.title ??
                          runMemberTitles.get(f.memberId) ??
                          t("facetFleets.liveUnknownMember", { id: f.memberId })
                        : t("facetFleets.liveUnknownMemberNoId");
                      const label =
                        f.type === "RUN_STARTED"
                          ? t("facetFleets.liveRunStarted")
                          : f.type === "RUN_ERROR"
                            ? t("facetFleets.liveRunError")
                            : t("facetFleets.liveRunFinished");
                      return (
                        <li key={f._k} className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-foreground">
                            {title} · {label}
                            {f.type === "RUN_ERROR" && f.message ? t("facetFleets.liveRunErrorDetail", { message: f.message }) : ""}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {f.at ? new Date(f.at).toLocaleTimeString() : "—"}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            ) : null}

            <Card title={t("fleetPlane.members.title")}>
              {detail.members.length === 0 ? (
                <EmptyState title={t("console.absent.no_members")} />
              ) : (
                <ul className="divide-y divide-border/60" data-testid="facet-fleet-members">
                  {detail.members.map((m) => {
                    const editorOpen = editingMember === m.id;
                    const canEdit = detail.fleet.origin !== "platform";
                    return (
                      <li key={m.id} className="py-2 first:pt-0 last:pb-0" data-testid={`facet-fleet-member-${m.id}`}>
                        <div className="flex items-center justify-between gap-3">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 truncate text-sm text-foreground">{m.title}</span>
                            {(() => {
                              const rm = runMemberByTitle.get(m.title);
                              if (!rm?.status) return null;
                              return (
                                <span className="flex shrink-0 items-center gap-1" data-testid={`facet-fleet-member-status-${m.id}`}>
                                  <StatusPill
                                    status={memberKind(rm.status)}
                                    label={t(`fleets.status.${rm.status}`, { defaultValue: rm.status })}
                                  />
                                  {rm.alignment?.by === "unaligned" && rm.alignment?.reason !== "no_executor_attached" ? (
                                    <span className="text-[10px] text-muted-foreground">{t("facetFleets.unaligned")}</span>
                                  ) : null}
                                </span>
                              );
                            })()}
                            {(() => {
                              const rm = runMemberByTitle.get(m.title);
                              if (!rm || rm.roleReadable === undefined) return null;
                              if (rm.roleReadable === false) {
                                return (
                                  <span className="shrink-0 text-[10px] text-muted-foreground" data-testid={`facet-fleet-member-role-unreadable-${m.id}`}>
                                    {t("facetFleets.roleUnreadable", { reason: rm.roleUnreadableReason ?? "unknown" })}
                                  </span>
                                );
                              }
                              const role = rm.roleState;
                              if (!role) {
                                return (
                                  <span className="shrink-0 text-[10px] text-muted-foreground" data-testid={`facet-fleet-member-role-none-${m.id}`}>
                                    {t("facetFleets.roleNotEstablished")}
                                  </span>
                                );
                              }
                              const status = role.status ?? "unknown";
                              const label = status === "producing"
                                ? t("facetFleets.roleProducing")
                                : status === "idle"
                                  ? t("facetFleets.roleIdle")
                                  : status === "down"
                                    ? t("facetFleets.roleDown")
                                    : t("facetFleets.roleUnreadable", { reason: status });
                              const missing = ROLE_ORGANS.filter((key) => role.organs?.[key] == null);
                              return (
                                <span className="flex shrink-0 flex-col items-start gap-0.5" data-testid={`facet-fleet-member-role-${m.id}`}>
                                  <StatusPill status={ROLE_STATUS_KIND[status] ?? "unknown"} label={label} />
                                  {role.statusBasis ? (
                                    <span className="text-[10px] text-muted-foreground" data-testid={`facet-fleet-member-role-basis-${m.id}`}>{role.statusBasis}</span>
                                  ) : null}
                                  {missing.length ? (
                                    <span className="text-[10px] text-muted-foreground" data-testid={`facet-fleet-member-role-missing-${m.id}`}>
                                      {t("facetFleets.roleMissing", { names: missing.join(t("common.listSeparator")) })}
                                    </span>
                                  ) : null}
                                </span>
                              );
                            })()}
                            {m.sourceRemoved ? (
                              <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600" data-testid={`facet-fleet-member-removed-${m.id}`}>
                                {t("facetFleets.removedFromSource")}
                              </span>
                            ) : null}
                            {m.origin === "owner" ? (
                              <span className="shrink-0 rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary" data-testid={`facet-fleet-member-local-${m.id}`}>
                                {t("facetFleets.local")}
                              </span>
                            ) : null}
                          </span>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[11px] text-muted-foreground">
                              {m.harness ? t("fleetPlane.members.harness", { name: m.harness }) : t("fleetPlane.members.noHarness")}
                            </span>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => {
                                if (assignFor === m.id) {
                                  setAssignFor(null);
                                  setAssignErr(null);
                                  setAssignResult(null);
                                  setAssignPrompt("");
                                  return;
                                }
                                setAssignErr(null);
                                setAssignResult(null);
                                setAssignPrompt("");
                                setAssignFor(m.id);
                              }}
                              data-testid={`facet-fleet-member-assign-toggle-${m.id}`}
                            >
                              {t("facetFleets.board.assignSubmit")}
                            </Button>
                            {canEdit ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                  if (editorOpen) {
                                    setEditingMember(null);
                                    return;
                                  }
                                  setEditErr(null);
                                  setEditingMember(m.id);
                                  setCadenceDraft(m.cadence ? JSON.stringify(m.cadence, null, 2) : "");
                                  setSlotsDraft(JSON.stringify(m.kpiSlots ?? [], null, 2));
                                  setHarnessDraft(m.harness ?? "");
                                  setTitleDraft(m.title ?? "");
                                  setParentDraft(m.parentId ?? "");
                                  setOpenedUpdatedAt(m.updatedAt ?? null);
                                }}
                                data-testid={`facet-fleet-member-edit-${m.id}`}
                              >
                                {editorOpen ? t("fleets.collapse") : t("fleets.expand")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        {/* 单岗派活 (design D3): one sentence, ONE ACP turn. The
                            answer is the turn's own text/stopReason — a failed
                            turn renders as failed, never as "已派". */}
                        {assignFor === m.id ? (
                          <div className="mt-2 space-y-2 rounded border border-border/60 bg-muted/20 p-2" data-testid={`facet-fleet-member-assign-${m.id}`}>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("facetFleets.board.assignTitle")}
                              <textarea
                                className="mt-1 block h-16 w-full rounded border border-border bg-background p-1 text-xs"
                                value={assignPrompt}
                                placeholder={t("facetFleets.board.assignPlaceholder")}
                                onChange={(e) => setAssignPrompt(e.target.value)}
                                data-testid={`facet-fleet-member-assign-input-${m.id}`}
                              />
                            </label>
                            <div className="flex items-center gap-2">
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy || !assignPrompt.trim()}
                                onClick={() => void assignPost(detail.fleet.id, m.id)}
                                data-testid={`facet-fleet-member-assign-submit-${m.id}`}
                              >
                                {busy ? t("facetFleets.board.assignRunning") : t("facetFleets.board.assignSubmit")}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                  setAssignFor(null);
                                  setAssignErr(null);
                                  setAssignResult(null);
                                  setAssignPrompt("");
                                }}
                              >
                                {t("fleets.collapse")}
                              </Button>
                            </div>
                            {assignErr ? (
                              <p className="text-xs text-destructive" data-testid={`facet-fleet-member-assign-error-${m.id}`}>
                                {assignErr}
                              </p>
                            ) : null}
                            {assignResult && assignResult.memberId === m.id ? (
                              <div className="text-[11px]" data-testid={`facet-fleet-member-assign-result-${m.id}`}>
                                <p className={assignResult.ok ? "text-foreground" : "text-amber-600"}>
                                  {assignResult.ok
                                    ? t("facetFleets.board.assignDone", { stopReason: assignResult.stopReason ?? "—" })
                                    : t("facetFleets.board.assignFailed", {
                                        stopReason: assignResult.stopReason ?? assignResult.code ?? "—",
                                      })}
                                </p>
                                {!assignResult.ok && assignResult.error ? (
                                  <p className="mt-0.5 text-muted-foreground">{assignResult.error}</p>
                                ) : null}
                                {assignResult.text ? (
                                  <div className="mt-1">
                                    <span className="text-muted-foreground">{t("facetFleets.board.assignText")}</span>
                                    <p className="whitespace-pre-wrap break-words font-mono">{assignResult.text}</p>
                                  </div>
                                ) : null}
                                {assignResult.packId || assignResult.agentId ? (
                                  <p className="mt-0.5 text-muted-foreground">
                                    {assignResult.packId ?? "—"} / {assignResult.agentId ?? "—"}
                                  </p>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                        {editorOpen && canEdit ? (
                          <div className="mt-2 space-y-2 rounded border border-border/60 bg-muted/20 p-2" data-testid={`facet-fleet-member-editor-${m.id}`}>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("fleets.member.titleLabel")}
                              <input
                                className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                value={titleDraft}
                                onChange={(e) => setTitleDraft(e.target.value)}
                              />
                            </label>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("fleets.member.parent")}
                              <select
                                className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                value={parentDraft}
                                onChange={(e) => setParentDraft(e.target.value)}
                              >
                                <option value="">{t("fleets.member.noParent")}</option>
                                {detail.members.filter((x) => x.id !== m.id).map((x) => (
                                  <option key={x.id} value={x.id}>{x.title}</option>
                                ))}
                              </select>
                            </label>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("facetFleets.cadenceLabel")}
                              <textarea
                                className="mt-1 block h-20 w-full rounded border border-border bg-background p-1 font-mono text-xs"
                                value={cadenceDraft}
                                onChange={(e) => setCadenceDraft(e.target.value)}
                              />
                            </label>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("facetFleets.kpiSlotsLabel")}
                              <textarea
                                className="mt-1 block h-16 w-full rounded border border-border bg-background p-1 font-mono text-xs"
                                value={slotsDraft}
                                onChange={(e) => setSlotsDraft(e.target.value)}
                              />
                            </label>
                            <label className="block text-[11px] font-medium text-muted-foreground">
                              {t("facetFleets.harnessLabel")}
                              <select
                                className="mt-1 block w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                value={harnessDraft}
                                onChange={(e) => setHarnessDraft(e.target.value)}
                                data-testid={`facet-fleet-member-harness-${m.id}`}
                              >
                                <option value="">{t("facetFleets.undeclared")}</option>
                                {/* A stored alias (e.g. acp-claude-code) stays
                                    visible instead of being silently cleared. */}
                                {(harnessDraft && !EXECUTE_HARNESS_IDS.includes(harnessDraft)
                                  ? [harnessDraft, ...EXECUTE_HARNESS_IDS]
                                  : EXECUTE_HARNESS_IDS
                                ).map((id) => (
                                  <option key={id} value={id}>{id}</option>
                                ))}
                              </select>
                            </label>
                            {editErr ? <p className="text-xs text-destructive">{editErr}</p> : null}
                            <div className="flex items-center gap-2">
                              <Button
                                size="xs"
                                disabled={busy}
                                onClick={async () => {
                                  setEditErr(null);
                                  const updates: Record<string, unknown> = {};
                                  try {
                                    updates.cadence = cadenceDraft.trim() ? JSON.parse(cadenceDraft) : null;
                                  } catch {
                                    setEditErr(t("facetFleets.cadenceInvalid"));
                                    return;
                                  }
                                  try {
                                    updates.kpiSlots = slotsDraft.trim() ? JSON.parse(slotsDraft) : [];
                                  } catch {
                                    setEditErr(t("facetFleets.kpiSlotsInvalid"));
                                    return;
                                  }
                                  if (!Array.isArray(updates.kpiSlots)) {
                                    setEditErr(t("facetFleets.kpiSlotsNotArray"));
                                    return;
                                  }
                                  updates.harness = harnessDraft.trim() || null;
                                  if (titleDraft.trim()) updates.title = titleDraft.trim();
                                  updates.parentId = parentDraft || null;
                                  if (openedUpdatedAt != null) updates.expectUpdatedAt = openedUpdatedAt;
                                  const ok = await patchMember(detail.fleet.id, m.id, updates);
                                  if (ok) setEditingMember(null);
                                }}
                                data-testid={`facet-fleet-member-save-${m.id}`}
                              >
                                {t("common.save")}
                              </Button>
                              <Button size="xs" variant="ghost" onClick={() => setEditingMember(null)}>
                                {t("common.cancel")}
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                className="ml-auto text-destructive"
                                disabled={busy}
                                onClick={() => void deleteMember(detail.fleet.id, m.id)}
                                data-testid={`facet-fleet-member-delete-${m.id}`}
                              >
                                {t("facetFleets.deleteMember")}
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="mt-2 flex items-center gap-2" data-testid="facet-fleet-add-member">
                  <input
                    className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs"
                    value={newPostTitle}
                    onChange={(e) => setNewPostTitle(e.target.value)}
                    placeholder={t("facetFleets.newMemberPlaceholder")}
                    aria-label={t("facetFleets.newMemberPlaceholder")}
                  />
                  <Button
                    size="xs"
                    disabled={busy || !newPostTitle.trim()}
                    onClick={async () => {
                      await addMember(detail.fleet.id, newPostTitle);
                      setNewPostTitle("");
                    }}
                    data-testid="facet-fleet-add-member-save"
                  >
                    {t("facetFleets.addMember")}
                  </Button>
                </div>
            </Card>

            {/* 编排边 (facet-fleet-staffing): editable for the kinds the facet can
                express (handoff/dispatch). trigger/fanout/event need cron/external
                sources — run-domain config, shown as a footnote, not editable. */}
            <Card title={t("facetFleets.edgesTitle")}>
              {detail.edges.length > 0 ? (
                <ul className="space-y-1" data-testid="facet-fleet-edges">
                  {detail.edges.map((e) => {
                    const fromTitle = detail.members.find((m) => m.id === e.from)?.title ?? e.from;
                    const toTitle = detail.members.find((m) => m.id === e.to)?.title ?? e.to;
                    return (
                      <li key={e.id} className="flex items-center justify-between gap-2 text-xs text-muted-foreground" data-testid={`facet-fleet-edge-${e.id}`}>
                        <span>
                          <code className="font-mono text-foreground">{e.kind}</code> · {fromTitle} → {toTitle}
                        </span>
                        <Button size="xs" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void deleteEdge(detail.fleet.id, e.id)}>
                          {t("common.delete")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">{t("facetFleets.noEdges")}</p>
              )}
              {detail.members.length >= 2 ? (
                <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="facet-fleet-add-edge">
                  <select className="rounded border border-border bg-background px-2 py-1 text-xs" value={edgeKind} onChange={(e) => setEdgeKind(e.target.value)} aria-label={t("facetFleets.edgeKind")}>
                    <option value="handoff">handoff</option>
                    <option value="dispatch">dispatch</option>
                  </select>
                  <select className="rounded border border-border bg-background px-2 py-1 text-xs" value={edgeFrom} onChange={(e) => setEdgeFrom(e.target.value)} aria-label={t("facetFleets.edgeFrom")}>
                    <option value="">{t("facetFleets.fromPlaceholder")}</option>
                    {detail.members.map((m) => (<option key={m.id} value={m.id}>{m.title}</option>))}
                  </select>
                  <span className="text-xs text-muted-foreground">→</span>
                  <select className="rounded border border-border bg-background px-2 py-1 text-xs" value={edgeTo} onChange={(e) => setEdgeTo(e.target.value)} aria-label={t("facetFleets.edgeTo")}>
                    <option value="">{t("facetFleets.toPlaceholder")}</option>
                    {detail.members.map((m) => (<option key={m.id} value={m.id}>{m.title}</option>))}
                  </select>
                  <Button
                    size="xs"
                    disabled={busy || !edgeFrom || !edgeTo || edgeFrom === edgeTo}
                    onClick={async () => {
                      await addEdge(detail.fleet.id, edgeKind, edgeFrom, edgeTo);
                      setEdgeFrom("");
                      setEdgeTo("");
                    }}
                    data-testid="facet-fleet-add-edge-save"
                  >
                    {t("facetFleets.addEdge")}
                  </Button>
                </div>
              ) : null}
              <p className="mt-2 text-[11px] text-muted-foreground">
                {t("facetFleets.edgesFootnote")}
              </p>
            </Card>

            {detail.decisions.length > 0 ? (
              <Card title={t("fleets.decisions.drawerTitle")}>
                <ul className="space-y-2" data-testid="facet-fleet-decisions">
                  {detail.decisions.map((d) => (
                    <li key={d.id} className="rounded border border-border/60 p-2" data-testid={`facet-fleet-decision-${d.id}`}>
                      <p className="text-sm text-foreground">{d.question}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {d.severity} · {d.state}
                      </p>
                      {d.state === "open" ? (
                        <div className="mt-1 flex gap-2">
                          <Button size="xs" disabled={busy} onClick={() => void answerDecision(detail.fleet.id, d.id, "approve")}>
                            {t("fleets.decisions.approve")}
                          </Button>
                          <Button size="xs" variant="outline" disabled={busy} onClick={() => void answerDecision(detail.fleet.id, d.id, "reject")}>
                            {t("fleets.decisions.reject")}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </>
        )}
      </div>
      </div>
    </div>
  );
}
