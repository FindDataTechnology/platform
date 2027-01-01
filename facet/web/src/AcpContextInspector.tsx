import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  EyeOff,
  FileJson,
  FileText,
  Info,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { lt, ltFmt } from "./local-i18n";
import {
  getAcpContextMarkdown,
  getAcpContextSnapshot,
  type AcpContextRuleRef,
  type AcpContextSection,
  type AcpContextSnapshot,
  type AcpContextTurnSnapshot,
} from "./lib/acp-chat-client";

export interface AcpContextInspectorProps {
  sessionId: string | null;
  sessionTitle?: string;
  /** Bump to force a refresh (e.g. when a turn completes). */
  refreshKey?: string | number;
  onNotice?: (message: string | null) => void;
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message?: unknown }).message ?? err);
  return String(err);
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatChars(chars: number | null | undefined): string {
  if (chars === null || chars === undefined || !Number.isFinite(chars)) return "—";
  return ltFmt("{{0}} 字符", [chars.toLocaleString("en-US")]);
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function shortHash(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 12)}…` : value;
}

function formatCostValue(cost: unknown): string | null {
  if (cost === null || cost === undefined) return null;
  if (typeof cost === "number") return String(cost);
  if (typeof cost === "string") return cost;
  if (typeof cost === "object") {
    const record = cost as Record<string, unknown>;
    if (typeof record.unavailable === "boolean" && record.unavailable) return lt("未上报");
    if (record.amount !== undefined || record.total !== undefined) {
      const amount = record.amount ?? record.total;
      const currency = typeof record.currency === "string" ? record.currency : "";
      return `${String(amount)}${currency ? ` ${currency}` : ""}`;
    }
  }
  try {
    return JSON.stringify(cost);
  } catch {
    return null;
  }
}

function absoluteUrl(path: string | null | undefined): string {
  if (!path) return "";
  try {
    return new URL(path, window.location.origin).toString();
  } catch {
    return path;
  }
}

function ruleLine(rule: AcpContextRuleRef): string {
  const title = rule.title || rule.path || rule.publicationId || lt("未命名规则");
  const suffix = [rule.path && rule.title ? rule.path : null, rule.chars ? ltFmt("{{0}} 字符", [rule.chars]) : null]
    .filter(Boolean)
    .join(" · ");
  return suffix ? ltFmt("{{0}}（{{1}}）", [title, suffix]) : title;
}

function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

function formatSharePercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value <= 0) return "0%";
  if (value < 0.1) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

type ContextStatRow = {
  key: string;
  label: string;
  sublabel: string;
  tokens: number | null;
  approx: boolean;
  sharePct: number | null;
  dotClass: string;
  testId: string;
};

type ContextBarSegment = {
  key: string;
  label: string;
  tokens: number;
  widthPct: number;
  colorClass: string;
  testId: string;
};

function buildContextStatsView(snapshot: AcpContextSnapshot) {
  const cw = snapshot.contextWindow;
  const bd = cw.breakdown;
  const facets = bd.facets ?? null;
  const rawUsed = cw.usedTokens ?? (typeof cw.usage?.used === "number" ? cw.usage.used : null);
  const rawSize = cw.sizeTokens ?? (typeof cw.usage?.size === "number" ? cw.usage.size : null);
  const measured =
    rawUsed !== null && Number.isFinite(rawUsed) && rawSize !== null && Number.isFinite(rawSize) && rawSize > 0;
  const usedTokens = measured ? rawUsed : null;
  const sizeTokens = measured ? rawSize : null;
  let percent = cw.percent ?? null;
  if (percent === null && usedTokens !== null && sizeTokens !== null) {
    percent = Math.max(0, Math.min(100, Math.round((usedTokens / sizeTokens) * 100)));
  }
  const level = cw.level ?? (percent === null ? null : percent >= 90 ? "danger" : percent >= 75 ? "warn" : "normal");
  const freeTokens =
    usedTokens !== null && sizeTokens !== null ? Math.max(0, sizeTokens - usedTokens) : null;
  const overTokens =
    usedTokens !== null && sizeTokens !== null ? Math.max(0, usedTokens - sizeTokens) : null;
  const captured = Boolean(bd.captured ?? facets?.captured ?? false);
  const hasTurn = Boolean(snapshot.latestPrompt);
  const rulesTokens = captured ? facets?.rules?.estimatedTokens ?? 0 : null;
  const userTokens = facets?.user?.estimatedTokens ?? null;
  const extraTokens = captured ? facets?.attachmentsMentions?.estimatedTokens ?? 0 : null;
  const rawVisible = (rulesTokens ?? 0) + (userTokens ?? 0) + (extraTokens ?? 0);
  const residualTokens =
    facets?.unattributedTokens ?? (usedTokens !== null ? Math.max(0, usedTokens - rawVisible) : null);
  const normalized = Boolean(measured && usedTokens !== null && rawVisible > usedTokens && rawVisible > 0);
  const scale = normalized && usedTokens !== null ? usedTokens / rawVisible : 1;
  const barRules = measured ? (rulesTokens ?? 0) * scale : rulesTokens ?? 0;
  const barUser = measured ? (userTokens ?? 0) * scale : userTokens ?? 0;
  const barExtra = measured ? (extraTokens ?? 0) * scale : extraTokens ?? 0;
  const barResidual = measured ? (normalized ? 0 : residualTokens ?? 0) : 0;
  // Only a Harness-reported used/size pair is a real window gauge. Without it,
  // normalizing Facet's visible estimate against itself would paint a full bar
  // next to the 75%/90% markers and read like 100% context usage.
  const barCapacity = measured && usedTokens !== null && sizeTokens !== null
    ? Math.max(sizeTokens, usedTokens, 1)
    : Math.max(rawVisible, 1);

  const segments: ContextBarSegment[] = [];
  const addSegment = (key: string, label: string, tokens: number, colorClass: string, testId: string) => {
    if (tokens <= 0) return;
    segments.push({
      key,
      label,
      tokens,
      widthPct: Math.max(0, Math.min(100, (tokens / barCapacity) * 100)),
      colorClass,
      testId,
    });
  };
  addSegment("rules", lt("规则注入"), barRules, "bg-sky-500", "acp-context-bar-rules");
  addSegment("user", lt("用户消息"), barUser, "bg-emerald-500", "acp-context-bar-user");
  addSegment("attachments", lt("@ 提及 / 附件"), barExtra, "bg-violet-500", "acp-context-bar-attachments");
  if (measured) {
    addSegment("residual", lt("未细分"), barResidual, "bg-amber-500", "acp-context-bar-residual");
    addSegment("free", lt("空闲"), freeTokens ?? 0, "bg-muted-foreground/25", "acp-context-bar-free");
  }

  const shareOfWindow = (tokens: number | null): number | null =>
    tokens !== null && measured && sizeTokens !== null && sizeTokens > 0 ? (tokens / sizeTokens) * 100 : null;

  const rows: ContextStatRow[] = [
    {
      key: "rules",
      label: lt("规则注入"),
      sublabel: !hasTurn
        ? lt("尚未发送回合")
        : captured
          ? ltFmt("{{0}} · Facet 已发布规则", [formatBytes(facets?.rules?.bytes)])
          : lt("旧回合未记录规则注入明细"),
      tokens: rulesTokens,
      approx: true,
      sharePct: shareOfWindow(rulesTokens),
      dotClass: "bg-sky-500",
      testId: "acp-context-stat-rules",
    },
    {
      key: "user",
      label: lt("用户消息"),
      sublabel: !hasTurn ? lt("尚未发送回合") : ltFmt("{{0}} · 用户输入", [formatBytes(facets?.user?.bytes)]),
      tokens: userTokens,
      approx: true,
      sharePct: shareOfWindow(userTokens),
      dotClass: "bg-emerald-500",
      testId: "acp-context-stat-user",
    },
    {
      key: "attachments",
      label: lt("@ 提及 / 附件"),
      sublabel: !hasTurn
        ? lt("尚未发送回合")
        : captured
          ? ltFmt("{{0}} · {{1}} 个额外 content block", [formatBytes(facets?.attachmentsMentions?.bytes), facets?.attachmentsMentions?.blocks ?? 0])
          : lt("旧回合未记录附件 / @ 提及明细"),
      tokens: extraTokens,
      approx: true,
      sharePct: shareOfWindow(extraTokens),
      dotClass: "bg-violet-500",
      testId: "acp-context-stat-attachments",
    },
    {
      key: "residual",
      label: lt("Harness 内部 / 历史 / 工具 / 缓存"),
      sublabel: !hasTurn
        ? lt("等待 Harness 上报 used / size")
        : captured
          ? lt("未细分 · ACP 不暴露 Harness 内部细目")
          : lt("未细分 · 含旧回合规则/附件 + Harness 内部 / 历史 / 工具 / 缓存"),
      tokens: residualTokens,
      approx: true,
      sharePct: shareOfWindow(residualTokens),
      dotClass: "bg-amber-500",
      testId: "acp-context-stat-residual",
    },
    {
      key: "free",
      label: lt("空闲"),
      sublabel: lt("剩余可用窗口"),
      tokens: freeTokens,
      approx: false,
      sharePct: shareOfWindow(freeTokens),
      dotClass: "bg-muted-foreground/40",
      testId: "acp-context-stat-free",
    },
  ];

  const harnessTitle =
    snapshot.harness.agentInfo?.title || snapshot.harness.label || snapshot.harness.id || "Harness";
  const modelBits = [snapshot.session.model, snapshot.session.effort].filter(Boolean).join(" · ");
  const costText = formatCostValue(bd.cost ?? cw.usage?.cost);
  const updatedAt = bd.updatedAt ?? cw.usage?.updatedAt ?? null;
  const knownPromptBytes = bd.knownPromptBytes ?? null;
  const knownPromptTokens =
    bd.knownPromptEstimatedTokens ?? snapshot.latestPrompt?.totals?.estimatedTokens ?? null;
  const mediaBlocks = bd.mediaBlocks ?? facets?.mediaBlocks ?? 0;
  const diagnostics = Array.isArray(cw.diagnostics) ? cw.diagnostics : [];
  const estimateMethod = bd.estimateMethod ?? facets?.estimateMethod ?? "";
  const note = bd.note ?? "";

  return {
    measured,
    usedTokens,
    sizeTokens,
    percent,
    level,
    freeTokens,
    overTokens,
    captured,
    hasTurn,
    normalized,
    visibleTotal: rawVisible,
    hasVisibleEstimate: !measured && rawVisible > 0,
    segments,
    rows,
    harnessTitle,
    modelBits,
    costText,
    updatedAt,
    knownPromptBytes,
    knownPromptTokens,
    mediaBlocks,
    diagnostics,
    estimateMethod,
    note,
    promptBlocks: snapshot.latestPrompt?.totals?.blocks ?? null,
  };
}

function ContextStatsSection({ snapshot }: { snapshot: AcpContextSnapshot }) {
  const view = buildContextStatsView(snapshot);
  const severityClass = (severity: string) =>
    severity === "danger"
      ? "border-destructive/40 bg-destructive/5 text-destructive"
      : severity === "warn"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
        : "border-border/70 bg-muted/30 text-muted-foreground";

  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-background p-3"
      data-testid="acp-context-stats"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-foreground">{lt("上下文统计")}</div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {lt("实测窗口占用 + Facet 可见贡献粗估 + 未细分区间；按类别拆分并明确标注 ACP 可见边界。")}
          </div>
        </div>
        <span className="shrink-0 rounded-full border border-border bg-card px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {view.measured ? lt("Harness 上报") : lt("等待上报")}
        </span>
      </div>

      <div className="rounded-lg border border-border/70 bg-card p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span
              className={`shrink-0 whitespace-nowrap text-2xl font-semibold tabular-nums ${
                view.level === "danger"
                  ? "text-destructive"
                  : view.level === "warn"
                    ? "text-amber-700 dark:text-amber-400"
                    : "text-foreground"
              }`}
              data-testid="acp-context-stats-percent"
            >
              {view.percent !== null ? `${view.percent}%` : lt("未上报")}
            </span>
            <div className="text-[11px] text-muted-foreground">
              <div className="font-mono text-foreground" data-testid="acp-context-stats-tokens">
                {view.usedTokens !== null && view.sizeTokens !== null
                  ? `${formatTokens(view.usedTokens)} / ${formatTokens(view.sizeTokens)} tokens`
                  : lt("等待 Harness usage_update")}
              </div>
              <div data-testid="acp-context-stats-free">
                {view.measured && view.freeTokens !== null && view.sizeTokens !== null
                  ? ltFmt("空闲 {{0}} tok ({{1}})", [formatTokens(view.freeTokens), formatSharePercent((view.freeTokens / view.sizeTokens) * 100)])
                  : lt("尚未收到 used / size")}
                {view.overTokens ? ltFmt(" · 超出上限 {{0}} tok", [formatTokens(view.overTokens)]) : ""}
              </div>
            </div>
          </div>
          <div className="text-right text-[10px] leading-relaxed text-muted-foreground">
            <div className="font-mono text-foreground">
              {view.harnessTitle}
              {view.modelBits ? ` · ${view.modelBits}` : ""}
            </div>
            {view.costText ? <div>{lt("费用")} {view.costText}</div> : null}
            {view.updatedAt ? <div>{lt("统计更新")} {formatWhen(view.updatedAt)}</div> : null}
          </div>
        </div>

        {view.measured ? (
          <div className="relative mt-3">
            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
              data-testid="acp-context-stats-bar"
              role="img"
              aria-label="Context window usage breakdown"
            >
              {view.segments.map((segment) => (
                <div
                  key={segment.key}
                  className={`h-full min-w-[2px] ${segment.colorClass}`}
                  style={{ width: `${segment.widthPct}%` }}
                  title={`${segment.label} ${formatTokens(segment.tokens)} tok`}
                  data-testid={segment.testId}
                />
              ))}
            </div>
            <div className="pointer-events-none absolute inset-y-0 left-[75%] w-px bg-amber-700/70" title={lt("75% 警告阈值")} />
            <div className="pointer-events-none absolute inset-y-0 left-[90%] w-px bg-destructive/80" title={lt("90% 危险阈值")} />
            <div className="mt-1 flex items-center justify-between text-[9px] tabular-nums text-muted-foreground">
              <span>0</span>
              <span className="inline-flex items-center gap-2">
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <span className="inline-block h-2 w-px bg-amber-700/70" aria-hidden />
                  {lt("75% 警告")}
                </span>
                <span className="inline-flex items-center gap-1 text-destructive">
                  <span className="inline-block h-2 w-px bg-destructive/80" aria-hidden />
                  {lt("90% 危险")}
                </span>
              </span>
              <span>100%</span>
            </div>
          </div>
        ) : (
          <div className="mt-3" data-testid="acp-context-stats-unmeasured">
            {view.hasVisibleEstimate ? (
              <>
                <div
                  className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
                  data-testid="acp-context-stats-visible-bar"
                  role="img"
                  aria-label="Facet visible prompt estimate composition (not context-window usage)"
                >
                  {view.segments.map((segment) => (
                    <div
                      key={segment.key}
                      className={`h-full min-w-[2px] ${segment.colorClass}`}
                      style={{ width: `${segment.widthPct}%` }}
                      title={`${segment.label} ≈ ${formatTokens(segment.tokens)} tok`}
                      data-testid={segment.testId}
                    />
                  ))}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-muted-foreground">
                  <span>{lt("Facet 可见 Prompt 粗估构成 · 非窗口占比")}</span>
                  <span className="shrink-0 font-mono tabular-nums">≈ {formatTokens(view.visibleTotal)} tok</span>
                </div>
              </>
            ) : (
              <div
                className="flex min-h-8 items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-center text-[10px] text-muted-foreground"
                data-testid="acp-context-stats-unreported-bar"
              >
                {lt("等待 Harness 上报窗口占用（used / size），暂不绘制占比条")}
              </div>
            )}
          </div>
        )}

        <div className="mt-2 divide-y divide-border/60">
          {view.rows.map((row) => (
            <div key={row.key} className="flex items-center gap-2 py-1.5" data-testid={row.testId}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${row.dotClass}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-foreground">{row.label}</div>
                <div className="truncate text-[10px] text-muted-foreground" title={row.sublabel}>
                  {row.sublabel}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-[11px] tabular-nums text-foreground">
                  {row.tokens === null ? "—" : `${row.approx ? "≈ " : ""}${formatTokens(row.tokens)} tok`}
                </div>
                <div className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {row.sharePct === null ? "—" : `${row.approx ? "≈ " : ""}${formatSharePercent(row.sharePct)}`}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
          <span data-testid="acp-context-stats-prompt-total">
            {lt("本轮 Facet 发送：")}{formatBytes(view.knownPromptBytes)}
            {view.knownPromptTokens !== null ? ` · ≈ ${formatTokens(view.knownPromptTokens)} tok` : ""}
            {view.promptBlocks !== null ? ` · ${view.promptBlocks} blocks` : ""}
          </span>
          {view.normalized ? (
            <span className="text-amber-700 dark:text-amber-400">{lt("可见粗估已超过 used，条形图按 used 归一显示")}</span>
          ) : null}
          {view.mediaBlocks > 0 ? (
            <span>{lt("图片/音频")} {view.mediaBlocks} {lt("个，未计入可见粗估")}</span>
          ) : null}
        </div>

        <div
          className="mt-2 flex items-start gap-1.5 rounded-md bg-muted/50 px-2 py-1.5 text-[10px] leading-relaxed text-muted-foreground"
          data-testid="acp-context-not-visible"
        >
          <EyeOff className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
          <div className="min-w-0 space-y-1">
            <div>{view.note}</div>
            {view.estimateMethod ? (
              <details className="text-[10px]">
                <summary className="cursor-pointer font-medium text-foreground/80">{lt("统计口径")}</summary>
                <div className="mt-1 space-y-0.5">
                  <div>{lt("粗估方法：")}{view.estimateMethod}</div>
                  <div>
                    {lt("实测 used / size 由 Harness 通过 ACP usage_update 主动上报；Facet 只记录自己实际发出的 Prompt，未细分部分不猜测、不伪造。")}
                  </div>
                </div>
              </details>
            ) : null}
          </div>
        </div>
      </div>

      {view.diagnostics.length > 0 ? (
        <div className="space-y-1.5" data-testid="acp-context-diagnostics">
          <div className="text-[11px] font-semibold text-foreground">{lt("诊断建议（")}{view.diagnostics.length}{lt("）")}</div>
          {view.diagnostics.map((item) => (
            <div
              key={`${item.code}-${item.message}`}
              className={`flex items-start gap-1.5 rounded-lg border px-2 py-1.5 text-[10px] leading-relaxed ${severityClass(item.severity)}`}
              data-testid={`acp-context-diagnostic-${item.code}`}
            >
              {item.severity === "info" ? (
                <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              ) : (
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              )}
              <span className="min-w-0 break-words">{item.message}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function CopyButton({
  label,
  copied,
  onClick,
  testId,
}: {
  label: string;
  copied: boolean;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[11px] text-foreground transition-colors hover:bg-muted"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-600" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
      {label}
    </button>
  );
}

function SectionBlock({ section }: { section: AcpContextSection }) {
  const [open, setOpen] = useState(true);
  const hasText = typeof section.text === "string" && section.text.length > 0;
  const blocks = Array.isArray(section.blocks) ? section.blocks : [];
  const empty = section.empty === true && !hasText && blocks.length === 0;
  const badge =
    section.id === "rules"
      ? empty
        ? lt("未注入")
        : section.captured === false
          ? lt("旧回合仅计数")
          : lt("已注入")
      : section.id === "user"
        ? lt("用户原文")
        : blocks.length > 0
          ? ltFmt("{{0}} 个 content block", [blocks.length])
          : empty
            ? lt("无")
            : "content blocks";

  return (
    <div
      className="rounded-lg border border-border/80 bg-card"
      data-testid={`acp-context-section-${section.id}`}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">{section.label}</span>
        <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {badge}
        </span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {formatBytes(section.bytes)} · {formatChars(section.chars)}
          {typeof section.estimatedTokens === "number" ? ` · ≈${formatTokens(section.estimatedTokens)} tok` : ""}
        </span>
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border/60 px-2.5 py-2">
          {section.note ? (
            <div className="rounded-md bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
              {section.note}
            </div>
          ) : null}
          {hasText ? (
            <pre
              className="max-h-[260px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-foreground"
              data-testid={`acp-context-text-${section.id}`}
            >
              {section.text}
            </pre>
          ) : null}
          {section.truncated ? (
            <div className="text-[10px] text-muted-foreground">
              {lt("快照仅保留前一部分文本预览（完整字节数见上方）；完整内容由 Harness 自身持有。")}
            </div>
          ) : null}
          {blocks.length > 0 ? (
            <div className="space-y-1.5">
              {blocks.map((block) => (
                <div key={`${block.type}-${block.uri ?? block.mimeType ?? ""}-${block.chars ?? 0}-${block.text?.slice(0, 24) ?? ""}`} className="rounded-md border border-border/60 bg-background p-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      {block.type}
                    </span>
                    <span>{formatBytes(block.bytes)}</span>
                    <span>{formatChars(block.chars)}</span>
                    {typeof block.estimatedTokens === "number" ? (
                      <span>≈{formatTokens(block.estimatedTokens)} tok</span>
                    ) : null}
                    {block.mimeType ? <span className="font-mono">{block.mimeType}</span> : null}
                    {block.uri ? <span className="truncate font-mono">{block.uri}</span> : null}
                  </div>
                  {block.note ? <div className="mt-1 text-[10px] text-muted-foreground">{block.note}</div> : null}
                  {typeof block.text === "string" && block.text.length > 0 ? (
                    <pre className="mt-1.5 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-1.5 font-mono text-[10px] leading-relaxed">
                      {block.text}
                    </pre>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          {empty && !section.note ? (
            <div className="text-[11px] text-muted-foreground">{lt("本轮未包含该部分内容。")}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AcpContextInspector({ sessionId, sessionTitle, refreshKey, onNotice }: AcpContextInspectorProps) {
  const [snapshot, setSnapshot] = useState<AcpContextSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestSeq = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!sessionId) {
        setSnapshot(null);
        setError(null);
        setLoading(false);
        return;
      }
      const seq = ++requestSeq.current;
      if (opts.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const next = await getAcpContextSnapshot(sessionId);
        if (seq !== requestSeq.current || !mountedRef.current) return;
        setSnapshot(next);
        setSelectedTurnId((current) => {
          if (current && next.turns.some((turn) => turn.id === current)) return current;
          return next.turns.at(-1)?.id ?? null;
        });
      } catch (err) {
        if (seq !== requestSeq.current || !mountedRef.current) return;
        setError(errorMessage(err));
      } finally {
        if (seq === requestSeq.current && mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [sessionId],
  );

  // Reset selection when switching sessions.
  useEffect(() => {
    void sessionId;
    setSelectedTurnId(null);
    setSnapshot(null);
    setError(null);
  }, [sessionId]);

  useEffect(() => {
    void refreshKey;
    void refreshNonce;
    void load();
  }, [load, refreshKey, refreshNonce]);

  const copy = useCallback(
    async (key: string, text: string, successMessage: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        onNotice?.(successMessage);
      } catch (err) {
        onNotice?.(ltFmt("复制失败：{{0}}", [errorMessage(err)]));
      }
    },
    [onNotice],
  );

  const selectedTurn: AcpContextTurnSnapshot | null = useMemo(() => {
    if (!snapshot) return null;
    if (selectedTurnId) {
      const found = snapshot.turns.find((turn) => turn.id === selectedTurnId);
      if (found) return found;
    }
    return snapshot.turns.at(-1) ?? null;
  }, [snapshot, selectedTurnId]);

  const copyJson = () => {
    if (!snapshot) return;
    void copy("json", JSON.stringify(snapshot, null, 2), lt("已复制 Context JSON 快照"));
  };
  const copyMarkdownText = async () => {
    if (!sessionId) return;
    try {
      const md = await getAcpContextMarkdown(sessionId);
      await copy("markdown", md, lt("已复制 Context Markdown 快照"));
    } catch (err) {
      onNotice?.(ltFmt("读取 Markdown 失败：{{0}}", [errorMessage(err)]));
    }
  };
  const copyLink = (key: "json-url" | "markdown-url", url: string) => {
    if (!url) return;
    void copy(key, url, ltFmt("已复制 {{0}} 读取地址", [key === "json-url" ? "JSON" : "Markdown"]));
  };

  if (!sessionId) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
        data-testid="acp-context-inspector-empty"
      >
        <Braces className="h-5 w-5 opacity-60" aria-hidden />
        <div className="font-medium text-foreground">{lt("Context 检查器")}</div>
        <div className="max-w-[280px] leading-relaxed">
          {lt("选择或创建一个会话后，这里会展示 Facet 实际发给 Harness 的 Prompt、逐轮上下文、Harness 申报能力与 Token 用量。")}
        </div>
      </div>
    );
  }

  const manifest = selectedTurn?.manifest ?? null;
  const jsonUrl = absoluteUrl(snapshot?.links.json);
  const markdownUrl = absoluteUrl(snapshot?.links.markdown);
  const percent = snapshot?.contextWindow.percent ?? null;
  const level = snapshot?.contextWindow.level ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="acp-context-inspector">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/70 bg-muted/20 px-4 py-2 text-[10px] text-muted-foreground">
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <Braces className="h-3.5 w-3.5 text-primary" aria-hidden />
          {sessionTitle || snapshot?.session.title || lt("当前会话")}
        </span>
        {snapshot ? (
          <>
            <span className="rounded-full border border-border px-1.5 py-0.5 font-mono">{snapshot.session.harness}</span>
            <span className="rounded-full border border-border px-1.5 py-0.5">
              {snapshot.session.turnCount} {lt("轮 ·")} {snapshot.generatedAt ? formatWhen(snapshot.generatedAt) : "—"}
            </span>
            {percent !== null ? (
              <span
                className={`rounded-full border px-1.5 py-0.5 font-semibold tabular-nums ${
                  level === "danger"
                    ? "border-destructive/50 bg-destructive/10 text-destructive"
                    : level === "warn"
                      ? "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                      : "border-border"
                }`}
              >
                {percent}{lt("% 上下文")}
              </span>
            ) : null}
          </>
        ) : null}
        <button
          type="button"
          onClick={() => setRefreshNonce((n) => n + 1)}
          disabled={refreshing || loading}
          className="ml-auto inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-1.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          data-testid="acp-context-inspector-refresh"
          title={lt("重新读取 Context 快照")}
        >
          <RefreshCw className={`h-3 w-3 ${refreshing || loading ? "animate-spin" : ""}`} aria-hidden />
          {lt("刷新")}
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-xs" data-testid="acp-context-inspector-scroll">
        {error ? (
          <div
            className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-[11px] text-destructive"
            role="alert"
            data-testid="acp-context-inspector-error"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="font-medium">{lt("读取 Context 快照失败")}</div>
              <div className="break-words">{error}</div>
              <button
                type="button"
                onClick={() => void load({ silent: true })}
                className="underline underline-offset-2"
              >
                {lt("重试")}
              </button>
            </div>
          </div>
        ) : null}

        {loading && !snapshot ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {lt("正在读取 Context 快照…")}
          </div>
        ) : null}

        {snapshot ? (
          <>
            {/* Context statistics dashboard: measured usage + visible estimate + residual */}
            <ContextStatsSection snapshot={snapshot} />

            {/* Agent-readable endpoints */}
            <section className="rounded-xl border border-primary/30 bg-primary/5 p-3" data-testid="acp-context-agent-links">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Braces className="h-3.5 w-3.5 text-primary" aria-hidden />
                    {lt("智能体可读出口")}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {lt("同一份 Context 快照同时提供 JSON 与 Markdown。智能体可直接读取这些地址做上下文调试；本地 loopback 复用当前 Facet 身份，远端访问需登录。")}
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-primary/30 bg-background px-1.5 py-0.5 text-[10px] text-primary">
                  v{snapshot.schemaVersion}
                </span>
              </div>
              <div className="mt-2.5 space-y-1.5">
                {[
                  { key: "json-url", icon: FileJson, label: "JSON", url: jsonUrl },
                  { key: "markdown-url", icon: FileText, label: "Markdown", url: markdownUrl },
                ].map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center gap-2 rounded-lg border border-border/70 bg-background px-2 py-1.5"
                  >
                    <item.icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="w-16 shrink-0 text-[10px] font-medium text-muted-foreground">{item.label}</span>
                    <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-foreground" title={item.url}>
                      {item.url || "—"}
                    </code>
                    <CopyButton
                      label={lt("复制地址")}
                      copied={copiedKey === item.key}
                      onClick={() => copyLink(item.key as "json-url" | "markdown-url", item.url)}
                      testId={`acp-context-copy-${item.key}`}
                    />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <CopyButton
                  label={lt("复制 JSON")}
                  copied={copiedKey === "json"}
                  onClick={copyJson}
                  testId="acp-context-inspector-copy-json"
                />
                <CopyButton
                  label={lt("复制 Markdown")}
                  copied={copiedKey === "markdown"}
                  onClick={() => void copyMarkdownText()}
                  testId="acp-context-inspector-copy-markdown"
                />
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                  promptHash {shortHash(snapshot.latestPrompt?.promptHash)}
                </span>
              </div>
            </section>

            {/* Actual ACP prompt payload for the selected turn */}
            <section
              className="space-y-2.5 rounded-xl border border-border bg-background p-3"
              data-testid="acp-context-prompt-section"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-foreground">{lt("发给 Harness 的 Prompt")}</div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {lt("Facet 本轮真实构造的 ACP")} <code className="font-mono">session/prompt</code> {lt("负载（含已发布规则注入、附件、@ 提及）。")}
                  </div>
                </div>
                {selectedTurn ? (
                  <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                    {lt("回合 #")}{selectedTurn.index + 1}
                    {selectedTurn.id ? ` · ${selectedTurn.id}` : ""}
                  </span>
                ) : null}
              </div>

              {!selectedTurn || !manifest ? (
                <div className="rounded-lg border border-dashed border-border p-3 text-[11px] text-muted-foreground">
                  {lt("还没有发送过回合。发送一轮后，这里会记录 Facet 实际发给 Harness 的完整 Prompt。")}
                </div>
              ) : (
                <>
                  {!manifest.captured ? (
                    <div
                      className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300"
                      data-testid="acp-context-legacy-note"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                      {manifest.note ?? lt("该回合早于 Context 快照记录，未保存当时真实发送的完整 Prompt。")}
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-[10px] text-muted-foreground sm:grid-cols-3">
                    <div>
                      <span className="text-muted-foreground/80">{lt("模型：")}</span>
                      <span className="font-mono text-foreground">{selectedTurn.model || lt("默认")}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground/80">{lt("思考：")}</span>
                      <span className="font-mono text-foreground">{selectedTurn.effort || lt("默认")}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground/80">{lt("状态：")}</span>
                      <span className="text-foreground">{selectedTurn.status || "—"}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground/80">{lt("总大小：")}</span>
                      <span className="font-mono tabular-nums text-foreground">
                        {formatBytes(manifest.totals.bytes)} · {formatChars(manifest.totals.chars)}
                        {typeof manifest.totals.estimatedTokens === "number"
                          ? ` · ≈${formatTokens(manifest.totals.estimatedTokens)} tok`
                          : ""}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground/80">{lt("Blocks：")}</span>
                      <span className="font-mono tabular-nums text-foreground">
                        {manifest.totals.blocks}{lt("（额外")} {manifest.totals.extraBlocks}{lt("）")}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-muted-foreground/80">{lt("Prompt hash：")}</span>
                      <span
                        className="font-mono text-foreground"
                        title={manifest.promptHash ?? lt("未记录")}
                        data-testid="acp-context-prompt-hash"
                      >
                        {shortHash(manifest.promptHash)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {manifest.sections.map((section) => (
                      <SectionBlock key={section.id} section={section} />
                    ))}
                  </div>

                  {manifest.rules.length > 0 ? (
                    <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
                      <div className="mb-1 text-[10px] font-medium text-muted-foreground">
                        {lt("本轮注入的已发布规则（")}{manifest.rules.length} {lt("条）")}
                      </div>
                      <ul className="space-y-1 text-[11px] text-foreground">
                        {manifest.rules.map((rule, idx) => (
                          <li key={`${rule.publicationId ?? rule.path ?? idx}`} className="flex items-start gap-1.5">
                            <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-primary/70" aria-hidden />
                            <span className="min-w-0 break-words">{ruleLine(rule)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {manifest.blocks.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {manifest.blocks.map((block) => (
                        <span
                          key={`${block.type}-${block.uri ?? block.mimeType ?? ""}-${block.chars ?? 0}-${block.text?.slice(0, 24) ?? ""}`}
                          className="rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                        >
                          {block.type} · {formatBytes(block.bytes)}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </section>

            {/* Turn timeline */}
            <section
              className="space-y-2 rounded-xl border border-border bg-background p-3"
              data-testid="acp-context-timeline"
            >
              <div>
                <div className="text-xs font-semibold text-foreground">{lt("逐轮上下文 Timeline")}</div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {lt("点选回合查看该轮实际发送负载。旧回合会标记为「旧回合」，不伪造历史 Prompt。")}
                </div>
              </div>
              {snapshot.turns.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">{lt("暂无回合。")}</div>
              ) : (
                <div className="space-y-1">
                  {snapshot.turns.map((turn) => {
                    const active = selectedTurn?.id === turn.id;
                    return (
                      <button
                        key={turn.id ?? turn.index}
                        type="button"
                        onClick={() => setSelectedTurnId(turn.id)}
                        data-testid={`acp-context-turn-${turn.index}`}
                        className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                          active
                            ? "border-primary/50 bg-primary/10"
                            : "border-border/70 bg-card hover:bg-muted/50"
                        }`}
                      >
                        <span className="w-7 shrink-0 font-mono text-[10px] text-muted-foreground">#{turn.index + 1}</span>
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            turn.status === "error"
                              ? "bg-destructive"
                              : turn.status === "done"
                                ? "bg-emerald-500"
                                : "bg-primary/60"
                          }`}
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                          {turn.status || "—"}
                          <span className="text-muted-foreground"> · {formatWhen(turn.at)}</span>
                        </span>
                        <span className="hidden shrink-0 text-[10px] text-muted-foreground sm:inline">
                          {lt("规则")} {turn.rules.length} {lt("· 提及")} {turn.mentions.length} {lt("· 附件")} {turn.attachments.length}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                          {formatBytes(turn.totals?.bytes)}
                          {typeof turn.totals?.estimatedTokens === "number"
                            ? ` · ≈${formatTokens(turn.totals.estimatedTokens)} tok`
                            : ""}
                        </span>
                        <span
                          className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] ${
                            turn.captured
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                              : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          {turn.captured ? lt("已捕获") : lt("旧回合")}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Harness-reported metadata */}
            <section
              className="space-y-2.5 rounded-xl border border-border bg-background p-3"
              data-testid="acp-context-harness"
            >
              <div className="text-xs font-semibold text-foreground">{lt("Harness 申报能力（ACP handshake）")}</div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-[10px] text-muted-foreground">
                <div>
                  <span className="text-muted-foreground/80">{lt("名称：")}</span>
                  <span className="text-foreground">
                    {snapshot.harness.agentInfo?.title || snapshot.harness.agentInfo?.name || snapshot.harness.label || snapshot.harness.id}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground/80">{lt("版本：")}</span>
                  <span className="font-mono text-foreground">
                    {snapshot.harness.agentInfo?.version || snapshot.harness.version || "—"}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground/80">{lt("协议版本：")}</span>
                  <span className="font-mono text-foreground">{snapshot.harness.protocolVersion ?? "—"}</span>
                </div>
                <div>
                  <span className="text-muted-foreground/80">{lt("传输：")}</span>
                  <span className="font-mono text-foreground">{snapshot.harness.transport || "—"}</span>
                </div>
                <div>
                  <span className="text-muted-foreground/80">{lt("来源：")}</span>
                  <span className="font-mono text-foreground">{snapshot.harness.source || "—"}</span>
                </div>
                <div>
                  <span className="text-muted-foreground/80">{lt("ACP session：")}</span>
                  <span className="font-mono text-foreground">{snapshot.session.acpSessionId || "—"}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-muted-foreground/80">{lt("工作目录：")}</span>
                  <span className="break-all font-mono text-foreground">{snapshot.session.cwd}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-muted-foreground/80">{lt("认证方式：")}</span>
                  <span className="text-foreground">
                    {snapshot.harness.authMethods.length > 0
                      ? snapshot.harness.authMethods.map((m) => m.name || m.id).join(lt("、"))
                      : lt("未声明")}
                  </span>
                </div>
              </div>

              {snapshot.harness.modes?.availableModes?.length ? (
                <div>
                  <div className="mb-1 text-[10px] font-medium text-muted-foreground">Modes</div>
                  <div className="flex flex-wrap gap-1.5">
                    {snapshot.harness.modes.availableModes.map((mode) => (
                      <span
                        key={mode.id}
                        className={`rounded-full border px-2 py-0.5 text-[10px] ${
                          mode.id === snapshot.harness.modes?.currentModeId
                            ? "border-primary/50 bg-primary/10 text-primary"
                            : "border-border text-muted-foreground"
                        }`}
                      >
                        {mode.name || mode.id}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {snapshot.harness.configOptions.length > 0 ? (
                <div>
                  <div className="mb-1 text-[10px] font-medium text-muted-foreground">Config options</div>
                  <div className="space-y-1">
                    {snapshot.harness.configOptions.map((option) => (
                      <div
                        key={option.id}
                        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-border/60 bg-card px-2 py-1 text-[10px]"
                      >
                        <span className="font-medium text-foreground">{option.name || option.id}</span>
                        <span className="font-mono text-muted-foreground">{option.id}</span>
                        {option.category ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{option.category}</span>
                        ) : null}
                        <span className="ml-auto font-mono text-foreground">{option.currentValue ?? "—"}</span>
                        <span className="text-muted-foreground">· {option.options.length} {lt("个选项")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {snapshot.harness.availableCommands.length > 0 ? (
                <details className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
                  <summary className="cursor-pointer text-[10px] font-medium text-muted-foreground">
                    {lt("Available commands（")}{snapshot.harness.availableCommands.length}{lt("）")}
                  </summary>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {snapshot.harness.availableCommands.map((command) => (
                      <span
                        key={command.name}
                        className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                        title={command.description}
                      >
                        /{command.name}
                      </span>
                    ))}
                  </div>
                </details>
              ) : null}

              <details className="rounded-lg border border-border/70 bg-card px-2.5 py-2">
                <summary className="cursor-pointer text-[10px] font-medium text-muted-foreground">
                  {lt("capabilities JSON（ACP initialize 原始申报）")}
                </summary>
                <pre className="mt-1.5 max-h-[200px] overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed">
                  {snapshot.harness.capabilities
                    ? JSON.stringify(snapshot.harness.capabilities, null, 2)
                    : lt("(未上报或未握手)")}
                </pre>
              </details>
            </section>

            {/* Rule injection state (token statistics now live in the top dashboard) */}
            <section
              className="space-y-3 rounded-xl border border-border bg-background p-3"
              data-testid="acp-context-rules-injection"
            >
              <div className="text-xs font-semibold text-foreground">{lt("已发布规则注入")}</div>
              <div className="rounded-lg border border-border/70 bg-card p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foreground">{lt("规则注入状态")}</span>
                  <span
                    className={`rounded-full border px-1.5 py-0.5 text-[10px] ${
                      snapshot.injection.enabled
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    {snapshot.injection.enabled ? lt("已开启") : lt("已关闭")}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-muted-foreground">
                  {lt("当前工作目录生效规则：")}
                  {snapshot.injection.activeRulesNow === null
                    ? lt("未读取到规则列表")
                    : ltFmt("{{0}} 条", [snapshot.injection.activeRulesNow.length])}
                  {" · "}
                  {lt("最近回合注入：")}{snapshot.injection.lastTurnRules.length} {lt("条")}
                </div>
                {snapshot.injection.activeRulesNow && snapshot.injection.activeRulesNow.length > 0 ? (
                  <ul className="mt-1.5 space-y-1 text-[11px] text-foreground">
                    {snapshot.injection.activeRulesNow.map((rule, idx) => (
                      <li key={`${rule.publicationId ?? rule.path ?? idx}`} className="flex items-start gap-1.5">
                        <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-primary/70" aria-hidden />
                        <span className="min-w-0 break-words">{ruleLine(rule)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <div className="flex items-start gap-1.5 text-[10px] leading-relaxed text-muted-foreground">
                <Clock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                {lt("Context 快照在每轮发送前写入；刷新本面板不会触发 Harness 调用，也不会修改会话上下文。")}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
