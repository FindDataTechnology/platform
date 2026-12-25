// TopicsBoard.tsx — 智语「话题/事项」消息中心 (zhiyu-topics).
//
// A topic is a long-lived public room: status, tags, refs, pinned conclusions
// and attached OpenConnector plugins. This board is the entry surface; opening
// one navigates to the existing room page, so people and agents keep exactly
// one timeline.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

type TopicStatus = "open" | "resolved" | "archived";

interface TopicStats {
  messages: number;
  pinned: number;
  plugins: number;
  lastMessage: { seq: number; kind: string; preview: string; createdAt: number } | null;
}

interface TopicMatch {
  seq: number;
  snippet: string;
  pinned: boolean;
  pinKind: string | null;
  kind: "human" | "agent" | string;
  count: number;
}

interface TopicFacets {
  statuses: { all: number; open: number; resolved: number; archived: number };
  tags: Array<{ tag: string; count: number }>;
  pinned: number;
  unread: number;
}

const EMPTY_FACETS: TopicFacets = {
  statuses: { all: 0, open: 0, resolved: 0, archived: 0 },
  tags: [],
  pinned: 0,
  unread: 0,
};

interface Topic {
  id: string;
  title: string;
  ownerEmail: string;
  kind: "topic";
  topicStatus: TopicStatus;
  tags: string[];
  refs: string[];
  lastActivityAt: number;
  createdAt: number;
  stats: TopicStats;
  read: { lastReadSeq: number; unreadCount: number };
  // Present only when the board search matched message bodies / conclusions.
  match?: TopicMatch;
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

const STATUS_STYLE: Record<TopicStatus, string> = {
  open: "bg-primary/12 text-primary",
  resolved: "bg-status-running/15 text-status-running",
  archived: "bg-muted text-muted-foreground",
};

export function TopicsBoard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | TopicStatus>(() => {
    const raw = new URLSearchParams(window.location.search).get("status");
    return raw === "open" || raw === "resolved" || raw === "archived" ? raw : "all";
  });
  const [tag, setTag] = useState(() => new URLSearchParams(window.location.search).get("tag") ?? "");
  const [pinnedOnly, setPinnedOnly] = useState(() => new URLSearchParams(window.location.search).get("pinned") === "1");
  const [unreadOnly, setUnreadOnly] = useState(() => new URLSearchParams(window.location.search).get("unread") === "1");
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [facets, setFacets] = useState<TopicFacets>(EMPTY_FACETS);
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [refs, setRefs] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filter !== "all") qs.set("status", filter);
      if (tag) qs.set("tag", tag);
      if (pinnedOnly) qs.set("pinned", "1");
      if (unreadOnly) qs.set("unread", "1");
      if (query.trim()) qs.set("q", query.trim());
      const out = await jcall<{ topics: Topic[]; facets?: TopicFacets }>(
        "GET",
        `/api/zhiyu/topics${qs.toString() ? `?${qs}` : ""}`,
      );
      setTopics(out.topics);
      setFacets(out.facets ?? EMPTY_FACETS);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [filter, tag, pinnedOnly, unreadOnly, query]);

  // Keep board filters shareable / restorable on browser back without adding
  // a router navigation per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      void refresh();
      const params = new URLSearchParams(window.location.search);
      params.set("view", "topics");
      if (filter === "all") params.delete("status");
      else params.set("status", filter);
      if (tag) params.set("tag", tag);
      else params.delete("tag");
      if (pinnedOnly) params.set("pinned", "1");
      else params.delete("pinned");
      if (unreadOnly) params.set("unread", "1");
      else params.delete("unread");
      if (query.trim()) params.set("q", query.trim());
      else params.delete("q");
      const qs = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    }, 120);
    return () => clearTimeout(timer);
  }, [refresh, filter, tag, pinnedOnly, unreadOnly, query]);

  useEffect(() => {
    const onChanged = () => void refresh();
    window.addEventListener("zhiyu:topics-changed", onChanged);
    return () => window.removeEventListener("zhiyu:topics-changed", onChanged);
  }, [refresh]);

  const create = async () => {
    if (!title.trim()) {
      setFormError(t("zhiyu.topics.form.titleRequired"));
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const out = await jcall<{ topic: Topic }>("POST", "/api/zhiyu/topics", {
        title: title.trim(),
        tags: tags.trim(),
        refs: refs.trim(),
        description: description.trim(),
      });
      setCreateOpen(false);
      setTitle("");
      setTags("");
      setRefs("");
      setDescription("");
      navigate(`/zhiyu/${out.topic.id}`);
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const filters: Array<{ key: "all" | TopicStatus; label: string }> = [
    { key: "all", label: t("zhiyu.topics.filter.all") },
    { key: "open", label: t("zhiyu.topics.status.open") },
    { key: "resolved", label: t("zhiyu.topics.status.resolved") },
    { key: "archived", label: t("zhiyu.topics.status.archived") },
  ];
  const hasActiveFilters = filter !== "all" || Boolean(tag) || pinnedOnly || unreadOnly || Boolean(query.trim());
  const clearFilters = () => {
    setFilter("all");
    setTag("");
    setPinnedOnly(false);
    setUnreadOnly(false);
    setQuery("");
  };

  return (
    <div className="space-y-4" data-testid="zhiyu-topics-board">
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">{t("zhiyu.topics.title")}</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{t("zhiyu.topics.subtitle")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            data-testid="zhiyu-topics-refresh"
          >
            {t("common.retry")}
          </button>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setCreateOpen(true);
            }}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            data-testid="zhiyu-topics-create-open"
          >
            {t("zhiyu.topics.create")}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("zhiyu.topics.searchPlaceholder")}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="zhiyu-topics-search"
        />
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-md px-2.5 py-1.5 text-xs ${
                filter === f.key ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
              data-testid={`zhiyu-topics-filter-${f.key}`}
            >
              {f.label}
              <span
                className="ml-1 text-[10px] tabular-nums opacity-70"
                data-testid={`zhiyu-topics-filter-count-${f.key}`}
              >
                {facets.statuses[f.key]}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center" data-testid="zhiyu-topics-facets">
        <span className="text-[11px] text-muted-foreground">{t("zhiyu.topics.filters.label")}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {(facets.tags ?? []).map((item) => {
            const active = tag.toLowerCase() === item.tag.toLowerCase();
            return (
              <button
                key={item.tag}
                type="button"
                aria-pressed={active}
                onClick={() => setTag(active ? "" : item.tag)}
                className={`inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${
                  active
                    ? "border-primary/60 bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
                data-testid={`zhiyu-topics-tag-${item.tag}`}
              >
                #{item.tag}
                <span className="tabular-nums opacity-70">{item.count}</span>
              </button>
            );
          })}
          {tag ? (
            <button
              type="button"
              onClick={() => setTag("")}
              className="inline-flex min-h-7 items-center rounded-full border border-dashed border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              data-testid="zhiyu-topics-tag-clear"
            >
              {t("zhiyu.topics.filters.clearTag")}
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={pinnedOnly}
            onClick={() => setPinnedOnly((v) => !v)}
            className={`inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${
              pinnedOnly
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            data-testid="zhiyu-topics-pinned-toggle"
          >
            {t("zhiyu.topics.filters.pinnedOnly")}
            <span className="tabular-nums opacity-70">{facets.pinned}</span>
          </button>
          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly((v) => !v)}
            className={`inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${
              unreadOnly
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            data-testid="zhiyu-topics-unread-toggle"
          >
            {t("zhiyu.topics.filters.unreadOnly")}
            <span className="tabular-nums opacity-70" data-testid="zhiyu-topics-unread-count">
              {facets.unread}
            </span>
          </button>
        </div>
      </div>

      {error ? (
        <div className="rounded-md border border-status-failed/40 bg-card px-3 py-2 text-sm text-status-failed" data-testid="zhiyu-topics-error">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => void refresh()}>
            {t("common.retry")}
          </button>
        </div>
      ) : null}

      {loading && topics.length === 0 ? (
        <div className="space-y-2" data-testid="zhiyu-topics-loading" aria-busy="true">
          <div className="h-16 animate-pulse rounded-lg bg-muted/60" />
          <div className="h-16 animate-pulse rounded-lg bg-muted/60" />
          <div className="h-16 animate-pulse rounded-lg bg-muted/60" />
        </div>
      ) : topics.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-4 py-10 text-center" data-testid="zhiyu-topics-empty">
          <p className="text-sm font-medium text-foreground">{t("zhiyu.topics.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">{t("zhiyu.topics.empty.hint")}</p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex min-h-7 items-center rounded-md border border-border px-3 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                data-testid="zhiyu-topics-clear-filters"
              >
                {t("zhiyu.topics.filters.clearFilters")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex min-h-7 items-center rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              {t("zhiyu.topics.create")}
            </button>
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card" data-testid="zhiyu-topics-list">
          {topics.map((topic) => {
            const status = (topic.topicStatus || "open") as TopicStatus;
            const last = topic.stats.lastMessage;
            return (
              <li key={topic.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/zhiyu/${topic.id}${topic.match ? `?seq=${topic.match.seq}` : ""}`)}
                  className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid={`zhiyu-topic-row-${topic.id}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">{topic.title || topic.id}</span>
                      {Number(topic.read?.unreadCount ?? 0) > 0 ? (
                        <span
                          className="rounded-full bg-primary px-1.5 py-1 text-[10px] font-medium text-primary-foreground"
                          data-testid={`zhiyu-topic-unread-${topic.id}`}
                        >
                          {t("zhiyu.topics.unreadBadge", { n: topic.read.unreadCount })}
                        </span>
                      ) : null}
                      {(topic.tags || []).map((tag) => (
                        <span key={tag} className="rounded bg-muted px-1.5 py-1 text-[10px] text-muted-foreground">
                          #{tag}
                        </span>
                      ))}
                    </span>
                    <span className="mt-1 block truncate text-xs text-muted-foreground">
                      {last ? last.preview : t("zhiyu.topics.noLast")}
                    </span>
                    {topic.match ? (
                      <span
                        className="mt-1.5 flex flex-col gap-1 rounded-md border border-border bg-muted/40 px-2.5 py-2"
                        data-testid={`zhiyu-topic-match-${topic.id}`}
                      >
                        <span className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                          <span
                            className={`rounded px-1.5 py-1 font-medium ${
                              topic.match.pinned ? "bg-status-running/15 text-status-running" : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {topic.match.pinned
                              ? topic.match.pinKind === "important"
                                ? t("zhiyu.topics.match.important")
                                : t("zhiyu.topics.match.pinned")
                              : t(`zhiyu.topics.match.kind.${topic.match.kind === "human" ? "human" : "agent"}`)}
                          </span>
                          <span>{t("zhiyu.topics.match.meta", { seq: topic.match.seq, count: topic.match.count })}</span>
                        </span>
                        <span className="line-clamp-2 text-xs leading-relaxed text-foreground">{topic.match.snippet}</span>
                      </span>
                    ) : null}
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{t("zhiyu.topics.meta.owner", { owner: topic.ownerEmail })}</span>
                      <span>{t("zhiyu.topics.meta.messages", { n: topic.stats.messages })}</span>
                      <span>{t("zhiyu.topics.meta.conclusions", { n: topic.stats.pinned })}</span>
                      <span>{t("zhiyu.topics.meta.plugins", { n: topic.stats.plugins })}</span>
                      {topic.refs?.length ? <span className="truncate">{t("zhiyu.topics.meta.refs", { n: topic.refs.length })}</span> : null}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className={`rounded-full px-2 py-1 text-[11px] font-medium ${STATUS_STYLE[status]}`}>
                      {t(`zhiyu.topics.status.${status}`)}
                    </span>
                    <span className="text-[10px] tabular-nums text-muted-foreground">
                      {new Date(topic.lastActivityAt).toLocaleString()}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {createOpen ? (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="zhiyu-topics-create-dialog"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setCreateOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-xl border border-border bg-card p-5 shadow-xl">
            <h3 className="text-base font-semibold text-foreground">{t("zhiyu.topics.createTitle")}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{t("zhiyu.topics.createHint")}</p>
            <div className="mt-4 space-y-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">{t("zhiyu.topics.form.title")}</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("zhiyu.topics.form.titlePlaceholder")}
                  className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="zhiyu-topics-form-title"
                  autoFocus
                />
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">{t("zhiyu.topics.form.tags")}</span>
                  <input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder={t("zhiyu.topics.form.tagsPlaceholder")}
                    className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="zhiyu-topics-form-tags"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-foreground">{t("zhiyu.topics.form.refs")}</span>
                  <input
                    value={refs}
                    onChange={(e) => setRefs(e.target.value)}
                    placeholder={t("zhiyu.topics.form.refsPlaceholder")}
                    className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="zhiyu-topics-form-refs"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-foreground">{t("zhiyu.topics.form.description")}</span>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  placeholder={t("zhiyu.topics.form.descriptionPlaceholder")}
                  className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="zhiyu-topics-form-description"
                />
              </label>
              {formError ? <p className="text-xs text-status-failed">{formError}</p> : null}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setCreateOpen(false)}
                  className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {t("zhiyu.topics.form.cancel")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void create()}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  data-testid="zhiyu-topics-form-submit"
                >
                  {busy ? t("zhiyu.topics.form.submitting") : t("zhiyu.topics.form.submit")}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}