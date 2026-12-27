// web/src/components/office/DocOutline.tsx
//
// 文档模型的只读渲染（openspec: ai-editable-office-docs）。
//
import { useTranslation } from "react-i18next";
// 为什么先做这个而不是直接上 Tiptap/Univer：只读渲染用零新依赖就能做完，
// 是"人看 AI 的改动"这条路最快能跑通的形态；编辑器后接，且都从同一份模型派生
// （模型是唯一真源，见 design D1）。

export interface DocChartSeries {
  name?: string;
  values?: unknown[];
}

export interface DocBlock {
  type?: string;
  text?: string;
  style?: string | null;
  bold?: boolean;
  italic?: boolean;
  /** type=table 时的真实单元格（行×列）。 */
  rows?: unknown[][];
  header?: boolean;
  chartType?: string;
  title?: string;
  description?: string;
  categories?: unknown[];
  series?: DocChartSeries[];
}

export interface DocModel {
  kind: "doc";
  blocks: DocBlock[];
}

const HEADING_CLASS: Record<string, string> = {
  "heading-1": "text-2xl font-semibold mt-4 mb-2",
  "heading-2": "text-xl font-semibold mt-3 mb-2",
  "heading-3": "text-lg font-semibold mt-2 mb-1",
  "heading-4": "text-base font-semibold mt-2 mb-1",
  "heading-5": "text-sm font-semibold mt-1",
  "heading-6": "text-sm font-medium mt-1",
};

/** 只读渲染一份 doc 模型。空文档给明确空态，不渲染空白让人以为坏了。 */
export function DocOutline({ model, emptyHint }: { model: DocModel | null; emptyHint?: string }) {
  const { t } = useTranslation();
  const hint = emptyHint ?? t("officeDocs.docEmpty");
  const blocks = model?.blocks ?? [];
  if (!blocks.length) {
    return (
      <div className="px-1 py-6 text-sm text-muted-foreground" data-testid="office-doc-empty">
        {hint}
      </div>
    );
  }
  return (
    <div className="space-y-1.5" data-testid="office-doc-outline">
      {blocks.map((b, i) => {
        const cls = (b.style && HEADING_CLASS[b.style]) || "";
        const inline = `${b.bold ? "font-semibold" : ""} ${b.italic ? "italic" : ""}`.trim();
        const isList = b.style === "list-item";
        // key 用下标：模型是顺序型数据，没有稳定 id；改动后整体重渲染是对的。
        const key = i;
        if (b.type === "table") {
          const rows = Array.isArray(b.rows) ? b.rows : [];
          return (
            <table key={key} className="my-2 w-full border-collapse text-sm" data-testid="office-doc-table">
              <tbody>
                {rows.map((row, ri) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 顺序型模型没有稳定行 id，整体重渲染即可
                  <tr key={ri}>
                    {(Array.isArray(row) ? row : [row]).map((cell, ci) => (
                      ri === 0 && b.header !== false ? (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 单元格只有位置语义，随模型整体重渲染
                        <th key={ci} className="border border-border px-2 py-1 text-left font-semibold">
                          {String(cell ?? "")}
                        </th>
                      ) : (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 单元格只有位置语义，随模型整体重渲染
                        <td key={ci} className="border border-border px-2 py-1">
                          {String(cell ?? "")}
                        </td>
                      )
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        if (b.type === "chart") {
          const seriesText = (b.series || [])
            .map((s) => `${s.name || "系列"}: ${(s.values || []).map((v) => String(v)).join(", ")}`)
            .join("；");
          return (
            <div key={key} className="my-2 rounded border border-border/60 px-3 py-2 text-sm" data-testid="office-doc-chart">
              <div className="font-medium">[图表] {b.title || b.chartType || "图表"}</div>
              {b.description && <div className="text-muted-foreground">{b.description}</div>}
              {seriesText && <div className="text-muted-foreground">{seriesText}</div>}
            </div>
          );
        }
        if (isList) {
          return (
            <div key={key} className="flex gap-2 pl-4 text-sm">
              <span aria-hidden="true" className="text-muted-foreground">•</span>
              <span className={inline}>{b.text}</span>
            </div>
          );
        }
        // 不用「变量当 JSX 标签」：TS 对非大写开头的标签会挑刺，且仓里无先例。
        // 显式按层级分支，类型检查一路到底。
        const level = headingLevelOf(b.style);
        const className = `${cls} ${inline}`.trim() || "text-sm";
        if (level === 1) return <h1 key={key} className={className}>{b.text}</h1>;
        if (level === 2) return <h2 key={key} className={className}>{b.text}</h2>;
        if (level === 3) return <h3 key={key} className={className}>{b.text}</h3>;
        if (level === 4) return <h4 key={key} className={className}>{b.text}</h4>;
        if (level === 5) return <h5 key={key} className={className}>{b.text}</h5>;
        if (level === 6) return <h6 key={key} className={className}>{b.text}</h6>;
        return <p key={key} className={className}>{b.text}</p>;
      })}
    </div>
  );
}

function headingLevelOf(style?: string | null): number | null {
  switch (style) {
    case "heading-1": return 1;
    case "heading-2": return 2;
    case "heading-3": return 3;
    case "heading-4": return 4;
    case "heading-5": return 5;
    case "heading-6": return 6;
    default: return null;
  }
}
