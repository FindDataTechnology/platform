// CommandPalette.tsx — 壹座 intent-first entry (openspec:
// add-workbench-command-palette). One keyboard-summoned overlay (⌘K / Ctrl-K)
// that turns "去哪个面 / 做什么动作 / 找哪个对象" into one entry, instead of
// requiring the user to remember which nav family holds a surface.
//
// The list is DERIVED from the same registries the sidebar reads
// (NAV_SURFACES / NAV_ZONES / SETTINGS_SURFACES) and filtered by the
// server-resolved layout — no second hand-written list, and nothing the user
// cannot already see in the rail. Actions reuse existing routes / global
// events; recent sessions come from the chat store. No backend surface added.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { NAV_SURFACES, NAV_ZONES, SETTINGS_SURFACES, registryFor, useChatStore } from "@platform/core";
import { settingsPath } from "@/components/settings/sections";
import { useAppConfig } from "@/hooks/useAppConfig";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { buildFindIndex, type FindDoc } from "@/lib/global-find";
import { loadDomainCatalog } from "@/lib/domains-catalog-cache";
import { catalogAbilities } from "@/lib/domainsRender";

/** 能力/功能集/领域/看板进了同一个面板：能力是读面的主语，这条检索必须和
 *  facet 的 ⌘K 是同一份索引（lib/global-find），否则两面各搜各的。 */
interface RawPackRow { id: string; name?: string; description?: string; tags?: string[] }
interface RawBoardRow { key: string; title?: string; packId?: string | null; href?: string | null }

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  /** In-app path the item opens; when present ⌘↵/Ctrl-↵ opens it in a new tab. */
  href?: string;
  run: () => void;
}

// Object sources (continue-iteration): rooms / documents / fleets come from the
// existing light list endpoints, fetched once per ~30s and merged into the
// palette WITHOUT blocking first paint or stealing the input focus. Sessions
// already ride the chat store.
interface RawRoom { id: string; title?: string; status?: string }
interface RawDoc { id: string; name?: string }
interface RawFleet { id: string; name?: string }
const OBJ_TTL_MS = 30_000;
const objCache: {
  at: number;
  rooms: RawRoom[];
  docs: RawDoc[];
  fleets: RawFleet[];
  loading: Promise<{ rooms: RawRoom[]; docs: RawDoc[]; fleets: RawFleet[] }> | null;
} = {
  at: 0,
  rooms: [],
  docs: [],
  fleets: [],
  loading: null,
};

// Recently-opened objects (finish-palette-object-actions A1): local, capped, and
// time-bounded so the "最近访问" group stays useful and never becomes a dead
// list of deleted things.
type RecentType = "room" | "doc" | "fleet";
interface RecentObj { type: RecentType; id: string; label: string; at: number }
const RECENT_KEY = "fd.palette.recents";
const RECENT_CAP = 12;
const RECENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function loadRecents(): RecentObj[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const now = Date.now();
    return arr
      .filter((r): r is RecentObj => r && typeof r.id === "string" && typeof r.type === "string" && now - (Number(r.at) || 0) < RECENT_TTL_MS)
      .slice(0, RECENT_CAP);
  } catch {
    return [];
  }
}
function pushRecent(r: Omit<RecentObj, "at">) {
  try {
    const next: RecentObj[] = [
      { ...r, at: Date.now() },
      ...loadRecents().filter((x) => !(x.type === r.type && x.id === r.id)),
    ].slice(0, RECENT_CAP);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* localStorage unavailable — recents are an enhancement, never load-bearing */
  }
}

export function CommandPalette() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const config = useAppConfig();
  const sessions = useChatStore((s) => s.sessions);

  const [objs, setObjs] = useState<{ rooms: RawRoom[]; docs: RawDoc[]; fleets: RawFleet[] }>({
    rooms: [],
    docs: [],
    fleets: [],
  });
  const [recents, setRecents] = useState<RecentObj[]>([]);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Lazy object load on open; short-cached so repeated opens never re-fetch.
  // Progressive: the palette renders actions/nav instantly, these merge in after.
  useEffect(() => {
    if (!open) return;
    setRecents(loadRecents());
    if (Date.now() - objCache.at < OBJ_TTL_MS) {
      setObjs({ rooms: objCache.rooms, docs: objCache.docs, fleets: objCache.fleets });
      return;
    }
    let alive = true;
    // One in-flight load shared by every open: a close+reopen before the first
    // response lands must not fire a second round of requests.
    if (!objCache.loading) {
      objCache.loading = (async () => {
        const [r, d, f] = await Promise.allSettled([
          fetch("/api/zhiyu/rooms").then((x) => (x.ok ? x.json() : null)),
          fetch("/api/documents").then((x) => (x.ok ? x.json() : null)),
          fetch("/api/fleets").then((x) => (x.ok ? x.json() : null)),
        ]);
        const rooms: RawRoom[] = r.status === "fulfilled" && Array.isArray(r.value?.rooms) ? r.value.rooms : [];
        const docs: RawDoc[] = d.status === "fulfilled" && Array.isArray(d.value?.documents) ? d.value.documents : [];
        const fleets: RawFleet[] = f.status === "fulfilled" && Array.isArray(f.value?.fleets) ? f.value.fleets : [];
        objCache.at = Date.now();
        objCache.rooms = rooms;
        objCache.docs = docs;
        objCache.fleets = fleets;
        objCache.loading = null;
        return { rooms, docs, fleets };
      })();
    }
    void objCache.loading.then((v) => {
      if (alive) setObjs(v);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  // 能力/包/看板：与 facet 共用一份索引构建器；三类来源各自降级，
  // 拿不到就少一组结果，不与其它组抢首帧。
  const [findDocs, setFindDocs] = useState<FindDoc[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
    (async () => {
      const [catalog, packsRaw, boardsRaw] = await Promise.all([
        loadDomainCatalog().catch(() => null),
        fetch(`/api/packs?pageSize=200&locale=${encodeURIComponent(locale)}`, { credentials: "same-origin" })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
          .catch(() => null),
        fetch("/api/dashboards", { credentials: "same-origin" })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
          .catch(() => null),
      ]);
      if (!alive) return;
      setFindDocs(
        buildFindIndex({
          surface: "app",
          locale,
          abilities: catalog ? catalogAbilities(catalog.domains) : [],
          domains: catalog?.domains ?? [],
          packs: Array.isArray(packsRaw?.packs) ? (packsRaw.packs as RawPackRow[]) : [],
          boards: Array.isArray(boardsRaw?.dashboards) ? (boardsRaw.dashboards as RawBoardRow[]) : [],
          nav: [],
        }),
      );
    })();
    return () => {
      alive = false;
    };
  }, [open, i18n.resolvedLanguage, i18n.language]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setActive(0);
  }, []);

  // Global toggle: ⌘K / Ctrl-K. Never steal it while the user is typing in a
  // field (the browser/field owns ⌘K there); when open, ⌘K closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isK = (e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey);
      if (!isK || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      const typing =
        !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (typing && !open) return;
      e.preventDefault();
      if (open) close();
      else setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  useEffect(() => {
    if (open) {
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const resolveSettings = useCallback((slug: string) => {
    const id = settingsPath(slug);
    navigate(id, { state: { backgroundLocation: location } });
    close();
  }, [navigate, location, close]);

  const items = useMemo<PaletteItem[]>(() => {
    const navVisible = config.resolvedLayout?.nav ?? null; // null = older server: show all
    const settingsVisible = config.resolvedLayout?.settings ?? null;
    const out: PaletteItem[] = [];

    // Actions first — the everyday intent (start something), group "动作".
    const gAct = t("commandPalette.groupActions");
    out.push(
      {
        id: "act-new-chat",
        group: gAct,
        label: t("commandPalette.actNewChat"),
        keywords: "new chat 新对话 会话",
        run: () => {
          navigate("/chat");
          close();
        },
      },
      {
        id: "act-new-doc",
        group: gAct,
        label: t("commandPalette.actNewDoc"),
        keywords: "new document 新文档 资料",
        run: () => {
          navigate("/knowledge");
          close();
        },
      },
      {
        id: "act-new-room",
        group: gAct,
        label: t("commandPalette.actNewRoom"),
        keywords: "new room 新空间 智语",
        run: () => {
          navigate("/zhiyu");
          // Let the list mount, then ask it to open its create dialog.
          setTimeout(() => window.dispatchEvent(new CustomEvent("zhiyu:create-open")), 0);
          close();
        },
      },
      {
        id: "act-copilot",
        group: gAct,
        label: t("commandPalette.actCopilot"),
        keywords: "copilot 副驾 assistant",
        run: () => {
          window.dispatchEvent(new CustomEvent("copilot-dock:open"));
          close();
        },
      },
      {
        id: "act-settings",
        group: gAct,
        label: t("commandPalette.actSettings"),
        keywords: "settings 设置 配置",
        run: () => {
          navigate(settingsPath("general"), { state: { backgroundLocation: location } });
          close();
        },
      },
    );

    // Navigate — nav surfaces, grouped by their five-zone order (same order the rail uses).
    const navTo = (slug: string) => () => {
      navigate(`/${slug}`);
      close();
    };
    const navEntries: (typeof NAV_SURFACES) = registryFor(
      "nav",
      (config.resolvedLayout?.declared ?? []).map(
        (d) => ({ container: "nav", slug: d.slug, i18nKey: d.i18nKey, testId: d.testId }) as (typeof NAV_SURFACES)[number],
      ),
    );
    const bySlug = new Map(navEntries.map((s) => [s.slug, s]));
    const visible = (slug: string) => !navVisible || navVisible.includes(slug);
    const seen = new Set<string>();
    for (const zone of NAV_ZONES) {
      const zoneLabel = t(`nav.zone.${zone.id}`);
      for (const slug of zone.slugs) {
        const s = bySlug.get(slug);
        if (!s || !visible(slug)) continue;
        seen.add(slug);
        out.push({ id: `nav-${slug}`, group: zoneLabel, label: t(s.i18nKey), hint: zoneLabel, keywords: slug, href: `/${slug}`, run: navTo(slug) });
      }
    }
    // Surfaces outside any zone (legacy slugs not yet zoned).
    for (const s of navEntries) {
      if (seen.has(s.slug) || !visible(s.slug)) continue;
      out.push({ id: `nav-${s.slug}`, group: t("commandPalette.groupNav"), label: t(s.i18nKey), keywords: s.slug, href: `/${s.slug}`, run: navTo(s.slug) });
    }

    // Settings sections.
    const gSet = t("commandPalette.groupSettings");
    for (const s of SETTINGS_SURFACES) {
      if (settingsVisible && !settingsVisible.includes(s.slug)) continue;
      out.push({ id: `set-${s.slug}`, group: gSet, label: t(s.i18nKey), keywords: `setting ${s.slug}`, href: settingsPath(s.slug), run: () => resolveSettings(s.slug) });
    }

    // Recent sessions (optional enhancement) — absent when there are none.
    if (sessions.length > 0) {
      const gRec = t("commandPalette.groupRecent");
      for (const s of sessions.slice(0, 6)) {
        out.push({ id: `recent-${s.id}`, group: gRec, label: s.title || s.id, keywords: s.id, href: `/chat/${s.id}`, run: () => { navigate(`/chat/${s.id}`); close(); } });
      }
    }
    return out;
  }, [config.resolvedLayout, sessions, t, location, navigate, close, resolveSettings]);

  // Objects merge AFTER actions/nav, so a slow list never blocks first paint.
  // Each group is capped and typed with its own micro-label.
  const objectItems = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    const gRoom = t("commandPalette.groupRooms");
    const gDoc = t("commandPalette.groupDocs");
    const gFleet = t("commandPalette.groupFleets");
    const rooms = [...objs.rooms]
      .sort((a, b) => Number(b.status === "active") - Number(a.status === "active"))
      .slice(0, 6);
    for (const r of rooms) {
      const label = r.title || r.id;
      out.push({ id: `room-${r.id}`, group: gRoom, label, keywords: `room 房间 ${r.id}`, href: `/zhiyu/${r.id}`, run: () => { pushRecent({ type: "room", id: r.id, label }); setRecents(loadRecents()); navigate(`/zhiyu/${r.id}`); close(); } });
    }
    for (const d of objs.docs.slice(0, 6)) {
      const label = d.name || d.id;
      out.push({ id: `doc-${d.id}`, group: gDoc, label, keywords: `document 文档 ${d.id}`, href: `/knowledge?doc=${d.id}`, run: () => { pushRecent({ type: "doc", id: d.id, label }); setRecents(loadRecents()); navigate(`/knowledge?doc=${d.id}`); close(); } });
    }
    for (const f of objs.fleets.slice(0, 6)) {
      const label = f.name || f.id;
      out.push({ id: `fleet-${f.id}`, group: gFleet, label, keywords: `fleet 舰队 ${f.id}`, href: `/fleets/${f.id}`, run: () => { pushRecent({ type: "fleet", id: f.id, label }); setRecents(loadRecents()); navigate(`/fleets/${f.id}`); close(); } });
    }
    return out;
  }, [objs, t, navigate, close]);

  // Recently-opened objects, intersected with still-visible ones so no dead links.
  const recentItems = useMemo<PaletteItem[]>(() => {
    const roomIds = new Set(objs.rooms.map((r) => r.id));
    const docIds = new Set(objs.docs.map((d) => d.id));
    const fleetIds = new Set(objs.fleets.map((f) => f.id));
    const g = t("commandPalette.groupRecentObj");
    const out: PaletteItem[] = [];
    for (const r of recents) {
      let href = "";
      if (r.type === "room" && roomIds.has(r.id)) href = `/zhiyu/${r.id}`;
      else if (r.type === "doc" && docIds.has(r.id)) href = `/knowledge?doc=${r.id}`;
      else if (r.type === "fleet" && fleetIds.has(r.id)) href = `/fleets/${r.id}`;
      if (!href) continue;
      const h = href;
      out.push({ id: `rec-${r.type}-${r.id}`, group: g, label: r.label, keywords: `recent 最近 ${r.type} ${r.id}`, href: h, run: () => { navigate(h); close(); } });
    }
    return out.slice(0, 6);
  }, [recents, objs, t, navigate, close]);

  // Verbs (/ slash mode): reuses the same actions, no new backend.
  const commandItems = useMemo<PaletteItem[]>(() => {
    const g = t("commandPalette.groupCommands");
    return [
      { id: "cmd-new-chat", group: g, label: t("commandPalette.actNewChat"), keywords: "new chat 新对话", href: "/chat", run: () => { navigate("/chat"); close(); } },
      { id: "cmd-new-room", group: g, label: t("commandPalette.actNewRoom"), keywords: "new room 空间 房间", href: "/zhiyu", run: () => { navigate("/zhiyu"); setTimeout(() => window.dispatchEvent(new CustomEvent("zhiyu:create-open")), 0); close(); } },
      { id: "cmd-new-doc", group: g, label: t("commandPalette.actNewDoc"), keywords: "new document 文档", href: "/knowledge", run: () => { navigate("/knowledge"); close(); } },
      { id: "cmd-settings", group: g, label: t("commandPalette.actSettings"), keywords: "settings 设置", href: settingsPath("general"), run: () => { navigate(settingsPath("general"), { state: { backgroundLocation: location } }); close(); } },
      { id: "cmd-copilot", group: g, label: t("commandPalette.actCopilot"), keywords: "copilot 副驾", run: () => { window.dispatchEvent(new CustomEvent("copilot-dock:open")); close(); } },
      { id: "cmd-go-fleets", group: g, label: `→ ${t("nav.fleets")}`, keywords: "go fleets 去舰队", href: "/fleets", run: () => { navigate("/fleets"); close(); } },
      { id: "cmd-go-inbox", group: g, label: `→ ${t("nav.inbox")}`, keywords: "go inbox 去待办", href: "/inbox", run: () => { navigate("/inbox"); close(); } },
    ];
  }, [t, navigate, location, close]);

  const findItems = useMemo<PaletteItem[]>(() => {
    const groupOf = (kind: FindDoc["kind"]) => t(`globalFind.groups.${kind}`);
    return findDocs.map((doc) => ({
      id: `find-${doc.kind}-${doc.id}`,
      group: groupOf(doc.kind),
      label: doc.label,
      hint: doc.hint,
      keywords: `${doc.keywords} ${doc.id} ${doc.kind}`,
      href: doc.href,
      run: () => {
        navigate(doc.href);
        close();
      },
    }));
  }, [findDocs, t, navigate, close]);

  const allItems = useMemo(
    () => [...recentItems, ...items, ...findItems, ...objectItems],
    [recentItems, items, findItems, objectItems],
  );
  const isSlash = query.startsWith("/");

  const filtered = useMemo(() => {
    if (isSlash) {
      const q = query.slice(1).trim().toLowerCase();
      return q ? commandItems.filter((it) => `${it.label} ${it.keywords ?? ""}`.toLowerCase().includes(q)) : commandItems;
    }
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((it) =>
      `${it.label} ${it.keywords ?? ""} ${it.group}`.toLowerCase().includes(q),
    );
  }, [isSlash, query, commandItems, allItems]);

  // Keep the active index in range as the result set changes.
  useEffect(() => {
    setActive((i) => (filtered.length === 0 ? 0 : Math.min(i, filtered.length - 1)));
  }, [filtered.length]);

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = filtered[active];
      if (!it) return;
      // ⌘↵/Ctrl-↵ opens the target in a new tab when it has an in-app path.
      if ((e.metaKey || e.ctrlKey) && it.href) {
        window.open(it.href, "_blank", "noopener");
        close();
      } else {
        it.run();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  if (!open) return null;

  // Render grouped by consecutive `group`, numbering items for aria-activedescendant.
  let idx = -1;
  let lastGroup = "";

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-scrim p-4 pt-[12vh] backdrop-blur-sm"
      data-testid="command-palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("commandPalette.title")}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Input unstyled
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKey}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={filtered[active] ? `cmd-opt-${filtered[active].id}` : undefined}
            placeholder={t("commandPalette.placeholder")}
            data-testid="command-palette-input"
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="shrink-0 rounded border border-border px-1.5 py-1 text-xs text-muted-foreground">esc</kbd>
        </div>
        <div ref={listRef} id="command-palette-list" role="listbox" className="max-h-[52vh] overflow-y-auto p-1.5" data-testid="command-palette-list">
          {filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground" data-testid="command-palette-empty">
              {t("commandPalette.empty")}
            </p>
          ) : (
            filtered.map((it) => {
              idx += 1;
              const i = idx;
              const heading = it.group !== lastGroup ? it.group : null;
              lastGroup = it.group;
              return (
                <div key={it.id}>
                  {heading ? (
                    <div className="micro-label px-2 pb-1 pt-2 font-medium text-muted-foreground/70">{heading}</div>
                  ) : null}
                  <Button variant="bare"
                    type="button"
                    role="option"
                    id={`cmd-opt-${it.id}`}
                    aria-selected={i === active}
                    data-testid={`command-palette-item-${it.id}`}
                    onMouseMove={() => setActive(i)}
                    onClick={() => it.run()}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                      i === active ? "bg-primary/12 text-primary" : "text-foreground hover:bg-muted",
                    )}
                  >
                    <span className="min-w-0 truncate">{it.label}</span>
                    {it.hint ? <span className="shrink-0 text-[11px] text-muted-foreground">{it.hint}</span> : null}
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
