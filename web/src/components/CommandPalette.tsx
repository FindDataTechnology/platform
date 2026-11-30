// CommandPalette.tsx — 壹座 intent-first entry (openspec:
// add-workbench-command-palette). One keyboard-summoned overlay (⌘K / Ctrl-K)
// that turns "去哪个面 / 做什么动作 / 找哪个对象" into one entry, instead of
// requiring the user to remember which nav family holds a surface.
//
// The list is DERIVED from the same registries the sidebar reads
// (NAV_SURFACES / NAV_FAMILIES / SETTINGS_SURFACES) and filtered by the
// server-resolved layout — no second hand-written list, and nothing the user
// cannot already see in the rail. Actions reuse existing routes / global
// events; recent sessions come from the chat store. No backend surface added.
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { NAV_SURFACES, NAV_FAMILIES, SETTINGS_SURFACES, useChatStore } from "@platform/core";
import { settingsPath } from "@/components/settings/sections";
import { useAppConfig } from "@/hooks/useAppConfig";
import { cn } from "@/lib/utils";

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

export function CommandPalette() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const config = useAppConfig();
  const sessions = useChatStore((s) => s.sessions);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    setQuery("");
    setActive(0);
  };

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
  }, [open]);

  useEffect(() => {
    if (open) {
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const resolveSettings = (slug: string) => {
    const id = settingsPath(slug);
    navigate(id, { state: { backgroundLocation: location } });
    close();
  };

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

    // Navigate — nav surfaces, grouped by their family (same order the rail uses).
    const navTo = (slug: string) => () => {
      navigate(`/${slug}`);
      close();
    };
    const bySlug = new Map(NAV_SURFACES.map((s) => [s.slug, s]));
    const visible = (slug: string) => !navVisible || navVisible.includes(slug);
    const seen = new Set<string>();
    for (const fam of NAV_FAMILIES) {
      const famLabel = t(`nav.family.${fam.id}`);
      for (const slug of fam.slugs) {
        const s = bySlug.get(slug);
        if (!s || !visible(slug)) continue;
        seen.add(slug);
        out.push({ id: `nav-${slug}`, group: famLabel, label: t(s.i18nKey), hint: famLabel, keywords: slug, run: navTo(slug) });
      }
    }
    // Surfaces outside any family (inbox, chat).
    for (const s of NAV_SURFACES) {
      if (seen.has(s.slug) || !visible(s.slug)) continue;
      out.push({ id: `nav-${s.slug}`, group: t("commandPalette.groupNav"), label: t(s.i18nKey), keywords: s.slug, run: navTo(s.slug) });
    }

    // Settings sections.
    const gSet = t("commandPalette.groupSettings");
    for (const s of SETTINGS_SURFACES) {
      if (settingsVisible && !settingsVisible.includes(s.slug)) continue;
      out.push({ id: `set-${s.slug}`, group: gSet, label: t(s.i18nKey), keywords: `setting ${s.slug}`, run: () => resolveSettings(s.slug) });
    }

    // Recent sessions (optional enhancement) — absent when there are none.
    if (sessions.length > 0) {
      const gRec = t("commandPalette.groupRecent");
      for (const s of sessions.slice(0, 6)) {
        out.push({ id: `recent-${s.id}`, group: gRec, label: s.title || s.id, keywords: s.id, run: () => { navigate(`/chat/${s.id}`); close(); } });
      }
    }
    return out;
  }, [config.resolvedLayout, sessions, t, location, navigate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) =>
      `${it.label} ${it.keywords ?? ""} ${it.group}`.toLowerCase().includes(q),
    );
  }, [items, query]);

  // Keep the active index in range as the result set changes.
  useEffect(() => {
    setActive((i) => (filtered.length === 0 ? 0 : Math.min(i, filtered.length - 1)));
  }, [filtered.length]);

  const runActive = () => {
    const it = filtered[active];
    if (it) it.run();
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runActive();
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
          <input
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
          <kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">esc</kbd>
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
                    <div className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">{heading}</div>
                  ) : null}
                  <button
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
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
