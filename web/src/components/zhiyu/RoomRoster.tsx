// RoomRoster.tsx — the zhiyu room's presence panel (split out of ZhiyuRoomPage,
// openspec: split-zhiyu-room-monolith). Grouped presence (humans / agents /
// guests-collapsed) plus the per-member actions. Presentation only: every action
// is gated exactly as before and goes through the same `act()` API helper.
//
// Layout: compact rows (dot · name · kind) with the actions revealed on hover —
// a 25-seat room used to render one tall card per seat (voice dropdown + remove
// always visible), a wall of identical boxes that pushed everything else out.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { voiceEntryLabel, type VoiceCatalog } from "@/lib/voice";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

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
  const { t, i18n } = useTranslation();
  const [guestsOpen, setGuestsOpen] = useState(false);

  const presenceLabel = (m: MemberRow) => {
    if (m.kind === "user" || m.kind === "facade") return t(`zhiyu.room.presence.${m.presence}`);
    return t("zhiyu.room.presence.seated");
  };
  const presenceDot = (m: MemberRow) =>
    m.presence === "active"
      ? "bg-status-running"
      : m.presence === "away"
        ? "bg-muted-foreground/50"
        : "bg-primary";

  const renderMember = (m: MemberRow) => (
    <li
      key={m.id}
      className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
      title={`${t(`zhiyu.kind.${m.kind}`)} · ${presenceLabel(m)}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${presenceDot(m)}`} aria-hidden="true" />
      {/* kind is already the group header (人类/智能体/访客) — repeating it per
          row truncated every name to one glyph. The tooltip still names it. */}
      <span className="min-w-0 flex-1 truncate">{m.display}</span>
      <span className="flex shrink-0 items-center gap-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        {m.kind === "user" && me && m.ref !== me.ref && active && (
          <Button variant="bare" type="button" className="text-[11px] text-primary hover:underline" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/call`, { target: m.ref })} data-testid={`zy-call-${m.ref}`}>
            {t("zhiyu.room.call")}
          </Button>
        )}
        {m.kind === "facade" && me && m.onBehalfOf === me.ref && active && (
          m.presence === "on_duty" ? (
            <Button variant="bare" type="button" className="text-[11px] text-primary hover:underline" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/takeover`)} data-testid="zy-takeover">
              {t("zhiyu.room.takeOver")}
            </Button>
          ) : (
            <Button variant="bare" type="button" className="text-[11px] text-primary hover:underline" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/handback`)} data-testid="zy-handback">
              {t("zhiyu.room.handBack")}
            </Button>
          )
        )}
        {(m.kind === "agent" || m.kind === "facade") && isOwner && seatCatalog && active && (
          <Select unstyled
            className="h-7 max-w-[6rem] rounded border border-input bg-background px-1 text-[11px]"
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
                {voiceEntryLabel(e, i18n.language)}
              </option>
            ))}
          </Select>
        )}
        {isOwner && m.id !== myMemberId && active && (
          <Button variant="bare" type="button" className="text-[11px] text-destructive hover:underline" onClick={() => void act(`/api/zhiyu/rooms/${roomId}/remove`, { memberId: m.id })}>
            {t("zhiyu.room.remove")}
          </Button>
        )}
      </span>
    </li>
  );

  return (
    <aside className="hidden w-64 shrink-0 border-l p-2 md:block" data-testid="zhiyu-roster">
      <h3 className="mb-1 px-1 text-xs font-medium">{t("zhiyu.room.roster", { count: members.filter((m) => m.state === "active").length })}</h3>
      <ul className="flex flex-col gap-0.5">
        {(() => {
          const live = members.filter((m) => m.state === "active");
          const humans = live.filter((m) => m.kind === "user");
          const agents = live.filter((m) => m.kind === "agent" || m.kind === "facade");
          const guests = live.filter((m) => m.kind === "guest");
          const group = (label: string, list: MemberRow[], testid: string) =>
            list.length === 0 ? null : (
              <li key={`grp-${testid}`} className="pt-1 first:pt-0">
                <div className="mb-0.5 px-1 text-[11px] text-muted-foreground/70" data-testid={testid}>
                  {label} · {list.length}
                </div>
                <ul className="flex flex-col gap-0.5">{list.map((m) => renderMember(m))}</ul>
              </li>
            );
          return (
            <>
              {group(t("zhiyu.room.group.humans"), humans, "zy-roster-humans")}
              {group(t("zhiyu.room.group.agents"), agents, "zy-roster-agents")}
              {guests.length ? (
                <li key="grp-guests" className="pt-1">
                  <Button variant="bare"
                    type="button"
                    className="mb-0.5 flex w-full items-center gap-1 px-1 text-[11px] text-muted-foreground/70 hover:text-foreground"
                    onClick={() => setGuestsOpen((v) => !v)}
                    data-testid="zy-roster-guests-toggle"
                    aria-expanded={guestsOpen}
                  >
                    <span aria-hidden="true">{guestsOpen ? "▾" : "▸"}</span>
                    {t("zhiyu.room.group.guests", { n: guests.length })}
                  </Button>
                  {guestsOpen ? <ul className="flex flex-col gap-0.5">{guests.map((m) => renderMember(m))}</ul> : null}
                </li>
              ) : null}
            </>
          );
        })()}
      </ul>
    </aside>
  );
}
