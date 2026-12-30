// AlertDeliveryLogSection — 投研订阅告警的投递回执日志（us-inv-alert-delivery-log）。
// 每条触发过的告警：触发时间（triggeredAt）、渠道与投递类型（首投/补投）、
// 投递时间（deliveredAt，失败为 —）、渠道回执状态（receipt.status）与失败原因；
// 重试成功后同一告警追加 kind="redelivery" 的补投记录（redeliveryOf 指向失败回执）。
// 数据来自 /api/investment-research/alerts/delivery-log；空日志显式空态，不造行。

export type AlertDeliveryEntry = {
  schema?: string;
  deliveryId?: string;
  alertId?: string;
  subscriptionId?: string;
  series?: string;
  channel?: string;
  kind?: string;
  attempt?: number;
  redeliveryOf?: string | null;
  triggeredAt?: string | null;
  dispatchedAt?: string | null;
  deliveredAt?: string | null;
  status?: string;
  receipt?: {
    status?: string;
    code?: string | null;
    reason?: string | null;
    retryable?: boolean | null;
    messageId?: string | null;
  };
  failureReason?: string | null;
};

export type AlertDeliveryLogPayload = {
  ok?: boolean;
  schema?: string;
  generatedAt?: string;
  entries?: AlertDeliveryEntry[];
  truncated?: boolean;
};

const show = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : String(v));

export function AlertDeliveryLogSection({ log, zh }: { log: AlertDeliveryLogPayload; zh: boolean }) {
  if (!log || log.ok === false) return null;
  const entries = log.entries ?? [];
  const alertCount = new Set(entries.map((e) => e.alertId).filter(Boolean)).size;

  return (
    <section className="mt-10 border-t border-border pt-8" data-testid="domain-alert-delivery-log">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[1.25rem] font-semibold tracking-[-0.02em]">
            {zh ? "订阅告警投递回执日志" : "Subscription alert delivery receipts"}
          </h2>
          <p className="mt-1 max-w-[70ch] text-[0.86rem] text-muted-foreground">
            {zh
              ? "每条触发过的告警都能查到触发时间、投递时间与渠道回执状态；失败记录保留原因，重试成功后同一告警出现补投记录。"
              : "Every triggered alert shows its trigger time, delivery time and channel receipt status. Failures keep their reason, and a successful retry adds a redelivery row for the same alert."}
          </p>
        </div>
        <span className="font-mono text-[0.68rem] text-muted-foreground" data-testid="alert-delivery-log-meta">
          {zh
            ? `${alertCount} 条告警 · ${entries.length} 条投递记录`
            : `${alertCount} alerts · ${entries.length} deliveries`}
          {log.generatedAt ? ` · ${log.generatedAt}` : ""}
        </span>
      </div>

      {entries.length === 0 ? (
        <p className="text-[0.88rem] text-muted-foreground" data-testid="alert-delivery-log-empty">
          {zh ? "还没有触发过的告警投递记录。" : "No triggered alert deliveries yet."}
        </p>
      ) : (
        <ul className="grid gap-2">
          {entries.map((e, i) => {
            const failed = e.status === "failed" || e.receipt?.status === "failed";
            const redelivery = e.kind === "redelivery";
            const statusText = failed ? (zh ? "失败" : "failed") : e.status === "delivered" ? (zh ? "已送达" : "delivered") : show(e.status);
            return (
              <li
                key={e.deliveryId ?? `${e.alertId ?? "alert"}-${e.channel ?? "ch"}-${e.attempt ?? i}`}
                className="rounded-lg border border-border px-3 py-2"
                data-testid={`alert-delivery-entry-${e.deliveryId ?? i}`}
              >
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-[0.92rem] font-medium">{show(e.series)}</span>
                  <span className="font-mono text-[0.68rem] text-muted-foreground">
                    {show(e.alertId)} · {show(e.subscriptionId)}
                  </span>
                  <span className="rounded-full border border-border px-1.5 py-0.5 font-mono text-[0.62rem] text-muted-foreground">
                    {show(e.channel)}
                  </span>
                  {redelivery ? (
                    <span className="rounded-full border border-primary px-1.5 py-0.5 font-mono text-[0.62rem] text-primary">
                      {zh ? "补投" : "redelivery"}
                    </span>
                  ) : null}
                  <span
                    className={`ml-auto rounded-full border px-1.5 py-0.5 font-mono text-[0.62rem] ${
                      failed ? "border-destructive/60 text-destructive" : "border-primary text-primary"
                    }`}
                    data-testid="alert-delivery-receipt-status"
                  >
                    {statusText}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[0.68rem] text-muted-foreground">
                  <span data-testid="alert-delivery-triggered-at">
                    {zh ? "触发" : "triggered"} {show(e.triggeredAt)}
                  </span>
                  <span data-testid="alert-delivery-delivered-at">
                    {zh ? "投递" : "delivered"} {show(e.deliveredAt)}
                  </span>
                  <span>
                    {zh ? "回执" : "receipt"} {show(e.receipt?.status)}
                    {e.receipt?.code ? ` · ${e.receipt.code}` : ""}
                  </span>
                  {e.attempt ? <span>#{e.attempt}</span> : null}
                  {redelivery && e.redeliveryOf ? (
                    <span data-testid="alert-delivery-redelivery-of">
                      {zh ? "补投自" : "redelivery of"} {e.redeliveryOf}
                    </span>
                  ) : null}
                </div>
                {failed && (e.failureReason || e.receipt?.reason) ? (
                  <p className="mt-1 text-[0.8rem] text-destructive" data-testid="alert-delivery-failure-reason">
                    {zh ? "失败原因" : "failure reason"}：{e.failureReason || e.receipt?.reason}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
