// 智语提案卡（openspec: copilot-per-surface）。副驾/对话里的 zod 提议工具返回
// 一张卡：逐字段列出、确认/取消；确认时用页面同一条 REST（同一身份、同一校
// 验）。卡自己不写库，也不存在服务端提议行——提案就是这条消息的一部分。

import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle, Clock, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { parseZhiyuProposal } from "@/lib/zhiyu-proposal";

type CardState = "pending" | "executing" | "done" | "failed" | "cancelled";

export const ZhiyuProposalCard = memo(function ZhiyuProposalCard({
  block,
}: {
  block: { name: string; state: "done" | "running" | "error"; result?: unknown };
}) {
  const { t } = useTranslation();
  const proposal = useMemo(() => parseZhiyuProposal(block.result), [block.result]);
  const [state, setState] = useState<CardState>("pending");
  const [error, setError] = useState<string | null>(null);

  if (!proposal) {
    return (
      <div data-testid="zhiyu-proposal-pending" className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 animate-spin text-primary" />
          <span>{t("action.pending")}</span>
        </div>
      </div>
    );
  }

  const submitProposal = async () => {
    setState("executing");
    setError(null);
    try {
      const { method, path, body } = proposal.confirm;
      const res = await fetch(path, {
        method,
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `HTTP ${res.status}`);
      }
      setState("done");
      // The card lives inside the copilot IFRAME; the page that owns the room
      // list is the parent document. Same-origin, so dispatch there — a plain
      // window event would only reach the embed and the list would stay stale
      // until a manual reload (observed live 2026-11-29).
      const target = typeof window !== "undefined" && window.parent !== window ? window.parent : window;
      target.dispatchEvent(new CustomEvent("zhiyu:rooms-changed"));
    } catch (e) {
      setState("failed");
      setError((e as Error).message);
    }
  };

  return (
    <div
      data-testid="zhiyu-proposal-card"
      data-state={state}
      className={cn(
        "overflow-hidden rounded-md border bg-card",
        state === "failed" ? "border-destructive" : state === "done" ? "border-success" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{proposal.title}</div>
          <div className="text-xs text-muted-foreground">{proposal.kind}</div>
        </div>
        {state === "done" ? (
          <span className="flex shrink-0 items-center gap-1 text-xs text-success" data-testid="zhiyu-proposal-done">
            <CheckCircle className="h-4 w-4" />
            {t("action.executed")}
          </span>
        ) : state === "failed" ? (
          <span className="flex shrink-0 items-center gap-1 text-xs text-destructive">
            <XCircle className="h-4 w-4" />
            {t("action.failed")}
          </span>
        ) : state === "cancelled" ? (
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            <XCircle className="h-4 w-4" />
            {t("action.rejected")}
          </span>
        ) : null}
      </div>
      <dl className="grid gap-1 px-3 py-2 text-sm">
        {proposal.fields.map((f) => (
          <div key={`${f.label}:${f.value}`} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{f.label}</dt>
            <dd className="min-w-0 truncate text-right">{f.value}</dd>
          </div>
        ))}
      </dl>
      {error ? <p className="px-3 pb-2 text-xs text-destructive">{error}</p> : null}
      {state === "pending" || state === "executing" || state === "failed" ? (
        <div className="flex justify-end gap-2 border-t border-border px-3 py-2">
          <Button size="sm" variant="ghost" disabled={state === "executing"} onClick={() => setState("cancelled")}>
            {t("action.cancel")}
          </Button>
          <Button size="sm" disabled={state === "executing"} onClick={() => void submitProposal()}>
            {state === "executing" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
            {state === "executing" ? t("action.confirming") : t("action.confirm")}
          </Button>
        </div>
      ) : null}
    </div>
  );
});
