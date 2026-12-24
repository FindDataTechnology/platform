// FirstRunCard — the first agent's observation card + start forks
// (first-agent-steward-default).
//
// On the first-run welcome state the resident steward does not greet a blank
// screen: it shows ONE small, checkable observation derived from real state
// (fleets / failed seats / business profile) via GET /api/steward/first-run,
// plus the three ways out — start a team, make an expert, or just talk.
//
// This is the ONLY foreground first-run surface on the welcome state
// (first-agent-default D4): the questionnaire is handled in conversation by the
// steward itself, and the old build-door card is folded in here rather than
// stacked beside it. Spec: chat-welcome-state / first-run-steward.
//
// Honest states: loading, read failure (+retry), and the derivation's own
// empty/observations. The card NEVER invents an observation — the text comes
// verbatim from the server derivation. A fork whose expert this deployment does
// not have says so and points at the market instead of switching to something
// else.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Users, Bot, ArrowRight } from "lucide-react";
import { useChatStore } from "@platform/core";
import type { ClientMessage } from "@platform/core";
import { Button } from "@/components/ui/button";

interface Observation {
  observations: string[];
  gap: { kind?: string; memberId?: string; fleetId?: string | null; text?: string } | null;
  empty?: boolean;
  error?: string | null;
}

const TEAM_EXPERT_ID = "fleet-architect";
const EXPERT_EXPERT_ID = "pack-author";

export function FirstRunCard({
  onPrefill,
  send,
}: {
  onPrefill: (text: string) => void;
  send: (m: ClientMessage) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const agents = useChatStore((s) => s.agents);
  const currentAgent = useChatStore((s) => s.currentAgent);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const pendingConfig = useChatStore((s) => s.pendingConfig);

  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [data, setData] = useState<Observation | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);

  // The gap already carries its own coordinates from the server derivation.
  // Dispatch one action by kind; when the coordinate is absent we render the
  // text only — never a button that goes nowhere (make-firstrun-gap-actionable).
  const gap = data?.gap ?? null;
  const gapAction =
    gap?.kind === "failing-seat" && gap.fleetId
      ? { label: t("chat.welcome.firstRun.gapAction.failingSeat"), run: () => navigate(`/fleets/${encodeURIComponent(gap.fleetId as string)}`) }
      : gap?.kind === "profile-missing"
        ? { label: t("chat.welcome.firstRun.gapAction.profileMissing"), run: () => onPrefill(t("chat.welcome.firstRun.gapAction.profilePrompt")) }
        : null;

  const load = useCallback(() => {
    setState("loading");
    fetch("/api/steward/first-run", { headers: { accept: "application/json" } })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as Observation;
        setData(j);
        setState("ready");
      })
      .catch(() => setState("error"));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (dismissed) return null;

  const hasAgent = (id: string) => agents.some((a) => a.id === id);
  // Route to one of the two Builder experts. Honest on every branch: an agent
  // this deployment does not have is named (with the market entry point) and
  // the composer is left untouched — never a silent no-op.
  const switchTo = (id: string, prefill: string) => {
    if (!hasAgent(id)) {
      setMissing(id);
      return;
    }
    setMissing(null);
    if (id !== currentAgent && !isStreaming && !pendingConfig) {
      send({ type: "set_agent", id });
    }
    onPrefill(prefill);
    // The fork is the user's start choice: the card retires (spec
    // chat-welcome-state — after a choice the welcome state is as before).
    setDismissed(true);
  };

  return (
    <section
      data-testid="chat-welcome-firstrun"
      className="rounded-xl border border-border bg-card/60 p-4"
      aria-labelledby="firstrun-heading"
    >
      <h2 id="firstrun-heading" className="text-sm font-medium text-foreground">
        {t("chat.welcome.firstRun.title")}
      </h2>

      {state === "loading" && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="firstrun-loading">
          {t("chat.welcome.firstRun.loading")}
        </p>
      )}

      {state === "error" && (
        <div className="mt-2 flex items-center gap-2">
          <p className="text-xs text-muted-foreground">{t("chat.welcome.firstRun.failed")}</p>
          <Button variant="bare"
            type="button"
            onClick={load}
            className="text-xs text-primary hover:underline"
            data-testid="firstrun-retry"
          >
            {t("chat.welcome.firstRun.retry")}
          </Button>
        </div>
      )}

      {state === "ready" && data && (data.observations?.length || data.gap?.text) ? (
        <div className="mt-2 flex flex-col gap-2" data-testid="firstrun-body">
          {data.observations?.length ? (
            <ul className="flex flex-col gap-1" data-testid="firstrun-observations">
              {data.observations.map((line) => (
                <li key={line} className="text-xs text-foreground/90">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
          {data.gap?.text ? (
            <div className="flex flex-wrap items-center gap-2" data-testid="firstrun-gap-row">
              <p className="text-xs text-warning" data-testid="firstrun-gap">
                {t("chat.welcome.firstRun.gap")}
                {data.gap.text}
              </p>
              {gapAction ? (
                <Button variant="bare"
                  type="button"
                  onClick={gapAction.run}
                  data-testid="firstrun-gap-action"
                  className="inline-flex items-center gap-1 rounded-md border border-warning/40 px-2 py-1 text-xs text-warning hover:bg-warning/10"
                >
                  {gapAction.label}
                  <ArrowRight className="h-3 w-3" />
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* The forks NEVER depend on the observation having loaded: a read
          failure must not remove the only "start here" entry the welcome state
          has (spec first-run-steward: degrade honestly, keep the door). */}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="bare"
          type="button"
          data-testid="firstrun-start-team"
          onClick={() => switchTo(TEAM_EXPERT_ID, t("chat.welcome.door.prefill.team"))}
          className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
        >
          <Users className="h-3.5 w-3.5" /> {t("chat.welcome.firstRun.startTeam")}
        </Button>
        <Button variant="bare"
          type="button"
          data-testid="firstrun-start-expert"
          onClick={() => switchTo(EXPERT_EXPERT_ID, t("chat.welcome.door.prefill.expert"))}
          className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
        >
          <Bot className="h-3.5 w-3.5" /> {t("chat.welcome.firstRun.startExpert")}
        </Button>
        <Button variant="bare"
          type="button"
          data-testid="firstrun-just-chat"
          onClick={() => setDismissed(true)}
          className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          {t("chat.welcome.firstRun.justChat")} <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {missing && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="firstrun-missing">
          <span className="text-muted-foreground">
            {t("chat.welcome.door.missing", {
              name:
                missing === TEAM_EXPERT_ID
                  ? t("chat.welcome.door.team.expertName")
                  : t("chat.welcome.door.expert.expertName"),
            })}
          </span>
          <Button variant="bare"
            type="button"
            data-testid="firstrun-missing-market"
            onClick={() => navigate("/agents")}
            className="text-primary hover:underline"
          >
            {t("chat.welcome.door.gotoMarket")}
          </Button>
        </div>
      )}
    </section>
  );
}
