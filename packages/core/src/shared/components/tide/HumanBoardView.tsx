// HumanBoardView — the three faces a PERSON reads (openspec:
// add-human-tide-board 2.1; user 2026-12-12 18:30: "coding 方案最大的问题是只有
// 命令行和 skills，不适合人查看").
//
//   我现在该关心什么  GET /api/tide/attention  (default first screen)
//   产品故事全景      GET /api/tide/stories
//   系统活动          GET /api/tide/activity
//
// Layout rules this file MUST keep (spec 人看板三视图):
//   · render rows in the ORDER the response gives them — no client-side sort
//     and no verdict recomputation (the server already ordered by severity and
//     the verdict has exactly one implementation: buildBoard).
//   · 「要求返工」/「追加指令」 appear ONLY when the attention response says
//     `intervention.available` — the server posture decides, never the card
//     (a hosted / non-loopback board must show no write entry point).
//   · `ok:false` renders ErrorState (with the server's reason); a readable but
//     empty face renders EmptyState. Zero is a fact, never a fallback.
//   · every face shows `sources` + `sampledAt`, so a number can be traced.
//
// Deep links: `#/fleets` = attention, `#/fleets?view=stories|activity`. The tab
// clicks write the hash; App.tsx derives the view and passes it down.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/core/shared/components/ui/button";
import { Card } from "@platform/core/shared/components/ui/card";
import { EmptyState, ErrorState, SkeletonList } from "@platform/core/shared/components/ui/states-kit";
import { MultiAgentGrid } from "./MultiAgentGrid";
import { TaskThreadPanel } from "./TaskThreadPanel";
import { ThreadInbox } from "./ThreadInbox";
import type { AgentSessionLane } from "./multi-agent-model.ts";
import { sessionTimelineOf, type TimelineEntry, type TaskEventRow } from "./session-timeline.ts";
import { StatusPill } from "@platform/core/shared/components/ui/status-pill";
import { lt } from "./local-i18n";

export type FleetView = "attention" | "agents" | "lanes" | "stories" | "activity" | "config" | "evidence" | "mappings";

interface AttentionVerdict {
  verdict?: string | null;
  settledAt?: number | null;
  missing?: string[];
  open?: Array<{ id: string | null; status: string | null; reason: string | null }>;
}

interface AttentionItem {
  taskId: string;
  waveId?: string | null;
  changeId?: string | null;
  repo?: string | null;
  kind?: string;
  role?: string | null;
  status: string;
  attempt?: number;
  updatedAt?: number | null;
  ageMs?: number | null;
  verdict?: AttentionVerdict | null;
  recovery?: { note?: string | null; commands?: string[] } | null;
  missing?: string[];
  blockers?: Array<{ id: string | null; status: string | null; reason: string | null }>;
  progress?: { claimSeen?: boolean; elapsedMs?: number | null; heartbeatAgeMs?: number | null; lastSeenMs?: number | null } | null;
  awaiting?: string;
  evidence?: Array<{ check?: string | null; assertion?: string | null; step?: number | null; kind?: string; path?: string; url?: string }>;
}

interface AttentionResponse {
  ok: boolean;
  db?: string | null;
  sampledAt?: number;
  sources?: string[];
  intervention?: { available: boolean; reason?: string | null };
  groups?: Array<{ id: string; label: string; items: AttentionItem[] }>;
  counts?: Record<string, number>;
  total?: number;
  empty?: { reason: string };
  error?: { reason: string; detail?: string };
}

interface StoryRow {
  product: string | null;
  storyId: string | null;
  title: string | null;
  domains: string[];
  verdict: string | null;
  declaredStatus: string | null;
  scenarios: { total: number; covered: number; open: Array<string | null> };
  changes: Array<string | null>;
  reasons: string[];
}

interface StoryProduct {
  productId: string | null;
  name: string | null;
  version?: string | null;
  index: StoryRow[];
  parseError?: string | null;
}

interface StoriesResponse {
  ok: boolean;
  sampledAt?: number;
  sources?: string[];
  gateSource?: string | null;
  verdictSource?: { kind: string; ok: boolean; reason?: string };
  totals?: { products: number; stories: number; verified: number; ready: number; blocked: number; draft: number; domains: number };
  groups?: Array<{ domain: string | null; label: string; count: number; storyIds: string[] }>;
  products?: StoryProduct[];
  empty?: { reason: string };
  error?: { reason: string; detail?: unknown };
}

interface ActivityEvent {
  id: number;
  at: number;
  kind: string;
  taskId: string | null;
  changeId: string | null;
  role: string | null;
  verdict: string | null;
  outcome: string | null;
  reason: string | null;
}

interface ActivityResponse {
  ok: boolean;
  sampledAt?: number;
  sources?: string[];
  limit: number;
  count: number;
  total: number;
  events: ActivityEvent[];
  empty?: { reason: string };
  error?: { reason: string; detail?: string };
}

interface EvidenceBundleSummary {
  path: string;
  bundleId: string;
  title: string;
  summary: string;
  verdict: string;
  outcomeLabel: string;
  executedAt: string;
  environment: string | null;
  scenarioCount: number;
  artifactCount: number;
  highlights: string[];
}

interface EvidenceBundlesResponse {
  ok: boolean;
  sampledAt?: number;
  count?: number;
  skipped?: number;
  bundles?: EvidenceBundleSummary[];
  error?: { reason: string; detail?: string };
}

interface CustomerArtifact {
  id: string;
  kind: string;
  caption: string;
  url: string;
  sha256?: string;
  bytes?: number;
}

interface CustomerScenario {
  id: string;
  title: string;
  result: string;
  evidenceMode: string;
  note?: string | null;
  expected: string;
  actual: string;
  artifacts: CustomerArtifact[];
}

interface CustomerView {
  schema: string;
  bundleId: string;
  title: string;
  outcome: string;
  outcomeLabel: string;
  summary: string;
  highlights?: string[];
  verifiedAt: string;
  environment?: string | null;
  scenarios: CustomerScenario[];
  redactions?: string[];
}

interface EvidenceBundleDetailResponse {
  ok: boolean;
  bundle?: {
    bundleId: string;
    changeId: string;
    title: string;
    commit: string;
    verdict: string;
    executedAt: string;
    environment?: { name?: string; kind?: string } | null;
    scenarios: number;
    artifacts: number;
  };
  customerView?: CustomerView;
  error?: { reason: string; detail?: string; details?: string[] };
}

interface EvidenceMappingRule {
  id: string | null;
  match: string | null;
  kind: string | null;
  visibility: string;
  required: boolean;
  caption: string | null;
}

interface EvidenceMappingScenario {
  id: string | null;
  title: string | null;
  result: string | null;
  evidenceMode: string | null;
  rules: EvidenceMappingRule[];
}

interface EvidenceMapping {
  pathRel: string;
  mappingId: string | null;
  changeId: string | null;
  title: string | null;
  verdict: string | null;
  valid: boolean;
  errors: string[];
  lifecycle: string;
  customerVisible: boolean;
  scenarioCount: number;
  ruleCount: number;
  scenarios: EvidenceMappingScenario[];
  mapped: boolean;
  stale?: boolean;
  staleReason?: string | null;
  resolution: {
    schema: string;
    rawFiles: number;
    ruleCount: number;
    resolvedArtifacts: number;
    ignored: number;
  } | null;
  bundleRel?: string;
}

interface EvidenceMappingsResponse {
  ok: boolean;
  sampledAt?: number;
  workspaceName?: string;
  count?: number;
  mappings?: EvidenceMapping[];
  error?: { reason: string; detail?: string };
}

interface ActionResult {
  taskId: string;
  status: number;
  body: {
    ok?: boolean;
    eventId?: number | null;
    code?: string;
    error?: { reason?: string };
    trigger?: { ok?: boolean; mode?: string; note?: string | null; error?: string | null };
  } | null;
}

/** 岗位配置（GET/PUT /api/tide/role-prefs，user 2026-12-13：「tide 的系统配置
 * 其实就是 pack（agent teams）的配置，也应该能让人看到和管理」）。 */
interface RolePrefRow {
  role: string;
  harness: string | null;
  model: string | null;
  knownRole: boolean;
  available: boolean | null;
  harnessExists: boolean | null;
  harnesses: Array<{ id: string; models: string[]; smart: string | null }>;
}
interface RolePrefsResponse {
  ok: boolean;
  file: string;
  roles: RolePrefRow[];
}

/** Server verdict string → shared pill kind. Unknown words stay "unknown". */function pillOf(status: string): "failed" | "waiting" | "running" | "unknown" | "neutral" {
  if (status === "failed") return "failed";
  if (status === "blocked") return "waiting";
  if (status === "running") return "running";
  if (status === "awaiting-verdict") return "unknown";
  return "neutral";
}

function stamp(ms?: number | null): string {
  return ms ? new Date(ms).toLocaleString() : "—";
}

/** 岗位配置行：一个岗位一行，harness 下拉 + model 下拉 + 保存；未装入口黄标。 */
function RolePrefsFace({ data, err, onSave }: {
  data: RolePrefsResponse | null;
  err: string | null;
  onSave: (role: string, harness: string | null, model: string | null) => Promise<string | null>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Record<string, { harness: string; model: string }>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  if (err) {
    return <ErrorState message={`${t("facetFleets.humanBoard.errorRead")}: ${err}`} onRetry={() => location.reload()} retryLabel={t("common.retry")} />;
  }
  if (data === null) return <SkeletonList rows={4} />;
  const pick = (row: RolePrefRow) => draft[row.role] ?? { harness: row.harness ?? "", model: row.model ?? "" };
  const models = (row: RolePrefRow, harness: string) => row.harnesses.find((h) => h.id === harness)?.models ?? [];
  return (
    <div className="space-y-2">
      <p className="text-[11px] text-muted-foreground">{t("facetFleets.humanBoard.configHint", { file: data.file })}</p>
      <ul className="space-y-2" data-testid="facet-human-board-role-prefs">
        {data.roles.map((row) => {
          const cur = pick(row);
          const available = row.available;
          return (
            <li key={row.role} className="flex flex-wrap items-center gap-2 border-b border-border/40 pb-2">
              <span className="w-28 font-mono text-xs">{row.role}</span>
              <select
                className="rounded border border-border bg-background px-2 py-1 text-xs"
                value={cur.harness}
                onChange={(e) => setDraft((d) => ({ ...d, [row.role]: { harness: e.target.value, model: "" } }))}
                data-testid={`facet-role-pref-harness-${row.role}`}
              >
                <option value="">{t("facetFleets.humanBoard.configDefault")}</option>
                {row.harnesses.map((h) => (
                  <option key={h.id} value={h.id}>{h.id}</option>
                ))}
              </select>
              <select
                className="rounded border border-border bg-background px-2 py-1 text-xs"
                value={cur.model}
                onChange={(e) => setDraft((d) => ({ ...d, [row.role]: { harness: cur.harness, model: e.target.value } }))}
                disabled={!cur.harness}
                data-testid={`facet-role-pref-model-${row.role}`}
              >
                <option value="">{t("facetFleets.humanBoard.configSmart")}</option>
                {models(row, cur.harness).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
              <Button
                size="xs"
                variant="outline"
                disabled={saving === row.role}
                onClick={async () => {
                  setSaving(row.role);
                  setRowErr((e) => ({ ...e, [row.role]: "" }));
                  const why = await onSave(row.role, cur.harness || null, cur.model || null);
                  if (why) setRowErr((e) => ({ ...e, [row.role]: why }));
                  setSaving(null);
                }}
                data-testid={`facet-role-pref-save-${row.role}`}
              >
                {t("facetFleets.humanBoard.configSave")}
              </Button>
              {available === false ? (
                <span className="text-[11px] text-amber-600">{t("facetFleets.humanBoard.configNotInstalled")}</span>
              ) : null}
              {rowErr[row.role] ? <span className="text-[11px] text-destructive">{rowErr[row.role]}</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SourcesLine({ sources, sampledAt }: { sources?: string[]; sampledAt?: number }) {
  const { t } = useTranslation();
  return (
    <p className="mt-2 text-[11px] text-muted-foreground">
      {t("facetFleets.humanBoard.sources")}: {(sources ?? []).join(", ") || "—"} ·{" "}
      {t("facetFleets.humanBoard.sampledAt")}: {stamp(sampledAt)}
    </p>
  );
}

export function HumanBoardView({
  view = "attention",
  basePath = "#/fleets",
  onNavigate,
}: {
  view?: FleetView;
  basePath?: string;
  /** Host router adapter. FACET lets the board write its hash; the Base shell
   *  (path router) passes a setter so `?view=` deep links keep working. */
  onNavigate?: (next: FleetView) => void;
} = {}) {
  const { t } = useTranslation();
  const [attention, setAttention] = useState<AttentionResponse | null>(null);
  const [sessions, setSessions] = useState<AgentSessionLane[] | null>(null);
  const [sessionsErr, setSessionsErr] = useState<string | null>(null);
  // 波次全景（D 层）：/api/tide/lanes 的 change 聚合行直接上屏。
  const [lanes, setLanes] = useState<Array<{ changeId: string; cards: number; counts: Record<string, number>; alive: boolean; lastEventAt: number | null }> | null>(null);
  const [lanesErr, setLanesErr] = useState<string | null>(null);
  // 接力时间线（C 层）：点网格卡 → 拉该卡台账事件 → sessionTimelineOf 投影。
  const [timeline, setTimeline] = useState<{ taskId: string; entries: TimelineEntry[] } | null>(null);
  const [timelineErr, setTimelineErr] = useState<string | null>(null);
  const [attnLoading, setAttnLoading] = useState(false);
  const [attnErr, setAttnErr] = useState<string | null>(null);
  const [stories, setStories] = useState<StoriesResponse | null>(null);
  const [storiesErr, setStoriesErr] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityResponse | null>(null);
  const [activityErr, setActivityErr] = useState<string | null>(null);
  const [changeFilter, setChangeFilter] = useState("");
  const [changeApplied, setChangeApplied] = useState<string | null>(null);
  const [askFor, setAskFor] = useState<string | null>(null);
  const [threadFor, setThreadFor] = useState<string | null>(null);
  const [askText, setAskText] = useState("");
  const [acting, setActing] = useState<string | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [rolePrefs, setRolePrefs] = useState<RolePrefsResponse | null>(null);
  const [rolePrefsErr, setRolePrefsErr] = useState<string | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);

  // Narrow viewports keep the board tabs on one scrollable line; make sure the
  // selected face is in view when the hash changes (deep links included).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-center the selected tab when the hash changes (read from the DOM)
  useEffect(() => {
    const nav = tabsRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [view]);
  // 客户证据视图（GET /api/tide/evidence-bundles + /api/tide/evidence-bundle）：
  // 只展示服务端投影后的客户安全视图，不在前端读取内部 manifest。
  const [evidenceList, setEvidenceList] = useState<EvidenceBundlesResponse | null>(null);
  const [evidenceErr, setEvidenceErr] = useState<string | null>(null);
  const [evidenceSelected, setEvidenceSelected] = useState<string | null>(null);
  const [evidenceDetail, setEvidenceDetail] = useState<EvidenceBundleDetailResponse | null>(null);
  const [evidenceDetailErr, setEvidenceDetailErr] = useState<string | null>(null);
  const [evidenceDetailLoading, setEvidenceDetailLoading] = useState(false);
  // 受管证据映射读面（GET /api/tide/evidence-mappings）：CI 原始材料→bundle 的
  // 规则、生命周期与解析结果；工作区由服务端固定，前端只读。
  const [mappingsList, setMappingsList] = useState<EvidenceMappingsResponse | null>(null);
  const [mappingsErr, setMappingsErr] = useState<string | null>(null);

  const loadRolePrefs = useCallback(async () => {
    setRolePrefsErr(null);
    try {
      const r = await fetch("/api/tide/role-prefs", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as RolePrefsResponse | null;
      if (!body) {
        setRolePrefs(null);
        setRolePrefsErr(`HTTP ${r.status}`);
        return;
      }
      setRolePrefs(body);
    } catch {
      setRolePrefs(null);
      setRolePrefsErr("network");
    }
  }, []);

  const saveRolePref = useCallback(async (role: string, harness: string | null, model: string | null): Promise<string | null> => {
    try {
      const r = await fetch("/api/tide/role-prefs", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role, harness, model }),
      });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; error?: string; code?: string } | null;
      if (r.ok && body?.ok) {
        await loadRolePrefs();
        return null;
      }
      return body?.error ?? body?.code ?? `HTTP ${r.status}`;
    } catch {
      return "network";
    }
  }, [loadRolePrefs]);

  const loadEvidenceList = useCallback(async () => {
    setEvidenceErr(null);
    try {
      const r = await fetch("/api/tide/evidence-bundles", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as EvidenceBundlesResponse | null;
      if (!body) {
        setEvidenceList(null);
        setEvidenceErr(`HTTP ${r.status}`);
        return;
      }
      setEvidenceList(body);
      if (!body.ok) setEvidenceErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setEvidenceList(null);
      setEvidenceErr("network");
    }
  }, []);

  const loadMappings = useCallback(async () => {
    setMappingsErr(null);
    try {
      const r = await fetch("/api/tide/evidence-mappings", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as EvidenceMappingsResponse | null;
      if (!body) {
        setMappingsList(null);
        setMappingsErr(`HTTP ${r.status}`);
        return;
      }
      setMappingsList(body);
      if (!body.ok) setMappingsErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setMappingsList(null);
      setMappingsErr("network");
    }
  }, []);

  const openEvidenceBundle = useCallback(async (relPath: string) => {
    setEvidenceSelected(relPath);
    setEvidenceDetailErr(null);
    setEvidenceDetailLoading(true);
    try {
      const r = await fetch(`/api/tide/evidence-bundle?path=${encodeURIComponent(relPath)}`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as EvidenceBundleDetailResponse | null;
      if (!body) {
        setEvidenceDetail(null);
        setEvidenceDetailErr(`HTTP ${r.status}`);
        return;
      }
      if (!body.ok || !body.customerView) {
        setEvidenceDetail(null);
        setEvidenceDetailErr(body.error?.reason ?? `HTTP ${r.status}`);
        return;
      }
      setEvidenceDetail(body);
    } catch {
      setEvidenceDetail(null);
      setEvidenceDetailErr("network");
    } finally {
      setEvidenceDetailLoading(false);
    }
  }, []);

  const loadAttention = useCallback(async () => {
    setAttnLoading(true);
    setAttnErr(null);
    try {
      const r = await fetch("/api/tide/attention", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as AttentionResponse | null;
      if (!body) {
        setAttention(null);
        setAttnErr(`HTTP ${r.status}`);
        return;
      }
      setAttention(body);
      if (!body.ok) setAttnErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setAttention(null);
      setAttnErr("network");
    } finally {
      setAttnLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsErr(null);
    try {
      const r = await fetch("/api/tide/sessions", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; sessions?: AgentSessionLane[] } | null;
      if (!body) {
        setSessions(null);
        setSessionsErr(`HTTP ${r.status}`);
        return;
      }
      setSessions(Array.isArray(body.sessions) ? body.sessions : []);
    } catch {
      setSessions(null);
      setSessionsErr("network");
    }
  }, []);

  const openTimeline = useCallback(async (taskId: string) => {
    setTimelineErr(null);
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; events?: TaskEventRow[] } | null;
      if (!body) { setTimeline({ taskId, entries: [] }); setTimelineErr(`HTTP ${r.status}`); return; }
      setTimeline({ taskId, entries: sessionTimelineOf(body.events ?? []) });
    } catch {
      setTimeline({ taskId, entries: [] });
      setTimelineErr("network");
    }
  }, []);

  const loadLanes = useCallback(async () => {
    setLanesErr(null);
    try {
      const r = await fetch("/api/tide/lanes", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as { ok?: boolean; lanes?: Array<{ changeId: string; cards: number; counts: Record<string, number>; alive: boolean; lastEventAt: number | null }> } | null;
      if (!body) { setLanes(null); setLanesErr(`HTTP ${r.status}`); return; }
      setLanes(Array.isArray(body.lanes) ? body.lanes : []);
    } catch { setLanes(null); setLanesErr("network"); }
  }, []);

  // B 层动作：复用既有路由（ask/cancel），不做本地状态机——结果只报给用户。
  const [agentAction, setAgentAction] = useState<{ taskId: string; kind: "ask" | "cancel"; status: number; code: string | null } | null>(null);
  const runAgentAction = useCallback(async (taskId: string, kind: "ask" | "cancel") => {
    try {
      const r = await fetch(`/api/tide/tasks/${encodeURIComponent(taskId)}/${kind}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: kind === "ask" ? JSON.stringify({ text: window.prompt("给这个任务追加一句话") ?? "" }) : "{}",
      });
      const body = (await r.json().catch(() => null)) as { code?: string } | null;
      setAgentAction({ taskId, kind, status: r.status, code: body?.code ?? null });
    } catch {
      setAgentAction({ taskId, kind, status: 0, code: "network" });
    }
  }, []);

  const loadStories = useCallback(async () => {
    setStoriesErr(null);
    try {
      const r = await fetch("/api/tide/stories", { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as StoriesResponse | null;
      if (!body) {
        setStories(null);
        setStoriesErr(`HTTP ${r.status}`);
        return;
      }
      setStories(body);
      if (!body.ok) setStoriesErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setStories(null);
      setStoriesErr("network");
    }
  }, []);

  const loadActivity = useCallback(async (change: string | null) => {
    setActivityErr(null);
    try {
      const q = change ? `?change=${encodeURIComponent(change)}` : "";
      const r = await fetch(`/api/tide/activity${q}`, { cache: "no-store" });
      const body = (await r.json().catch(() => null)) as ActivityResponse | null;
      if (!body) {
        setActivity(null);
        setActivityErr(`HTTP ${r.status}`);
        return;
      }
      setActivity(body);
      if (!body.ok) setActivityErr(body.error?.reason ?? `HTTP ${r.status}`);
    } catch {
      setActivity(null);
      setActivityErr("network");
    }
  }, []);

  // Each view requests ONLY its own face: the first screen is attention, not
  // the flat task table and not the (expensive) board rebuild. `*Err === null`
  // guards the retry loop: a failed load must wait for the user's Retry, not
  // refetch on every render tick.
  useEffect(() => {
    if (view === "attention" && attention === null && !attnLoading && attnErr === null) void loadAttention();
    if (view === "agents" && sessions === null && sessionsErr === null) void loadSessions();
    if (view === "lanes" && lanes === null && lanesErr === null) void loadLanes();
    if (view === "stories" && stories === null && storiesErr === null) void loadStories();
    if (view === "activity" && activity === null && activityErr === null) void loadActivity(changeApplied);
    if (view === "config" && rolePrefs === null && rolePrefsErr === null) void loadRolePrefs();
    if (view === "evidence" && evidenceList === null && evidenceErr === null) void loadEvidenceList();
    if (view === "mappings" && mappingsList === null && mappingsErr === null) void loadMappings();
  }, [view, attention, attnLoading, attnErr, loadAttention, sessions, sessionsErr, loadSessions, lanes, lanesErr, loadLanes, stories, storiesErr, loadStories, activity, activityErr, changeApplied, loadActivity, rolePrefs, rolePrefsErr, loadRolePrefs, evidenceList, evidenceErr, loadEvidenceList, mappingsList, mappingsErr, loadMappings]);

  // Selecting the first bundle automatically makes the customer view the
  // landing state of the tab; if a refresh removes the selected bundle, fall
  // back to the first remaining one.
  useEffect(() => {
    if (view !== "evidence" || !evidenceList?.ok) return;
    const bundles = evidenceList.bundles ?? [];
    if (bundles.length === 0) return;
    if (!evidenceSelected || !bundles.some((b) => b.path === evidenceSelected)) {
      void openEvidenceBundle(bundles[0]!.path);
    }
  }, [view, evidenceList, evidenceSelected, openEvidenceBundle]);

  const goto = (next: FleetView) => {
    if (onNavigate) {
      onNavigate(next);
      return;
    }
    window.location.hash = next === "attention" ? basePath : `${basePath}?view=${next}`;
  };

  const intervene = async (taskId: string, action: "rework" | "ask", text?: string) => {
    setActing(taskId);
    setResult(null);
    try {
      const r = await fetch("/api/tide/intervene", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId, action, ...(text ? { text } : {}) }),
      });
      const body = (await r.json().catch(() => null)) as ActionResult["body"];
      setResult({ taskId, status: r.status, body });
      if (r.status === 202) {
        setAskFor(null);
        setAskText("");
      }
      await loadAttention();
    } catch {
      setResult({ taskId, status: 0, body: null });
    } finally {
      setActing(null);
    }
  };

  const tabs: Array<{ id: FleetView; label: string }> = [
    { id: "attention", label: t("facetFleets.humanBoard.tabAttention") },
    { id: "agents", label: t("facetFleets.humanBoard.tabAgents") },
    { id: "lanes", label: t("facetFleets.humanBoard.tabLanes") },
    { id: "stories", label: t("facetFleets.humanBoard.tabStories") },
    { id: "evidence", label: t("facetFleets.humanBoard.tabEvidence") },
    { id: "mappings", label: t("facetFleets.humanBoard.tabEvidenceMappings") },
    { id: "activity", label: t("facetFleets.humanBoard.tabActivity") },
    { id: "config", label: t("facetFleets.humanBoard.tabConfig") },
  ];

  return (
    <section className="space-y-3" data-testid="facet-human-board">
      <div
        ref={tabsRef}
        role="tablist"
        className="flex flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="facet-human-board-tabs"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            onClick={() => goto(tab.id)}
            data-testid={`facet-human-board-tab-${tab.id}`}
            className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${
              view === tab.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {view === "lanes" ? (
        <Card
          title={t("facetFleets.humanBoard.lanesTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadLanes()} data-testid="facet-human-board-lanes-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-lanes"
        >
          {lanesErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${lanesErr}`}
              onRetry={() => void loadLanes()}
              retryLabel={t("common.retry")}
            />
          ) : lanes === null ? (
            <SkeletonList rows={4} />
          ) : lanes.length === 0 ? (
            <EmptyState title={t("facetFleets.humanBoard.lanesEmpty")} />
          ) : (
            <ul className="space-y-1" data-testid="facet-lanes-list">
              {lanes.map((lane) => (
                <li key={lane.changeId} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-2 py-1 text-xs" data-alive={lane.alive ? "1" : "0"}>
                  <span className={`inline-block h-2 w-2 rounded-full ${lane.alive ? "bg-emerald-500" : "bg-muted-foreground/40"}`} aria-hidden="true" />
                  <span className="font-medium">{lane.changeId}</span>
                  <span className="text-muted-foreground">
                    {Object.entries(lane.counts).map(([k, v]) => `${k}×${v}`).join("  ")}
                  </span>
                  <span className="ml-auto text-muted-foreground">{lane.lastEventAt ? new Date(lane.lastEventAt).toLocaleTimeString() : "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}

      {view === "agents" ? (
        <Card
          title={t("facetFleets.humanBoard.agentsTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadSessions()} data-testid="facet-human-board-agents-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-agents"
        >
          {sessionsErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${sessionsErr}`}
              onRetry={() => void loadSessions()}
              retryLabel={t("common.retry")}
            />
          ) : sessions === null ? (
            <SkeletonList rows={3} />
          ) : (
            <>
              <MultiAgentGrid
                lanes={sessions}
                now={Date.now()}
                onOpenSession={(card) => { if (card.taskId) void openTimeline(card.taskId); }}
                onAsk={(card) => { if (card.taskId) void runAgentAction(card.taskId, "ask"); }}
                onCancel={(card) => { if (card.taskId) void runAgentAction(card.taskId, "cancel"); }}
                actionsDisabledReason={attention?.intervention?.available === false ? (attention.intervention.reason ?? "hosted") : null}
              />
              {agentAction ? (
                <p className="mt-2 text-xs" data-testid="facet-agent-action-result" data-status={agentAction.status}>
                  {agentAction.kind} {agentAction.taskId}: {agentAction.status === 202 || agentAction.status === 200 ? t("facetFleets.humanBoard.actionDone") : `${t("facetFleets.humanBoard.actionFailed")} (${agentAction.code ?? agentAction.status})`}
                </p>
              ) : null}
            </>
          )}
          {timeline ? (
            <div className="mt-3 space-y-1 border-t border-border pt-2" data-testid="facet-session-timeline">
              <p className="text-xs text-muted-foreground">{t("facetFleets.humanBoard.timelineTitle")}: {timeline.taskId}</p>
              {timelineErr ? (
                <p className="text-xs text-destructive">{timelineErr}</p>
              ) : timeline.entries.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("facetFleets.humanBoard.timelineEmpty")}</p>
              ) : (
                <ol className="space-y-1">
                  {timeline.entries.map((entry) => (
                    <li key={`${entry.type}:${entry.at}:${entry.type === "segment" ? entry.sessionId : entry.event}`} className="flex items-center gap-2 text-xs" data-timeline-type={entry.type}>
                      <span className="text-muted-foreground">{new Date(entry.at).toLocaleTimeString()}</span>
                      {entry.type === "segment" ? (
                        <span className="font-mono">{entry.sessionId}</span>
                      ) : (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-medium">{lt(entry.label)}</span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ) : null}
        </Card>
      ) : null}
      {view === "attention" ? (
        <Card title={t("facetFleets.humanBoard.inboxTitle")} data-testid="facet-human-board-inbox">
          <ThreadInbox />
        </Card>
      ) : null}
      {view === "attention" ? (
        <Card
          title={t("facetFleets.humanBoard.attentionTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadAttention()} disabled={attnLoading} data-testid="facet-human-board-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-attention"
        >
          {attnErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${attnErr}`}
              onRetry={() => void loadAttention()}
              retryLabel={t("common.retry")}
            />
          ) : attention === null ? (
            <SkeletonList rows={3} />
          ) : attention.empty && (attention.total ?? 0) === 0 ? (
            <EmptyState
              title={t("facetFleets.humanBoard.emptyAttention")}
              hint={attention.empty.reason}
            />
          ) : (
            <div className="space-y-4">
              {attention.intervention?.available !== true ? (
                <p className="text-[11px] text-muted-foreground" data-testid="facet-human-board-readonly">
                  {t("facetFleets.humanBoard.interventionOff", { reason: attention.intervention?.reason ?? "—" })}
                </p>
              ) : null}
              {(attention.groups ?? []).map((group) => (
                <div key={group.id} data-testid={`facet-human-board-group-${group.id}`}>
                  <h3 className="mb-1.5 text-xs font-semibold text-foreground">
                    {t(`facetFleets.humanBoard.groups.${group.id}`, { defaultValue: group.label })} · {group.items.length}
                  </h3>
                  {group.items.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">{t("facetFleets.humanBoard.groupEmpty")}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {group.items.map((item) => (
                        <li key={item.taskId} className="rounded border border-border/60 p-2" data-testid={`facet-human-board-item-${item.taskId}`}>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <StatusPill status={pillOf(item.status)} label={item.status} />
                            <span className="font-mono">{item.changeId ?? item.taskId}</span>
                            <span className="text-muted-foreground">{item.role ?? item.kind ?? "—"}</span>
                            {item.verdict?.verdict ? (
                              <span className="text-muted-foreground">
                                {t("facetFleets.humanBoard.verdict")}: {item.verdict.verdict}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-muted-foreground">{item.taskId} · {item.waveId ?? "—"}</p>
                          {(item.missing?.length ?? 0) > 0 ? (
                            <p className="mt-1 text-[11px] text-destructive">
                              {t("facetFleets.humanBoard.missing")}: {item.missing?.join(", ")}
                            </p>
                          ) : null}
                          {(item.blockers?.length ?? 0) > 0 ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {item.blockers?.map((b) => `${b.id ?? "?"}=${b.status ?? "?"}`).join(" · ")}
                            </p>
                          ) : null}
                          {item.recovery?.note ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {t("facetFleets.humanBoard.recovery")}:{" "}
                              {item.status === "blocked"
                                ? t("facetFleets.humanBoard.recoveryBlockedNote", { defaultValue: item.recovery.note })
                                : t("facetFleets.humanBoard.recoveryFailedNote", { defaultValue: item.recovery.note })}
                            </p>
                          ) : null}
                          {(item.evidence?.length ?? 0) > 0 ? (
                            <div className="mt-1.5 flex flex-wrap items-start gap-2" data-testid={`facet-human-board-evidence-${item.taskId}`}>
                              <span className="text-[11px] text-muted-foreground">{t("facetFleets.humanBoard.evidence")}:</span>
                              {item.evidence?.slice(0, 6).map((ev, i) => (
                                ev.kind === "video" || (ev.path ?? "").endsWith(".mp4") ? (
                                  <video key={ev.path ?? `evidence-${item.taskId}-${i}`} src={ev.url} controls className="h-20 rounded border border-border/60" />
                                ) : (
                                  <a key={ev.path ?? `evidence-${item.taskId}-${i}`} href={ev.url} target="_blank" rel="noreferrer">
                                    <img
                                      src={ev.url}
                                      alt={`${ev.check ?? "evidence"} step ${ev.step ?? i}`}
                                      className="h-20 rounded border border-border/60 object-cover"
                                      loading="lazy"
                                    />
                                  </a>
                                )
                              ))}
                            </div>
                          ) : null}
                          {item.progress ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">
                              {t("facetFleets.humanBoard.progress")}:{" "}
                              {item.progress.claimSeen
                                ? `claim · elapsed ${Math.round((item.progress.elapsedMs ?? 0) / 1000)}s · heartbeat ${Math.round((item.progress.heartbeatAgeMs ?? 0) / 1000)}s`
                                : `no claim · last seen ${Math.round((item.progress.lastSeenMs ?? 0) / 1000)}s`}
                            </p>
                          ) : null}

                          {/* Write entry points: server posture only (spec:
                              intervention.available). A hosted board must not
                              show these even for a failed card. */}
                          {attention.intervention?.available === true && (item.status === "failed" || item.status === "blocked") ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={acting === item.taskId}
                                onClick={() => void intervene(item.taskId, "rework")}
                                data-testid={`facet-human-board-rework-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.rework")}
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={acting === item.taskId}
                                onClick={() => {
                                  setAskFor(askFor === item.taskId ? null : item.taskId);
                                  setAskText("");
                                }}
                                data-testid={`facet-human-board-ask-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.ask")}
                              </Button>
                            </div>
                          ) : null}
                          {/* Task conversation (facet-task-conversations): the
                              READ face mounts in both postures, so the entry is
                              always visible; the panel itself disables its
                              composer when the server answers write_face_hosted. */}
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => setThreadFor(threadFor === item.taskId ? null : item.taskId)}
                              data-testid={`facet-human-board-thread-${item.taskId}`}
                            >
                              {threadFor === item.taskId
                                ? t("facetFleets.humanBoard.threadClose")
                                : t("facetFleets.humanBoard.threadOpen")}
                            </Button>
                          </div>
                          {threadFor === item.taskId ? (
                            <TaskThreadPanel taskId={item.taskId} onClose={() => setThreadFor(null)} />
                          ) : null}
                          {askFor === item.taskId ? (
                            <div className="mt-2 space-y-1">
                              <textarea
                                className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                rows={2}
                                value={askText}
                                placeholder={t("facetFleets.humanBoard.askPlaceholder")}
                                onChange={(e) => setAskText(e.target.value)}
                                data-testid={`facet-human-board-ask-input-${item.taskId}`}
                              />
                              <Button
                                size="xs"
                                disabled={acting === item.taskId || !askText.trim()}
                                onClick={() => void intervene(item.taskId, "ask", askText.trim())}
                                data-testid={`facet-human-board-ask-send-${item.taskId}`}
                              >
                                {t("facetFleets.humanBoard.askSend")}
                              </Button>
                            </div>
                          ) : null}
                          {result?.taskId === item.taskId ? (
                            <p className="mt-1 text-[11px]" data-testid={`facet-human-board-result-${item.taskId}`}>
                              {result.status === 202
                                ? `${t("facetFleets.humanBoard.actionDone")} #${result.body?.eventId ?? "?"}${
                                    result.body?.trigger?.note ? ` · ${result.body.trigger.note}` : ""
                                  }${result.body?.trigger?.ok === false ? ` · ${t("facetFleets.humanBoard.triggerFailed")}: ${result.body.trigger.error ?? ""}` : ""}`
                                : `${t("facetFleets.humanBoard.actionFailed")} (${result.status || "network"}) · ${
                                    result.body?.error?.reason ?? result.body?.code ?? ""
                                  }`}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              <SourcesLine sources={attention.sources} sampledAt={attention.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}

      {view === "stories" ? (
        <Card title={t("facetFleets.humanBoard.storiesTitle")} data-testid="facet-human-board-stories">
          {storiesErr ? (
            <ErrorState message={`${t("facetFleets.humanBoard.errorRead")}: ${storiesErr}`} onRetry={() => void loadStories()} retryLabel={t("common.retry")} />
          ) : stories === null ? (
            <SkeletonList rows={3} />
          ) : stories.empty && (stories.totals?.stories ?? 0) === 0 ? (
            <EmptyState title={t("facetFleets.humanBoard.emptyStories")} hint={stories.empty.reason} />
          ) : (
            <div className="space-y-3">
              {stories.verdictSource && stories.verdictSource.ok !== true ? (
                <p className="text-[11px] text-destructive" data-testid="facet-human-board-verdict-source">
                  {t("facetFleets.humanBoard.verdictSourceOff")}: {stories.verdictSource.reason ?? stories.gateSource ?? "unknown"}
                </p>
              ) : null}
              {stories.totals ? (
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6" data-testid="facet-human-board-story-totals">
                  {([
                    ["products", stories.totals.products],
                    ["stories", stories.totals.stories],
                    ["verified", stories.totals.verified],
                    ["ready", stories.totals.ready],
                    ["blocked", stories.totals.blocked],
                    ["draft", stories.totals.draft],
                  ] as const).map(([key, n]) => (
                    <div key={key} className="rounded border border-border/60 p-2">
                      <div className="text-[11px] text-muted-foreground">{t(`facetFleets.humanBoard.totals.${key}`)}</div>
                      <div className="text-sm font-semibold">{n}</div>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-1" data-testid="facet-human-board-domains">
                {(stories.groups ?? []).map((g) => (
                  <span key={g.domain ?? "__none"} className="rounded border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                    {g.domain ?? t("facetFleets.humanBoard.noDomain")} · {g.count}
                  </span>
                ))}
              </div>
              {(stories.products ?? []).map((p) => (
                <div key={p.productId ?? p.name ?? "product"} className="rounded border border-border/60 p-2">
                  <div className="mb-1 flex flex-wrap items-baseline gap-2">
                    <span className="text-sm font-medium">{p.name ?? p.productId ?? "—"}</span>
                    <span className="text-[11px] text-muted-foreground">{p.version ?? ""}</span>
                    {p.parseError ? <span className="text-[11px] text-destructive">{p.parseError}</span> : null}
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                    {(p.index ?? []).map((s) => {
                      const tone =
                        s.verdict === "verified" || s.verdict === "pass"
                          ? "border-emerald-600/40"
                          : s.verdict === "blocked" || s.verdict === "fail"
                            ? "border-destructive/50"
                            : "border-border/60";
                      return (
                        <div key={`${s.product ?? "-"}/${s.storyId ?? "-"}`} className={`rounded border p-1.5 text-[11px] ${tone}`} title={s.reasons.join("; ")}>
                          <div className="truncate font-medium text-foreground">{s.title ?? s.storyId ?? "—"}</div>
                          <div className="mt-0.5 text-muted-foreground">
                            {t("facetFleets.humanBoard.verdict")}: {s.verdict ?? "—"} · {t("facetFleets.humanBoard.declaredStatus")}: {s.declaredStatus ?? "—"}
                          </div>
                          <div className="text-muted-foreground">
                            {t("facetFleets.humanBoard.coverage", { covered: s.scenarios.covered, total: s.scenarios.total })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              <SourcesLine sources={stories.sources} sampledAt={stories.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}

      {view === "activity" ? (
        <Card
          title={t("facetFleets.humanBoard.activityTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadActivity(changeApplied)} data-testid="facet-human-board-activity-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-activity"
        >
          {activityErr ? (
            <ErrorState message={`${t("facetFleets.humanBoard.errorRead")}: ${activityErr}`} onRetry={() => void loadActivity(changeApplied)} retryLabel={t("common.retry")} />
          ) : activity === null ? (
            <SkeletonList rows={3} />
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="rounded border border-border bg-background px-2 py-1 text-xs"
                  value={changeFilter}
                  placeholder={t("facetFleets.humanBoard.changePlaceholder")}
                  onChange={(e) => setChangeFilter(e.target.value)}
                  data-testid="facet-human-board-change-filter"
                />
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const next = changeFilter.trim() || null;
                    setChangeApplied(next);
                    void loadActivity(next);
                  }}
                  data-testid="facet-human-board-change-apply"
                >
                  {t("facetFleets.humanBoard.filterApply")}
                </Button>
                <span className="text-[11px] text-muted-foreground">
                  {t("facetFleets.humanBoard.activityCount", { count: activity.count, total: activity.total, limit: activity.limit })}
                </span>
              </div>
              {activity.empty && activity.count === 0 ? (
                <EmptyState title={t("facetFleets.humanBoard.emptyActivity")} hint={activity.empty.reason} />
              ) : (
                <ul className="space-y-1" data-testid="facet-human-board-activity-list">
                  {activity.events.map((e) => (
                    <li key={e.id} className="flex flex-wrap items-baseline gap-2 border-b border-border/40 pb-1 text-[11px]">
                      <span className="font-mono text-muted-foreground">{stamp(e.at)}</span>
                      <span className="font-mono">{e.kind}</span>
                      <span className="text-muted-foreground">{e.changeId ?? e.taskId ?? "—"}</span>
                      {e.role ? <span className="text-muted-foreground">{e.role}</span> : null}
                      {e.verdict ? <span>{t("facetFleets.humanBoard.verdict")}: {e.verdict}</span> : null}
                      {e.outcome ? <span className="text-muted-foreground">→ {e.outcome}</span> : null}
                      {e.reason ? <span className="text-muted-foreground">{e.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
              <SourcesLine sources={activity.sources} sampledAt={activity.sampledAt} />
            </div>
          )}
        </Card>
      ) : null}

      {view === "evidence" ? (
        <Card
          title={t("facetFleets.humanBoard.evidenceTitle")}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setEvidenceSelected(null);
                setEvidenceDetail(null);
                setEvidenceDetailErr(null);
                setEvidenceList(null);
                setEvidenceErr(null);
                void loadEvidenceList();
              }}
              data-testid="facet-evidence-refresh"
            >
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-evidence"
        >
          {evidenceErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${evidenceErr}`}
              onRetry={() => {
                setEvidenceList(null);
                setEvidenceErr(null);
                void loadEvidenceList();
              }}
              retryLabel={t("common.retry")}
            />
          ) : evidenceList === null ? (
            <SkeletonList rows={3} />
          ) : !evidenceList.ok ? (
            <EmptyState title={t("facetFleets.humanBoard.evidenceEmpty")} hint={evidenceList.error?.reason} />
          ) : (evidenceList.bundles ?? []).length === 0 ? (
            <EmptyState title={t("facetFleets.humanBoard.evidenceEmpty")} hint={t("facetFleets.humanBoard.evidenceEmptyHint")} />
          ) : (
            <div className="space-y-3">
              <div className="grid gap-2 md:grid-cols-2" data-testid="facet-evidence-bundle-list">
                {(evidenceList.bundles ?? []).map((b) => {
                  const selected = evidenceSelected === b.path;
                  return (
                    <button
                      key={b.path}
                      type="button"
                      onClick={() => void openEvidenceBundle(b.path)}
                      data-testid={`facet-evidence-bundle-${b.bundleId}`}
                      className={`rounded border p-2 text-left transition-colors ${selected ? "border-foreground/60 bg-muted/50" : "border-border/60 hover:bg-muted/30"}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-foreground">{b.title}</span>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${b.verdict === "pass" ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400" : b.verdict === "fail" || b.verdict === "blocked" ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground"}`}>
                          {b.outcomeLabel || b.verdict}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">{b.summary}</p>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span>{t("facetFleets.humanBoard.evidenceMeta", { scenarios: b.scenarioCount, artifacts: b.artifactCount })}</span>
                        {b.environment ? <span>{t("facetFleets.humanBoard.evidenceEnvironment")}: {b.environment}</span> : null}
                        <span>{new Date(b.executedAt).toLocaleString()}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
              {evidenceDetailErr ? (
                <ErrorState
                  message={`${t("facetFleets.humanBoard.errorRead")}: ${evidenceDetailErr}`}
                  onRetry={() => {
                    if (evidenceSelected) void openEvidenceBundle(evidenceSelected);
                  }}
                  retryLabel={t("common.retry")}
                />
              ) : evidenceDetailLoading ? (
                <SkeletonList rows={3} />
              ) : evidenceDetail?.customerView ? (
                <div className="space-y-3 rounded border border-border/60 p-3" data-testid="facet-evidence-customer-view">
                  <header className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-foreground">{evidenceDetail.customerView.title}</h3>
                      <span className={`rounded px-1.5 py-0.5 text-[11px] ${evidenceDetail.customerView.outcome === "pass" ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>
                        {evidenceDetail.customerView.outcomeLabel}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">{evidenceDetail.customerView.summary}</p>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                      {evidenceDetail.customerView.environment ? (
                        <span>{t("facetFleets.humanBoard.evidenceEnvironment")}: {evidenceDetail.customerView.environment}</span>
                      ) : null}
                      <span>{t("facetFleets.humanBoard.evidenceVerifiedAt")}: {new Date(evidenceDetail.customerView.verifiedAt).toLocaleString()}</span>
                    </div>
                  </header>
                  {(evidenceDetail.customerView.highlights ?? []).length > 0 ? (
                    <div>
                      <div className="text-[11px] font-medium text-foreground">{t("facetFleets.humanBoard.evidenceHighlights")}</div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                        {(evidenceDetail.customerView.highlights ?? []).map((h) => (
                          <li key={h}>{h}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="space-y-3">
                    {evidenceDetail.customerView.scenarios.map((sc) => (
                      <section key={sc.id} className="space-y-2 rounded border border-border/50 p-2" data-testid={`facet-evidence-scenario-${sc.id}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-medium text-foreground">{sc.title}</h4>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{sc.result}</span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {t("facetFleets.humanBoard.evidenceMode")}: {sc.evidenceMode}
                          {sc.note ? ` · ${sc.note}` : ""}
                        </p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <div className="text-[11px] font-medium text-foreground">{t("facetFleets.humanBoard.evidenceExpected")}</div>
                            <div className="text-xs text-muted-foreground">{sc.expected}</div>
                          </div>
                          <div>
                            <div className="text-[11px] font-medium text-foreground">{t("facetFleets.humanBoard.evidenceActual")}</div>
                            <div className="text-xs text-muted-foreground">{sc.actual}</div>
                          </div>
                        </div>
                        {sc.artifacts.length > 0 ? (
                          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {sc.artifacts.map((a) => (
                              <figure key={a.id} className="overflow-hidden rounded border border-border/60" data-testid={`facet-evidence-artifact-${a.id}`}>
                                {a.kind === "screenshot" || a.kind === "image" ? (
                                  <a href={a.url} target="_blank" rel="noreferrer" className="block bg-muted/30">
                                    <img src={a.url} alt={a.caption} loading="lazy" className="h-auto w-full" />
                                  </a>
                                ) : a.kind === "video" ? (
                                  <video src={a.url} controls preload="metadata" className="w-full bg-black" />
                                ) : (
                                  <a href={a.url} target="_blank" rel="noreferrer" className="block px-2 py-2 text-xs underline">
                                    {a.caption}
                                  </a>
                                )}
                                <figcaption className="px-2 py-1 text-[11px] text-muted-foreground">{a.caption}</figcaption>
                              </figure>
                            ))}
                          </div>
                        ) : null}
                      </section>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </Card>
      ) : null}

      {view === "mappings" ? (
        <Card
          title={t("facetFleets.humanBoard.evidenceMappingsTitle")}
          actions={
            <div className="flex items-center gap-2">
              {mappingsList?.workspaceName ? (
                <span className="text-[11px] text-muted-foreground" data-testid="facet-evidence-mappings-workspace">
                  {mappingsList.workspaceName}
                </span>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setMappingsList(null);
                  setMappingsErr(null);
                  void loadMappings();
                }}
                data-testid="facet-evidence-mappings-refresh"
              >
                {t("facetFleets.humanBoard.refresh")}
              </Button>
            </div>
          }
          data-testid="facet-human-board-mappings"
        >
          {mappingsErr ? (
            <ErrorState
              message={`${t("facetFleets.humanBoard.errorRead")}: ${mappingsErr}`}
              onRetry={() => {
                setMappingsList(null);
                setMappingsErr(null);
                void loadMappings();
              }}
              retryLabel={t("common.retry")}
            />
          ) : mappingsList === null ? (
            <SkeletonList rows={3} />
          ) : !mappingsList.ok ? (
            <EmptyState title={t("facetFleets.humanBoard.evidenceMappingsEmpty")} hint={mappingsList.error?.reason} />
          ) : (mappingsList.mappings ?? []).length === 0 ? (
            <EmptyState
              title={t("facetFleets.humanBoard.evidenceMappingsEmpty")}
              hint={t("facetFleets.humanBoard.evidenceMappingsEmptyHint")}
            />
          ) : (
            <div className="space-y-3">
              <p className="text-[11px] text-muted-foreground">{t("facetFleets.humanBoard.evidenceMappingsHint")}</p>
              <div className="space-y-2" data-testid="facet-evidence-mapping-list">
                {(mappingsList.mappings ?? []).map((m) => {
                  const lifecycleLabel =
                    m.lifecycle === "mapped"
                      ? t("facetFleets.humanBoard.evidenceMappingsLifecycleMapped")
                      : m.lifecycle === "draft"
                        ? t("facetFleets.humanBoard.evidenceMappingsLifecycleDraft")
                        : m.lifecycle === "unmapped"
                          ? t("facetFleets.humanBoard.evidenceMappingsLifecycleUnmapped")
                          : m.lifecycle === "missing_resolution"
                            ? t("facetFleets.humanBoard.evidenceMappingsLifecycleMissingResolution")
                            : m.lifecycle === "stale"
                              ? t("facetFleets.humanBoard.evidenceMappingsLifecycleStale")
                              : t("facetFleets.humanBoard.evidenceMappingsLifecycleInvalid");
                  const lifecycleClass =
                    m.lifecycle === "mapped"
                      ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400"
                      : m.lifecycle === "invalid" || m.lifecycle === "missing_resolution"
                        ? "bg-destructive/15 text-destructive"
                        : "bg-amber-600/15 text-amber-700 dark:text-amber-400";
                  return (
                    <article
                      key={m.pathRel}
                      className="space-y-2 rounded border border-border/60 p-2"
                      data-testid={`facet-evidence-mapping-${m.changeId ?? "unknown"}`}
                    >
                      <header className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-foreground">{m.title || m.changeId || m.mappingId || "—"}</span>
                            <span className="font-mono text-[11px] text-muted-foreground">{m.changeId ?? "—"}</span>
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">{m.pathRel}</div>
                        </div>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${lifecycleClass}`} data-testid="facet-evidence-mapping-lifecycle">
                          {lifecycleLabel}
                        </span>
                      </header>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span>{t("facetFleets.humanBoard.verdict")}: {m.verdict ?? "—"}</span>
                        <span>{t("facetFleets.humanBoard.evidenceMappingsMeta", { scenarios: m.scenarioCount, rules: m.ruleCount })}</span>
                        {m.resolution ? (
                          <span>
                            {t("facetFleets.humanBoard.evidenceMappingsResolution", {
                              raw: m.resolution.rawFiles,
                              artifacts: m.resolution.resolvedArtifacts,
                            })}
                          </span>
                        ) : null}
                        {m.customerVisible ? <span>{t("facetFleets.humanBoard.evidenceMappingsCustomerVisible")}</span> : null}
                        {m.bundleRel ? <span className="font-mono">{m.bundleRel}</span> : null}
                      </div>
                      {m.stale ? (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400" data-testid="facet-evidence-mapping-stale-hint">
                          {t("facetFleets.humanBoard.evidenceMappingsStaleHint")}
                          {m.staleReason ? ` (${m.staleReason})` : ""}
                        </p>
                      ) : null}
                      {m.errors.length > 0 ? (
                        <div className="rounded bg-destructive/10 p-1.5 text-[11px] text-destructive" data-testid="facet-evidence-mapping-errors">
                          <div className="font-medium">{t("facetFleets.humanBoard.evidenceMappingsErrors")}</div>
                          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                            {m.errors.slice(0, 8).map((err) => (
                              <li key={err}>{err}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      <div className="space-y-1.5">
                        {m.scenarios.map((sc) => (
                          <div
                            key={`${sc.id ?? ""}:${sc.title ?? ""}:${sc.result ?? ""}:${sc.evidenceMode ?? ""}`}
                            className="rounded border border-border/40 p-1.5"
                          >
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-medium text-foreground">{sc.title || sc.id || "—"}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{sc.result ?? "—"}</span>
                              <span className="text-[11px] text-muted-foreground">{sc.evidenceMode ?? "—"}</span>
                            </div>
                            <ul className="mt-1 space-y-0.5">
                              {(sc.rules ?? []).map((r) => (
                                <li
                                  key={`${r.id ?? ""}:${r.match ?? ""}:${r.kind ?? ""}:${r.caption ?? ""}`}
                                  className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-muted-foreground"
                                >
                                  <code className="font-mono text-foreground">{r.match ?? "—"}</code>
                                  <span>→ {r.kind ?? "—"}</span>
                                  <span>{r.visibility}</span>
                                  {!r.required ? <span>{t("facetFleets.humanBoard.evidenceMappingsOptional")}</span> : null}
                                  {r.caption ? <span>{r.caption}</span> : null}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
      ) : null}

      {view === "config" ? (
        <Card
          title={t("facetFleets.humanBoard.configTitle")}
          actions={
            <Button size="xs" variant="outline" onClick={() => void loadRolePrefs()} data-testid="facet-human-board-config-refresh">
              {t("facetFleets.humanBoard.refresh")}
            </Button>
          }
          data-testid="facet-human-board-config"
        >
          <RolePrefsFace data={rolePrefs} err={rolePrefsErr} onSave={saveRolePref} />
        </Card>
      ) : null}
    </section>
  );
}
