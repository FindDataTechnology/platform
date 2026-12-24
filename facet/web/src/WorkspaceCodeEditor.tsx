// ── Facet workspace code editor — plain textarea with a Prism highlight layer ─
//
// Keeps the native textarea (so IME, selection, undo and existing test hooks
// keep working) and paints a read-only Prism token layer plus line numbers
// underneath it. Scroll positions are mirrored on every scroll event.

import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useMemo, useRef } from "react";
import Prism from "prismjs";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-json";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-python";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-markdown";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-go";
import "prismjs/components/prism-rust";
import "prismjs/components/prism-java";
import "prismjs/components/prism-c";
import "prismjs/components/prism-cpp";

const LINE_HEIGHT = 20;
const FONT_SIZE = 12;
const FONT_FAMILY =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  css: "css",
  scss: "css",
  less: "css",
  html: "markup",
  htm: "markup",
  xml: "markup",
  svg: "markup",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  diff: "diff",
  patch: "diff",
};

export function editorLanguageForPath(path: string, fallback?: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot >= 0) {
    const byExt = EXTENSION_LANGUAGE[base.slice(dot + 1)];
    if (byExt) return byExt;
  }
  if (base === "dockerfile") return "bash";
  if (base === "makefile") return "bash";
  return fallback || "text";
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function highlightCode(value: string, language: string): string {
  const grammar = Prism.languages[language];
  if (!grammar) return escapeHtml(value);
  try {
    return Prism.highlight(value, grammar, language);
  } catch {
    return escapeHtml(value);
  }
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
  const highlighted = useMemo(() => highlightCode(value, language), [value, language]);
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
      <pre
        ref={preRef}
        aria-hidden="true"
        className="ws-code-highlight pointer-events-none absolute inset-0 m-0 overflow-auto bg-transparent [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ ...sharedTextStyle, ...sharedBoxStyle }}
      >
        <code
          className={`language-${language}`}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism escapes the source before tokenizing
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