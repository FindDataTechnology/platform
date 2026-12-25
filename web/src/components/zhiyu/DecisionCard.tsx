// web/src/components/zhiyu/DecisionCard.tsx
//
// 决策卡（openspec: render-room-decisions-by-shape）。
//
// 为什么单独一个组件：房间页已 1200 行，而这里要处理「三形状 × 待决/已决 × 错误态」
// 四种组合。塞在页面里只会让那个文件更难读。
//
// 关键纪律：形状由 `schema` 决定，**不是猜的**。schema 缺失时退化为 approve —
// 与后端 `schemaFromInterrupt` 的退化规则一致，两边不会各说一套。

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export type DecisionSchema =
  | { kind: "approve"; approve: string[] }
  | { kind: "choice"; options: Array<string | { value?: string; label?: string }>; multiple: boolean; min: number; max: number }
  | { kind: "text"; minLength: number; maxLength: number };

export interface DecisionCardProps {
  /** 提议方声明的形状；缺失/未知时按 approve 渲染（与后端一致）。 */
  schema?: DecisionSchema | null;
  /** 待决文案（通常是 row.content）。 */
  prompt: string;
  /** 已决时人的答案；有它就不再显示控件。 */
  answer?: unknown;
  busy?: boolean;
  error?: string | null;
  onAnswer: (answer: unknown) => void;
  seq: number;
}

const optLabel = (o: string | { value?: string; label?: string }): string =>
  typeof o === "string" ? o : o.label ?? o.value ?? "";
const optValue = (o: string | { value?: string; label?: string }): string =>
  typeof o === "string" ? o : o.value ?? o.label ?? "";

/** 已决时把答案显示成人话。老数据（无 answer）退化为 approve 的两个标签。 */
function answerText(answer: unknown, sep = "、"): string {
  if (answer === undefined || answer === null) return "";
  if (typeof answer === "string") return answer;
  if (Array.isArray(answer)) return answer.map(String).join(sep);
  const a = answer as { values?: unknown[]; text?: string; value?: unknown };
  if (Array.isArray(a.values)) return a.values.map(String).join(sep);
  if (typeof a.text === "string") return a.text;
  if (a.value !== undefined) return String(a.value);
  return JSON.stringify(answer);
}

export function DecisionCard({ schema, prompt, answer, busy, error, onAnswer, seq }: DecisionCardProps) {
  const { t } = useTranslation();
  const shape = schema ?? { kind: "approve" as const, approve: [t("zhiyuDecision.approve"), t("zhiyuDecision.reject")] };
  const settled = answer !== undefined && answer !== null;
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState("");

  const head = (
    <div className="text-foreground" data-testid={`zy-decision-prompt-${seq}`}>
      {prompt}
    </div>
  );

  if (settled) {
    return (
      <div className="my-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs" data-testid={`zy-decision-${seq}`}>
        {head}
        <div className="mt-1 text-muted-foreground" data-testid={`zy-decision-answer-${seq}`}>
          {answerText(answer, t("zhiyuDecision.listSep"))}
        </div>
      </div>
    );
  }

  // ── approve：零视觉变化（与旧卡片同尺寸、同 testid）────────────────────
  if (shape.kind === "approve") {
    const [yes, no] = shape.approve;
    return (
      <div className="my-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs" data-testid={`zy-decision-${seq}`}>
        {head}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Button size="sm" className="h-7 px-2 text-xs" disabled={busy}
            data-testid={`zy-approve-${seq}`} onClick={() => onAnswer(yes)}>{yes}</Button>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy}
            data-testid={`zy-reject-${seq}`} onClick={() => onAnswer(no)}>{no}</Button>
          {error && <span className="text-status-failed" data-testid={`zy-decision-error-${seq}`}>{error}</span>}
        </div>
      </div>
    );
  }

  // ── choice ────────────────────────────────────────────────────────────
  if (shape.kind === "choice") {
    const opts = shape.options.map((o) => ({ label: optLabel(o), value: optValue(o) }));
    const toggle = (v: string) => {
      if (!shape.multiple) { setPicked([v]); return; }
      setPicked((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]));
    };
    const tooFew = picked.length < shape.min;
    const atMax = shape.multiple && picked.length >= shape.max;
    return (
      <div className="my-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs" data-testid={`zy-decision-${seq}`}>
        {head}
        <div className="mt-1.5 space-y-1" role={shape.multiple ? "group" : "radiogroup"}>
          {opts.map((o) => {
            const on = picked.includes(o.value);
            const disabled = busy || (atMax && !on);
            return (
              <Button variant="bare"
                key={o.value}
                type="button"
                role={shape.multiple ? "checkbox" : "radio"}
                aria-checked={on}
                disabled={disabled}
                onClick={() => toggle(o.value)}
                className={`flex w-full items-center gap-2 rounded border px-2 py-1 text-left ${on ? "border-primary bg-primary/10" : "border-border/60"} ${disabled ? "opacity-50" : ""}`}
                data-testid={`zy-choice-${seq}-${o.value}`}
              >
                <span aria-hidden="true">{on ? "◉" : "○"}</span>
                <span>{o.label}</span>
              </Button>
            );
          })}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Button size="sm" className="h-7 px-2 text-xs" disabled={busy || tooFew}
            data-testid={`zy-choice-submit-${seq}`}
            onClick={() => onAnswer({ kind: "choice", values: picked })}>
            {t("zhiyuDecision.submit")}
          </Button>
          <span className="text-muted-foreground">
            {shape.multiple
              ? `${picked.length === 1 ? t("zhiyuDecision.pickedOne") : t("zhiyuDecision.pickedMany", { count: picked.length })}${shape.min > 1 ? t("zhiyuDecision.atLeast", { min: shape.min }) : ""}`
              : t("zhiyuDecision.pickOne")}
          </span>
          {error && <span className="text-status-failed" data-testid={`zy-decision-error-${seq}`}>{error}</span>}
        </div>
      </div>
    );
  }

  // ── text ──────────────────────────────────────────────────────────────
  const tooShort = text.trim().length < shape.minLength;
  const tooLong = text.trim().length > shape.maxLength;
  return (
    <div className="my-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs" data-testid={`zy-decision-${seq}`}>
      {head}
      <Textarea unstyled
        className="mt-1.5 w-full rounded border border-border/60 bg-background px-2 py-1 text-xs"
        rows={2}
        value={text}
        maxLength={shape.maxLength}
        onChange={(e) => setText(e.target.value)}
        data-testid={`zy-text-${seq}`}
      />
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-7 px-2 text-xs" disabled={busy || tooShort || tooLong}
          data-testid={`zy-text-submit-${seq}`}
          onClick={() => onAnswer({ kind: "text", text: text.trim() })}>
          {t("zhiyuDecision.submit")}
        </Button>
        <span className={tooLong ? "text-status-failed" : "text-muted-foreground"} data-testid={`zy-text-count-${seq}`}>
          {text.trim().length} / {shape.maxLength}
          {shape.minLength > 0 ? t("zhiyuDecision.minHint", { min: shape.minLength }) : ""}
        </span>
        {error && <span className="text-status-failed" data-testid={`zy-decision-error-${seq}`}>{error}</span>}
      </div>
    </div>
  );
}