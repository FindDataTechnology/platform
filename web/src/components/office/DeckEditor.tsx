// web/src/components/office/DeckEditor.tsx
//
// 幻灯片人工编辑（openspec: ai-editable-office-docs 4.4）。
//
// 设计取舍：不做"像 PowerPoint 那样拖拽排版"，只做能覆盖真实需求的最小集——
// **选中元素 → 改文字 → 拖动位置 → 增删页**。理由是这套东西的价值在"AI 生成、
// 人微调"，而不是替代 PowerPoint；复杂的对齐/图层/动画交给 AI 或后续迭代。
//
// 坐标系统一用幻灯片单位（10 × 5.625 英寸，与 pptxgenjs 的 LAYOUT_16x9 一致），
// 渲染时换算成百分比 —— 保证**看到的位置与导出的位置一致**。

import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { DeckElement, DeckModel } from "./DeckReadonly";
import { Input } from "@/components/ui/input";

const SLIDE_W = 10;
const SLIDE_H = 5.625;
const SNAP = 0.25; // 拖动吸附粒度（英寸）

const pct = (v: number | undefined, total: number) => `${(((v ?? 0) / total) * 100).toFixed(3)}%`;
const snap = (v: number) => Math.round(v / SNAP) * SNAP;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

interface DragState {
  slide: number;
  index: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
}

export function DeckEditor({
  model,
  onChange,
}: {
  model: DeckModel;
  onChange?: (next: DeckModel) => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<{ slide: number; index: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  const slides = model.slides ?? [];

  /** 改一个元素：走不可变更新，交由上层（页面）决定存不存。 */
  const patchElement = useCallback(
    (slide: number, index: number, patch: Partial<DeckElement>) => {
      if (!onChange) return;
      const next: DeckModel = {
        kind: "deck",
        slides: slides.map((s, si) =>
          si !== slide
            ? s
            : { elements: s.elements.map((el, ei) => (ei === index ? { ...el, ...patch } : el)) },
        ),
      };
      onChange(next);
    },
    [onChange, slides],
  );

  const addSlide = useCallback(() => {
    if (!onChange) return;
    onChange({ kind: "deck", slides: [...slides, { elements: [] }] });
    setSelected(null);
  }, [onChange, slides]);

  const removeSlide = useCallback(
    (idx: number) => {
      if (!onChange || slides.length <= 1) return;
      onChange({ kind: "deck", slides: slides.filter((_, i) => i !== idx) });
      setSelected(null);
    },
    [onChange, slides],
  );

  const addText = useCallback(
    (slide: number) => {
      if (!onChange) return;
      const el: DeckElement = { type: "text", text: t("officeDocs.deckDefaultText"), x: 1, y: 1, w: 8, h: 1.2 };
      onChange({
        kind: "deck",
        slides: slides.map((s, si) => (si !== slide ? s : { elements: [...s.elements, el] })),
      });
      setSelected({ slide, index: (slides[slide]?.elements.length ?? 0) });
    },
    [onChange, slides, t],
  );

  const removeElement = useCallback(
    (slide: number, index: number) => {
      if (!onChange) return;
      onChange({
        kind: "deck",
        slides: slides.map((s, si) =>
          si !== slide ? s : { elements: s.elements.filter((_, ei) => ei !== index) },
        ),
      });
      setSelected(null);
    },
    [onChange, slides],
  );

  // ── 拖动：pointer 事件，位置在幻灯片单位里算 ─────────────────────────────
  const onPointerDown = (e: React.PointerEvent, slide: number, index: number) => {
    if (!onChange) return;
    const el = slides[slide]?.elements[index];
    if (!el) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      slide,
      index,
      startX: e.clientX,
      startY: e.clientY,
      origX: el.x ?? 0,
      origY: el.y ?? 0,
    };
    setSelected({ slide, index });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const host = hostRef.current;
    if (!d || !host) return;
    // 幻灯片在屏幕上的宽度 → 英寸/像素
    const frame = host.querySelector<HTMLElement>(`[data-slide-frame="${d.slide}"]`);
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const perPxX = SLIDE_W / rect.width;
    const perPxY = SLIDE_H / rect.height;
    const nx = clamp(snap(d.origX + (e.clientX - d.startX) * perPxX), 0, SLIDE_W - 0.5);
    const ny = clamp(snap(d.origY + (e.clientY - d.startY) * perPxY), 0, SLIDE_H - 0.5);
    patchElement(d.slide, d.index, { x: nx, y: ny });
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const selEl = useMemo(() => {
    if (!selected) return null;
    return slides[selected.slide]?.elements[selected.index] ?? null;
  }, [selected, slides]);

  if (!slides.length) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t("officeDocs.deckEmpty")}</p>
        {onChange && (
          <Button size="sm" onClick={addSlide} data-testid="deck-add-first-slide">
            {t("officeDocs.deckAddFirst")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="office-deck-editor">
      {onChange && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={addSlide} data-testid="deck-add-slide">
            {t("officeDocs.deckAddSlide")}
          </Button>
          {selected && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => addText(selected.slide)}
                data-testid="deck-add-text"
              >
                {t("officeDocs.deckAddText")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => removeElement(selected.slide, selected.index)}
                data-testid="deck-remove-element"
              >
                {t("officeDocs.deckRemoveElement")}
              </Button>
            </>
          )}
          <span className="text-xs text-muted-foreground">
            {selected ? t("officeDocs.deckSelected", { page: selected.slide + 1, type: selEl?.type ?? "?" }) : t("officeDocs.deckClickToEdit")}
          </span>
        </div>
      )}

      <div ref={hostRef} className="space-y-4">
        {slides.map((s, si) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: 幻灯片模型无稳定 id，页序即身份
            key={si}
            className="space-y-1"
          >
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{t("officeDocs.deckPage", { page: si + 1 })}</span>
              {onChange && slides.length > 1 && (
                <Button variant="bare"
                  type="button"
                  className="underline hover:text-foreground"
                  onClick={() => removeSlide(si)}
                  data-testid={`deck-remove-slide-${si}`}
                >
                  {t("officeDocs.deckRemoveSlide")}
                </Button>
              )}
            </div>
            <div
              data-slide-frame={si}
              className="relative w-full overflow-hidden rounded border border-border/60 bg-white"
              style={{ aspectRatio: `${SLIDE_W} / ${SLIDE_H}` }}
              data-testid={`office-deck-slide-${si + 1}`}
            >
              {(s.elements ?? []).map((el, ei) => {
                const isSel = selected?.slide === si && selected.index === ei;
                const style: React.CSSProperties = {
                  position: "absolute",
                  left: pct(el.x, SLIDE_W),
                  top: pct(el.y, SLIDE_H),
                  width: pct(el.w, SLIDE_W),
                  height: pct(el.h, SLIDE_H),
                  cursor: onChange ? "move" : undefined,
                };
                const handlers = onChange
                  ? {
                      onPointerDown: (e: React.PointerEvent) => onPointerDown(e, si, ei),
                      onPointerMove,
                      onPointerUp,
                      onPointerCancel: onPointerUp,
                    }
                  : {};
                if (el.type === "text") {
                  return (
                    <div
                      // biome-ignore lint/suspicious/noArrayIndexKey: 元素无稳定 id，页内序即身份
                      key={ei}
                      style={style}
                      className={`overflow-hidden whitespace-pre-wrap text-[var(--office-fg,var(--foreground))] ${el.bold ? "font-semibold" : ""} ${isSel ? "ring-2 ring-primary" : ""}`}
                      data-testid={`deck-el-${si}-${ei}`}
                      {...handlers}
                    >
                      {onChange && isSel ? (
                        <Input unstyled
                          className="h-full w-full bg-transparent text-sm outline-none"
                          value={el.text ?? ""}
                          onChange={(e) => patchElement(si, ei, { text: e.target.value })}
                          onPointerDown={(e) => e.stopPropagation()}
                          data-testid={`deck-edit-text-${si}-${ei}`}
                        />
                      ) : (
                        <span
                          style={{
                            fontSize: el.fontSize ? `${el.fontSize / 2}px` : undefined,
                            display: "block",
                            textAlign: (el.align as React.CSSProperties["textAlign"]) || undefined,
                          }}
                        >
                          {el.text}
                        </span>
                      )}
                    </div>
                  );
                }
                if (el.type === "image") {
                  return (
                    <img
                      // biome-ignore lint/suspicious/noArrayIndexKey: 元素无稳定 id，页内序即身份
                      key={ei}
                      src={el.path}
                      alt={t("officeDocs.deckPageImage", { page: si + 1, index: ei + 1 })}
                      style={{ ...style, objectFit: "contain" }}
                      data-testid={`deck-el-${si}-${ei}`}
                      {...handlers}
                    />
                  );
                }
                if (el.type === "shape") {
                  return (
                    <div
                      // biome-ignore lint/suspicious/noArrayIndexKey: 元素无稳定 id，页内序即身份
                      key={ei}
                      style={{
                        ...style,
                        background: el.fill ? `#${String(el.fill).replace(/^#/, "")}` : "var(--muted)",
                        borderRadius: el.shape === "ellipse" ? "50%" : undefined,
                      }}
                      data-testid={`deck-el-${si}-${ei}`}
                      {...handlers}
                    />
                  );
                }
                return (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: 元素无稳定 id，页内序即身份
                      key={ei}
                    style={style}
                    className={`flex items-center justify-center border border-dashed border-border text-xs text-muted-foreground ${isSel ? "ring-2 ring-primary" : ""}`}
                    data-testid={`deck-el-${si}-${ei}`}
                    {...handlers}
                  >
                    {el.type || t("officeDocs.unknownElement")}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}