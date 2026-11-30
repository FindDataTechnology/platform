// web/src/components/office/DeckReadonly.tsx
//
// 幻灯片模型的只读渲染（openspec: ai-editable-office-docs 4.1 的"无库版"）。
//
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
  const slides = model?.slides ?? [];
  if (!slides.length) {
    return (
      <div className="px-1 py-6 text-sm text-muted-foreground" data-testid="office-deck-empty">
        空演示文稿
      </div>
    );
  }
  return (
    <div className="space-y-4" data-testid="office-deck-readonly">
      {slides.map((s, si) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 幻灯片没有稳定 id，文档顺序即身份
        <div key={si} className="space-y-1">
          <div className="text-xs text-muted-foreground">第 {si + 1} 页</div>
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
                  // biome-ignore lint/suspicious/noArrayIndexKey: 元素没有稳定 id，文档顺序即身份
                  <div key={ei} style={{ ...style, color: "var(--office-fg, var(--foreground))" }} className={`overflow-hidden whitespace-pre-wrap ${el.bold ? "font-semibold" : ""}`}>
                    <span style={{ fontSize: el.fontSize ? `${el.fontSize / 2}px` : undefined, textAlign: (el.align as React.CSSProperties["textAlign"]) || undefined, display: "block" }}>
                      {el.text}
                    </span>
                  </div>
                );
              }
              if (el.type === "image") {
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 图片元素无稳定 id
                  <img
                    key={ei}
                    src={el.path}
                    alt={`第 ${si + 1} 页图片 ${ei + 1}`}
                    style={{ ...style, objectFit: "contain" }}
                  />
                );
              }
              if (el.type === "shape") {
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 形状元素无稳定 id
                  <div
                    key={ei}
                    style={{ ...style, background: el.fill ? `#${el.fill.replace(/^#/, "")}` : "var(--muted)", borderRadius: el.shape === "ellipse" ? "50%" : undefined }}
                  />
                );
              }
              // 认不得的元素：不静默吞掉，留一个可辨认的占位，人能看出来这里少了东西
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: 未知元素占位无稳定 id
                <div key={ei} style={style} className="flex items-center justify-center border border-dashed border-border text-xs text-muted-foreground">
                  {el.type || "未知元素"}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}