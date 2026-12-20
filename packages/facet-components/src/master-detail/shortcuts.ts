/**
 * Keyboard shortcuts for master-detail: `N` new, `E` edit, `Delete` delete,
 * `Escape` close. Pure mapping so the "do not fire while typing" rule is one
 * testable function instead of a condition buried in an event handler.
 */

export type MasterDetailShortcut = "new" | "edit" | "delete" | "close" | null;

export interface ShortcutContext {
  detailOpen: boolean;
  rowSelected: boolean;
  /** A form is open — shortcuts must not fight the dialog. */
  editing: boolean;
  /** Modifier held: let the browser win (Cmd+R, Ctrl+F, …). */
  modifier?: boolean;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (element.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return element.isContentEditable === true;
}

/** Map a keydown to an action, or `null` when the key means nothing here. */
export function shortcutFor(key: string, context: ShortcutContext): MasterDetailShortcut {
  if (context.modifier || context.editing) return null;
  switch (key) {
    case "n":
    case "N":
      return "new";
    case "e":
    case "E":
      return context.detailOpen ? "edit" : null;
    case "Delete":
    case "Backspace":
      return context.rowSelected ? "delete" : null;
    case "Escape":
      return context.detailOpen ? "close" : null;
    default:
      return null;
  }
}

export function shortcutHint(): Array<{ keys: string; action: string }> {
  return [
    { keys: "N", action: "新建" },
    { keys: "E", action: "编辑" },
    { keys: "Delete", action: "删除" },
    { keys: "Esc", action: "关闭" },
  ];
}
