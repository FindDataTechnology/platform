// web/src/components/office/DeckReadonly.tsx
//
// 幻灯片模型的只读渲染（openspec: ai-editable-office-docs 4.1 的"无库版"）。
//
import { useTranslation } from "react-i18next";
// 用固定 16:9 画布 + 百分比定位渲染 text/image/shape。零依赖，先把"AI 生成、
// 人看"跑通；编辑面后接，同一模型。

export interface DeckElement {
  type: string;
  text?: string;
  path?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  bold?: boolean;
  fontSize?: number;
  align?: string;
  shape?: string;
  fill?: string;
}

export interface DeckModel {
  kind: "deck";
  slides: Array<{ elements: DeckElement[] }>;
}

// pptxgenjs 的 LAYOUT_16x9 是 10 x 5.625 英寸 —— 用同一坐标系换算成百分比，
// 这样渲染出来和导出的位置一致，不会"看到的和导出的不一样"。
const SLIDE_W = 10;
const SLIDE_H = 5.625;
const pct = (v: number | undefined, total: number) => `${((v ?? 0) / total) * 100}%`;

export function DeckReadonly({ model }: { model: DeckModel | null }) {
  const { t } = useTranslation();
  const slides = model?.slides ?? [];
  if (!slides.length) {
    return (
      <div className="px-1 py-6 text-sm text-muted-foreground" data-testid="office-deck-empty">
        {t("officeDocs.deckEmpty")}
      </div>
    );
  }
  return (
    <div className="space-y-4" data-testid="office-deck-readonly">
      {slides.map((s, si) => (
        <div key={`slide-${s.elements.length}-${s.elements[0]?.type ?? "empty"}-${s.elements[0]?.text ?? ""}`} className="space-y-1">
          <div className="text-xs text-muted-foreground">{t("officeDocs.deckPage", { page: si + 1 })}</div>
          <div
            className="relative w-full overflow-hidden rounded border border-border/60 bg-white"
            style={{ aspectRatio: `${SLIDE_W} / ${SLIDE_H}` }}
            data-testid={`office-deck-slide-${si + 1}`}
          >
            {(s.elements ?? []).map((el, ei) => {
              const style: React.CSSProperties = {
                position: "absolute",
                left: pct(el.x, SLIDE_W),
                top: pct(el.y, SLIDE_H),
                width: pct(el.w, SLIDE_W),
                height: pct(el.h, SLIDE_H),
              };
              if (el.type === "text") {
                return (
                  <div key={`el-${el.type}-${el.text ?? ""}`} style={style} className={`overflow-hidden whitespace-pre-wrap text-[var(--office-fg,#111)] ${el.bold ? "font-semibold" : ""}`}>
                    <span style={{ fontSize: el.fontSize ? `${el.fontSize / 2}px` : undefined, textAlign: (el.align as React.CSSProperties["textAlign"]) || undefined, display: "block" }}>
                      {el.text}
                    </span>
                  </div>
                );
              }
              if (el.type === "image") {
                return (
                  <img
                    key={`img-${el.path ?? ""}`}
                    src={el.path}
                    alt={t("officeDocs.deckPageImage", { page: si + 1, index: ei + 1 })}
                    style={{ ...style, objectFit: "contain" }}
                  />
                );
              }
              if (el.type === "shape") {
                return (
                  <div
                    key={`shape-${el.shape ?? ""}-${el.fill ?? ""}`}
                    style={{ ...style, background: el.fill ? `#${el.fill.replace(/^#/, "")}` : "var(--muted, #e5e7eb)", borderRadius: el.shape === "ellipse" ? "50%" : undefined }}
                  />
                );
              }
              // 认不得的元素：不静默吞掉，留一个可辨认的占位，人能看出来这里少了东西
              return (
                <div key={`fallback-${el.type ?? ""}`} style={style} className="flex items-center justify-center border border-dashed border-border text-[10px] text-muted-foreground">
                  {el.type || t("officeDocs.unknownElement")}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}