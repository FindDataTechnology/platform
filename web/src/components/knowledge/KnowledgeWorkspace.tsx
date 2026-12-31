// Knowledge wiki workspace (openspec: knowledge-wiki-okf).
//
// Wiki-first surface for the /knowledge route: concept list by space, a
// reader/editor, backlinks, trust badges, human review, lifecycle/freshness
// controls, and the health report. Document upload/list/collections stay in
// DocumentsPage below this panel.

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Markdown as FacetMarkdown } from "@finddatatechnology/facet-components/adapters/markdown";
import remarkGfm from "remark-gfm";
import {
  bulkKnowledge,
  getKnowledgeMetrics,
  createKnowledgePage,
  deleteKnowledgePage,
  getKnowledgeHealth,
  getKnowledgePage,
  getKnowledgePublicHealth,
  linkKnowledgePages,
  listPublicKnowledgePages,
  publishKnowledgePagePublic,
  unpublishKnowledgePagePublic,
  renameKnowledgePage,
  getKnowledgeGraph,
  listKnowledgeComputations,
  exportKnowledgeBundle,
  importKnowledgeBundle,
  getLatestAttestation,
  runKnowledgeComputation,
  publishKnowledgePage,
  unpublishKnowledgePage,
  listKnowledgePages,
  listKnowledgeTypes,
  searchKnowledgePages,
  updateKnowledgePage,
  verifyKnowledgePage,
  type KnowledgeHealth,
  type KnowledgeGraph,
  type ComputationSpec,
  type KnowledgePage,
  type KnowledgeBulkReport,
  type KnowledgeMetrics,
  type KnowledgeSearchHit,
} from "@platform/core";
import { usePromptDialog } from "@/components/ui/prompt-dialog";
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input";;
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { showToast } from "@/components/ui/toast";
import { useCollapsibleRail } from "@/hooks/useCollapsibleRail";
import { EmptyState } from "@/components/ui/states-kit";
import { cn } from "@/lib/utils";
import { summarizeBulkReport } from "@/lib/knowledge-bulk";
import { insertMarkdownLink, markdownLinkFor, matchLinkTarget } from "@/lib/knowledge-link";
import { Select } from "@/components/ui/select";
import { FileInput } from "@/components/ui/file-input";

const KnowledgeGraphView = lazy(() => import("./KnowledgeGraphView"));

// The 文档 half lives in the sibling tab (clarify-library-surfaces 3.1). The tab
// is URL-addressable, so switch it through the URL instead of reaching into a
// panel that is not mounted. react-router's useSearchParams listens to popstate.
function setTabParam(tab: "docs" | "pages") {
  const next = new URLSearchParams(window.location.search);
  if (tab === "pages") next.set("tab", "pages");
  else next.delete("tab");
  const qs = next.toString();
  window.history.pushState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

// Plain-language labels; the engine's own term stays on the badge's tooltip
// (TRUST_TERM) so a power user can still grep for it.
const TRUST_TERM: Record<string, string> = {
  "human-reviewed": "trust=human-reviewed",
  "machine-confirmed": "trust=machine-confirmed",
  unverified: "trust=unverified",
};

const TRUST_CLASS: Record<string, string> = {
  "human-reviewed": "bg-success/15 text-success",
  "machine-confirmed": "bg-warning/15 text-warning",
  unverified: "bg-muted text-muted-foreground",
};

function formatTally(tally: Record<string, number>, labels?: Record<string, string>): string {
  const entries = Object.entries(tally);
  return entries.length ? entries.map(([k, v]) => `${labels?.[k] ?? k} ${v}`).join(" · ") : "—";
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-border p-2">
      <div className="text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words">{value}</div>
    </div>
  );
}

type KnowledgeDraft = {
  title?: string;
  description?: string;
  type?: string;
  status?: string;
  body?: string;
  stale_after?: string;
  superseded_by?: string;
};

function groupByType(pages: KnowledgePage[]) {
  const groups = new Map<string, KnowledgePage[]>();
  for (const p of pages) {
    const type = p.type || "Unknown";
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type)!.push(p);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function groupBySpace(pages: KnowledgePage[], rootLabel = "(根)") {
  const groups = new Map<string, KnowledgePage[]>();
  for (const p of pages) {
    const space = p.id.includes("/") ? p.id.slice(0, p.id.lastIndexOf("/")) : rootLabel;
    if (!groups.has(space)) groups.set(space, []);
    groups.get(space)!.push(p);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function KnowledgeWorkspace({ onConverse }: { onConverse?: (conceptId: string) => void }) {
  const { t } = useTranslation();
  const trustLabels = useMemo<Record<string, string>>(
    () => ({
      "human-reviewed": t("knowledgeWorkspace.trust.humanReviewed"),
      "machine-confirmed": t("knowledgeWorkspace.trust.machineConfirmed"),
      unverified: t("knowledgeWorkspace.trust.unverified"),
    }),
    [t],
  );
  const statusLabels = useMemo<Record<string, string>>(
    () => ({
      draft: t("knowledgeWorkspace.status.draft"),
      stable: t("knowledgeWorkspace.status.stable"),
      deprecated: t("knowledgeWorkspace.status.deprecated"),
    }),
    [t],
  );
  const { prompt: promptDialog, dialog: promptDialogEl } = usePromptDialog();
  // Closable list column (openspec: shell-space-ownership, 6.1): the page list
  // stops reserving 240px when closed, and the reader takes the full width.
  const listRail = useCollapsibleRail("knowledge");
  const [pages, setPages] = useState<KnowledgePage[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [selected, setSelected] = useState<KnowledgePage | null>(null);
  const [health, setHealth] = useState<KnowledgeHealth | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<KnowledgeDraft>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The rename flow asks one yes/no question ("keep a deprecated stub at the
  // old id?") — a themed ConfirmDialog instead of window.confirm (design
  // system forbids native dialogs). Confirm sets the ref, then the dialog's
  // own close handler runs the rename with that flag; cancel/Esc closes with
  // no flag, which the handler reads as "do not keep the stub".
  const [pendingRename, setPendingRename] = useState<{ from: string; to: string } | null>(null);
  const keepStubOnClose = useRef<boolean | null>(null);
  const [linkTarget, setLinkTarget] = useState("");
  // Link autocomplete in the Markdown editor (openspec: knowledge-authoring-ops
  // 4.1a): pick an existing concept here, insert a standard link at the cursor.
  const [linkQuery, setLinkQuery] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const [onlyReview, setOnlyReview] = useState(false);
  const [view, setView] = useState<"list" | "graph" | "map">("list");
  const [graph, setGraph] = useState<KnowledgeGraph | null>(null);
  const [computationSpecs, setComputationSpecs] = useState<ComputationSpec[]>([]);
  const [computeInputs, setComputeInputs] = useState<Record<string, unknown>>({});
  const [computeResult, setComputeResult] = useState<Record<string, unknown> | null>(null);
  const [computeLatest, setComputeLatest] = useState<Record<string, unknown> | null>(null);
  const [computing, setComputing] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  // Public read-only publication is a separate, explicit two-state action from
  // the team-shared copy: `publicIds` is the set of pages currently projected
  // on the anonymous surface, `publicationEnabled` comes from the public
  // health probe (no public dir configured = disabled).
  const [publicIds, setPublicIds] = useState<Set<string>>(new Set());
  const [publicationEnabled, setPublicationEnabled] = useState(false);
  const [confirmPublic, setConfirmPublic] = useState<"publish" | "unpublish" | null>(null);
  const [creating, setCreating] = useState({ type: "Note", title: "", space: "notes" });
  // Bulk authoring (openspec: knowledge-authoring-ops). Selection is a Set of
  // concept ids; the report keeps the failed ids selected for a retry pass.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState("stable");
  const [bulkTags, setBulkTags] = useState("");
  const [bulkReport, setBulkReport] = useState<KnowledgeBulkReport | null>(null);
  const [conceptQuery, setConceptQuery] = useState("");
  const [conceptHits, setConceptHits] = useState<KnowledgeSearchHit[]>([]);
  const [conceptSearched, setConceptSearched] = useState(false);
  const [conceptSearching, setConceptSearching] = useState(false);
  const [metrics, setMetrics] = useState<KnowledgeMetrics | null>(null);
  const [metricsError, setMetricsError] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [list, h, publicHealth, publicPages] = await Promise.all([
        listKnowledgePages(),
        getKnowledgeHealth(),
        getKnowledgePublicHealth().catch(() => null),
        listPublicKnowledgePages().catch(() => []),
      ]);
      setPages(list);
      setHealth(h);
      setHealthError(null);
      setPublicationEnabled(Boolean(publicHealth?.enabled));
      setPublicIds(new Set(publicPages.map((p) => p.id)));
    } catch (err) {
      setHealthError((err as Error).message);
      showToast({ title: t("knowledgeWorkspace.loadFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [t]);

  const loadMetrics = useCallback(() => {
    getKnowledgeMetrics()
      .then((m) => { setMetrics(m); setMetricsError(false); })
      .catch(() => setMetricsError(true));
  }, []);

  useEffect(() => {
    void fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((me) => setIsAdmin(Array.isArray(me?.groups) && me.groups.includes("platform")))
      .catch(() => setIsAdmin(false));
    void listKnowledgeTypes().then(setTypes).catch(() => setTypes([]));
    void listKnowledgeComputations().then(setComputationSpecs).catch(() => setComputationSpecs([]));
    loadMetrics();
  }, [loadMetrics]);

  const doExport = useCallback(async () => {
    try {
      const blob = await exportKnowledgeBundle();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "knowledge-bundle.tar.gz";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.exportFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [t]);

  const doImport = useCallback(async (file: File) => {
    try {
      const report = await importKnowledgeBundle(file);
      if (report.ok) {
        showToast({ title: t("knowledgeWorkspace.importDone"), description: t("knowledgeWorkspace.importSummary", { imported: report.imported?.length ?? 0, skipped: report.skipped?.length ?? 0 }), severity: "success" });
        await refresh();
      } else {
        showToast({ title: t("knowledgeWorkspace.importRejected"), description: report.reason || "conflict", severity: "error" });
      }
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.importFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [refresh, t]);

  const groups = useMemo(() => groupBySpace(onlyReview ? pages.filter((p) => p.trust !== "human-reviewed") : pages, t("knowledgeWorkspace.rootGroup")), [pages, onlyReview, t]);

  const open = useCallback(async (id: string) => {
    window.history.replaceState({}, "", `${window.location.pathname}?page=${encodeURIComponent(id)}`);
    setBusy(true);
    try {
      const page = await getKnowledgePage(id);
      setSelected(page);
      setComputeResult(null);
      if (page.type === "Attested Computation") {
        void getLatestAttestation(page.id).then(setComputeLatest).catch(() => setComputeLatest(null));
      } else {
        setComputeLatest(null);
      }
      setDraft({
        title: page.title,
        description: page.description,
        type: page.type,
        status: page.status,
        body: page.body ?? "",
        stale_after: (page.frontmatter?.stale_after as string) || "",
        superseded_by: page.supersededBy ?? "",
      });
      setLinkTarget("");
      setLinkQuery("");
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.openFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [t]);

  const runConceptSearch = useCallback(async () => {
    const q = conceptQuery.trim();
    if (!q) {
      setConceptHits([]);
      setConceptSearched(false);
      return;
    }
    setConceptSearching(true);
    try {
      setConceptHits(await searchKnowledgePages(q));
      setConceptSearched(true);
    } catch (err) {
      showToast({ title: t("knowledge.search.failed"), description: (err as Error).message, severity: "error" });
    } finally {
      setConceptSearching(false);
    }
  }, [conceptQuery, t]);

  useEffect(() => {
    void refresh().then(() => {
      const id = new URLSearchParams(window.location.search).get("page");
      if (id) void open(id);
    });
  }, [refresh, open]);

  const save = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await updateKnowledgePage(selected.id, {
        title: draft.title,
        description: draft.description,
        type: draft.type,
        status: draft.status,
        body: draft.body,
        stale_after: draft.stale_after || "",
        superseded_by: draft.superseded_by || "",
      });
      setSelected(updated);
      showToast({ severity: "success", title: t("knowledgeWorkspace.saved"), description: t("knowledgeWorkspace.savedDesc", { id: updated.id, trust: trustLabels[updated.trust] ?? updated.trust }) });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.saveFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, draft, refresh, t, trustLabels]);

  const review = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await verifyKnowledgePage(selected.id);
      setSelected(updated);
      showToast({ severity: "success", title: t("knowledgeWorkspace.reviewed"), description: t("knowledgeWorkspace.reviewedDesc", { trust: trustLabels[updated.trust] ?? updated.trust }) });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.reviewFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, refresh, t, trustLabels]);

  const create = useCallback(async () => {
    if (!creating.title.trim()) return;
    setBusy(true);
    try {
      const page = await createKnowledgePage(creating);
      setCreating({ type: "Note", title: "", space: "notes" });
      await refresh();
      await open(page.id);
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.createFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [creating, refresh, open, t]);

  const addLink = useCallback(async () => {
    if (!selected || !linkTarget.trim()) return;
    try {
      const updated = await linkKnowledgePages(selected.id, linkTarget.trim());
      setSelected(updated);
      setLinkTarget("");
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.linkFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [selected, linkTarget, refresh, t]);

  // Insert a standard Markdown link to an existing concept at the body cursor.
  const insertEditorLink = useCallback(() => {
    const target = matchLinkTarget(linkQuery, pages);
    if (!target) {
      if (linkQuery.trim()) showToast({ title: t("knowledge.editor.linkNoMatch"), severity: "error" });
      return;
    }
    const body = draft.body ?? "";
    const start = bodyRef.current?.selectionStart ?? body.length;
    const end = bodyRef.current?.selectionEnd ?? start;
    const next = insertMarkdownLink(body, markdownLinkFor(target), start, end);
    setDraft((d) => ({ ...d, body: next.body }));
    setLinkQuery("");
    requestAnimationFrame(() => {
      const el = bodyRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.cursor, next.cursor);
      }
    });
  }, [linkQuery, pages, draft.body, t]);

  const remove = useCallback(async () => {
    if (!selected) return;
    try {
      await deleteKnowledgePage(selected.id);
      setSelected(null);
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.deleteFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh, t]);

  const runComputation = useCallback(async () => {
    if (!selected) return;
    setComputing(true);
    try {
      const result = await runKnowledgeComputation(selected.id, computeInputs);
      setComputeResult(result);
      setComputeLatest((result as { receipt?: Record<string, unknown> }).receipt
        ? { verdict: result.verdict, computedAt: (result as { receipt?: { computed_at?: string } }).receipt?.computed_at }
        : { verdict: result.verdict, reason: result.reason });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.runFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setComputing(false);
    }
  }, [selected, computeInputs, refresh, t]);
  const doRename = useCallback(
    async (from: string, to: string, keepStub: boolean) => {
      try {
        const renamed = await renameKnowledgePage(from, to, keepStub);
        setSelected(renamed);
        await refresh();
        await open(renamed.id);
      } catch (err) {
        showToast({ title: t("knowledgeWorkspace.renameFailed"), description: (err as Error).message, severity: "error" });
      }
    },
    [refresh, open, t],
  );

  const publish = useCallback(async () => {
    if (!selected) return;
    try {
      const page = await publishKnowledgePage(selected.id);
      showToast({ severity: "success", title: t("knowledgeWorkspace.shared"), description: t("knowledgeWorkspace.sharedDesc", { id: selected.id, status: page.unchanged ? t("knowledgeWorkspace.unchanged") : t("knowledgeWorkspace.published") }) });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.shareFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh, t]);

  const unpublish = useCallback(async () => {
    if (!selected) return;
    try {
      await unpublishKnowledgePage(selected.id);
      showToast({ severity: "success", title: t("knowledgeWorkspace.unshared"), description: selected.id });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.unshareFailed"), description: (err as Error).message, severity: "error" });
    }
  }, [selected, refresh, t]);

  const publishPublic = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await publishKnowledgePagePublic(selected.id);
      showToast({ severity: "success", title: t("knowledgeWorkspace.publicPublishDone"), description: selected.id });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.publicPublishFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, refresh, t]);

  const unpublishPublic = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await unpublishKnowledgePagePublic(selected.id);
      showToast({ severity: "success", title: t("knowledgeWorkspace.publicUnpublishDone"), description: selected.id });
      await refresh();
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.publicUnpublishFailed"), description: (err as Error).message, severity: "error" });
    } finally {
      setBusy(false);
    }
  }, [selected, refresh, t]);

  const runBulk = useCallback(
    async (action: "publish" | "status" | "tags" | "review") => {
      const ids = [...selectedIds];
      if (!ids.length) {
        showToast({ severity: "info", title: t("knowledge.bulk.empty") });
        return;
      }
      setBusy(true);
      setBulkReport(null);
      try {
        const report = await bulkKnowledge({
          ids,
          action,
          status: action === "status" ? bulkStatus : undefined,
          tags: action === "tags"
            ? bulkTags.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined,
        });
        setBulkReport(report);
        const summary = summarizeBulkReport(report);
        showToast({
          severity: summary.failed ? "info" : "success",
          title: t("knowledge.bulk.done", { ok: summary.ok, failed: summary.failed }),
        });
        // Keep only the failed ids selected so a retry is one click away.
        setSelectedIds(new Set(summary.failedIds));
        if (action === "tags") setBulkTags("");
        await refresh();
        loadMetrics();
      } catch (err) {
        showToast({ title: t("knowledge.bulk.failedTitle"), description: (err as Error).message, severity: "error" });
      } finally {
        setBusy(false);
      }
    },
    [selectedIds, bulkStatus, bulkTags, refresh, loadMetrics, t],
  );

  const rename = useCallback(async () => {
    if (!selected) return;
    const to = await promptDialog({ title: t("knowledgeWorkspace.renamePromptTitle"), defaultValue: selected.id });
    if (!to || to === selected.id) return;
    setPendingRename({ from: selected.id, to });
  }, [selected, promptDialog, t]);

  const toggleGraph = useCallback(async () => {
    if (view === "graph") {
      setView("list");
      return;
    }
    try {
      setGraph(await getKnowledgeGraph());
      setView("graph");
    } catch (err) {
      showToast({ title: t("knowledgeWorkspace.graphUnavailable"), description: (err as Error).message, severity: "error" });
      setView("list");
    }
  }, [view, t]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Save state: derived from draft vs the loaded page, so every editor field
  // flips it without touching each setter. Markdown stays the truth.
  const dirty = !!selected && (
    (draft.title ?? "") !== (selected.title ?? "") ||
    (draft.description ?? "") !== (selected.description ?? "") ||
    (draft.type ?? "") !== (selected.type ?? "") ||
    (draft.status ?? "draft") !== (selected.status ?? "draft") ||
    (draft.body ?? "") !== (selected.body ?? "")
  );

  return (
    <Card className="p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-[220px]">
          <h3 className="text-sm font-semibold" title="OKF Wiki">{t("knowledgeWorkspace.title")}</h3>
          <p className="text-xs text-muted-foreground">
            {t("knowledgeWorkspace.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={view === "map" ? "secondary" : "outline"} onClick={() => setView(view === "map" ? "list" : "map")}>
            {t("knowledgeWorkspace.map")}
          </Button>
          <Button size="sm" variant={view === "graph" ? "secondary" : "outline"} onClick={toggleGraph}>
            {t("knowledgeWorkspace.graph")}
          </Button>
          <Button size="sm" variant="outline" onClick={doExport}>{t("knowledgeWorkspace.export")}</Button>
          <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-sm hover:bg-accent">
            {t("knowledgeWorkspace.import")}
            <FileInput unstyled
              accept=".gz,application/gzip"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }}
            />
          </label>
          <Button size="sm" variant="outline" onClick={refresh} disabled={busy}>
            {t("knowledgeWorkspace.refresh")}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
        <Input
          data-testid="knowledge-concept-query-input"
          className="h-8 min-w-[220px] flex-1 text-xs"
          placeholder={t("knowledge.search.placeholder")}
          value={conceptQuery}
          onChange={(e) => setConceptQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void runConceptSearch(); }}
        />
        <Button
          data-testid="knowledge-concept-search"
          size="sm"
          variant="outline"
          onClick={() => void runConceptSearch()}
          disabled={conceptSearching || !conceptQuery.trim()}
        >
          {t("knowledge.search.action")}
        </Button>
      </div>
      {conceptSearched && (
        <div data-testid="knowledge-concept-results" className="space-y-1 rounded border border-border p-2">
          <div className="text-xs text-muted-foreground">{t("knowledge.search.results", { count: conceptHits.length })}</div>
          {conceptHits.length === 0 && <div className="text-xs text-muted-foreground">{t("knowledge.search.empty")}</div>}
          {conceptHits.map((hit) => (
            <Button variant="bare"
              key={hit.id}
              data-testid="knowledge-concept-hit"
              className="flex w-full flex-wrap items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-accent"
              onClick={() => void open(hit.id)}
            >
              <span className="font-medium">{hit.title}</span>
              <span className="text-muted-foreground">{hit.id}</span>
              {hit.trust === "unverified" && <span className="text-warning">{t("knowledge.search.unverified")}</span>}
              {hit.stale && <span className="text-warning">{t("knowledge.search.stale")}</span>}
              {hit.supersededBy && <span className="text-muted-foreground">{t("knowledge.search.supersededBy")}</span>}
              {hit.scope === "team" && <span className="text-muted-foreground">{t("knowledge.search.team")}</span>}
            </Button>
          ))}
        </div>
      )}

      <div className={listRail.collapsed ? "grid gap-4" : "grid gap-4 md:grid-cols-[240px_1fr]"}>
        <Button variant="bare"
          type="button"
          onClick={listRail.toggle}
          aria-expanded={!listRail.collapsed}
          aria-controls="knowledge-list"
          data-testid="knowledge-list-rail-toggle"
          className="mb-1 hidden h-8 w-fit items-center rounded-md border border-border px-3 text-xs text-foreground hover:bg-muted lg:inline-flex"
        >
          {listRail.collapsed ? t("knowledge.rail.show") : t("knowledge.rail.hide")}
        </Button>
        {/* list + create */}
        <div className={"space-y-3" + (listRail.collapsed ? " hidden" : "")} id="knowledge-list">
          <div className="space-y-2 rounded border border-border p-2">
            <div className="grid grid-cols-2 gap-1">
              <Select unstyled
                className="h-8 rounded border border-input bg-background px-2 text-xs"
                value={creating.type}
                onChange={(e) => setCreating((c) => ({ ...c, type: e.target.value }))}
              >
                {(types.length ? types : ["Note"]).map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </Select>
              <Input
                className="h-8 text-xs"
                placeholder={t("knowledgeWorkspace.spacePlaceholder")}
                title="space"
                value={creating.space}
                onChange={(e) => setCreating((c) => ({ ...c, space: e.target.value }))}
              />
            </div>
            <Input
              className="h-8 text-xs"
              placeholder={t("knowledgeWorkspace.newTitlePlaceholder")}
              data-testid="knowledge-create-title"
              value={creating.title}
              onChange={(e) => setCreating((c) => ({ ...c, title: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
            />
            <Button size="sm" className="w-full" onClick={create} disabled={busy || !creating.title.trim()}>
              {t("knowledgeWorkspace.newPage")}
            </Button>
          </div>

          {view === "map" && (
            <div className="max-h-[420px] overflow-auto space-y-3 rounded border border-border p-2">
              {groups.map(([space, list]) => (
                <div key={space}>
                  <div className="px-1 pb-1 text-[11px] font-medium">{space}</div>
                  {groupByType(list).map(([type, items]) => (
                    <div key={`${space}:${type}`} className="mb-1">
                      <div className="px-1 text-xs text-muted-foreground">{type}</div>
                      <div className="flex flex-wrap gap-1">
                        {items.map((p) => (
                          <Button variant="bare" key={p.id} className="rounded bg-muted px-2 py-1 text-xs hover:underline" onClick={() => open(p.id)}>
                            {p.title}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {view === "graph" && graph && (
            <Suspense fallback={<div className="rounded border border-border p-4 text-xs text-muted-foreground">{t("knowledgeWorkspace.graphLoading")}</div>}>
              <KnowledgeGraphView graph={graph} onOpen={open} />
            </Suspense>
          )}

          <label className="flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
            <Checkbox unstyled checked={onlyReview} onChange={(e) => setOnlyReview(e.target.checked)} />
            {t("knowledgeWorkspace.onlyReview", { count: pages.filter((p) => p.trust !== "human-reviewed").length })}
          </label>

          {/* Bulk authoring (openspec: knowledge-authoring-ops). Every action
              reports per item; only the failed ids stay selected for a retry. */}
          <div className="space-y-2 rounded border border-border p-2" data-testid="knowledge-bulk-bar">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium">{t("knowledge.bulk.selected", { count: selectedIds.size })}</span>
              <div className="flex gap-2">
                <Button variant="bare"
                  type="button"
                  className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                  onClick={() => setSelectedIds(new Set(groups.flatMap(([, list]) => list.map((p) => p.id))))}
                  data-testid="knowledge-bulk-select-all"
                >
                  {t("knowledge.bulk.selectAll")}
                </Button>
                {selectedIds.size > 0 && (
                  <Button variant="bare"
                    type="button"
                    className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
                    onClick={() => setSelectedIds(new Set())}
                    data-testid="knowledge-bulk-clear"
                  >
                    {t("knowledge.bulk.clear")}
                  </Button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="outline" disabled={!selectedIds.size || busy} onClick={() => void runBulk("publish")}>
                {t("knowledge.bulk.publish")}
              </Button>
              <Button size="sm" variant="outline" disabled={!selectedIds.size || busy} onClick={() => void runBulk("review")}>
                {t("knowledge.bulk.review")}
              </Button>
            </div>
            <div className="flex gap-1">
              <Select unstyled
                className="h-8 flex-1 rounded border border-input bg-background px-2 text-xs"
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value)}
                aria-label={t("knowledge.bulk.statusLabel")}
              >
                <option value="draft">{statusLabels.draft}</option>
                <option value="stable">{statusLabels.stable}</option>
                <option value="deprecated">{statusLabels.deprecated}</option>
              </Select>
              <Button size="sm" variant="outline" disabled={!selectedIds.size || busy} onClick={() => void runBulk("status")}>
                {t("knowledge.bulk.applyStatus")}
              </Button>
            </div>
            <div className="flex gap-1">
              <Input
                className="h-8 text-xs"
                value={bulkTags}
                placeholder={t("knowledge.bulk.tagsPlaceholder")}
                onChange={(e) => setBulkTags(e.target.value)}
                aria-label={t("knowledge.bulk.tagsLabel")}
              />
              <Button size="sm" variant="outline" disabled={!selectedIds.size || busy} onClick={() => void runBulk("tags")}>
                {t("knowledge.bulk.applyTags")}
              </Button>
            </div>
            {bulkReport && (
              <div className="rounded border border-border bg-muted/20 p-2 text-xs" data-testid="knowledge-bulk-report">
                <div className="mb-1 font-medium">
                  {t("knowledge.bulk.report")} · {t("knowledge.bulk.done", { ok: bulkReport.succeeded, failed: bulkReport.failed })}
                </div>
                <ul className="max-h-32 space-y-0.5 overflow-auto">
                  {bulkReport.results.map((r) => (
                    <li key={r.id} className={r.ok ? "text-success" : "text-destructive"}>
                      {r.ok ? "✓" : "✗"} {r.id}{r.ok ? "" : ` — ${r.error ?? ""}`}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {view === "list" && (
          <div className="max-h-[420px] overflow-auto space-y-3">
            {groups.map(([space, list]) => (
              <div key={space}>
                <div className="px-1 pb-1 text-[11px] font-medium text-muted-foreground">{space}</div>
                <div className="space-y-0.5">
                  {list.map((p) => (
                    <div key={p.id} className="flex items-start gap-1">
                      <Checkbox unstyled
                        className="mt-2 ml-1 h-4 w-4 shrink-0"
                        checked={selectedIds.has(p.id)}
                        onChange={() => toggleSelect(p.id)}
                        aria-label={p.id}
                        data-testid="knowledge-bulk-check"
                      />
                      <Button variant="bare"
                        onClick={() => open(p.id)}
                        className={cn(
                          "min-w-0 flex-1 rounded px-2 py-1 text-left text-xs hover:bg-muted",
                          selected?.id === p.id && "bg-muted",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate">{p.title}</span>
                          <span className={cn("rounded px-1 py-1 text-xs", TRUST_CLASS[p.trust])} title={TRUST_TERM[p.trust]}>
                            {trustLabels[p.trust] ?? p.trust}
                          </span>
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {p.type} · {statusLabels[p.status] || p.status}{p.stale ? t("knowledgeWorkspace.expired") : ""}
                        </div>
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {!pages.length && (
              <p className="px-1 text-xs text-muted-foreground">{t("knowledgeWorkspace.noPages")}</p>
            )}
          </div>
          )}

          {healthError && (
            <div className="rounded border border-destructive/40 p-2 text-[11px] text-destructive">
              {t("knowledgeWorkspace.healthUnavailable", { error: healthError })}
            </div>
          )}
          {health && (
            <div className="rounded border border-border p-2 text-[11px]">
              <div className="font-medium">{t("knowledgeWorkspace.health")}</div>
              <div className="text-muted-foreground">
                {t("knowledgeWorkspace.healthSummary", { pages: health.conceptCount, errors: health.errorCount, warnings: health.warningCount })}
              </div>
              <div className="mt-1 max-h-32 overflow-auto space-y-0.5">
                {health.diagnostics.slice(0, 12).map((d) => (
                  <Button variant="bare"
                    key={`${d.rel}:${d.ruleId}:${d.message}`}
                    className={cn(
                      "block w-full truncate text-left hover:underline",
                      d.severity === "error" ? "text-destructive" : "text-muted-foreground",
                    )}
                    onClick={() => open(d.rel.replace(/\.md$/, ""))}
                  >
                    {d.ruleId}: {d.rel}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* reader / editor */}
        <div className="space-y-3">
          {!selected ? (
            <EmptyState
              title={t("knowledgeWorkspace.pickTitle")}
              hint={t("knowledgeWorkspace.pickHint")}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTabParam("docs");
                      // When the docs tab is already the visible one there is
                      // nothing to switch; land the eye on the ingest card.
                      requestAnimationFrame(() =>
                        document.querySelector('[data-testid="ingest-section"]')?.scrollIntoView({ block: "center", behavior: "smooth" }),
                      );
                    }}
                  >
                    {t("knowledgeWorkspace.fromDocs")}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      const el = document.querySelector<HTMLInputElement>('[data-testid="knowledge-create-title"]');
                      el?.scrollIntoView({ block: "center", behavior: "smooth" });
                      el?.focus();
                    }}
                  >
                    {t("knowledgeWorkspace.blankPage")}
                  </Button>
                </div>
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn("rounded px-2 py-1 text-xs", TRUST_CLASS[selected.trust])} title={TRUST_TERM[selected.trust]}>
                  {trustLabels[selected.trust] ?? selected.trust}
                </span>
                {publicIds.has(selected.id) && (
                  <span
                    className="rounded bg-success/15 px-2 py-1 text-xs text-success"
                    data-testid="knowledge-public-badge"
                  >
                    {t("knowledgeWorkspace.publicPublished")}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {selected.generatedBy ? t("knowledgeWorkspace.generatedBy", { by: selected.generatedBy }) : ""}
                  {selected.verifiedBy ? t("knowledgeWorkspace.verifiedBy", { by: selected.verifiedBy }) : ""}
                  {selected.stale ? t("knowledgeWorkspace.staleSuffix") : ""}
                </span>
                <div className="ml-auto flex items-center gap-2">
                  <span
                    className={cn("text-xs", dirty ? "text-warning" : "text-muted-foreground")}
                    data-testid="knowledge-save-state"
                  >
                    {dirty ? t("knowledge.editor.unsaved") : t("knowledge.editor.saved")}
                  </span>
                  <Button size="sm" onClick={save} disabled={busy}>{t("knowledgeWorkspace.save")}</Button>
                  <Button size="sm" variant="secondary" onClick={review} disabled={busy}>{t("knowledgeWorkspace.approve")}</Button>
                  <Button size="sm" variant="outline" onClick={rename} disabled={busy}>{t("knowledgeWorkspace.rename")}</Button>
                  {selected.scope !== "team" ? (
                    <Button size="sm" variant="outline" onClick={publish} disabled={busy}>{t("knowledgeWorkspace.shareTeam")}</Button>
                  ) : isAdmin ? (
                    <Button size="sm" variant="ghost" onClick={unpublish} disabled={busy}>{t("knowledgeWorkspace.unshare")}</Button>
                  ) : null}
                  {selected.scope !== "team" ? (
                    publicIds.has(selected.id) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmPublic("unpublish")}
                        disabled={busy}
                        data-testid="knowledge-public-unpublish"
                      >
                        {t("knowledgeWorkspace.publicUnpublish")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setConfirmPublic("publish")}
                        disabled={busy || !publicationEnabled}
                        title={publicationEnabled ? undefined : t("knowledgeWorkspace.publicDisabled")}
                        data-testid="knowledge-public-publish"
                      >
                        {t("knowledgeWorkspace.publicPublish")}
                      </Button>
                    )
                  ) : null}
                  {onConverse && (
                    <Button size="sm" variant="secondary" onClick={() => onConverse(selected.id)} disabled={busy}>{t("knowledgeWorkspace.startChat")}</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} disabled={busy}>{t("knowledgeWorkspace.delete")}</Button>
                </div>
              </div>

              {selected.type === "Attested Computation" && (
                <div className="space-y-2 rounded border border-border p-2 text-xs">
                  <div className="font-medium">{t("knowledgeWorkspace.attestedTitle")}</div>
                  <div className="text-muted-foreground">
                    runtime={String(selected.frontmatter?.runtime ?? "—")} · computation=
                    {String(selected.frontmatter?.computation ?? "—")}
                    {computeLatest?.verdict ? t("knowledgeWorkspace.latest", { verdict: String(computeLatest.verdict) }) : ""}
                    {computeLatest?.computedAt ? ` @ ${String(computeLatest.computedAt)}` : ""}
                  </div>
                  {(() => {
                    const spec = computationSpecs.find((s) => s.id === selected.frontmatter?.computation);
                    if (!spec) return <div className="text-destructive">{t("knowledgeWorkspace.computeMissing")}</div>;
                    return (
                      <div className="flex flex-wrap items-end gap-2">
                        {Object.entries(spec.params).map(([name, def]) => (
                          <label key={name} className="flex flex-col gap-1">
                            <span className="text-[11px] text-muted-foreground">{name} ({def.type})</span>
                            {def.type === "enum" ? (
                              <Select unstyled
                                className="h-8 rounded border border-input bg-background px-2"
                                value={String(computeInputs[name] ?? "")}
                                onChange={(e) => setComputeInputs((v) => ({ ...v, [name]: e.target.value }))}
                              >
                                <option value="">{t("knowledgeWorkspace.choose")}</option>
                                {(def.values || []).map((v) => <option key={v} value={v}>{v}</option>)}
                              </Select>
                            ) : (
                              <Input
                                className="h-8 w-40"
                                type={def.type === "number" ? "number" : "text"}
                                value={String(computeInputs[name] ?? "")}
                                onChange={(e) => setComputeInputs((v) => ({
                                  ...v,
                                  [name]: def.type === "number" ? Number(e.target.value) : e.target.value,
                                }))}
                              />
                            )}
                          </label>
                        ))}
                        <Button size="sm" onClick={runComputation} disabled={computing}>{t("knowledgeWorkspace.runVerify")}</Button>
                      </div>
                    );
                  })()}
                  {computeResult && (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">
                      {JSON.stringify({
                        verdict: computeResult.verdict,
                        reason: computeResult.reason,
                        result: (computeResult.receipt as { result?: unknown } | undefined)?.result,
                        digest: (computeResult.receipt as { digest?: string } | undefined)?.digest,
                      }, null, 2)}
                    </pre>
                  )}
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelTitle")}</Label>
                  <Input data-testid="knowledge-editor-title" value={draft.title ?? ""} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelType")}</Label>
                  <Select unstyled
                    className="h-9 w-full rounded border border-input bg-background px-2 text-sm"
                    value={draft.type ?? "Note"}
                    onChange={(e) => setDraft((d) => ({ ...d, type: e.target.value }))}
                  >
                    {(types.length ? types : ["Note"]).map((t) => <option key={t} value={t}>{t}</option>)}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelStatus")}</Label>
                  <Select unstyled
                    className="h-9 w-full rounded border border-input bg-background px-2 text-sm"
                    value={draft.status ?? "draft"}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                  >
                    <option value="draft">{statusLabels.draft}</option>
                    <option value="stable">{statusLabels.stable}</option>
                    <option value="deprecated">{statusLabels.deprecated}</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelStale")}</Label>
                  <Input
                    value={draft.stale_after ?? ""}
                    placeholder="2027-03-01T00:00:00Z"
                    onChange={(e) => setDraft((d) => ({ ...d, stale_after: e.target.value }))}
                  />
                </div>
                {(draft.status === "deprecated" || draft.superseded_by) && (
                  <div className="space-y-1 sm:col-span-2">
                    <Label>{t("knowledgeWorkspace.labelSuperseded")}</Label>
                    <Input
                      value={draft.superseded_by ?? ""}
                      placeholder="/decisions/refund-v2.md"
                      onChange={(e) => setDraft((d) => ({ ...d, superseded_by: e.target.value }))}
                    />
                  </div>
                )}
                <div className="space-y-1 sm:col-span-2">
                  <Label>{t("knowledgeWorkspace.labelDescription")}</Label>
                  <Input value={draft.description ?? ""} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
                </div>
              </div>

              <div className="grid gap-2 lg:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelBody")}</Label>
                  <div className="flex gap-2">
                    <Input
                      className="h-8 text-xs"
                      list="knowledge-editor-link-ids"
                      placeholder={t("knowledge.editor.linkPlaceholder")}
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          insertEditorLink();
                        }
                      }}
                      data-testid="knowledge-editor-link"
                    />
                    <datalist id="knowledge-editor-link-ids">
                      {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                    </datalist>
                    <Button size="sm" variant="outline" onClick={insertEditorLink} disabled={!linkQuery.trim()}>
                      {t("knowledge.editor.insertLink")}
                    </Button>
                  </div>
                  <Textarea
                    ref={bodyRef}
                    className="min-h-[280px] font-mono text-xs"
                    value={draft.body ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t("knowledgeWorkspace.labelPreview")}</Label>
                  <div className="prose prose-sm dark:prose-invert max-w-none min-h-[280px] overflow-auto rounded border border-border p-3 text-sm">
                    <FacetMarkdown
                      text={draft.body ?? ""}
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children }: { href?: string; children?: ReactNode }) => {
                          const raw = href || "";
                          if (!/\.md$/i.test(raw)) {
                            return <a href={raw} target="_blank" rel="noreferrer">{children}</a>;
                          }
                          const id = raw.replace(/^\.?\/?/, "").replace(/\.md$/i, "");
                          if (!pages.some((p) => p.id === id)) {
                            return (
                              <Button variant="bare"
                                type="button"
                                className="text-destructive underline decoration-dotted"
                                title={t("knowledgeWorkspace.pageMissing")}
                                onClick={async () => {
                                  const page = await createKnowledgePage({ id, type: "Note", title: id.split("/").pop() || id });
                                  await refresh();
                                  await open(page.id);
                                }}
                              >
                                {children}
                              </Button>
                            );
                          }
                          return (
                            <Button variant="bare" type="button" className="text-primary underline" onClick={() => open(id)}>
                              {children}
                            </Button>
                          );
                        },
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded border border-border p-2 text-xs">
                <div className="font-medium">{t("knowledgeWorkspace.backlinks")}</div>
                <div className="flex flex-wrap gap-1">
                  {(selected.backlinks || []).map((b) => (
                    <Button variant="bare" key={b.fromId} className="rounded bg-muted px-2 py-1 hover:underline" onClick={() => open(b.fromId)}>
                      {b.title || b.fromId}
                    </Button>
                  ))}
                  {!(selected.backlinks || []).length && <span className="text-muted-foreground">{t("knowledgeWorkspace.none")}</span>}
                </div>
                <div className="flex gap-2">
                  <Input
                    className="h-8 text-xs"
                    list="knowledge-page-ids"
                    placeholder={t("knowledgeWorkspace.linkPlaceholder")}
                    value={linkTarget}
                    onChange={(e) => setLinkTarget(e.target.value)}
                  />
                  <datalist id="knowledge-page-ids">
                    {pages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </datalist>
                  <Button size="sm" variant="outline" onClick={addLink} disabled={!linkTarget.trim()}>{t("knowledgeWorkspace.addLink")}</Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Knowledge metrics dashboard (GET /api/knowledge/metrics). Read-only
          tallies from the bundle read model + the two append-only ledgers. */}
      <div className="rounded border border-border p-3 text-xs" data-testid="knowledge-metrics">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{t("knowledge.metrics.title")}</span>
          <Button variant="bare"
            type="button"
            className="rounded border border-border px-2 py-1 text-xs hover:bg-muted"
            onClick={() => loadMetrics()}
            data-testid="knowledge-metrics-refresh"
          >
            {t("knowledge.metrics.refresh")}
          </Button>
        </div>
        {metricsError ? (
          <p className="mt-2 text-destructive">{t("knowledge.metrics.loadFailed")}</p>
        ) : !metrics ? (
          <p className="mt-2 text-muted-foreground">{t("knowledge.metrics.loading")}</p>
        ) : (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <MetricRow
              label={t("knowledge.metrics.pages")}
              value={`${metrics.pages.total} · ${t("knowledge.metrics.ownShared", { own: metrics.pages.own, shared: metrics.pages.shared })}`}
            />
            <MetricRow label={t("knowledge.metrics.byTrust")} value={formatTally(metrics.pages.byTrust, trustLabels)} />
            <MetricRow label={t("knowledge.metrics.byStatus")} value={formatTally(metrics.pages.byStatus, statusLabels)} />
            <MetricRow
              label={t("knowledge.metrics.review")}
              value={t("knowledge.metrics.reviewed", { reviewed: metrics.review.reviewed, unreviewed: metrics.review.unreviewed })}
            />
            <MetricRow
              label={t("knowledge.metrics.latency.title")}
              value={metrics.review.latency.samples
                ? t("knowledge.metrics.latency.value", {
                    median: metrics.review.latency.medianHours ?? "—",
                    avg: metrics.review.latency.averageHours ?? "—",
                    samples: metrics.review.latency.samples,
                  })
                : t("knowledge.metrics.noData")}
            />
            <MetricRow
              label={t("knowledge.metrics.search")}
              value={metrics.search.total
                ? t("knowledge.metrics.searchUsage", {
                    total: metrics.search.total,
                    rate: metrics.search.citationRate == null ? "—" : `${Math.round(metrics.search.citationRate * 100)}%`,
                  })
                : t("knowledge.metrics.noData")}
            />
            <MetricRow
              label={t("knowledge.metrics.attestations")}
              value={`${t("knowledge.metrics.attestationFailed", { count: metrics.attestations.failedRuns })}${
                Object.keys(metrics.attestations.latestByVerdict).length
                  ? ` · ${formatTally(metrics.attestations.latestByVerdict)}`
                  : ""
              }`}
            />
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("knowledgeWorkspace.deleteTitle")}
        description={selected ? t("knowledgeWorkspace.deleteDesc", { id: selected.id }) : ""}
        confirmLabel={t("knowledgeWorkspace.delete")}
        cancelLabel={t("knowledgeWorkspace.cancel")}
        variant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          void remove();
        }}
      />
      <ConfirmDialog
        open={confirmPublic !== null}
        onOpenChange={(next) => { if (!next) setConfirmPublic(null); }}
        title={confirmPublic === "publish" ? t("knowledgeWorkspace.publicConfirmTitle") : t("knowledgeWorkspace.publicWithdrawTitle")}
        description={selected
          ? t(confirmPublic === "publish" ? "knowledgeWorkspace.publicConfirmDesc" : "knowledgeWorkspace.publicWithdrawDesc", { id: selected.id })
          : ""}
        confirmLabel={confirmPublic === "publish" ? t("knowledgeWorkspace.publicPublish") : t("knowledgeWorkspace.publicUnpublish")}
        cancelLabel={t("knowledgeWorkspace.cancel")}
        variant={confirmPublic === "publish" ? "default" : "danger"}
        onConfirm={() => {
          if (confirmPublic === "publish") void publishPublic();
          else if (confirmPublic === "unpublish") void unpublishPublic();
        }}
      />
      <ConfirmDialog
        open={pendingRename != null}
        onOpenChange={(next) => {
          if (next || !pendingRename) return;
          const keep = keepStubOnClose.current === true;
          keepStubOnClose.current = null;
          const { from, to } = pendingRename;
          setPendingRename(null);
          void doRename(from, to, keep);
        }}
        title={t("knowledgeWorkspace.renameStubTitle")}
        description={pendingRename ? t("knowledgeWorkspace.renameStubDesc", { from: pendingRename.from }) : ""}
        confirmLabel={t("knowledgeWorkspace.keep")}
        cancelLabel={t("knowledgeWorkspace.doNotKeep")}
        onConfirm={() => {
          keepStubOnClose.current = true;
        }}
      />
      {promptDialogEl}
    </Card>
  );
}
