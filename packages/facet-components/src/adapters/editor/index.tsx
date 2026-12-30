// biome-ignore-all lint/suspicious/noExplicitAny: CM6 的类型只能从懒加载的包静态 import（会把 ~200KB 编辑器拖进 eager 图），view/compartment 的 ref 与 updateListener 形状刻意留 any。
/**
 * FACET code editor adapter — the only approved path to an editable code surface.
 *
 *   import { CodeEditor } from "@finddatatechnology/facet-components/adapters/editor";
 *
 * CodeMirror 6 is an optional peer, loaded on mount via dynamic import; the
 * grammar registry (`./languages`) is per-language so one file pays for one
 * grammar. Appearance is transparent over the app's `--fc-*` token sheet and
 * never hard-codes a colour. If CodeMirror cannot be loaded the surface degrades
 * to a plain monospace textarea with the same props and test hooks.
 */

import { useEffect, useRef, useState } from "react";
import { loadEditorLanguage, normalizeEditorLanguage } from "./languages";

export { EDITOR_LANGUAGES, loadEditorLanguage, normalizeEditorLanguage } from "./languages";
export type { EditorLanguage } from "./languages";

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  language?: string;
  readOnly?: boolean;
  /** Test id on the editable element (historically the textarea). */
  testId?: string;
  /** Test id on the outer shell. */
  shellTestId?: string;
  ariaLabel?: string;
  className?: string;
}

const EDITOR_THEME = {
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "hsl(var(--foreground))",
    fontSize: "12px",
  },
  ".cm-content": {
    fontFamily: "var(--fc-code-editor-font, ui-monospace, SFMono-Regular, Menlo, monospace)",
    caretColor: "hsl(var(--foreground))",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "hsl(var(--muted-foreground))",
    border: "none",
  },
  ".cm-activeLine": { backgroundColor: "hsl(var(--muted) / 0.35)" },
  ".cm-selectionBackground, ::selection": { backgroundColor: "hsl(var(--primary) / 0.25)" },
};

export function CodeEditor({
  value,
  onChange,
  onSave,
  language = "text",
  readOnly = false,
  testId = "facet-code-editor-input",
  shellTestId = "facet-code-editor",
  ariaLabel,
  className,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<any>(null);
  const configCompartmentRef = useRef<any>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const lastValueRef = useRef(value);
  const languageExtRef = useRef<unknown>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const normalizedLanguage = normalizeEditorLanguage(language);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  // Mount CodeMirror once; keep the live callbacks behind refs so typing never
  // tears down and rebuilds the view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 建视图只做一次（重建会丢光标与撤销栈）；readOnly 的后续变化由下面 [normalizedLanguage, readOnly] 的 compartment 重配承接，ariaLabel 一并在这里落定。
  useEffect(() => {
    let cancelled = false;
    let view: any = null;
    (async () => {
      try {
        const [stateMod, viewMod, commandsMod] = await Promise.all([
          import("@codemirror/state"),
          import("@codemirror/view"),
          import("@codemirror/commands"),
        ]);
        if (cancelled || !hostRef.current) return;
        const { EditorState, Compartment } = stateMod;
        const { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } = viewMod;
        const { defaultKeymap, history, historyKeymap } = commandsMod;

        const configCompartment = new Compartment();
        configCompartmentRef.current = configCompartment;
        const languageExt = await loadEditorLanguage(language);
        if (cancelled) return;
        languageExtRef.current = languageExt;

        view = new EditorView({
          parent: hostRef.current,
          state: EditorState.create({
            doc: value,
            extensions: [
              lineNumbers(),
              drawSelection(),
              highlightActiveLine(),
              history(),
              keymap.of([
                {
                  key: "Mod-s",
                  preventDefault: true,
                  run: () => {
                    onSaveRef.current?.();
                    return true;
                  },
                },
                ...defaultKeymap,
                ...historyKeymap,
              ]),
              EditorView.editable.of(!readOnly),
              EditorState.readOnly.of(readOnly),
              EditorView.theme(EDITOR_THEME),
              EditorView.updateListener.of((update: any) => {
                if (!update.docChanged) return;
                const next = String(update.state.doc.toString());
                if (next === lastValueRef.current) return;
                lastValueRef.current = next;
                onChangeRef.current(next);
              }),
              configCompartment.of([languageExt ?? [], EditorView.editable.of(!readOnly), EditorState.readOnly.of(readOnly)]),
            ],
          }),
        });
        viewRef.current = view;
        view.dom.dataset.testid = testId;
        if (ariaLabel) view.contentDOM.setAttribute("aria-label", ariaLabel);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      view?.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Language switches reconfigure the compartment; only the new grammar loads.
  useEffect(() => {
    const view = viewRef.current;
    const compartment = configCompartmentRef.current;
    if (!view || !compartment) return;
    let cancelled = false;
    void (async () => {
      const ext = await loadEditorLanguage(normalizedLanguage);
      if (cancelled || viewRef.current !== view) return;
      languageExtRef.current = ext;
      const stateMod = await import("@codemirror/state");
      const viewMod = await import("@codemirror/view");
      if (cancelled || viewRef.current !== view) return;
      view.dispatch({
        effects: compartment.reconfigure([
          ext ?? [],
          viewMod.EditorView.editable.of(!readOnly),
          stateMod.EditorState.readOnly.of(readOnly),
        ]),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [normalizedLanguage, readOnly]);

  // Controlled value updates from the host (file switch, revert, external save).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = String(view.state.doc.toString());
    if (current === value) return;
    lastValueRef.current = value;
    const stateMod = view.state.constructor;
    void import("@codemirror/state").then(({ EditorState }) => {
      if (viewRef.current !== view) return;
      const doc = String(view.state.doc.toString());
      if (doc === value) return;
      view.dispatch({ changes: { from: 0, to: doc.length, insert: value } });
      void EditorState;
      void stateMod;
    });
  }, [value]);

  return (
    <div
      className={className ?? "relative min-h-0 flex-1 overflow-hidden bg-background"}
      data-testid={shellTestId}
      data-language={language}
      data-editor-engine={status}
    >
      <div
        ref={hostRef}
        className="absolute inset-0 h-full w-full overflow-auto"
        style={{ display: status === "ready" ? "block" : "none" }}
      />
      {status === "unavailable" ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              onSave?.();
            }
          }}
          readOnly={readOnly}
          wrap="off"
          spellCheck={false}
          className="absolute inset-0 h-full w-full resize-none bg-transparent p-2 font-mono text-xs outline-none"
          style={{ fontFamily: "var(--fc-code-editor-font, ui-monospace, monospace)" }}
          data-testid={testId}
          aria-label={ariaLabel}
        />
      ) : null}
    </div>
  );
}
