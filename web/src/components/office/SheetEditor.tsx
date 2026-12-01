// web/src/components/office/SheetEditor.tsx
//
// 表格编辑面（openspec: ai-editable-office-docs 2.3）。
//
// Univer 有三个硬约束，组件按它们设计：
//   1. 体积大 → **动态 import**，不进主 bundle（首屏不受影响）。
//   2. 它要一个 DOM 宿主自己管渲染 → ref 挂载，卸载时 dispose。
//   3. 它的工作簿数据形状 ≠ 我们的模型 → 进出各转一次（下面两个函数）。
//
// 模型仍是唯一真源：编辑完只把「快照」交回给调用方，由调用方决定存不存。

import { useCallback, useEffect, useRef, useState } from "react";
import type { SheetModel } from "./SheetReadonly";

/** 我们的模型 → Univer 的 IWorkbookData 快照。 */
export function modelToUniverSnapshot(model: SheetModel): Record<string, unknown> {
  const sheets = model.sheets ?? [];
  const sheetOrder = sheets.map((_, i) => `s${i + 1}`);
  const workbook: Record<string, unknown> = {};
  sheets.forEach((s, i) => {
    const id = `s${i + 1}`;
    // Univer 的 cellData 是 { rowIndex: { colIndex: { v, f, s } } }
    const cellData: Record<number, Record<number, Record<string, unknown>>> = {};
    for (const [ref, cell] of Object.entries(s.cells ?? {})) {
      const m = /^([A-Z]+)(\d+)$/.exec(ref);
      if (!m) continue;
      let col = 0;
      for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
      const row = Number(m[2]);
      if (!cellData[row - 1]) cellData[row - 1] = {};
      const rowCells = cellData[row - 1]!;
      const out: Record<string, unknown> = {};
      if (cell.f !== undefined) out.f = cell.f;
      if (cell.v !== undefined) out.v = cell.v;
      rowCells[col - 1] = out;
    }
    workbook[id] = { id, name: s.name, cellData, rowCount: 1000, columnCount: 50 };
  });
  return { id: "wb", name: "Workbook", sheetOrder, sheets: workbook };
}

/** Univer 快照 → 我们的模型（编辑后回写用）。 */
export function univerSnapshotToModel(snapshot: Record<string, unknown>): SheetModel {
  const order = (snapshot.sheetOrder as string[]) ?? [];
  const sheets = (snapshot.sheets as Record<string, { name?: string; cellData?: Record<string, Record<string, { v?: unknown; f?: string }>> }>) ?? {};
  const out: SheetModel["sheets"] = [];
  for (const id of order) {
    const s = sheets[id];
    if (!s) continue;
    const cells: Record<string, { v?: string | number | boolean; f?: string }> = {};
    for (const [rowStr, cols] of Object.entries(s.cellData ?? {})) {
      const row = Number(rowStr) + 1;
      for (const [colStr, cell] of Object.entries(cols ?? {})) {
        const col = Number(colStr) + 1;
        const ref = `${colName(col)}${row}`;
        if (cell?.f !== undefined) cells[ref] = { f: String(cell.f) };
        else if (typeof cell?.v === "string" || typeof cell?.v === "number" || typeof cell?.v === "boolean") {
          cells[ref] = { v: cell.v };
        }
      }
    }
    out.push({ name: s.name ?? id, cells });
  }
  return { kind: "sheet", sheets: out.length ? out : [{ name: "Sheet1", cells: {} }] };
}

function colName(n: number): string {
  let s = "";
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

interface UniverHandles {
  univerAPI: {
    getActiveWorkbook: () => { save: () => Record<string, unknown> } | null;
  };
  univer: { dispose: () => void };
}

export function SheetEditor({
  model,
  onChange,
  readOnly = false,
}: {
  model: SheetModel;
  onChange?: (next: SheetModel) => void;
  readOnly?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const handlesRef = useRef<UniverHandles | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the sheet is built ONCE from the initial document; re-running on model/model/readOnly change would destroy the live editing session
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // 动态 import：Univer 体积大，不让它拖慢首屏
        const [presets, core] = await Promise.all([
          import("@univerjs/presets"),
          import("@univerjs/preset-sheets-core"),
        ]);
        const localeModule = await import("@univerjs/preset-sheets-core/locales/zh-CN");
        if (cancelled || !hostRef.current) return;
        // Univer's LocaleType is not exported by the preset package; "zhCN" is
        // the documented runtime value, so the two option slots are cast.
        const locale = "zhCN";
        const { univer, univerAPI } = presets.createUniver({
          locale: locale as never,
          locales: { [locale]: (localeModule as { default: unknown }).default as never },
          presets: [core.UniverSheetsCorePreset({ container: hostRef.current })],
        });
        handlesRef.current = { univer, univerAPI } as unknown as UniverHandles;
        univerAPI.createWorkbook(modelToUniverSnapshot(model));
        if (readOnly) {
          // Univer 的只读靠权限：拿不到 API 时退化为"至少能看"，不假装锁住了
          try {
            (univerAPI as unknown as { setWorkbookPermission?: (v: boolean) => void }).setWorkbookPermission?.(false);
          } catch { /* 权限 API 不可用时保持可编辑，UI 上另行提示 */ }
        }
        setState("ready");
      } catch (e) {
        // 加载失败要看得见：不能白屏让人以为文档是空的
        setError((e as Error)?.message || "加载编辑器失败");
        setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      try {
        handlesRef.current?.univer.dispose();
      } catch { /* dispose 失败不应影响卸载 */ }
      handlesRef.current = null;
    };
  }, []);

  const emitChange = useCallback(() => {
    if (!onChange) return;
    try {
      const wb = handlesRef.current?.univerAPI.getActiveWorkbook();
      const snap = wb?.save();
      if (snap) onChange(univerSnapshotToModel(snap));
    } catch { /* 取快照失败时不回调，避免把半截数据推给调用方 */ }
  }, [onChange]);

  if (state === "failed") {
    return (
      <div className="rounded border border-status-failed/40 bg-status-failed/5 px-3 py-3 text-sm" data-testid="office-sheet-editor-failed">
        表格编辑器加载失败：{error}
      </div>
    );
  }

  return (
    <div className="relative" data-testid="office-sheet-editor">
      {state === "loading" && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 text-sm text-muted-foreground">
          加载表格编辑器…
        </div>
      )}
      <div ref={hostRef} className="h-[480px] w-full" />
      {onChange && (
        <button
          type="button"
          className="mt-2 rounded border border-border px-3 py-1 text-xs hover:bg-muted"
          data-testid="office-sheet-editor-save"
          onClick={emitChange}
        >
          保存修改
        </button>
      )}
    </div>
  );
}