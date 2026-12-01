// ChatWelcome — the empty-state surface for the chat page.
//
// Rendered when `turns.length === 0` (mutually exclusive with `<Chat /> +
// <ChatHeader /> + <Composer />`). Greets the user, surfaces 4 suggested prompt
// cards, lists recent sessions (expandable), and shows the active model/agent
// as a subtle footer.
//
// The four cards FOLLOW the selected expert (add-onboarding-tutorial): a pack
// expert with prompt content in the client module shows that pack's domain
// prompts; a custom preset or focused role without pack content shows the
// focused-mode generic set (i18n); everything else keeps the default general
// set. Clicking a card PREFILLS the composer instead of sending — unchanged
// for every set (spec: chat-welcome-state).

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Database, Sparkles, Search, PenLine, Wand2, ArrowRight, type LucideIcon } from "lucide-react";
import { useChatStore } from "@platform/core";
import { AssistantPicker } from "@/components/AssistantPicker";
import { IntentOnboarding } from "@/components/IntentOnboarding";
import { FirstResultGuidance } from "@/components/FirstResultGuidance";
import { DomainGuide } from "@/components/DomainGuide";
import { TeamBuildingDoor } from "@/components/TeamBuildingDoor";
import { FirstRunCard } from "@/components/FirstRunCard";
import { LocalFileButton } from "@/components/preview/LocalFileButton";
import { useOnboardingStage } from "@/hooks/useOnboardingStage";
import { promptsFor } from "@/lib/packGuides";
import type { ClientMessage } from "@platform/core";

// Default set — stable identity: key → i18n key pair + icon. The prompt text
// lives in the locale bundles so zh-CN lands first and the other four locales
// follow. Each exercises something only this product does (documents RAG,
// skills, tool-assisted lookup, daily writing).
const DEFAULT_PROMPTS: { key: string; icon: LucideIcon }[] = [
  { key: "docs", icon: Database },
  { key: "skills", icon: Sparkles },
  { key: "tools", icon: Search },
  { key: "write", icon: PenLine },
];

const FOCUSED_ICONS: LucideIcon[] = [Wand2, Sparkles, PenLine, Database];

interface PromptCard {
  key: string;
  icon: LucideIcon;
  title: string;
  text: string;
}

const RECENT_PREVIEW = 5;

interface Props {
  // Prefill the composer with a suggested prompt (ChatPage owns the draft so
  // it survives the welcome → in-session branch swap).
  onPrefill: (text: string) => void;
  // Recent-row navigation still needs the WS `send`.
  send: (m: ClientMessage) => void;
  // Domain entry (`?domain=<id>`): show that domain's guide instead of the
  // generic first-run surfaces.
  domainId?: string | null;
}

export function ChatWelcome({ onPrefill, send, domainId }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sessions = useChatStore((s) => s.sessions);
  const currentModel = useChatStore((s) => s.currentModel);
  const currentAgent = useChatStore((s) => s.currentAgent);
  const agents = useChatStore((s) => s.agents);
  const [showAllRecent, setShowAllRecent] = useState(false);

  // First-run surfaces (first-run-onboarding): the server stage decides which
  // one foreground surface renders. `questionnaireActive` is owned by the child
  // (it spans ask→confirm→done); the door and the guidance defer to it.
  const { stage, readyRoles, profile, advance } = useOnboardingStage();
  const domainMode = Boolean(domainId);
  const [questionnaireActive, setQuestionnaireActive] = useState(false);
  const [replay, setReplay] = useState(false);

  // Help-center replay of the first-result guidance (does not move the stage).
  useEffect(() => {
    const onReplay = () => setReplay(true);
    window.addEventListener("onboarding:replay", onReplay);
    return () => window.removeEventListener("onboarding:replay", onReplay);
  }, []);

  // A `new` stage with no recipe-ready role has no questionnaire to show —
  // advance as if skipped so the user isn't trapped (spec: no questionnaire
  // surface when no role is recipe-ready).
  useEffect(() => {
    if (!domainMode && stage === "new" && readyRoles.length === 0 && !questionnaireActive) {
      void advance("provisioned");
    }
  }, [domainMode, stage, readyRoles.length, questionnaireActive, advance]);

  // Help-center replay of the first-result guidance. An explicit user request
  // outranks the current surface: it shows the guidance even while the
  // questionnaire is still open, and never moves the stage.
  const showGuidance = !domainMode && (replay || (!questionnaireActive && stage === "provisioned"));
  // Door is a secondary entry: allowed at `new` (the ask phase) and `done`, but
  // not while the configuration confirmation (`role_answered`) or the
  // first-result guidance owns the surface. It sits BELOW the prompts, so it
  // does not compete with the questionnaire's ask phase.
  const showDoor = !domainMode && !replay && !showGuidance && (stage === "new" || stage === "done");
  // First-run observation card (first-agent-steward-default): independent slot,
  // never while the questionnaire owns the surface; coexists with the door.
  const showFirstRun = !domainMode && !replay && !questionnaireActive && !showGuidance && (stage === "new" || stage === "done");

  // Most-recently-updated first. updatedAt is string | number (legacy stores
  // used epoch ms); coerce to a string for the comparison.
  const sorted = useMemo(
    () =>
      sessions
        .slice()
        .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))),
    [sessions],
  );
  const recent = showAllRecent ? sorted : sorted.slice(0, RECENT_PREVIEW);

  const agentName = useMemo(() => {
    if (!currentAgent || currentAgent === "local") return null;
    return agents.find((a) => a.id === currentAgent)?.name || currentAgent;
  }, [currentAgent, agents]);

  // Prompt-set dispatch (spec: chat-welcome-state). Pack prompts come from
  // the client content module (zh content); the focused set is i18n chrome.
  const cards = useMemo<PromptCard[]>(() => {
    const info = currentAgent ? agents.find((a) => a.id === currentAgent) : undefined;
    const packPrompts = promptsFor(info?.packId);
    if (packPrompts) {
      return packPrompts.map((p, i) => ({ key: `pack-${i}`, icon: FOCUSED_ICONS[i % FOCUSED_ICONS.length] ?? Wand2, ...p }));
    }
    if (info?.customPreset || info?.packId) {
      return FOCUSED_ICONS.map((icon, i) => ({
        key: `focused-${i + 1}`,
        icon,
        title: t(`chat.welcome.promptsFocused.${i + 1}.title`),
        text: t(`chat.welcome.promptsFocused.${i + 1}.text`),
      }));
    }
    return DEFAULT_PROMPTS.map(({ key, icon }) => ({
      key,
      icon,
      title: t(`chat.welcome.prompts.${key}.title`),
      text: t(`chat.welcome.prompts.${key}.text`),
    }));
  }, [agents, currentAgent, t]);

  return (
    <div
      data-testid="chat-welcome"
      className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-10"
    >
      {/* my-auto, not justify-center: an overflowing flex-centered child splits
          the overflow above AND below, and scrollTop cannot go negative — the
          top of the content becomes permanently unreachable (the copilot
          dock's short iframe hid the greeting's first row). Margin auto
          centers only while the content fits and collapses to top-aligned
          (fully scrollable) when it does not. */}
      <div className="mx-auto my-auto flex w-full max-w-4xl flex-col gap-8">
        {/* Greeting */}
        <h1 className="text-[1.75rem] font-semibold tracking-tight text-foreground">
          {t("chat.welcome.greeting")}
        </h1>

        {/* Foreground first-run surface (first-run-onboarding): exactly one —
            the questionnaire (new / role_answered, spanning ask→confirm→done
            inside the child) or, at `provisioned`, the first-result guidance.
            The server stage is the only switch; local markers never decide.
            A help-center replay (explicit user request) takes the surface. */}
        {domainMode ? <DomainGuide domainId={domainId as string} onPrefill={onPrefill} /> : null}
        {domainMode || replay ? null : (
          <IntentOnboarding
            stage={stage}
            readyRoles={readyRoles}
            profile={profile}
            onStageChange={advance}
            onActiveChange={setQuestionnaireActive}
            onProvisioned={() => void advance("provisioned")}
          />
        )}
        {showGuidance ? (
          <FirstResultGuidance
            mode={replay ? "replay" : "provisioned"}
            onDone={() => {
              if (replay) {
                setReplay(false);
              } else {
                void advance("done");
              }
            }}
          />
        ) : null}

        {/* First-run observation card — the "first agent" reads real state and
            offers a start-here fork (reuses set_agent/prefill, nothing installs). */}
        {showFirstRun ? <FirstRunCard onPrefill={onPrefill} send={send} /> : null}

        {/* The unified assistant picker (simplify-chat-and-agents-ia): who
            this conversation runs with — standard, pack roles, clusters, and
            the user's own experts in one selector. Nothing to choose renders
            nothing. */}
        <AssistantPicker send={send} variant="welcome" />

        {/* Suggested prompts */}
        <section aria-labelledby="welcome-prompts-heading" className="flex flex-col gap-3">
          <h2 id="welcome-prompts-heading" className="text-sm font-medium text-muted-foreground">
            {t("chat.welcome.suggestedPrompts")}
          </h2>
          {/* Was a 2x2 grid of identical bordered cards — the "card scaffold"
              the craft floor flags. A single command-list reads denser, ranks
              the titles cleanly, and turns the whole block into one surface. */}
          <ul className="flex flex-col overflow-hidden rounded-xl border border-border bg-card/60">
            {cards.map(({ key, icon: Icon, title, text }) => {
              return (
                <li key={key}>
                  <button
                    type="button"
                    data-testid="welcome-prompt-card"
                    data-prompt-key={key}
                    onClick={() => onPrefill(text)}
                    className="group flex w-full items-center gap-3 border-b border-border/60 px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">{title}</span>
                      {/* Preview collapses the multi-line starter template to its
                          first line — the prefill keeps the full text. */}
                      <span className="truncate text-xs text-muted-foreground">
                        {text.replace(/\s*\n+\s*/g, " ")}
                      </span>
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* The build door (add-team-building-first-run): a secondary entry BELOW
            the suggested prompts (first-run-onboarding sequencing) — it never
            displaces the 4 prompt cards, and it hides while the questionnaire
            or the first-result guidance owns the surface. Clicking a choice
            switches the expert and prefills; nothing installs or starts. */}
        {showDoor ? <TeamBuildingDoor onPrefill={onPrefill} send={send} /> : null}

        {/* Recent chats — hidden when empty */}
        {sorted.length > 0 && (
          <section aria-labelledby="welcome-recent-heading" className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 id="welcome-recent-heading" className="text-sm font-medium text-muted-foreground">
                {t("chat.welcome.recentChats")}
              </h2>
              {sorted.length > RECENT_PREVIEW && (
                <button
                  type="button"
                  data-testid="welcome-view-all"
                  onClick={() => setShowAllRecent((v) => !v)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                >
                  {showAllRecent ? t("chat.welcome.viewLess") : t("chat.welcome.viewAll")}
                </button>
              )}
            </div>
            <ul className="flex flex-col gap-1">
              {recent.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    data-testid="welcome-recent-row"
                    data-session-id={s.id}
                    onClick={() => send({ type: "switch_session", id: s.id })}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-muted"
                  >
                    <span className="truncate text-foreground">{s.title}</span>
                    {s.updatedAt && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {new Date(s.updatedAt).toLocaleString()}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Footer: model + agent */}
        <footer className="flex items-center gap-3 border-t border-border pt-4 text-xs text-muted-foreground">
          {/* Preview a file without starting a conversation — the welcome state
              is where "just show me this file" most often lands. */}
          <LocalFileButton className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-muted hover:text-foreground" />
          {currentModel && (
            <button
              type="button"
              data-testid="welcome-model-footer"
              onClick={() => navigate("/models")}
              className="rounded-md px-2 py-1 hover:bg-muted hover:text-foreground"
            >
              {t("chat.welcome.modelFooter", { model: currentModel })}
            </button>
          )}
          {agentName && (
            <button
              type="button"
              data-testid="welcome-agent-footer"
              onClick={() => navigate("/agents")}
              className="rounded-md px-2 py-1 hover:bg-muted hover:text-foreground"
            >
              {t("chat.welcome.agentFooter", { agent: agentName })}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
