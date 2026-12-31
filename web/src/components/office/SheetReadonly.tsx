
import { useTranslation } from "react-i18next";
import { Table } from "@/components/ui/table";// web/src/components/office/SheetReadonly.tsx
//
// 表格模型的只读渲染（openspec: ai-editable-office-docs 2.2 的"无库版"）。
//
// 为什么不直接上 Univer：只读渲染零依赖就能做完，先把"人看 AI 改了什么"跑通。
// Univer 的编辑面另接（同一模型），不在这里做两套数据源。
// 上限保护：只渲染有内容的行列范围，避免空表撑出几千个单元格。

export interface SheetCell {
  v?: string | number | boolean;
  f?: string;
}

export interface SheetModel {
  kind: "sheet";
  sheets: Array<{ name: string; cells: Record<string, SheetCell>; merges?: string[] }>;
}

const MAX_RENDER_CELLS = 2000;

/** A1 → [列序号, 行号] */
function parseRef(ref: string): [number, number] | null {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  const letters = m[1] ?? "";
  const digits = m[2] ?? "";
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [col, Number(digits)];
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

export function SheetReadonly({ model, sheetIndex = 0 }: { model: SheetModel | null; sheetIndex?: number }) {
  const { t } = useTranslation();
  const sheet = model?.sheets?.[sheetIndex];
  const cells = sheet?.cells ?? {};
  const refs = Object.keys(cells).map(parseRef).filter(Boolean) as Array<[number, number]>;

  if (!refs.length) {
    return (
      <div className="px-1 py-6 text-sm text-muted-foreground" data-testid="office-sheet-empty">
        {t("officeDocs.sheetEmpty")}
      </div>
    );
  }

  const maxRow = Math.min(Math.max(...refs.map(([, r]) => r)), 200);
  const maxCol = Math.min(Math.max(...refs.map(([c]) => c)), 50);
  if (maxRow * maxCol > MAX_RENDER_CELLS) {
    // 不静默截断：告诉人"这里只画了一部分"，避免以为数据丢了
    return (
      <div className="px-1 py-4 text-sm text-muted-foreground" data-testid="office-sheet-too-big">
        {t("officeDocs.sheetTooBig", { rows: maxRow, cols: maxCol })}
      </div>
    );
  }

  const rows: Array<Array<{ ref: string; cell?: SheetCell }>> = [];
  for (let r = 1; r <= maxRow; r += 1) {
    const row = [];
    for (let c = 1; c <= maxCol; c += 1) {
      const ref = `${colName(c)}${r}`;
      row.push({ ref, cell: cells[ref] });
    }
    rows.push(row);
  }

  return (
    <div className="overflow-auto" data-testid="office-sheet-readonly">
      <Table unstyled className="border-collapse text-xs">
        <thead>
          <tr>
            <th className="sticky left-0 bg-muted px-2 py-1 text-muted-foreground" />
            {Array.from({ length: maxCol }, (_, i) => (
              <th key={colName(i + 1)} className="bg-muted px-2 py-1 font-normal text-muted-foreground">
                {colName(i + 1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={`row-${row.map(c => c.ref).join("|")}`}>
              <th className="sticky left-0 bg-muted px-2 py-1 font-normal text-muted-foreground">{ri + 1}</th>
              {row.map(({ ref, cell }) => (
                <td key={ref} className="border border-border/60 px-2 py-1 align-top">
                  {cell?.f !== undefined ? (
                    // 公式没有计算结果时如实显示公式本身，不假装算出个数
                    <span className="font-mono text-muted-foreground">={cell.f}</span>
                  ) : (
                    String(cell?.v ?? "")
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}