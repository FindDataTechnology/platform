// ── Facet workspace code editor — plain textarea with a shiki highlight layer ─
//
// Keeps the native textarea (so IME, selection, undo and existing test hooks
// keep working) and paints a read-only Prism token layer plus line numbers
// underneath it. Scroll positions are mirrored on every scroll event.

import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

const LINE_HEIGHT = 20;
const FONT_SIZE = 12;
const FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

import { highlightToHtml, shikiInnerHtml } from "@finddatatechnology/facet-components/adapters/highlight";
import { editorLanguageForPath } from "./workspace-editor-language";
export { editorLanguageForPath };

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 高亮走组件包唯一的 shiki 适配器（`adapters/highlight`）：与聊天代码块共用
 * 同一个 highlighter 实例，未知语言返回 null（调用方退化为转义后的纯文本）。
 */
async function highlightForEditor(value: string, language: string): Promise<string | null> {
  const html = await highlightToHtml(value, language);
  return html ? shikiInnerHtml(html) : null;
}

export interface WorkspaceCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  language?: string;
  readOnly?: boolean;
  testId?: string;
  ariaLabel?: string;
}

export function WorkspaceCodeEditor({
  value,
  onChange,
  onSave,
  language = "text",
  readOnly = false,
  testId = "acp-file-editor",
  ariaLabel,
}: WorkspaceCodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const syncingRef = useRef(false);

  const lineCount = useMemo(() => {
    let count = 1;
    for (let i = 0; i < value.length; i += 1) {
      if (value.charCodeAt(i) === 10) count += 1;
    }
    return count;
  }, [value]);
  const lines = useMemo(() => Array.from({ length: lineCount }, (_, index) => index + 1), [lineCount]);
  // 异步高亮：首帧先给转义文本，highlighter 就绪后替换（不清屏、不闪白）。
  const [highlighted, setHighlighted] = useState<string>(() => escapeHtml(value));
  useEffect(() => {
    let live = true;
    setHighlighted(escapeHtml(value));
    void highlightForEditor(value, language).then((html) => {
      if (live && html !== null) setHighlighted(html);
    });
    return () => {
      live = false;
    };
  }, [value, language]);
  const gutterWidth = lineCount >= 10000 ? 66 : lineCount >= 1000 ? 56 : 44;
  const paddingLeft = gutterWidth + 10;
  const sharedTextStyle = useMemo(
    () => ({
      fontFamily: FONT_FAMILY,
      fontSize: `${FONT_SIZE}px`,
      lineHeight: `${LINE_HEIGHT}px`,
      tabSize: 2,
      whiteSpace: "pre" as const,
    }),
    [],
  );
  const sharedBoxStyle = useMemo(
    () => ({
      paddingTop: 8,
      paddingBottom: 8,
      paddingLeft,
      paddingRight: 12,
    }),
    [paddingLeft],
  );

  const syncScroll = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta || syncingRef.current) return;
    syncingRef.current = true;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
    syncingRef.current = false;
  }, []);

  const applySelection = (start: number, end: number) => {
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(start, end);
    });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave?.();
      return;
    }
    if (readOnly || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const ta = event.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (!event.shiftKey) {
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      applySelection(start + 2, start + 2);
      return;
    }
    // Shift+Tab: remove up to two leading spaces from each touched line.
    const blockStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const nextNewline = value.indexOf("\n", end);
    const blockEnd = nextNewline === -1 ? value.length : nextNewline;
    const block = value.slice(blockStart, blockEnd);
    const nextBlock = block
      .split("\n")
      .map((line) => line.replace(/^ {1,2}/, ""))
      .join("\n");
    if (nextBlock === block) return;
    const prefix = block.slice(0, Math.max(0, start - blockStart));
    const nextPrefix = prefix
      .split("\n")
      .map((line) => line.replace(/^ {1,2}/, ""))
      .join("\n");
    const next = value.slice(0, blockStart) + nextBlock + value.slice(blockEnd);
    onChange(next);
    const nextStart = blockStart + nextPrefix.length;
    applySelection(nextStart, Math.min(next.length, nextStart + Math.max(0, end - start)));
  };

  return (
    <div
      className="relative min-h-0 flex-1 overflow-hidden bg-background"
      data-testid="acp-file-editor-shell"
      data-language={language}
    >
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 select-none overflow-hidden border-r border-border/60 bg-muted/30 text-right font-mono text-[11px] text-muted-foreground/70"
        style={{ width: gutterWidth, lineHeight: `${LINE_HEIGHT}px` }}
      >
        <div style={{ paddingTop: 8, paddingBottom: 8, paddingRight: 8 }}>
          {lines.map((line) => (
            <div key={line} style={{ height: LINE_HEIGHT }}>
              {line}
            </div>
          ))}
        </div>
      </div>
      {/* `shiki` carries the dual-theme token rules (globals.css). The adapter
          returns the inner <code> without its <pre> shell, so the class has to be
          supplied here — otherwise every token keeps the inherited colour. */}
      <pre
        ref={preRef}
        aria-hidden="true"
        className="shiki ws-code-highlight pointer-events-none absolute inset-0 m-0 overflow-auto bg-transparent [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ ...sharedTextStyle, ...sharedBoxStyle }}
      >
        <code
          className={`language-${language}`}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: shiki escapes the source before tokenizing; the fallback is escapeHtml(value)
          dangerouslySetInnerHTML={{ __html: `${highlighted}\n` }}
        />
      </pre>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onScroll={syncScroll}
        readOnly={readOnly}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent text-transparent outline-none selection:bg-primary/25"
        style={{ ...sharedTextStyle, ...sharedBoxStyle, caretColor: "hsl(var(--foreground))" }}
        data-testid={testId}
        aria-label={ariaLabel}
      />
    </div>
  );
}