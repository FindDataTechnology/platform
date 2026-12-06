// RoomRoster.tsx — the zhiyu room's presence panel (split out of ZhiyuRoomPage,
// openspec: split-zhiyu-room-monolith). Grouped presence (humans / agents /
// guests-collapsed) plus the per-member actions. Presentation only: every action
// is gated exactly as before and goes through the same `act()` API helper.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { VoiceCatalog } from "@/lib/voice";

export interface MemberRow {
  id: string;
  // `guest` is a real seat kind (IM group members and widget visitors).
  kind: "user" | "facade" | "agent" | "guest";
  ref: string;
  onBehalfOf: string | null;
  display: string;
  presence: "active" | "away" | "on_duty" | "listening";
  state: string;
  // 座席音色：本场对这一席的指定，null = 未指定（按岗位/部署回落）。
  voice?: { model: string; voice: string } | null;
}

export function RoomRoster({
  members,
  myMemberId,
  me,
  isOwner,
  active,
  seatCatalog,
  roomId,
  act,
}: {
  members: MemberRow[];
  myMemberId: string | null;
  me: MemberRow | null;
  isOwner: boolean;
  active: boolean;
  seatCatalog: VoiceCatalog | null;
  roomId: string;
  act: (path: string, body?: unknown) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [guestsOpen, setGuestsOpen] = useState(false);

  const presenceLabel = (m: MemberRow) => {
    if (m.kind === "user") return t(`zhiyu.room.presence.${m.presence}`);
    if (m.kind === "facade") return t(`zhiyu.room.presence.${m.presence}`);
    return t("zhiyu.room.presence.seated");
  };

  const renderMember = (m: MemberRow) => (
    <li key={m.id} className="rounded-md border px-2.5 py-1.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium">{m.display}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{t(`zhiyu.kind.${m.kind}`)}</span>
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{presenceLabel(m)}</span>
        <span className="flex gap-1">
          {m.kind === "user" && me && m.ref !== me.ref && active && (
            <button type="button" className="inline-action text-primary" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/call`, { target: m.ref })} data-testid={`zy-call-${m.ref}`}>
              {t("zhiyu.room.call")}
            </button>
          )}
          {m.kind === "facade" && me && m.onBehalfOf === me.ref && active && (
            m.presence === "on_duty" ? (
              <button type="button" className="inline-action text-primary" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/takeover`)} data-testid="zy-takeover">
                {t("zhiyu.room.takeOver")}
              </button>
            ) : (
              <button type="button" className="inline-action text-primary" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/handback`)} data-testid="zy-handback">
                {t("zhiyu.room.handBack")}
              </button>
            )
          )}
          {(m.kind === "agent" || m.kind === "facade") && isOwner && seatCatalog && active && (
            <select
              className="h-7 max-w-[7rem] rounded border border-input bg-background px-1 text-xs"
              data-testid={`zy-seat-voice-${m.id}`}
              value={m.voice ? `${m.voice.model}|${m.voice.voice}` : ""}
              onChange={(e) => {
                const [model, voice] = e.target.value.split("|");
                void act(`/api/zhiyu/rooms/${roomId}/seat-voice`, {
                  memberId: m.id,
                  voice: e.target.value ? { model, voice } : null,
                });
              }}
            >
              <option value="">{t("zhiyu.room.voiceSeatInherit")}</option>
              {(seatCatalog.entries ?? []).map((e) => (
                <option key={`${e.model}|${e.voice}`} value={`${e.model}|${e.voice}`}>
                  {e.label}
                </option>
              ))}
            </select>
          )}
          {isOwner && m.id !== myMemberId && active && (
            <button type="button" className="inline-action text-destructive" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/remove`, { memberId: m.id })}>
              {t("zhiyu.room.remove")}
            </button>
          )}
        </span>
      </div>
    </li>
  );

  return (
    <aside className="hidden w-64 shrink-0 border-l p-3 md:block" data-testid="zhiyu-roster">
      <h3 className="mb-2 text-xs font-medium">{t("zhiyu.room.roster", { count: members.filter((m) => m.state === "active").length })}</h3>
      <ul className="space-y-1.5">
        {(() => {
          const live = members.filter((m) => m.state === "active");
          const humans = live.filter((m) => m.kind === "user");
          const agents = live.filter((m) => m.kind === "agent" || m.kind === "facade");
          const guests = live.filter((m) => m.kind === "guest");
          const group = (label: string, list: MemberRow[], testid: string) =>
            list.length === 0 ? null : (
              <li key={`grp-${testid}`} className="pt-1 first:pt-0">
                <div className="mb-1 text-xs text-muted-foreground/70" data-testid={testid}>
                  {label} · {list.length}
                </div>
                <ul className="space-y-1.5">{list.map((m) => renderMember(m))}</ul>
              </li>
            );
          return (
            <>
              {group(t("zhiyu.room.group.humans"), humans, "zy-roster-humans")}
              {group(t("zhiyu.room.group.agents"), agents, "zy-roster-agents")}
              {guests.length ? (
                <li key="grp-guests" className="pt-1">
                  <button
                    type="button"
                    className="mb-1 flex w-full items-center gap-1 text-xs text-muted-foreground/70 hover:text-foreground"
                    onClick={() => setGuestsOpen((v) => !v)}
                    data-testid="zy-roster-guests-toggle"
                    aria-expanded={guestsOpen}
                  >
                    <span aria-hidden="true">{guestsOpen ? "▾" : "▸"}</span>
                    {t("zhiyu.room.group.guests", { n: guests.length })}
                  </button>
                  {guestsOpen ? <ul className="space-y-1.5">{guests.map((m) => renderMember(m))}</ul> : null}
                </li>
              ) : null}
            </>
          );
        })()}
      </ul>
    </aside>
  );
}
