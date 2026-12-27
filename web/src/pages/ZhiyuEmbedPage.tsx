// ZhiyuEmbedPage.tsx — the visitor-facing room: the widget iframe shell AND
// the full-page join-link view (add-zhiyu-website-embed group 5/6).
//
// Auth comes from the widget lane only (no platform login): on load the page
// POSTs a visit with the URL token and persists the issued tty in
// sessionStorage (per tab — guests never silently merge strangers). Everything
// the visitor sees is one banner line, the shared stream they were here for,
// and a composer capped by the same room's honesty system-events.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { isNonChatRow, nonChatLabelKey, nonChatLabelParams, nonChatVisible } from "@/lib/zhiyu-events";
import { sourceChannelLabel, sourceChannelOf } from "@/lib/zhiyu-source";
import { RoomComposer, RoomMessageBody } from "@/components/zhiyu/RoomComposer";
import { ZhiyuRoomClient, PollDriver } from "@platform/core";
import { createEventSourceTransport } from "@/lib/zhiyu-room-transport";
import { MessageBubble } from "@/components/chat-kit/MessageBubble";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";

interface EmbedSender {
  kind: "user" | "facade" | "agent" | "guest";
  display: string;
  onBehalfOf: string | null;
}

interface EmbedRow {
  seq: number;
  kind: "human" | "agent" | "system" | "event";
  senderMemberId?: string | null;
  fromAgent?: boolean;
  visibility: string;
  content: string;
  meta: Record<string, unknown> | null;
  provenance?: string | null;
  createdAt: number;
  sender?: EmbedSender | null;
}

interface VisitState {
  ref: string;
  display: string;
  memberId: string;
  roomId: string;
  title: string;
}

// Non-chat rows render through the SAME catalog as the in-app room page
// (lib/zhiyu-events.ts). They used to keep a second, hand-maintained label map
// here, which is how a raw `zhiyu.event.im_delivery_failed` reached visitors.

/** Three dots that keep moving while the seat is thinking. The seat spends
 *  3.5–13s in reasoning before its first text byte; a static "…" is
 *  indistinguishable from a hung page. CSS-only (no timer, no state). */
function BouncingDots() {
  return (
    <span className="text-muted-foreground">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block animate-bounce"
          style={{ animationDelay: `${i * 120}ms`, animationDuration: "1s" }}
        >
          ·
        </span>
      ))}
    </span>
  );
}

export function ZhiyuEmbedPage() {
  // Mounted from App's standalone branch (like SharePage), NOT under a
  // <Route path>: the token comes from the URL path, not useParams.
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const token = pathname.split("/")[3] ?? "";
  const fullPage = pathname.startsWith("/zhiyu/join/");
  const [visit, setVisit] = useState<VisitState | null>(null);
  const [tty, setTty] = useState<string | null>(null);
  const [rows, setRows] = useState<EmbedRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A seat can take 25s+ (measured 14.5/15.3/24.4/27.0s on the four demo seats).
  // A bubble that only says "…" for half a minute reads as dead air, so the
  // wait itself is shown: elapsed seconds, and an honest hint past 15s.
  const [nowMs, setNowMs] = useState(0);
  const [ended, setEnded] = useState(false);
  const [composer, setComposer] = useState("");
  const [busy, setBusy] = useState(false);
  const [metaBanner, setMetaBanner] = useState<string>("");
  const [agents, setAgents] = useState<{ kind: string; display: string }[]>([]);
  const [overlays, setOverlays] = useState<Record<string, { display: string; text: string; startedAt: number; thinking?: boolean }>>({});
  const bottomRef = useRef<HTMLDivElement>(null);

  const ttyKey = useMemo(() => `zy-tty:${token}`, [token]);
  const withTty = useCallback(
    (p: string) => (tty ? `${p}${p.includes("?") ? "&" : "?"}tty=${encodeURIComponent(tty)}` : p),
    [tty],
  );

  // Visit → persist tty per tab.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cached = sessionStorage.getItem(ttyKey);
        const v = await fetch(`/zhiyu/widget/${encodeURIComponent(token)}/visit${cached ? `?tty=${encodeURIComponent(cached)}` : ""}`, { method: "POST" });
        if (!v.ok) {
          setError(v.status === 404 ? t("zhiyuEmbed.sessionMissing") : t("zhiyuEmbed.cannotEnter", { status: v.status }));
          return;
        }
        const data = (await v.json()) as VisitState & { tty: string | null };
        if (cancelled) return;
        setVisit(data);
        const nextTty = data.tty ?? cached ?? null;
        if (nextTty) {
          setTty(nextTty);
          sessionStorage.setItem(ttyKey, nextTty);
        }
        const m = await fetch(`/zhiyu/widget/meta?token=${encodeURIComponent(token)}&host=${encodeURIComponent(location.host)}`);
        if (m.ok) {
          const mj = await m.json();
          if (!cancelled) {
            setMetaBanner(mj.banner ?? "");
            if (Array.isArray(mj.agents)) setAgents(mj.agents);
          }
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, ttyKey, t]);

  // One shared room state machine for the visitor window too (same client as
  // the in-app room): tail-first open, dedupe on reconnect, catch-up and page
  // back all come from @platform/core, not a hand-rolled loop here.
  useEffect(() => {
    if (!tty) return;
    let cancelled = false;
    const transport = createEventSourceTransport({
      roomId: `widget:${token}`,
      request: (p) => fetch(p) as never,
      endpoints: {
        messages: (query) => withTty(`/api/zhiyu/widget/${encodeURIComponent(token)}/messages?${query}`),
        events: (after) =>
          withTty(`/api/zhiyu/widget/${encodeURIComponent(token)}/events${after ? `?after=${after}` : ""}`),
      },
      onOverlay: (payload) => {
        const o = payload as { type: string; memberId: string; display?: string; delta?: string };
        setOverlays((prev) => {
          if (o.type === "agent_start") {
            return { ...prev, [o.memberId]: { display: o.display ?? "", text: "", startedAt: Date.now() } };
          }
          const cur = prev[o.memberId];
          if (!cur) return prev;
          if (o.type === "agent_thinking") {
            return {
              ...prev,
              [o.memberId]: { ...cur, thinking: true, startedAt: cur.text ? cur.startedAt : Date.now() },
            };
          }
          if (o.type === "agent_delta") {
            return { ...prev, [o.memberId]: { ...cur, text: cur.text + (o.delta ?? "") } };
          }
          if (o.type === "agent_done") {
            const next = { ...prev };
            delete next[o.memberId];
            return next;
          }
          return prev;
        });
      },
    });
    const client = new ZhiyuRoomClient({ transport, roomId: `widget:${token}`, tailCount: 200, pageSize: 200 });
    const driver = new PollDriver({ client, holdMs: 0 });
    const unsubscribe = client.subscribe((state) => {
      if (cancelled) return;
      setRows(state.messages as unknown as EmbedRow[]);
      for (const row of state.messages) {
        const meta = row.meta as { event?: string } | null;
        if (row.kind === "system" && meta?.event === "room_ended") setEnded(true);
        if (row.kind === "agent" && row.senderMemberId) {
          const sid = row.senderMemberId;
          setOverlays((prev) => {
            if (!prev[sid]) return prev;
            const next = { ...prev };
            delete next[sid];
            return next;
          });
        }
      }
    });
    void driver.start();
    return () => {
      cancelled = true;
      unsubscribe();
      driver.stop();
      transport.close();
    };
  }, [tty, token, withTty]);

  const hasOverlays = Object.keys(overlays).length > 0;
  useEffect(() => {
    if (!hasOverlays) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasOverlays]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: rows is an intentional re-scroll trigger, not a value the effect body reads
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [rows]);

  // @mention completion on the last @ fragment — names come from the widget
  // meta lineup (guests should never have to guess who answers). No leading
  // space required: Chinese has no word separators, so people type
  // 「帮我看看@产品顾问」.
  const mentionFragment = useMemo(() => {
    const m = /@([^\s@]{0,30})$/.exec(composer);
    return m?.[1] ?? null;
  }, [composer]);
  const mentionCandidates = useMemo(() => {
    if (mentionFragment === null) return [];
    const frag = mentionFragment.toLowerCase();
    return agents.filter((a) => a.display.toLowerCase().includes(frag)).slice(0, 6);
  }, [mentionFragment, agents]);
  const completeMention = (display: string) => {
    setComposer((prev) => prev.replace(/@([^\s@]{0,30})$/, `@${display} `));
  };

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || !tty || busy) return;
    setBusy(true);
    try {
      const r = await fetch(withTty(`/api/zhiyu/widget/${encodeURIComponent(token)}/messages`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (r.status === 429) {
        setError(t("zhiyuEmbed.rateLimited"));
        throw new Error("rate limited");
      }
      if (!r.ok) {
        setError(r.status === 409 ? t("zhiyuEmbed.ended") : t("zhiyuEmbed.sendFailedStatus", { status: r.status }));
        throw new Error(`send failed (${r.status})`);
      }
      setError(null);
    } catch (err) {
      // Network rejection included: the composer keeps the draft, so the
      // visitor can retry without retyping or re-uploading.
      if (!(err instanceof Error) || !/^(rate limited|send failed)/.test(err.message)) {
        setError(t("zhiyuEmbed.sendFailedNetwork"));
      }
      throw err;
    } finally {
      setBusy(false);
    }
  };

  // Guest upload: same bytes, guest pass instead of a cookie session, and its
  // own quota server-side. The "对全房可见 + 主办付费" disclosure is a ONE-TIME
  // confirm before the first upload in this tab — a guest must know what they
  // are doing before their file lands in someone else's room.
  const [uploadConsent, setUploadConsent] = useState(() => {
    try {
      return sessionStorage.getItem(`zy-att-consent:${token}`) === "1";
    } catch {
      return false;
    }
  });
  const [consentOpen, setConsentOpen] = useState(false);
  const consentRef = useRef<(() => void) | null>(null);
  const guestUploadOne = async (file: File, signal: AbortSignal) => {
    if (!uploadConsent) {
      // Park the upload behind the disclosure, then replay it on confirm.
      setConsentOpen(true);
      await new Promise<void>((resolve, reject) => {
        consentRef.current = resolve;
        signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    }
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch(withTty(`/api/zhiyu/widget/${encodeURIComponent(token)}/attachments`), {
      method: "POST",
      credentials: "same-origin",
      body: fd,
      signal,
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
    return body as { attachment: import("@platform/core").ZhiyuAttachment };
  };
  const acceptConsent = () => {
    setUploadConsent(true);
    try {
      sessionStorage.setItem(`zy-att-consent:${token}`, "1");
    } catch {
      /* private mode: consent is per-session anyway */
    }
    setConsentOpen(false);
    consentRef.current?.();
    consentRef.current = null;
  };

  if (error && !visit) {
    return <div className="flex h-dvh items-center justify-center bg-background p-8 text-sm text-muted-foreground">{error}</div>;
  }

  // Non-chat rows: same visibility rule and same label catalog as the in-app
  // room page, so a system row can never show a visitor a raw i18n key (or an
  // unregistered internal event name) that the room page would hide.
  const visible = rows.filter(nonChatVisible);
  // This visitor's own seat id — the only thing that may render as "我".
  const myMemberId = visit?.memberId ?? null;

  return (
    <div className={`flex h-dvh flex-col bg-background text-foreground ${fullPage ? "mx-auto w-full max-w-3xl" : ""}`}>
      <header className="border-b px-4 py-2.5">
        <div className="truncate text-sm font-semibold">{visit?.title ?? t("zhiyuEmbed.defaultTitle")}</div>
        <div className="truncate text-xs text-muted-foreground">{metaBanner || t("zhiyuEmbed.defaultBanner")}</div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {visible.map((row) => {
          if (isNonChatRow(row)) {
            const key = nonChatLabelKey(row);
            // A non-chat row whose content IS the message (the greeting, the IM
            // delivery-failure sentence) renders its text; meta-only rows keep
            // the catalog label. Rows with neither never get here.
            return (
              <div key={row.seq} className="my-1.5 text-center text-xs text-muted-foreground">
                {row.content?.trim() ? row.content : t(`zhiyu.event.${key}`, nonChatLabelParams(row, t("common.listSeparator")))}
              </div>
            );
          }
          // Attribution must compare the SENDER to this visitor's own seat
          // (fix-zhiyu-embed-sender-attribution): a reception room is
          // multi-visitor, and "kind === human" made every other visitor's
          // question render as the reader's own words.
          const mine = Boolean(myMemberId) && row.kind === "human" && row.senderMemberId === myMemberId;
          const senderLabel = mine
            ? t("zhiyuEmbed.me")
            : row.sender
              ? row.sender.kind === "facade"
                ? t("zhiyuEmbed.onBehalf", { display: row.sender.display, onBehalfOf: row.sender.onBehalfOf })
                : row.sender.display || t("zhiyuEmbed.guest")
              : row.kind === "agent"
                ? t("zhiyuEmbed.reception")
                : t("zhiyuEmbed.guest");
          return (
            <div key={row.seq} className={`mb-3 flex ${mine ? "flex-row-reverse" : ""}`} data-testid={`zy-msg-${row.seq}`}>
              <MessageBubble role={mine ? "user" : "assistant"} className="max-w-[85%] px-3.5 py-2">
                <div className={`mb-0.5 text-xs ${mine ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
                  {senderLabel}
                  {row.kind === "human" && sourceChannelOf(row.meta) ? (
                    <span
                      className={`ml-1.5 rounded px-1 py-px text-[10px] ${
                        mine ? "bg-primary-foreground/15" : "bg-muted"
                      }`}
                      data-testid={`zy-msg-source-${row.seq}`}
                      title={sourceChannelOf(row.meta)}
                    >
                      {sourceChannelLabel(row.meta, t)}
                    </span>
                  ) : null}
                </div>
                <RoomMessageBody text={row.content} />
              </MessageBubble>
            </div>
          );
        })}
        {Object.entries(overlays).map(([memberId, o]) => (
          <div key={memberId} className="mb-3 flex">
            <MessageBubble role="assistant" className="max-w-[85%] px-3.5 py-2 opacity-80">
              <div className="mb-0.5 text-xs text-muted-foreground">
                {o.display} · {o.text ? t("zhiyuEmbed.answering") : t("zhiyuEmbed.thinking")}
                {(() => {
                  const now = nowMs || Date.now();
                  const waited = Math.max(0, Math.round((now - (o.startedAt ?? now)) / 1000));
                  // 从第 1 秒就给反馈：模型先思考再出字（实测 3.5–13s 全是
                  // reasoning、正文一个字节都没有），这段静默必须说出来，否则
                  // 访客会以为页面死了。
                  if (waited < 1) return null;
                  return waited >= 15 ? t("zhiyuEmbed.waitedLong", { seconds: waited }) : t("zhiyuEmbed.waited", { seconds: waited });
                })()}
              </div>
              <div className="whitespace-pre-wrap break-words">
                {o.text || <BouncingDots />}
              </div>
            </MessageBubble>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {error && <div className="mx-3 mb-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}

      {!ended ? (
        <div className="relative flex items-end gap-2 border-t p-3">
          {mentionCandidates.length > 0 && (
            <div className="absolute bottom-full left-3 mb-1 w-64 rounded-md border bg-popover p-1 shadow-md">
              {mentionCandidates.map((a) => (
                <Button variant="bare"
                  key={a.display}
                  type="button"
                  className="block w-full rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
                  onClick={() => completeMention(a.display)}
                >
                  @{a.display} <span className="text-xs text-muted-foreground">{a.kind === "facade" ? t("zhiyuEmbed.facadeSuffix") : ""}</span>
                </Button>
              ))}
            </div>
          )}
          <RoomComposer
            roomId={visit?.roomId ?? ""}
            attachmentContext={{ widgetToken: token, tty }}
            value={composer}
            onChange={setComposer}
            placeholder={t("zhiyuEmbed.composerPlaceholder")}
            sendLabel={t("zhiyuEmbed.send")}
            onSend={(text) => send(text)}
            uploadOne={(file, signal) => guestUploadOne(file, signal)}
            disabled={!tty || busy}
            testId="zy-guest-composer"
          />
        </div>
      ) : (
        <div className="border-t px-4 py-3 text-center text-xs text-muted-foreground">{t("zhiyuEmbed.endedFooter")}</div>
      )}
      <footer className="px-4 py-1.5 text-center text-[11px] text-muted-foreground/60">
        {t("zhiyuEmbed.poweredBy")}
      </footer>
      <ConfirmDialog
        open={consentOpen}
        onOpenChange={(open) => {
          setConsentOpen(open);
          if (!open) {
            consentRef.current = null;
          }
        }}
        title={t("zhiyuEmbed.uploadTitle")}
        description={t("zhiyuEmbed.uploadDesc")}
        confirmLabel={t("zhiyuEmbed.uploadConfirm")}
        cancelLabel={t("zhiyuEmbed.cancel")}
        onConfirm={acceptConsent}
      />
    </div>
  );
}
