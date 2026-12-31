// TopicSubscriptionsPanel.tsx — agent subscriptions on a topic (zhiyu-topics).
//
// A subscription binds a topic to an active agent/facade seat and turns new
// public messages (human / agent / connector-inbound) into a system directive
// turn: per-message triage or batched digest. The subscription row only keeps
// the cursor + last status; the actual work product is the agent message in
// the room timeline (no second obligation ledger).

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@finddatatechnology/facet-components";

export interface SubscriptionMember {
  id: string;
  kind: string;
  ref: string;
  display: string;
  state: string;
  onBehalfOf?: string | null;
}

export interface TopicSubscription {
  id: string;
  roomId: string;
  name: string;
  targetRef: string;
  mode: "triage" | "digest";
  sources: string[];
  keywords?: string[];
  batchSize: number;
  windowSeconds: number;
  instructions: string;
  enabled: boolean;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastError: string | null;
  lastHandledSeq: number;
}

async function jcall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  return data as T;
}

const SOURCE_KEYS = ["inbound", "agent", "human"] as const;
type SourceKey = (typeof SOURCE_KEYS)[number];

function formatTime(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString();
}

export function TopicSubscriptionsPanel({
  roomId,
  isOwner,
  members,
  subscriptions,
  archived = false,
  onReload,
  onNote,
}: {
  roomId: string;
  isOwner: boolean;
  members: SubscriptionMember[];
  subscriptions: TopicSubscription[];
  archived?: boolean;
  onReload: () => Promise<void>;
  onNote: (note: { kind: "ok" | "err"; text: string } | null) => void;
}) {
  const { t } = useTranslation();
  const agents = useMemo(
    () => members.filter((m) => (m.kind === "agent" || m.kind === "facade") && m.state === "active"),
    [members],
  );
  const [targetRef, setTargetRef] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"triage" | "digest">("triage");
  const [sources, setSources] = useState<SourceKey[]>(["inbound", "agent"]);
  const [keywords, setKeywords] = useState("");
  const [batchSize, setBatchSize] = useState("10");
  const [windowSeconds, setWindowSeconds] = useState("3600");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TopicSubscription | null>(null);

  useEffect(() => {
    const first = agents[0];
    if (!first) return;
    if (!targetRef) setTargetRef(first.ref);
    else if (!agents.some((a) => a.ref === targetRef)) setTargetRef(first.ref);
  }, [agents, targetRef]);

  const targetDisplay = (ref: string) => {
    const m = members.find((x) => x.ref === ref);
    return m?.display || ref;
  };

  const toggleSource = (key: SourceKey) => {
    setSources((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setKeywords("");
    setInstructions("");
    setMode("triage");
    setSources(["inbound", "agent"]);
    setBatchSize("10");
    setWindowSeconds("3600");
  };

  const startEdit = (sub: TopicSubscription) => {
    setEditingId(sub.id);
    setTargetRef(sub.targetRef);
    setName(sub.name);
    setMode(sub.mode);
    setSources((sub.sources || []).filter((s): s is SourceKey => SOURCE_KEYS.includes(s as SourceKey)));
    setKeywords((sub.keywords ?? []).join(", "));
    setBatchSize(String(sub.batchSize || 10));
    setWindowSeconds(String(sub.windowSeconds || 3600));
    setInstructions(sub.instructions ?? "");
    onNote(null);
  };

  const submitSubscription = async () => {
    if (!targetRef) {
      onNote({ kind: "err", text: t("zhiyu.topics.panel.subs.noAgent") });
      return;
    }
    if (sources.length === 0) {
      onNote({ kind: "err", text: t("zhiyu.topics.panel.subs.sourcesRequired") });
      return;
    }
    setBusy(editingId ? "save" : "create");
    onNote(null);
    try {
      const digestFields =
        mode === "digest" ? { batchSize: Number(batchSize) || 10, windowSeconds: Number(windowSeconds) || 3600 } : {};
      if (editingId) {
        await jcall("PATCH", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/subscriptions/${encodeURIComponent(editingId)}`, {
          name: name.trim() || undefined,
          targetRef,
          mode,
          sources,
          // Empty string clears the keyword allow-list on PATCH.
          keywords: keywords.trim(),
          instructions: instructions.trim(),
          ...digestFields,
        });
        resetForm();
        await onReload();
        onNote({ kind: "ok", text: t("zhiyu.topics.panel.subs.updated") });
      } else {
        await jcall("POST", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/subscriptions`, {
          name: name.trim() || undefined,
          targetRef,
          mode,
          sources,
          ...(keywords.trim() ? { keywords: keywords.trim() } : {}),
          ...digestFields,
          instructions: instructions.trim() || undefined,
        });
        setName("");
        setKeywords("");
        setInstructions("");
        await onReload();
        onNote({ kind: "ok", text: t("zhiyu.topics.panel.subs.created") });
      }
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      onNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const runSubscription = async (sub: TopicSubscription) => {
    setBusy(`run:${sub.id}`);
    onNote(null);
    try {
      const out = await jcall<{ triggered?: boolean; reason?: string; fromSeq?: number; toSeq?: number }>(
        "POST",
        `/api/zhiyu/topics/${encodeURIComponent(roomId)}/subscriptions/${encodeURIComponent(sub.id)}/run`,
        {},
      );
      await onReload();
      if (out.triggered) {
        onNote({
          kind: "ok",
          text: t("zhiyu.topics.panel.subs.runOk", { name: sub.name, from: out.fromSeq ?? "", to: out.toSeq ?? "" }),
        });
      } else if (out.reason === "no_new_messages") {
        onNote({ kind: "ok", text: t("zhiyu.topics.panel.subs.noNewMessages") });
      } else if (out.reason === "topic_archived") {
        onNote({ kind: "ok", text: t("zhiyu.topics.panel.subs.archivedPaused") });
      } else {
        onNote({ kind: "err", text: out.reason || "not triggered" });
      }
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      await onReload();
      onNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const toggleSubscription = async (sub: TopicSubscription) => {
    setBusy(`toggle:${sub.id}`);
    onNote(null);
    try {
      await jcall("PATCH", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/subscriptions/${encodeURIComponent(sub.id)}`, {
        enabled: !sub.enabled,
      });
      await onReload();
    } catch (err) {
      onNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const deleteSubscription = async (sub: TopicSubscription) => {
    setBusy(`delete:${sub.id}`);
    onNote(null);
    try {
      await jcall("DELETE", `/api/zhiyu/topics/${encodeURIComponent(roomId)}/subscriptions/${encodeURIComponent(sub.id)}`);
      if (editingId === sub.id) resetForm();
      await onReload();
      window.dispatchEvent(new CustomEvent("zhiyu:topics-changed"));
    } catch (err) {
      onNote({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-2 space-y-3 rounded-md border border-border bg-card p-3 text-xs" data-testid="zhiyu-topic-subs-panel">
      <div>
        <div className="font-medium text-foreground">{t("zhiyu.topics.panel.subs.title")}</div>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.hint")}</p>
      </div>

      {archived ? (
        <p
          className="rounded border border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground"
          data-testid="zhiyu-sub-archived-note"
        >
          {t("zhiyu.topics.panel.subs.archivedPaused")}
        </p>
      ) : null}
      {subscriptions.length === 0 ? (
        <p className="text-[11px] text-muted-foreground" data-testid="zhiyu-sub-empty">
          {t("zhiyu.topics.panel.subs.empty")}
        </p>
      ) : (
        <ul className="space-y-2">
          {subscriptions.map((sub) => (
            <li
              key={sub.id}
              className={`rounded-md border px-2.5 py-2 ${
                editingId === sub.id ? "border-primary/60 bg-primary/5" : "border-border/80 bg-background"
              }`}
              data-testid={`zhiyu-sub-${sub.id}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{sub.name}</span>
                <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {t(`zhiyu.topics.panel.subs.mode.${sub.mode}`)}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {t("zhiyu.topics.panel.subs.target", { name: targetDisplay(sub.targetRef) })}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {t("zhiyu.topics.panel.subs.sourcesLabel", {
                    sources: (sub.sources || []).map((s) => t(`zhiyu.topics.panel.subs.source.${s}`)).join(" / "),
                  })}
                </span>
                <span
                  className={`ml-auto text-[10px] ${sub.lastStatus === "failed" ? "text-status-failed" : sub.lastStatus === "ok" ? "text-status-running" : "text-muted-foreground"}`}
                  data-testid={`zhiyu-sub-status-${sub.id}`}
                >
                  {sub.lastStatus === "ok"
                    ? `${t("zhiyu.topics.panel.subs.statusOk")} · ${formatTime(sub.lastRunAt)}`
                    : sub.lastStatus === "failed"
                      ? `${t("zhiyu.topics.panel.subs.statusFailed")} · ${formatTime(sub.lastRunAt)}`
                      : t("zhiyu.topics.panel.subs.statusNever")}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                <span>{t("zhiyu.topics.panel.subs.cursor", { seq: sub.lastHandledSeq })}</span>
                {sub.keywords?.length ? (
                  <span data-testid={`zhiyu-sub-keywords-${sub.id}`}>
                    {t("zhiyu.topics.panel.subs.keywords", { keywords: sub.keywords.join(" / ") })}
                  </span>
                ) : null}
                {sub.mode === "digest" ? (
                  <span>
                    {t("zhiyu.topics.panel.subs.batchSummary", {
                      batch: sub.batchSize,
                      window: Math.round(sub.windowSeconds / 60),
                    })}
                  </span>
                ) : null}
                <span>{sub.enabled ? t("zhiyu.topics.panel.enable") : t("zhiyu.topics.panel.disable")}</span>
              </div>
              {sub.instructions ? (
                <p className="mt-1 whitespace-pre-wrap break-words text-[11px] text-muted-foreground" data-testid={`zhiyu-sub-instructions-${sub.id}`}>
                  {sub.instructions}
                </p>
              ) : null}
              {sub.lastError ? (
                <p className="mt-1 break-words text-[11px] text-status-failed" data-testid={`zhiyu-sub-error-${sub.id}`}>
                  {sub.lastError}
                </p>
              ) : null}
              {isOwner ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => startEdit(sub)}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                    data-testid={`zhiyu-sub-edit-${sub.id}`}
                  >
                    {t("zhiyu.topics.panel.subs.edit")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null || !sub.enabled || archived}
                    title={archived ? t("zhiyu.topics.panel.subs.archivedPaused") : undefined}
                    onClick={() => void runSubscription(sub)}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                    data-testid={`zhiyu-sub-run-${sub.id}`}
                  >
                    {busy === `run:${sub.id}` ? t("zhiyu.topics.panel.subs.running") : t("zhiyu.topics.panel.subs.run")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void toggleSubscription(sub)}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    data-testid={`zhiyu-sub-toggle-${sub.id}`}
                  >
                    {sub.enabled ? t("zhiyu.topics.panel.disable") : t("zhiyu.topics.panel.enable")}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => setDeleteTarget(sub)}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 py-1 text-[11px] text-status-failed hover:bg-destructive/10 disabled:opacity-50"
                    data-testid={`zhiyu-sub-delete-${sub.id}`}
                  >
                    {t("zhiyu.topics.panel.delete")}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {isOwner ? (
        <div className="space-y-2 border-t border-border/70 pt-3" data-testid="zhiyu-sub-add">
          <div className="font-medium text-foreground">
            {editingId ? t("zhiyu.topics.panel.subs.editTitle") : t("zhiyu.topics.panel.subs.add")}
          </div>
          {agents.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.noAgent")}</p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.targetLabel")}</span>
                  <select
                    value={targetRef}
                    onChange={(e) => setTargetRef(e.target.value)}
                    className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="zhiyu-sub-target"
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.ref}>
                        {a.display} ({a.ref})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.modeLabel")}</span>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as "triage" | "digest")}
                    className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="zhiyu-sub-mode"
                  >
                    <option value="triage">{t("zhiyu.topics.panel.subs.mode.triage")}</option>
                    <option value="digest">{t("zhiyu.topics.panel.subs.mode.digest")}</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.nameLabel")}</span>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("zhiyu.topics.panel.subs.namePlaceholder")}
                    className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="zhiyu-sub-name"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.keywordsLabel")}</span>
                <input
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder={t("zhiyu.topics.panel.subs.keywordsPlaceholder")}
                  className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="zhiyu-sub-keywords"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.sources")}</span>
                {SOURCE_KEYS.map((key) => (
                  <label key={key} className="flex min-h-7 items-center gap-1 text-[11px] text-foreground">
                    <input
                      type="checkbox"
                      checked={sources.includes(key)}
                      onChange={() => toggleSource(key)}
                      data-testid={`zhiyu-sub-source-${key}`}
                    />
                    {t(`zhiyu.topics.panel.subs.source.${key}`)}
                  </label>
                ))}
              </div>
              {mode === "digest" ? (
                <div className="grid grid-cols-2 gap-2 sm:max-w-xs">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.batchLabel")}</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={batchSize}
                      onChange={(e) => setBatchSize(e.target.value)}
                      className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="zhiyu-sub-batch"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.windowLabel")}</span>
                    <input
                      type="number"
                      min={30}
                      max={86400}
                      value={windowSeconds}
                      onChange={(e) => setWindowSeconds(e.target.value)}
                      className="h-8 w-full rounded border border-border bg-card px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="zhiyu-sub-window"
                    />
                  </label>
                </div>
              ) : null}
              <label className="block space-y-1">
                <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.panel.subs.instructionsLabel")}</span>
                <textarea
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  rows={2}
                  placeholder={t("zhiyu.topics.panel.subs.instructionsPlaceholder")}
                  className="w-full resize-y rounded border border-border bg-card px-2 py-1 text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="zhiyu-sub-instructions"
                />
              </label>
              <div className="flex justify-end gap-2">
                {editingId ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => {
                      resetForm();
                      onNote(null);
                    }}
                    className="inline-flex min-h-7 items-center rounded border border-border px-3 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    data-testid="zhiyu-sub-edit-cancel"
                  >
                    {t("zhiyu.topics.panel.subs.cancelEdit")}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy !== null || !targetRef}
                  onClick={() => void submitSubscription()}
                  className="inline-flex min-h-7 items-center rounded bg-primary px-3 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  data-testid={editingId ? "zhiyu-sub-save" : "zhiyu-sub-create"}
                >
                  {busy === "save"
                    ? t("zhiyu.topics.panel.subs.saving")
                    : busy === "create"
                      ? t("zhiyu.topics.panel.subs.creating")
                      : editingId
                        ? t("zhiyu.topics.panel.subs.save")
                        : t("zhiyu.topics.panel.subs.create")}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("common.delete")}
        description={deleteTarget ? t("zhiyu.topics.panel.subs.deleteConfirm", { name: deleteTarget.name }) : undefined}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        onConfirm={async () => {
          const sub = deleteTarget;
          if (!sub) return;
          await deleteSubscription(sub);
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
        pendingLabel={t("common.delete")}
        // facet-components 1.1.0 ConfirmDialog popup has z-index:auto below its z-70 overlay.
        style={{ zIndex: 80 }}
        testId="zhiyu-sub-delete-confirm"
      />
    </div>
  );
}