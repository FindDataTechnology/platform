// Library view: ingestion (file/text/URL), document list with live status,
// source-content viewer, collection management, and the "Start conversation"
// handoff into the chat composer.
//
// There is deliberately NO query interface on this page — conversation is the
// chat window's job. Files and collections hand off through a parked composer
// draft (@doc:<id> / @collection:<id>) that ChatPage consumes on mount; the
// server expands those tokens into light context + library tool pointers, so
// the user lands in a chat that already knows which files are in play.
//
// UI shape: hero card with collection summary, then two cards (ingest, list),
// then a card per collection. Each section is a Card primitive so the page
// reads as a stack of distinct actions rather than a flat form.
import { PageShell } from "@/components/ui/page-shell";
import { KnowledgeWorkspace } from "@/components/knowledge/KnowledgeWorkspace";
import { KnowledgePortal } from "@/components/knowledge/KnowledgePortal";
import { tabFromQuery } from "@/lib/knowledge-portal";
import { useCallback, useEffect, useMemo, useState } from "react";
import { showToast } from "@/components/ui/toast"
import { Input } from "@/components/ui/input";;
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useDocumentsStore } from "@/hooks/useDocumentsStore";
import { useProjectsStore } from "@/hooks/useProjectsStore";
import { IS_DESKTOP } from "@/lib/environment";
import { useChatStore } from "@platform/core";
import * as api from "@platform/core";
import type { DocMeta, CollectionMeta } from "@platform/core";
import { Icon } from "@/components/ui/icon";
import { Tabs } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SkeletonList } from "@/components/ui/states-kit";
import { cn } from "@/lib/utils";
import type { ClientMessage } from "@platform/core";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { FileInput } from "@/components/ui/file-input";

const STATUS_COLORS: Record<string, string> = {
  ready: "bg-success/15 text-success",
  indexing: "bg-warning/15 text-warning",
  queued: "bg-muted text-muted-foreground",
  error: "bg-destructive/15 text-destructive",
};

// Belt-and-suspenders: with synchronous local ingest the server answers with
// terminal status, so a row sitting non-terminal this long means something
// died between insert and respond (crash, socket drop). Name it instead of
// letting it spin forever like the old indexing pipeline did.
const STUCK_AFTER_MS = 30_000;

export function DocumentsPage({ send }: { send: (m: ClientMessage) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { documents, loading, selectedDocId, selectedDocContent } = useDocumentsStore(
    useShallow((s) => ({
      documents: s.documents,
      loading: s.loading,
      selectedDocId: s.selectedDocId,
      selectedDocContent: s.selectedDocContent,
    })),
  );
  const load = useDocumentsStore((s) => s.load);
  const refreshDocs = useDocumentsStore((s) => s.refreshDocs);
  const selectDoc = useDocumentsStore((s) => s.selectDoc);
  const setComposerDraft = useChatStore((s) => s.setComposerDraft);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [configChecked, setConfigChecked] = useState(false);
  // Row delete goes through ConfirmDialog (unify-operate-states): a trash icon
  // is one stray click away from an unrecoverable delete, so the row button
  // parks the pending id here and the dialog below performs the removal.
  const [deleteDocId, setDeleteDocId] = useState<string | null>(null);

  // Deep link from ⌘K object search: /knowledge?doc=<id> focuses that document
  // (selects it + scrolls it into view) once the list has loaded.
  const [searchParams, setSearchParams] = useSearchParams();
  const focusDocId = searchParams.get("doc");
  // Two sibling surfaces behind one route (clarify-library-surfaces 3.1): the
  // tab lives in the URL so refresh/deep-link reproduce it. `?doc=` and
  // `?page=` are deep links into a specific surface, so they win over `tab`.
  const tab = tabFromQuery({
    doc: focusDocId,
    page: searchParams.get("page"),
    tab: searchParams.get("tab"),
  });
  const setTab = (id: string) => {
    const next = new URLSearchParams(searchParams);
    if (id === "docs") next.delete("tab");
    else next.set("tab", id);
    setSearchParams(next, { replace: true });
  };
  useEffect(() => {
    if (!focusDocId || enabled === false) return;
    if (!documents.some((d) => d.id === focusDocId)) return;
    if (selectedDocId !== focusDocId) selectDoc(focusDocId);
    const el = document.querySelector(`[data-doc-id="${focusDocId}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusDocId, documents, enabled, selectedDocId, selectDoc]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/config")
      .then((r) => r.json())
      .then((c) => { if (!cancelled) setEnabled(Boolean(c?.documentsEnabled ?? true)); })
      .catch(() => { if (!cancelled) setEnabled(false); })
      .finally(() => { if (!cancelled) setConfigChecked(true); });
    return () => { cancelled = true; };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional — `load` is redefined per render; refetching only on `enabled` transitions
  useEffect(() => {
    if (enabled) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  if (!configChecked) return <div className="p-6 text-muted-foreground">{t("documents.loading")}</div>;

  if (enabled === false) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center p-6">
        <h1 className="text-2xl font-semibold">{t("documents.title")}</h1>
        <p className="mt-2 text-muted-foreground" data-testid="documents-disabled">
          {t("documents.disabledMessage")}
        </p>
      </main>
    );
  }

  // Park the draft, open a fresh session, land in the chat. The draft is raw
  // text (an @doc:/@collection: token) — the user appends their question and
  // sends, staying in control of what actually goes to the agent.
  const startConversation = (token: string) => {
    setComposerDraft(`${token} `);
    send({ type: "new_session" });
    navigate("/chat");
  };

  // Summary stats for the hero — counts per status drive the badges.
  const stats = {
    total: documents.length,
    ready: documents.filter((d) => d.status === "ready").length,
    indexing: documents.filter((d) => d.status === "indexing" || d.status === "queued").length,
    error: documents.filter((d) => d.status === "error").length,
  };

  return (
    <PageShell
      data-testid="documents-page"
      title={
        <span className="flex items-center gap-2">
          <Icon name="file-text" size={22} className="text-primary" />
          {t("documents.title")}
        </span>
      }
      titleTestId="documents-title"
      // Locating sentence + count (clarify-library-surfaces 3.3). Reuses the
      // help glossary line — same promise, one wording to keep true.
      subtitle={`${t("help.start.glossary.library")} · ${t("documents.list.count", { count: stats.total })}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
            {stats.ready > 0 && (
              <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success" data-testid="stats-ready">
                {t("documents.status.ready")} {stats.ready}
              </span>
            )}
            {stats.indexing > 0 && (
              <span className="rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-medium text-warning" data-testid="stats-indexing">
                {t("documents.status.indexing")} {stats.indexing}
              </span>
            )}
            {stats.error > 0 && (
              <span className="rounded-full bg-destructive/15 px-2.5 py-0.5 text-xs font-medium text-destructive" data-testid="stats-error">
                {t("documents.status.error")} {stats.error}
              </span>
            )}
        </div>
      }
    >
      <div className="mt-4 border-b border-border pb-1">
        <Tabs
          ariaLabel={t("documents.title")}
          items={[
            { id: "docs", label: t("resources.group.document") },
            { id: "pages", label: t("knowledge.metrics.pages") },
            { id: "portal", label: t("knowledge.portal.portal") },
          ]}
          value={tab}
          onChange={setTab}
          idPrefix="knowledge"
          itemProps={(id) => ({ "data-testid": `knowledge-tab-${id}` })}
        />
      </div>

      {/* 文档： ingestion + list + content + retrieval + collections. */}
      <div role="tabpanel" id="knowledge-panel-docs" aria-labelledby="knowledge-tab-docs" hidden={tab !== "docs"}>
      <div className="mt-6">
        <IngestSection onAdded={() => refreshDocs()} />
      </div>

      {/* Document list — status badges + per-row actions, separate card so the
          list stays scannable even with 50+ docs. */}
      <section className="mt-6">
        <div className="rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <Icon name="file-text" size={16} />
              {t("documents.list.count", { count: documents.length })}
            </h2>
            <div className="flex items-center gap-2">
              <Button variant="bare" onClick={() => refreshDocs()} className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs hover:bg-muted" data-testid="docs-refresh">
                {t("documents.list.refresh")}
              </Button>
            </div>
          </div>
          {loading ? (
            <SkeletonList rows={4} className="mt-2" />
          ) : documents.length === 0 ? (
            <div className="mt-4 flex flex-col items-center gap-2 rounded-md border border-dashed border-border p-6 text-center" data-testid="doc-list-empty">
              <Icon name="file-text" size={28} className="text-muted-foreground" />
              <p className="text-sm text-muted-foreground">{t("documents.list.empty")}</p>
            </div>
          ) : (
            <ul className="mt-3 flex flex-col gap-1" data-testid="doc-list">
              {documents.map((d) => (
                <DocRow key={d.id} doc={d}
                  selected={selectedDocId === d.id}
                  onSelect={() => selectDoc(d.id)}
                  onDelete={() => setDeleteDocId(d.id)}
                  onConverse={() => startConversation(`@doc:${d.id}`)}
                />
              ))}
            </ul>
          )}
        </div>
      </section>

      {selectedDocId && (
        <section className="mt-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <Icon name="file-text" size={16} />
              {t("documents.content.title")}
            </h2>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-3 text-xs" data-testid="doc-content">
              {selectedDocContent ?? t("documents.loading")}
            </pre>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={deleteDocId != null}
        onOpenChange={(open) => {
          if (!open) setDeleteDocId(null);
        }}
        title={t("documents.remove")}
        description={t("documents.removeConfirm")}
        confirmLabel={t("documents.remove")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => {
          if (deleteDocId) void api.deleteDocument(deleteDocId).then(() => refreshDocs());
          setDeleteDocId(null);
        }}
      />

      <RetrievalSection />

      <CollectionsSection onConverse={startConversation} />
      </div>

      {/* 知识页： the concept workspace. Mounted only when selected — it owns
          its own fetch/state and has no reason to run behind the documents tab. */}
      <div role="tabpanel" id="knowledge-panel-pages" aria-labelledby="knowledge-tab-pages" hidden={tab !== "pages"}>
        {tab === "pages" && (
          <div className="mt-6">
            <KnowledgeWorkspace onConverse={(id) => startConversation(`@concept:${id}`)} />
          </div>
        )}
      </div>
      <div role="tabpanel" id="knowledge-panel-portal" aria-labelledby="knowledge-tab-portal" hidden={tab !== "portal"}>
        {tab === "portal" && <KnowledgePortal />}
      </div>
    </PageShell>
  );
}



// ── Retrieval ladder ────────────────────────────────────────────────────────
//
// Two rungs, stated plainly: keyword search is always on; semantic search is an
// opt-in whose price is that the library's chunk text leaves the machine for an
// embedding lane. The disclosure is the product decision here, not fine print —
// so it is rendered inline, in full, before the switch can move.
//
// The server owns the disclosure text and the blocking reason; this component
// renders them rather than paraphrasing, so the promise cannot drift from the
// contract.

type RungState = {
  enabled: boolean;
  optedIn: boolean;
  laneConfigured: boolean;
  laneEnabled: boolean;
  model: string | null;
  dimensions: number | null;
  disclosure: string;
  disclosureEn?: string;
  acknowledgedAt: string | null;
  blockingReason: string | null;
  blockingReasonEn?: string | null;
};
type RungPayload = {
  state: RungState;
  usage: { calls: number; chars: number };
  footprint: { chunks: number; dim: number; mb: number; capMb: number; ok: boolean };
};

function RetrievalSection() {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith("en");
  const [payload, setPayload] = useState<RungPayload | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState(false);
  const [ack, setAck] = useState(false);
  // Switching ON first expands the disclosure; only its named button enables.
  // A switch that silently ships data off the machine is not a control.
  const [expanded, setExpanded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [backfillNote, setBackfillNote] = useState<string | null>(null);

  // Stable identity on purpose: `load` is the retry button's handler AND the
  // mount effect's body. An inline arrow would re-run the effect on every
  // render (the fetch loop the hook's warning was pointing at); a callback with
  // no reactive inputs is exactly what both call sites want.
  const load = useCallback(() => {
    setLoadError(false);
    fetch("/api/library/semantic-rung")
      .then((r) => {
        if (!r.ok) throw new Error("load failed");
        return r.json();
      })
      .then((d: RungPayload) => setPayload(d))
      .catch(() => setLoadError(true));
  }, []);

  // Mount-time read only: `load` is redefined per render, so depending on it
  // would refetch on every render. (The suppression above it went unused after
  // the effect's dependency list was accepted, and an unused suppression is an error.)
  useEffect(() => {
    load();
  }, [load]);

  const apply = async (enabled: boolean) => {
    setPending(true);
    setActionError(null);
    setBackfillNote(null);
    try {
      const res = await fetch("/api/library/semantic-rung", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled, acknowledged: enabled ? ack : true }),
      });
      const body = await res.json();
      if (!res.ok) {
        setActionError(body?.error ?? t("documents.retrieval.actionFailed"));
        return;
      }
      setPayload((prev) => (prev ? { ...prev, ...body, footprint: prev.footprint } : prev));
      if (enabled) setAck(false);
      load();
      const bf = body?.backfill;
      if (bf?.status === "ok" && bf.done > 0) {
        setBackfillNote(t("documents.retrieval.backfillDone", { done: bf.done, left: bf.remaining }));
      }
    } catch {
      setActionError(t("documents.retrieval.actionFailed"));
    } finally {
      setPending(false);
    }
  };

  if (loadError) {
    return (
      <section className="mt-4" data-testid="retrieval-section">
        <div className="rounded-lg border border-border bg-card p-4">
          <h2 className="text-sm font-semibold">{t("documents.retrieval.title")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t("documents.retrieval.loadFailed")}</p>
          <Button variant="bare" onClick={load} className="mt-3 inline-flex h-7 items-center rounded-md border border-border px-2 text-xs hover:bg-muted">
            {t("documents.retrieval.retry")}
          </Button>
        </div>
      </section>
    );
  }

  if (!payload) {
    return (
      <section className="mt-4" data-testid="retrieval-section">
        <div className="rounded-lg border border-border bg-card p-4">
          <h2 className="text-sm font-semibold">{t("documents.retrieval.title")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t("documents.loading")}</p>
        </div>
      </section>
    );
  }

  const { state, usage, footprint } = payload;
  const canEnable = state.laneConfigured && state.laneEnabled;
  const blocked = !canEnable;

  return (
    <section className="mt-4" data-testid="retrieval-section">
      <div className="rounded-lg border border-border bg-card">
        <div className="flex items-baseline justify-between gap-3 p-4 pb-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Icon name="search" size={16} className="text-muted-foreground" />
            {t("documents.retrieval.title")}
          </h2>
          <span className="text-xs text-muted-foreground">
            {t("documents.retrieval.usage", { calls: usage.calls, chars: usage.chars })}
          </span>
        </div>

        {/* Rung 1 — always on, no configuration, no cost. */}
        <div className="flex items-start justify-between gap-4 px-4 py-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("documents.retrieval.lexical.name")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("documents.retrieval.lexical.note")}</p>
          </div>
          <span className="shrink-0 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
            {t("documents.retrieval.alwaysOn")}
          </span>
        </div>

        <div className="mx-4 border-t border-border" />

        {/* Rung 2 — opt-in, and the cost is stated before the switch moves. */}
        <div className="px-4 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">{t("documents.retrieval.semantic.name")}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t("documents.retrieval.semantic.note")}</p>
              {state.enabled && (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="retrieval-model">
                  {t("documents.retrieval.modelLine", {
                    model: state.model ?? "—",
                    dim: state.dimensions ?? "—",
                  })}
                </p>
              )}
            </div>
            <Switch
              checked={state.enabled || expanded}
              disabled={pending || blocked}
              onCheckedChange={(next) => {
                if (state.enabled) {
                  setExpanded(false);
                  void apply(false);
                  return;
                }
                setAck(false);
                setActionError(null);
                setExpanded(next);
              }}
              aria-label={t("documents.retrieval.semantic.name")}
              data-testid="retrieval-switch"
            />
          </div>

          {blocked && (
            <p className="mt-3 text-sm text-warning" data-testid="retrieval-blocked">
              {(isEn ? state.blockingReasonEn || state.blockingReason : state.blockingReason) ??
                t("documents.retrieval.unavailable")}
            </p>
          )}

          {/* The disclosure: full text from the server, an explicit tick, then a
              named action. No modal — the consequence belongs next to the switch. */}
          {!state.enabled && !blocked && expanded && (
            <div className="mt-4 rounded-md border border-border bg-muted/30 p-3" data-testid="retrieval-disclosure">
              <p className="text-sm leading-relaxed">
                {isEn ? state.disclosureEn || state.disclosure : state.disclosure}
              </p>
              <label className="mt-3 flex items-start gap-2 text-sm">
                <Checkbox unstyled
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--primary)]"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                  data-testid="retrieval-ack"
                />
                <span>{t("documents.retrieval.ackLabel")}</span>
              </label>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={!ack || pending}
                  onClick={() => void apply(true)}
                  data-testid="retrieval-enable"
                >
                  {pending ? t("documents.retrieval.working") : t("documents.retrieval.enable")}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t("documents.retrieval.footprint", {
                    mb: footprint.mb,
                    cap: footprint.capMb,
                    chunks: footprint.chunks,
                  })}
                </span>
              </div>
            </div>
          )}

          {state.enabled && (
            <p className="mt-3 text-xs text-muted-foreground" data-testid="retrieval-ack-note">
              {state.acknowledgedAt
                ? t("documents.retrieval.ackAt", { at: state.acknowledgedAt.slice(0, 10) })
                : t("documents.retrieval.noAck")}
            </p>
          )}

          {actionError && (
            <p className="mt-3 text-sm text-destructive" data-testid="retrieval-error">{actionError}</p>
          )}
          {backfillNote && (
            <p className="mt-2 text-sm text-muted-foreground" data-testid="retrieval-backfill">{backfillNote}</p>
          )}
        </div>
      </div>
    </section>
  );
}

function IngestSection({ onAdded }: { onAdded: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const handleFile = async (f: File) => {
    if (!f) return;
    setBusy(true); setErr(null);
    try { await api.uploadFile(f); onAdded(); }
    catch (e2) { setErr((e2 as Error).message); }
    finally { setBusy(false); }
  };
  const onFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) await handleFile(f);
    e.target.value = "";
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) await handleFile(f);
  };
  const handleText = async () => {
    if (!text.trim()) return;
    setBusy(true); setErr(null);
    try { await api.addText(text); setText(""); onAdded(); }
    catch (e2) { setErr((e2 as Error).message); }
    finally { setBusy(false); }
  };
  const handleUrl = async () => {
    if (!url.trim()) return;
    setBusy(true); setErr(null);
    try { await api.addUrl(url); setUrl(""); onAdded(); }
    catch (e2) { setErr((e2 as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4" data-testid="ingest-section">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        <Icon name="upload" size={16} />
        {t("documents.ingest.uploadFile")}
      </h2>

      {/* Drop zone — a labeled file picker (always present) wrapped in a dashed
          border that highlights on dragover. The drop event reads the file
          directly so the user doesn't need to find the picker. */}
      <div
        className={cn(
          "mt-3 flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed p-4 text-center transition-colors",
          dragOver ? "border-primary bg-primary/5" : "border-border",
        )}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        data-testid="dropzone"
      >
        <Icon name="cloud-upload" size={28} className="text-muted-foreground" />
        <label className="cursor-pointer rounded-md border border-border bg-background px-3 py-1.5 text-xs hover:bg-muted" data-testid="file-upload-label">
          {t("documents.ingest.uploadFile")}
          <FileInput unstyled className="hidden" onChange={onFileInput}
            accept=".pdf,.md,.markdown,.docx,.csv,.html,.htm,.json,.txt,application/pdf,text/markdown" />
        </label>
        {busy && <span className="text-xs text-muted-foreground">{t("documents.ingest.working")}</span>}
      </div>

      <div className="mt-3 flex gap-2">
        <Textarea unstyled value={text} onChange={(e) => setText(e.target.value)} rows={2}
          placeholder={t("documents.ingest.textPlaceholder")}
          className="flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs" data-testid="text-input" />
        <Button recipe="btn.outline.sm" onClick={handleText} disabled={busy} data-testid="add-text-btn">
          {t("documents.ingest.addNote")}
        </Button>
      </div>
      <div className="mt-2 flex gap-2">
        <Input unstyled type="url" value={url} onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/page"
          className="flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs" data-testid="url-input" />
        <Button recipe="btn.outline.sm" onClick={handleUrl} disabled={busy} data-testid="add-url-btn">
          {t("documents.ingest.addUrl")}
        </Button>
      </div>
      {err && (
        <div className="mt-2 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="ingest-error" role="alert">
          <Icon name="alert-circle" size={14} className="mt-0.5 shrink-0" />
          <span>{err}</span>
        </div>
      )}
    </section>
  );
}

function DocRow({ doc, selected, onSelect, onDelete, onConverse }: {
  doc: DocMeta; selected: boolean; onSelect: () => void; onDelete: () => void; onConverse: () => void;
}) {
  const { t } = useTranslation();
  const stuck =
    (doc.status === "queued" || doc.status === "indexing") &&
    Date.now() - new Date(doc.addedAt ?? Date.now()).getTime() > STUCK_AFTER_MS;
  return (
    <li className={cn(
      "flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors",
      selected ? "border-primary bg-primary/5" : "border-border",
    )} data-testid="doc-row" data-doc-id={doc.id}>
      <Button variant="bare" onClick={onSelect} className="flex min-h-7 min-w-0 flex-1 items-center gap-2 text-left">
        <Icon name="file-text" size={14} className="shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{doc.name}</span>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium", STATUS_COLORS[doc.status] ?? "bg-muted text-muted-foreground")} data-testid="doc-status">
          {t(`documents.status.${doc.status}`, { defaultValue: doc.status })}
        </span>
        {stuck && (
          <span className="shrink-0 truncate text-xs text-warning" title={t("documents.stuckWarning")} data-testid="doc-stuck">
            {t("documents.stuckWarning")}
          </span>
        )}
        {doc.error && <span className="truncate text-xs text-destructive" title={doc.error}>{doc.error}</span>}
      </Button>
      <Button variant="bare" onClick={onConverse} disabled={doc.status !== "ready"} title={t("documents.startConversation")}
        className="inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40" data-testid="doc-converse">
        {t("documents.startConversation")}
      </Button>
      <Button variant="bare" onClick={onDelete} aria-label={t("documents.remove")} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive" data-testid="doc-delete" title={t("documents.remove")}>
        <Icon name="trash-2" size={14} />
      </Button>
    </li>
  );
}

function CollectionsSection({ onConverse }: { onConverse: (token: string) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { collections, documents } = useDocumentsStore(
    useShallow((s) => ({ collections: s.collections, documents: s.documents })),
  );
  const load = useDocumentsStore((s) => s.load);
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [members, setMembers] = useState<DocMeta[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [addDocId, setAddDocId] = useState("");
  const [deleteOpenId, setDeleteOpenId] = useState<string | null>(null);
  // Project filter (add-web-project-container 3.3): "all" is the default and
  // filters nothing — the page reads exactly as before this change. "default"
  // narrows to the unattributed (默认项目) bucket; a project id narrows to that
  // project. Filtering is display-only; membership/edit still address ids.
  const projects = useProjectsStore((s) => s.projects);
  useEffect(() => {
    if (!IS_DESKTOP) void useProjectsStore.getState().load();
  }, []);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const visibleCollections = useMemo(() => {
    if (projectFilter === "all") return collections;
    if (projectFilter === "default") return collections.filter((c) => !(c as { projectId?: string | null }).projectId);
    return collections.filter((c) => (c as { projectId?: string | null }).projectId === projectFilter);
  }, [collections, projectFilter]);

  const create = async () => {
    if (!name.trim()) return;
    try { await api.createCollection(name); setName(""); await load(); }
    catch (e) { alert((e as Error).message); }
  };
  const remove = async (id: string) => {
    await api.deleteCollection(id);
    if (openId === id) setOpenId(null);
    await load();
  };
  const open = async (c: CollectionMeta) => {
    if (openId === c.id) { setOpenId(null); return; }
    setOpenId(c.id); setMembersLoading(true);
    try { setMembers(await api.listCollectionMembers(c.id)); }
    catch (e) { alert((e as Error).message); }
    finally { setMembersLoading(false); }
  };
  const addDoc = async () => {
    if (!openId || !addDocId) return;
    try { await api.addDocumentToCollection(openId, addDocId); setMembers(await api.listCollectionMembers(openId)); setAddDocId(""); }
    catch (e) { alert((e as Error).message); }
  };

  return (
    <section className="mt-6" data-testid="collections-section">
      <div className="rounded-lg border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
          <Icon name="folder" size={16} />
          {t("documents.collection.title")}
          {!IS_DESKTOP ? (
            <Select unstyled
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="ml-auto rounded-md border border-input bg-background px-2 py-1 text-xs font-normal"
              data-testid="col-project-filter"
              aria-label={t("documents.collection.projectFilter")}
            >
              <option value="all">{t("documents.collection.projectAll")}</option>
              <option value="default">{t("sidebar.defaultProject")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          ) : null}
        </h2>
        <div className="mt-3 flex gap-2">
          <Input unstyled value={name} onChange={(e) => setName(e.target.value)} placeholder={t("documents.collection.namePlaceholder")}
            className="flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs" data-testid="col-name-input" />
          <Button variant="bare" onClick={create} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary/90" data-testid="col-create-btn">
            {t("documents.collection.create")}
          </Button>
        </div>
        {visibleCollections.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {collections.length === 0 ? t("documents.collection.empty") : t("documents.collection.emptyFiltered")}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {visibleCollections.map((c) => (
              <li key={c.id} className="rounded-md border border-border" data-testid="col-item">
                <div className="flex items-center gap-2 px-3 py-2">
                  <Icon name="folder" size={14} className="text-muted-foreground" />
                  <Button variant="bare" onClick={() => open(c)} className="flex-1 text-left font-medium" data-testid="col-row">{c.name}</Button>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{t("documents.collection.docsCount", { count: c.documentCount ?? 0 })}</span>
                  <Button variant="bare" onClick={() => onConverse(`@collection:${c.id}`)} title={t("documents.startConversation")}
                    className="inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2 text-xs hover:bg-muted" data-testid="col-converse">
                    {t("documents.startConversation")}
                  </Button>
                  {/* Seed a blueprint draft pinning this collection (spec:
                      document-collections「用它造 agent」). A deep link, not a
                      mint — nothing is created until the owner approves. */}
                  <Button variant="bare"
                    onClick={() => navigate(`/blueprints?fromCollection=${encodeURIComponent(c.id)}`)}
                    title={t("documents.collection.makeAgentHint")}
                    className="shrink-0 rounded-md border border-primary/40 px-2 py-1 text-xs text-primary hover:bg-primary/10"
                    data-testid="col-make-agent"
                  >
                    {t("documents.collection.makeAgent")}
                  </Button>
                  <Button variant="bare" onClick={() => setDeleteOpenId(c.id)} className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive" data-testid="col-delete" title={t("documents.collection.delete")}>
                    <Icon name="trash-2" size={14} />
                  </Button>
                </div>
                {openId === c.id && (
                  <div className="border-t border-border bg-muted/20 p-3" data-testid="col-detail">
                    {membersLoading ? <p className="text-xs text-muted-foreground">{t("documents.loading")}</p> : (
                      <>
                        <h3 className="text-xs font-semibold text-muted-foreground">{t("documents.title")}</h3>
                        <ul className="mt-2 flex flex-col gap-1">
                          {members.length === 0 && <li className="text-xs text-muted-foreground">{t("documents.collection.noDocuments")}</li>}
                          {members.map((m) => (
                            <li key={m.id} className="flex items-center gap-2 text-xs">
                              <Icon name="file-text" size={12} className="text-muted-foreground" />
                              <span>{m.name}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="mt-3 flex gap-2">
                          <Select unstyled value={addDocId} onChange={(e) => setAddDocId(e.target.value)} className="flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs" data-testid="col-add-select">
                            <option value="">{t("documents.collection.addDocPlaceholder")}</option>
                            {documents.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                          </Select>
                          <Button variant="bare" onClick={addDoc} className="inline-flex h-7 items-center rounded-md border border-border px-2 text-xs hover:bg-muted" data-testid="col-add-btn">{t("documents.collection.add")}</Button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <ConfirmDialog
          open={deleteOpenId != null}
          onOpenChange={(open) => {
            if (!open) setDeleteOpenId(null);
          }}
          title={t("documents.collection.delete")}
          description={t("documents.collection.confirmDelete")}
          confirmLabel={t("documents.collection.delete")}
          cancelLabel={t("common.cancel")}
          variant="danger"
          onConfirm={() => {
            if (deleteOpenId) void remove(deleteOpenId);
            showToast({ severity: "success", title: t("documents.collection.delete") });
            setDeleteOpenId(null);
          }}
        />
      </div>
    </section>
  );
}
