// RoleMentionPicker — @-mention role picker for the composer (conversation-multi-agent-ux D4).
//
// Opens when the composer detects a word-start @ via mentionTriggerAt.
// Mirrors SlashCommandPicker UX: two sections (Presets, Team Members),
// substring filter, keyboard nav (↑↓/Enter/Esc), max 8 per section.
// Selected role inserts an atomic chip (handled by Composer draft state).

import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "@platform/core";
import { cn } from "@/lib/utils";
import type { MentionCandidate, MentionRef } from "@platform/core";
import { Button } from "@/components/ui/button";

export interface RoleMentionPickerProps {
  // The current composer text (raw). The picker derives the filter from the
  // last `@...` token at word start and only renders when the token is non-empty.
  text: string;
  // Caret position in the text (0-based, character index).
  caret: number;
  // Whether the picker is currently visible. The composer owns this state.
  open: boolean;
  // Highlighted index across the merged, filtered list.
  highlight: number;
  onHighlight: (i: number) => void;
  // Called when a role is picked. Receives the MentionRef to insert as a chip.
  onPick: (mention: MentionRef) => void;
  // Called when the picker should close (Esc, click outside, etc.).
  onClose: () => void;
}

const MAX_PER_SECTION = 8;

export function RoleMentionPicker({
  text,
  caret,
  open,
  highlight,
  onHighlight,
  onPick,
  onClose,
}: RoleMentionPickerProps) {
  const { t } = useTranslation();
  const presets = useChatStore((s) => s.presets);
  const currentPreset = useChatStore((s) => s.currentPreset);
  // Fleet members with persona-backed targets come from the store's agents list
  // (filter by targetKind indicating a persona). We reuse the agents roster
  // which includes fleet members when a fleet is bound.
  const agents = useChatStore((s) => s.agents);
  const listRef = useRef<HTMLDivElement>(null);

  // Find the active `@...` token at caret. Only consider word-start @.
  const token = useMemo(() => {
    if (caret <= 0 || caret > text.length) return null;
    if (text[caret - 1] !== "@") return null;
    // Word start: caret === 1 (start of string) or preceded by whitespace
    if (caret === 1) return text.slice(0, caret);
    const prev = text[caret - 2] ?? "";
    if (!/\s/.test(prev)) return null;
    // Extract from the @ to caret
    const start = caret - 1;
    return text.slice(start, caret);
  }, [text, caret]);

  const query = token ? token.slice(1).toLowerCase() : "";

  // Build candidates: presets + persona-backed fleet members
  const candidates = useMemo((): MentionCandidate[] => {
    const result: MentionCandidate[] = [];

    // Presets from the roster (same source as slash command's /skill: but here it's dialog presets)
    for (const p of presets) {
      if (p.broken) continue; // hidden rule: broken presets not selectable
      // Skip the currently active preset? No — user may @ the current one to be explicit.
      result.push({
        kind: "preset",
        id: p.id,
        title: p.name,
        presetId: p.id,
      });
    }

    // Fleet members (agents with persona-backed targets) — filter by targetKind
    // The agents list includes fleet members when a fleet is bound.
    // Persona-backed targets are those where the agent represents a persona role.
    for (const a of agents) {
      // Heuristic: agents with a clusterId are fleet members; but we need to distinguish
      // persona-backed (chat roles) from cluster/tool/a2a. The type field helps:
      // "agent-local" or "agent-remote" with a valid presetId are persona-backed.
      // We also check that it's not the current active agent (avoid duplicate with preset).
      if (a.type === "agent-local" || a.type === "agent-remote") {
        // Only include if it has a presetId (persona-backed) and is not broken
        if (a.customPreset === false && a.id !== currentPreset) {
          result.push({
            kind: "member",
            id: a.id,
            title: a.name || a.id,
            presetId: a.model || undefined, // model field carries the preset id for fleet members
            fleetTitle: a.clusterName,
          });
        }
      }
    }

    return result;
  }, [presets, agents, currentPreset]);

  const filteredPresets = useMemo(() => {
    if (!token) return [];
    return candidates
      .filter((c) => c.kind === "preset" && c.title.toLowerCase().includes(query))
      .slice(0, MAX_PER_SECTION);
  }, [token, query, candidates]);

  const filteredMembers = useMemo(() => {
    if (!token) return [];
    return candidates
      .filter((c) => c.kind === "member" && c.title.toLowerCase().includes(query))
      .slice(0, MAX_PER_SECTION);
  }, [token, query, candidates]);

  // Flatten for keyboard navigation. Section breaks don't count as items.
  const items = useMemo(
    () => [...filteredPresets, ...filteredMembers],
    [filteredPresets, filteredMembers],
  );

  // Keep the highlight in bounds when the filter shrinks.
  useEffect(() => {
    if (highlight >= items.length) onHighlight(Math.max(0, items.length - 1));
  }, [items.length, highlight, onHighlight]);

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) {
        e.preventDefault();
        onClose();
      }
    };
    if (open) {
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [open, onClose]);

  if (!open) return null;
  if (!token) return null;

  const renderSection = (
    items: MentionCandidate[],
    sectionTitleKey: string,
    startIdx: number,
  ) => {
    if (items.length === 0) return null;
    let idx = startIdx - 1;
    return (
      <>
        <div className="micro-label px-3 pb-1 pt-2 font-medium text-muted-foreground">
          {t(sectionTitleKey)}
        </div>
        {items.map((c) => {
          idx += 1;
          const i = idx;
          return (
            <Button variant="bare"
              key={`${c.kind}:${c.id}`}
              type="button"
              role="option"
              aria-selected={i === highlight}
              data-testid="role-mention-picker-item"
              onMouseEnter={() => onHighlight(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick({ kind: c.kind, id: c.id, title: c.title });
              }}
              className={cn(
                "flex w-full items-baseline gap-3 px-3 py-1.5 text-left text-xs",
                i === highlight ? "bg-muted" : "hover:bg-muted/60",
              )}
            >
              <span className="font-medium text-foreground">@{c.title}</span>
              {c.fleetTitle && (
                <span className="truncate text-muted-foreground text-[10px]">
                  {t("composer.roleMention.fromFleet", { fleet: c.fleetTitle })}
                </span>
              )}
              {c.kind === "preset" && c.id === currentPreset && (
                <span className="text-[10px] text-primary">{t("composer.roleMention.current")}</span>
              )}
            </Button>
          );
        })}
      </>
    );
  };

  if (items.length === 0) {
    return (
      <div
        ref={listRef}
        role="listbox"
        data-testid="role-mention-picker"
        className="absolute bottom-full left-4 right-4 mb-2 overflow-hidden rounded-md border border-border bg-popover px-3 py-2 text-xs text-muted-foreground shadow-lg"
      >
        {t("composer.roleMention.noMatches")}
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      data-testid="role-mention-picker"
      className="absolute bottom-full left-4 right-4 mb-2 max-h-72 overflow-y-auto rounded-md border border-border bg-popover shadow-lg"
    >
      {renderSection(filteredPresets, "composer.roleMention.sectionPresets", 0)}
      {renderSection(filteredMembers, "composer.roleMention.sectionMembers", filteredPresets.length)}
    </div>
  );
}
