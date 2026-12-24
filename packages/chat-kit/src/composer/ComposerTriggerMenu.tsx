// Presentational trigger menu shared by `/` commands and `@` mentions.
// Keyboard focus stays in the textarea; options use aria-activedescendant via
// the id prefix the composer passes down.

import { useEffect, useRef } from "react";
import type { ComposerMenuItem, ComposerMenuSection } from "./types.js";

export interface ComposerTriggerMenuProps {
  id?: string;
  open: boolean;
  sections: readonly ComposerMenuSection[];
  flatItems: readonly ComposerMenuItem[];
  highlight: number;
  loading: boolean;
  onHighlight: (index: number) => void;
  onPick: (item: ComposerMenuItem) => void;
  optionIdPrefix?: string;
  emptyLabel?: string;
  loadingLabel?: string;
  shortcutHint?: string;
}

export function ComposerTriggerMenu(props: ComposerTriggerMenuProps) {
  const {
    id,
    open,
    sections,
    flatItems,
    highlight,
    loading,
    onHighlight,
    onPick,
    optionIdPrefix = "fd-composer-option",
    emptyLabel = "无匹配项",
    loadingLabel = "搜索中…",
    shortcutHint = "↑↓ 选择 · Enter/Tab 插入 · Esc 关闭",
  } = props;
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Keyboard highlight can move beyond the 18rem scroll viewport; keep the
  // active option visible without stealing focus from the textarea.
  useEffect(() => {
    if (!open || loading) return;
    if (!sections.some((section) => section.items.length > 0)) return;
    const active = menuRef.current?.ownerDocument?.getElementById(`${optionIdPrefix}-${highlight}`);
    active?.scrollIntoView?.({ block: "nearest" });
  }, [open, loading, highlight, sections, optionIdPrefix]);

  if (!open) return null;

  const empty = !loading && flatItems.length === 0;
  return (
    <div ref={menuRef} id={id} className="fd-chat-composer-menu" role="listbox" data-testid="composer-trigger-menu">
      {loading ? (
        <div className="fd-chat-composer-menu-state" data-testid="composer-trigger-menu-loading">
          {loadingLabel}
        </div>
      ) : empty ? (
        <div className="fd-chat-composer-menu-state" data-testid="composer-trigger-menu-empty">
          {emptyLabel}
        </div>
      ) : (
        sections.map((section) => (
          <div className="fd-chat-composer-menu-section" key={section.label}>
            <div className="fd-chat-composer-menu-heading">{section.label}</div>
            {section.items.map((item) => {
              const index = flatItems.indexOf(item);
              const active = index === highlight;
              return (
                <button
                  key={item.id}
                  id={`${optionIdPrefix}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-active={active ? "true" : undefined}
                  className={`fd-chat-composer-menu-item${active ? " is-active" : ""}`}
                  data-testid={`composer-menu-item-${item.id}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => onHighlight(index)}
                  onClick={() => onPick(item)}
                >
                  <span className="fd-chat-composer-menu-item-title">
                    {item.title}
                    {item.hint ? <span className="fd-chat-composer-menu-item-hint">{item.hint}</span> : null}
                  </span>
                  {item.description ? (
                    <span className="fd-chat-composer-menu-item-description">{item.description}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))
      )}
      <div className="fd-chat-composer-menu-foot">{shortcutHint}</div>
    </div>
  );
}