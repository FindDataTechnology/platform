// CommCenterPage — 交流中心（openspec: add-facet-comm-center 1.2）
//
// `agent_messages` 是唯一事实来源；这一页只是它的人面：左边是账本的投影
// （`GET /api/agent-messages`），右边是一条消息的整条线程（`GET /api/agent-messages/:id`），
// 三个动作（ack / reply / resolve）打回同一套状态机（`POST /api/agent-messages/:id/<action>`）。
//
// Deliberate absences:
//   · 页面不持有任何消息常量——列表只由 fetch 返回的 `messages` 填充，动作后重拉一次。
//     失败渲染 ErrorState（可重试），不渲染一个「空」的假列表。
//   · 客户端不重算义务/逾期：逾期只把 `overdue=1` 交给服务端（判据在账本里），
//     行上的 due 文案只陈述「已过 / 还剩」。
//   · 不轮询：手动刷新 + 动作后重拉。harness 是回合制，常驻拉取只烧配额。
//   · refs 只在有真实落点时才做成链接（change: → /tide 的 change 过滤）；task:/sha:
//     这类本机没有可验证落点的，原样等宽展示，不编造链接（查无如实说）。
//
// 组件契约（tide-components-contract 两层）：
//   · 范式层 `MasterDetail` 管「列表 + 详情」骨架，`FilterBar` 管收件箱/主题/欠账/搜索
//     四种入口 + 地址/状态/搜索子串，`DataTable` 的列由本页声明；
//   · `EmptyState` / `LoadingState` 管空/载态，失败走 DataTable 的 error 槽（ErrorState）；
//   · 不 import `@/components/ui/*`（frozen-old-primitive：旧原语冻结，新面走 facet-components）。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  EmptyState,
  FilterBar,
  LoadingState,
  MasterDetail,
  type DataTableColumn,
  type FilterDef,
  type FilterValues,
} from "@finddatatechnology/facet-components";

/* ── 纯逻辑（无 React，node --test 直接验证）──────────────────────────────── */

/** 读面 API 的路径前缀；页面所有请求都从这里拼出来（A2 的判据锚点）。 */
export const MESSAGES_ENDPOINT = "/api/agent-messages";

export const VIEW_IDS = ["inbox", "topic", "overdue", "search"] as const;
export type CommView = (typeof VIEW_IDS)[number];
export const VIEW_LABELS: Record<CommView, string> = {
  inbox: "收件箱",
  topic: "主题",
  overdue: "欠账",
  search: "搜索",
};

/** 主题流的缺省收件人：告警账本行的地址（lib/notify-ledger-bridge 同一地址）。 */
export const DEFAULT_TOPIC_ADDRESS = "topic:ops.alerts";
/** 一次列表查询的默认条数（服务端 LIMIT_MAX=200，缺省 50）。 */
export const LIST_LIMIT = 50;

/**
 * 页面交给查询函数的形状 = FilterBar 的 `FilterValues`（`Record<string, unknown>`）。
 * 成员类型写 `unknown` 而不是 `string`：这样 `Record<string, unknown>` 可以直接传进来
 * （不需要 `as` 强转），值一律经 `text()` 归一，跑偏的输入不会变成「全部」。
 */
export type CommQueryValues = {
  view?: unknown;
  address?: unknown;
  state?: unknown;
  q?: unknown;
  limit?: unknown;
};

const text = (value: unknown): string => String(value ?? "").trim();

/**
 * 账本里的地址是 `{ kind, id }` 对象（lib/agent-message.js 的 Address），
 * 读面永远展示成 `kind:id`；也接受已拍平的字符串，避免 `[object Object]`。
 */
export const formatAddr = (value: unknown): string => {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object") {
    const a = value as { kind?: unknown; id?: unknown };
    const kind = text(a.kind);
    const id = text(a.id);
    if (kind && id) return `${kind}:${id}`;
    if (id) return id;
    if (kind) return kind;
  }
  return text(value);
};

/** 未知/空视图落回收件箱——不是静默「全部」：四种入口各有各的过滤。 */
export function normalizeView(value: unknown): CommView {
  const v = text(value).toLowerCase();
  return (VIEW_IDS as readonly string[]).includes(v) ? (v as CommView) : "inbox";
}

/** 主题视图的地址：裸 id（`ops.alerts`）补成 `topic:ops.alerts`，缺省给告警流。 */
export function topicAddress(raw: unknown): string {
  const address = text(raw);
  if (!address) return DEFAULT_TOPIC_ADDRESS;
  return address.includes(":") ? address : `topic:${address}`;
}

/**
 * UI 值 → `GET /api/agent-messages` 的查询参数。
 * 空值不写（缺省=不过滤）；`state=all` 也是不过滤。非法值交给服务端判 400，
 * 这里不悄悄把它变成「全部」——那会把一个过滤 bug 读成一张空表。
 */
export function buildMessagesQuery(values: CommQueryValues = {}): Record<string, string> {
  const view = normalizeView(values.view);
  const params: Record<string, string> = {};

  const address = text(values.address);
  if (view === "topic") params.to = topicAddress(address);
  else if (address) params.to = address;

  const state = text(values.state);
  if (state && state !== "all") params.state = state;

  if (view === "overdue") params.overdue = "1";

  const q = text(values.q);
  if (q) params.q = q;

  const limit = Number(values.limit ?? LIST_LIMIT);
  params.limit = String(Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : LIST_LIMIT);
  return params;
}

/** 参数 → `?a=b`；没有任何参数时给空串（不留一个裸 `?`）。 */
export function queryString(params: Record<string, string> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const v = text(value);
    if (v) search.set(key, v);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export function messagesUrl(base: string, values: CommQueryValues = {}): string {
  return `${text(base)}${MESSAGES_ENDPOINT}${queryString(buildMessagesQuery(values))}`;
}

export function messageUrl(base: string, id: string): string {
  return `${text(base)}${MESSAGES_ENDPOINT}/${encodeURIComponent(text(id))}`;
}

export type CommAction = "ack" | "resolve" | "reply";
export const ACTION_IDS = ["ack", "resolve", "reply"] as const;
export const ACTION_LABELS: Record<CommAction, string> = {
  ack: "认领",
  resolve: "结案",
  reply: "回复",
};

export function messageActionUrl(base: string, id: string, action: CommAction): string {
  if (!(ACTION_IDS as readonly string[]).includes(action)) {
    throw new Error(`unknown action ${JSON.stringify(action)}`);
  }
  return `${messageUrl(base, id)}/${action}`;
}

/** 毫秒时长 → 人话。入参取绝对值，方向由调用方给（已逾期 / 还剩）。 */
export function formatDuration(ms: unknown): string {
  const abs = Math.abs(Number(ms));
  if (!Number.isFinite(abs)) return "";
  if (abs < 60_000) return "不到 1 分钟";
  const minutes = Math.floor(abs / 60_000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

/** dueAt 文案：无期限给 `—`（不是「永不逾期」的谎）；已过说已逾期。 */
export function formatDue(dueAt: unknown, now: number = Date.now()): string {
  const due = Number(dueAt);
  if (!Number.isFinite(due) || due <= 0) return "—";
  const delta = due - Number(now);
  if (!Number.isFinite(delta)) return "—";
  return delta <= 0 ? `已逾期 ${formatDuration(delta)}` : `剩 ${formatDuration(delta)}`;
}

/** 时间戳 → `MM-DD HH:mm`（本地时区、24 小时制）。 */
export function formatStamp(ts: unknown): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const d = new Date(n);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface RefTarget {
  kind: string;
  id: string;
  label: string;
  /** 有真实落点才有 href；null = 只展示不链接。 */
  href: string | null;
}

/**
 * 一条 ref（`kind:id` 或绝对 url）→ 可渲染目标。
 * 只有本仓真有过滤入口的关系才给链接：`change:` → `/tide?change=<id>`。
 * task/sha/其他 kind 一律不链接——造一个打不开的链接比不链接更糟。
 */
export function refTarget(ref: unknown): RefTarget | null {
  const raw = text(ref);
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return { kind: "url", id: raw, label: raw, href: raw };
  const sep = raw.indexOf(":");
  if (sep <= 0 || sep === raw.length - 1) return { kind: "ref", id: raw, label: raw, href: null };
  const kind = raw.slice(0, sep).toLowerCase();
  const id = raw.slice(sep + 1);
  if (kind === "change") {
    return { kind, id, label: raw, href: `/tide?change=${encodeURIComponent(id)}` };
  }
  return { kind, id, label: raw, href: null };
}

export function refTargets(refs: unknown): RefTarget[] {
  const list = Array.isArray(refs) ? refs : refs == null ? [] : [refs];
  return list.map(refTarget).filter((r): r is RefTarget => Boolean(r));
}

export const FORM_LABELS: Record<string, string> = {
  notice: "知会",
  topic: "主题",
  alert: "告警",
  request: "请办",
  ask: "提问",
  handoff: "交接",
  delegate: "委派",
};

export const STATE_LABELS: Record<string, string> = {
  open: "待办",
  acked: "已认领",
  answered: "已回复",
  resolved: "已结",
  expired: "已过期",
};

export const PRIORITY_LABELS: Record<string, string> = {
  urgent: "紧急",
  high: "高",
  normal: "普通",
  low: "低",
};

// 未知 form/state/priority 原样显示（不猜、不缩成「未知」）：账本里出现一个新 form
// 时，读面必须把它露出来，而不是把它藏进一个中性标签。
export const formLabel = (form: unknown): string => {
  const v = text(form);
  return FORM_LABELS[v] ?? (v || "—");
};
export const stateLabel = (state: unknown): string => {
  const v = text(state);
  return STATE_LABELS[v] ?? (v || "—");
};
export const priorityLabel = (priority: unknown): string => {
  const v = text(priority);
  return PRIORITY_LABELS[v] ?? (v || "—");
};

/** 徽章配色只从语义 token 取（design-lint 禁具名色阶）。 */
export const BADGE_NEUTRAL = "bg-muted text-muted-foreground";
export const BADGE_INFO = "bg-primary/12 text-primary";
export const BADGE_WARN = "bg-destructive/15 text-destructive";

export function stateBadgeClass(state: unknown): string {
  switch (text(state)) {
    case "open":
      return BADGE_INFO;
    case "acked":
      return "bg-accent text-accent-foreground";
    case "answered":
      return "bg-accent text-accent-foreground";
    default:
      return BADGE_NEUTRAL;
  }
}

export function priorityBadgeClass(priority: unknown): string {
  switch (text(priority)) {
    case "urgent":
      return BADGE_WARN;
    case "high":
      return BADGE_WARN;
    default:
      return BADGE_NEUTRAL;
  }
}

/** 账本自己的状态机口径（与 lib/agent-message.js 的 TRANSITIONS 对齐）：
 *  open → acked；open → answered（只有 open 能 reply）；非终态 → resolved；
 *  resolved|expired 是终态。 */
export const TERMINAL_STATES = ["resolved", "expired"] as const;
const isTerminal = (state: unknown): boolean => (TERMINAL_STATES as readonly string[]).includes(text(state));
export const canAck = (state: unknown): boolean => text(state) === "open";
export const canResolve = (state: unknown): boolean => !isTerminal(state);
// 与后端 canTransition(parent.state, "answered") 同口径：只有 open 可以 reply。
// acked/answered 渲染表单会被 409 illegal_transition 拒掉（review MUST-1）。
export const canReply = (state: unknown): boolean => text(state) === "open";

/** 一行消息的全部可见字段（读面投影的形状；mock 常量不参与）。 */
export interface AgentMessageRow {
  id: string;
  threadId?: string;
  replyTo?: string | null;
  form?: string;
  state?: string;
  priority?: string;
  title?: string;
  body?: string | null;
  from?: unknown;
  to?: unknown;
  createdAt?: number | null;
  updatedAt?: number | null;
  dueAt?: number | null;
  occurrences?: number;
  refs?: string[];
  resolution?: string | null;
  resolvedBy?: string | null;
}

function Badge({ text: label, className }: { text: string; className: string }) {
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs ${className}`}>{label}</span>
  );
}

/** 链接落点映射（facet 的 hash 路由把 /tide?... 改写成 #/tide?...；平台不传=原样）。 */
export type RefHref = (href: string) => string;

export function buildColumns(now: number): DataTableColumn<AgentMessageRow>[] {
  return [
    {
      key: "form",
      header: "form",
      width: 88,
      render: (row) => <Badge text={formLabel(row.form)} className={BADGE_NEUTRAL} />,
    },
    {
      key: "state",
      header: "state",
      width: 88,
      render: (row) => <Badge text={stateLabel(row.state)} className={stateBadgeClass(row.state)} />,
    },
    {
      key: "priority",
      header: "prio",
      width: 72,
      hideBelow: 860,
      render: (row) => <Badge text={priorityLabel(row.priority)} className={priorityBadgeClass(row.priority)} />,
    },
    {
      key: "title",
      header: "标题",
      minWidth: 240,
      render: (row) => {
        const n = Number(row.occurrences ?? 1);
        return (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate">{text(row.title) || "—"}</span>
            {Number.isFinite(n) && n > 1 ? (
              <span className="shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground" data-testid="comm-occurrences">
                ×{n}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "route",
      header: "from → to",
      minWidth: 200,
      hideBelow: 1240,
      render: (row) => (
        <span className="truncate font-mono text-xs text-muted-foreground">
          {formatAddr(row.from) || "—"} → {formatAddr(row.to) || "—"}
        </span>
      ),
    },
    {
      key: "due",
      header: "due",
      width: 116,
      render: (row) => {
        const label = formatDue(row.dueAt, now);
        const overdue = label.startsWith("已逾期");
        return (
          <span className={overdue ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{label}</span>
        );
      },
    },
    {
      key: "refs",
      header: "refs",
      minWidth: 160,
      hideBelow: 1080,
      // spec「交流中心页面可看可办」：列表区 MUST 展示 refs（review MUST-2）。
      render: (row) => {
        const refs = refTargets(row.refs);
        return (
          <span className="block truncate font-mono text-xs text-muted-foreground" data-testid="comm-list-refs">
            {refs.length ? refs.map((ref) => ref.label).join(", ") : "—"}
          </span>
        );
      },
    },
  ];
}

/* ── 页面 ─────────────────────────────────────────────────────────────────── */

const DEFAULT_FILTER_VALUES: FilterValues = {
  view: "inbox",
  address: "role:tide-steward",
  state: "all",
  q: "",
};

const FILTER_DEFS: FilterDef[] = [
  {
    key: "view",
    label: "视图",
    type: "select",
    defaultValue: "inbox",
    options: VIEW_IDS.map((id) => ({ label: VIEW_LABELS[id], value: id })),
    testId: "comm-filter-view",
  },
  {
    key: "address",
    label: "地址",
    type: "text",
    placeholder: "role:tide-steward / user:owner / topic:ops.alerts",
    testId: "comm-filter-address",
  },
  {
    key: "state",
    label: "状态",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "全部", value: "all" },
      ...Object.entries(STATE_LABELS).map(([value, label]) => ({ label, value })),
    ],
    testId: "comm-filter-state",
  },
  {
    key: "q",
    label: "搜索",
    type: "text",
    placeholder: "标题或正文子串",
    testId: "comm-filter-q",
  },
];

function ThreadPane({
  message,
  onChanged,
  refHref,
}: {
  message: AgentMessageRow;
  onChanged: () => void;
  refHref?: RefHref;
}) {
  const hrefOf = refHref ?? ((href: string) => href);
  const [thread, setThread] = useState<AgentMessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [busy, setBusy] = useState<CommAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(messageUrl("", message.id), { headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; message?: AgentMessageRow; thread?: AgentMessageRow[]; error?: string }
        | null;
      // `!body` is spelled out (not only `body?.ok`): the narrowing below reads
      // `body.thread` without an optional chain, so a null body must be excluded
      // by control flow, not by a type-cast.
      if (!res.ok || !body || body.ok !== true) throw new Error(text(body?.error) || `HTTP ${res.status}`);
      const rows = Array.isArray(body.thread) && body.thread.length > 0 ? body.thread : [message];
      setThread(rows);
      setError(null);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [message.id, message]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(
    async (action: CommAction) => {
      setBusy(action);
      setActionError(null);
      try {
        const payload = action === "resolve" ? { note } : action === "reply" ? { body: replyBody } : {};
        const res = await fetch(messageActionUrl("", message.id, action), {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as
          | { ok?: boolean; error?: string; message?: string }
          | null;
        if (!res.ok || !body || body.ok !== true) {
          throw new Error(text(body?.message) || text(body?.error) || `HTTP ${res.status}`);
        }
        setNote("");
        setReplyBody("");
        await load();
        onChanged();
      } catch (e) {
        setActionError(String((e as Error)?.message ?? e));
      } finally {
        setBusy(null);
      }
    },
    [load, message.id, note, onChanged, replyBody],
  );

  if (loading) return <LoadingState type="list" rows={4} label="读取线程…" testId="comm-thread-loading" />;
  if (error) {
    return <EmptyState title="线程读取失败" description={error} size="sm" testId="comm-thread-error" />;
  }

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="comm-thread">
      {thread.map((row) => (
        <article key={row.id} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border p-2" data-testid="comm-thread-item">
          <header className="flex flex-wrap items-center gap-1.5">
            <Badge text={formLabel(row.form)} className={BADGE_NEUTRAL} />
            <Badge text={stateLabel(row.state)} className={stateBadgeClass(row.state)} />
            <Badge text={priorityLabel(row.priority)} className={priorityBadgeClass(row.priority)} />
            <span className="truncate font-mono text-xs text-muted-foreground">
              {formatAddr(row.from) || "—"} → {formatAddr(row.to) || "—"}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatStamp(row.createdAt)}</span>
          </header>
          <div className="text-sm text-foreground">{text(row.title) || "—"}</div>
          {text(row.body) ? (
            <div className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{text(row.body)}</div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className={formatDue(row.dueAt).startsWith("已逾期") ? "text-destructive" : "text-muted-foreground"}>
              {formatDue(row.dueAt)}
            </span>
            {Number(row.occurrences ?? 1) > 1 ? <span className="text-muted-foreground">×{Number(row.occurrences)}</span> : null}
          </div>
          {refTargets(row.refs).length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="comm-refs">
              {refTargets(row.refs).map((ref) =>
                ref.href ? (
                  <a
                    key={`${ref.kind}:${ref.id}`}
                    href={hrefOf(ref.href)}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 font-mono text-xs text-primary"
                  >
                    {ref.label}
                  </a>
                ) : (
                  <span
                    key={`${ref.kind}:${ref.id}`}
                    className="inline-flex min-h-7 items-center rounded border border-border px-2 font-mono text-xs text-muted-foreground"
                  >
                    {ref.label}
                  </span>
                ),
              )}
            </div>
          ) : null}
          {text(row.resolution) ? (
            <div className="rounded bg-muted px-2 py-1 text-xs text-foreground">
              结论：{text(row.resolution)}
              {text(row.resolvedBy) ? <span className="text-muted-foreground">（{text(row.resolvedBy)}）</span> : null}
            </div>
          ) : null}
        </article>
      ))}

      {actionError ? <div className="text-xs text-destructive" data-testid="comm-action-error">{actionError}</div> : null}

      <div className="flex flex-col gap-1.5 border-t border-border pt-2">
        {canReply(message.state) ? (
          <>
            <label className="text-xs text-muted-foreground" htmlFor={`reply-${message.id}`}>
              {ACTION_LABELS.reply}
            </label>
            <textarea
              id={`reply-${message.id}`}
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              rows={2}
              data-testid="comm-reply-input"
              className="w-full rounded border border-input bg-background px-2 py-1 text-sm text-foreground"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy !== null || !text(replyBody)}
                onClick={() => void run("reply")}
                data-testid="comm-action-reply"
                className="min-h-7 rounded bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50"
              >
                {busy === "reply" ? "发送中…" : "发送回复"}
              </button>
              {canAck(message.state) ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void run("ack")}
                  data-testid="comm-action-ack"
                  className="min-h-7 rounded border border-border px-3 text-sm disabled:opacity-50"
                >
                  {busy === "ack" ? "认领中…" : ACTION_LABELS.ack}
                </button>
              ) : null}
            </div>
          </>
        ) : null}

        {canResolve(message.state) ? (
          <>
            <label className="text-xs text-muted-foreground" htmlFor={`resolve-${message.id}`}>
              {ACTION_LABELS.resolve}（结论会留在账本，resolved 后可晋升永忆）
            </label>
            <textarea
              id={`resolve-${message.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              data-testid="comm-resolve-input"
              className="w-full rounded border border-input bg-background px-2 py-1 text-sm text-foreground"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("resolve")}
              data-testid="comm-action-resolve"
              className="min-h-7 self-start rounded border border-border px-3 text-sm disabled:opacity-50"
            >
              {busy === "resolve" ? "结案中…" : ACTION_LABELS.resolve}
            </button>
          </>
        ) : (
          <div className="text-xs text-muted-foreground">这条消息已终态（{stateLabel(message.state)}），只能读。</div>
        )}
      </div>
    </div>
  );
}

export function CommCenterPage({ refHref }: { refHref?: RefHref } = {}) {
  const [values, setValues] = useState<FilterValues>(DEFAULT_FILTER_VALUES);
  const [messages, setMessages] = useState<AgentMessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(messagesUrl("", values), { headers: { accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; messages?: AgentMessageRow[]; error?: string; message?: string }
        | null;
      if (!res.ok || !body || body.ok !== true) {
        throw new Error(text(body?.message) || text(body?.error) || `HTTP ${res.status}`);
      }
      setMessages(Array.isArray(body.messages) ? body.messages : []);
      setError(null);
      setFetchedAt(Date.now());
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      setMessages([]);
    } finally {
      setLoading(false);
    }
  }, [values]);

  // 刷新是显式动作（按钮 / 动作后重拉），不轮询：refreshTick 变化 ⇒ 重跑同一次查询。
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick 是显式刷新触发器（值本身不被 effect 读取，变化即重跑 load）
  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const bumpRefresh = useCallback(() => setRefreshTick((n) => n + 1), []);

  const columns = useMemo(() => buildColumns(fetchedAt || Date.now()), [fetchedAt]);

  const listConfig = {
    columns,
    data: messages,
    loading,
    error: error ? { message: error, retryable: true, onRetry: bumpRefresh } : null,
    emptyState: {
      title: "没有符合条件的消息",
      description: "换个视图/地址，或清掉搜索子串；账本里确实没有就是没有。",
    },
    filterBar: (
      <FilterBar
        filters={FILTER_DEFS}
        value={values}
        onChange={setValues}
        urlSync={false}
        testId="comm-filters"
      />
    ),
    density: "compact" as const,
    testId: "comm-list",
  };

  return (
    <div className="flex min-h-0 w-full flex-col gap-2 p-3" data-testid="comm-center-page">
      <header className="flex flex-wrap items-baseline gap-2">
        <h1 className="text-base font-semibold text-foreground">交流中心</h1>
        <span className="text-xs text-muted-foreground">
          agent_messages 的读面：收件箱 / 主题 / 欠账 / 搜索；动作回写同一账本
        </span>
        <span className="ml-auto text-xs text-muted-foreground" data-testid="comm-fetched-at">
          {fetchedAt ? `更新于 ${formatStamp(fetchedAt)}` : "尚未读取"}
        </span>
        <button
          type="button"
          onClick={bumpRefresh}
          disabled={loading}
          data-testid="comm-refresh"
          className="min-h-7 rounded border border-border px-3 text-sm disabled:opacity-50"
        >
          {loading ? "读取中…" : "刷新"}
        </button>
      </header>

      <MasterDetail<AgentMessageRow>
        listConfig={listConfig}
        rowKey={(row) => row.id}
        detailTitle={(row) => (row ? `${formLabel(row.form)} · ${text(row.title) || row.id}` : "线程")}
        detailContent={(row) => (row ? <ThreadPane message={row} onChanged={bumpRefresh} refHref={refHref} /> : null)}
        emptyDetail={<EmptyState title="选一条消息看线程" description="右侧是整条线程、refs 与 ack / reply / resolve。" size="sm" />}
        breakpoint={1100}
        shortcuts={false}
        testId="comm-detail"
      />
    </div>
  );
}
