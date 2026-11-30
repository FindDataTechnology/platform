// web/src/components/office/DocEditor.tsx
//
// 文档编辑面（openspec: ai-editable-office-docs 3.2）。
//
// Tiptap 的文档模型（ProseMirror doc）与我们的 blocks 互转。模型仍是唯一真源：
// 编辑器只负责产出新 blocks，存不存由调用方决定。
// 动态 import：编辑器体积不小，不该拖慢首屏。

import { useCallback, useEffect, useRef, useState } from "react";
import type { DocBlock, DocModel } from "./DocOutline";

/** 我们的 blocks → Tiptap/ProseMirror doc。 */
export function modelToProseMirror(model: DocModel): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  for (const b of model.blocks ?? []) {
    const level = headingLevel(b.style);
    const marks: Record<string, unknown>[] = [];
    if (b.bold) marks.push({ type: "bold" });
    if (b.italic) marks.push({ type: "italic" });
    const text = b.text ? [{ type: "text", text: b.text, ...(marks.length ? { marks } : {}) }] : [];
    if (level) {
      content.push({ type: "heading", attrs: { level }, content: text });
    } else if (b.style === "list-item") {
      content.push({
        type: "bulletList",
        content: [{ type: "listItem", content: [{ type: "paragraph", content: text }] }],
      });
    } else {
      content.push({ type: "paragraph", content: text });
    }
  }
  // ProseMirror 要求 doc 至少有一个块；空文档给空段落而不是让编辑器报错
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

/** Tiptap/ProseMirror doc → 我们的 blocks。 */
export function proseMirrorToModel(doc: unknown): DocModel {
  const blocks: DocBlock[] = [];
  const walk = (node: Record<string, unknown> | null | undefined): void => {
    if (!node) return;
    const type = String(node.type ?? "");
    const content = Array.isArray(node.content) ? (node.content as Record<string, unknown>[]) : [];
    if (type === "heading") {
      const level = Number((node.attrs as { level?: number } | undefined)?.level ?? 1);
      blocks.push({ text: textOf(node), style: `heading-${level}`, ...marksOf(node) });
      return;
    }
    if (type === "paragraph") {
      blocks.push({ text: textOf(node), style: null, ...marksOf(node) });
      return;
    }
    if (type === "bulletList" || type === "list") {
      for (const li of content) {
        for (const inner of (Array.isArray(li.content) ? li.content : []) as Record<string, unknown>[]) {
          blocks.push({ text: textOf(inner), style: "list-item", ...marksOf(inner) });
        }
      }
      return;
    }
    for (const c of content) walk(c);
  };
  walk(doc as Record<string, unknown>);
  // 全是空段落时视为空文档，别塞一堆空行给模型
  const meaningful = blocks.filter((b) => b.text.trim() !== "" || b.style);
  return { kind: "doc", blocks: meaningful };
}

function textOf(node: Record<string, unknown>): string {
  const content = Array.isArray(node.content) ? (node.content as Record<string, unknown>[]) : [];
  if (!content.length) return "";
  return content.map((c) => (typeof c.text === "string" ? c.text : textOf(c))).join("");
}

function marksOf(node: Record<string, unknown>): { bold?: boolean; italic?: boolean } {
  const content = Array.isArray(node.content) ? (node.content as Record<string, unknown>[]) : [];
  const out: { bold?: boolean; italic?: boolean } = {};
  for (const c of content) {
    const marks = Array.isArray(c.marks) ? (c.marks as { type?: string }[]) : [];
    for (const m of marks) {
      if (m?.type === "bold") out.bold = true;
      if (m?.type === "italic") out.italic = true;
    }
  }
  return out;
}

function headingLevel(style?: string | null): number | null {
  if (!style) return null;
  const m = /^heading-([1-6])$/.exec(style);
  return m ? Number(m[1]) : null;
}

export function DocEditor({
  model,
  onChange,
}: {
  model: DocModel;
  onChange?: (next: DocModel) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<{ destroy: () => void; getJSON: () => unknown } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is built ONCE from the initial document; re-running on model change would destroy the live editing session
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [{ Editor }, starterKit] = await Promise.all([
          import("@tiptap/react"),
          import("@tiptap/starter-kit"),
        ]);
        if (cancelled || !hostRef.current) return;
        const editor = new Editor({
          element: hostRef.current,
          extensions: [starterKit.default],
          content: modelToProseMirror(model),
          editorProps: { attributes: { class: "prose max-w-none px-3 py-2 text-sm focus:outline-none" } },
        });
        editorRef.current = editor as unknown as { destroy: () => void; getJSON: () => unknown };
        setState("ready");
      } catch (e) {
        setError((e as Error)?.message || "加载编辑器失败");
        setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      try { editorRef.current?.destroy(); } catch { /* 卸载失败不影响 */ }
      editorRef.current = null;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: 编辑器只在挂载时建一次；后续 model 变化由编辑器自身状态接管，重建会丢掉用户正在编辑的内容
  }, []);

  const emitChange = useCallback(() => {
    if (!onChange) return;
    try {
      const json = editorRef.current?.getJSON();
      if (json) onChange(proseMirrorToModel(json));
    } catch { /* 取不到就回调，避免推半截数据 */ }
  }, [onChange]);

  if (state === "failed") {
    return (
      <div className="rounded border border-status-failed/40 bg-status-failed/5 px-3 py-3 text-sm" data-testid="office-doc-editor-failed">
        文档编辑器加载失败：{error}
      </div>
    );
  }

  return (
    <div className="relative" data-testid="office-doc-editor">
      {state === "loading" && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 text-sm text-muted-foreground">
          加载文档编辑器…
        </div>
      )}
      <div ref={hostRef} className="min-h-[320px] rounded border border-border/60" />
      {onChange && (
        <button
          type="button"
          className="mt-2 rounded border border-border px-3 py-1 text-xs hover:bg-muted"
          data-testid="office-doc-editor-save"
          onClick={emitChange}
        >
          保存修改
        </button>
      )}
    </div>
  );
}