// 千面 (facet) conversation surface — openspec: facet-market-conversation-surface.
//
// The window is facet's own mount of the ONE conversation presentation: the
// turns render through the same chat-kit components 壹座 uses (reached through
// the existing `@` alias), and the session comes from the conversation client
// — the C3 hosted endpoint by default, or a configured C2 local gateway.
//
// What changed here (2.1): the presenter used to be fed a fake controller
// ("facet has no conversation surface of its own"); nothing drove a live
// session and the real conversation lived in 壹座. The transcript is now the
// client's snapshot. The kit's own store-bound seams (block toggles, socket
// status) are the shared components' internals, not facet's shortcut: this
// file imports no store and fabricates no turn.
//
// 3.1 is the other half: when the endpoint is unreachable, the visitor is not
// signed in, or no provider is configured, the window SAYS SO and offers the
// next step. It never paints a fake conversation to fill the panel.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { ForkableTurn, VersionToggle } from "@finddatatechnology/facet-components/chat/primitives";
import { AssistantTurn } from "@platform/core/shared/components/chat-kit/AssistantTurn";
import { UserTurn } from "@platform/core/shared/components/chat-kit/UserTurn";
import { ComposerShell } from "@platform/core/shared/components/chat-kit/ComposerShell";
import { Button } from "@platform/core/shared/components/ui/button";
import {
  createConversationClient,
  idleConversationSnapshot,
  normalizeByokProvider,
  resolveConversationEndpoint,
  type ByokProvider,
  type ConversationClient,
  type ConversationFailure,
  type ConversationSnapshot,
  type FailureKind,
  type NextStep,
} from "./lib/conversation-client";
import { forkedRoundNumber, transcriptRows, type ForkVersion } from "./lib/fork-replay";
import { readLocalProvider } from "./lib/localProvider";

/** Facet's transcript: the client's snapshot, rendered by the shared kit.
 *  A pure function of the snapshot — no store, no identity, no fetch here.
 *
 *  conversation-editor-replay 4.2: every user turn carries the shared
 *  `ForkableTurn` entry (the host injects the capability, so a deployment
 *  without fork renders the turns and no dead control), and a re-asked round
 *  renders the shared `VersionToggle` once both replies exist. The switch is a
 *  VIEW: the stored turns are never rewritten by it. */
export interface ConversationTranscriptProps {
  snapshot: ConversationSnapshot;
  /** Host capability: cut the conversation at this user turn. */
  onFork?: (turnId: string) => void;
  /** Host capability: choose which reply of the re-asked round is shown. */
  onSelectVersion?: (version: ForkVersion) => void;
  /** A turn is on the wire — forking is not available right now. */
  forkDisabled?: boolean;
  labels?: {
    fork?: { forkFromHere: string; hint: string };
    version?: { group: string; original: string; replacement: string };
  };
}

export function ConversationTranscript({
  snapshot,
  onFork,
  onSelectVersion,
  forkDisabled = false,
  labels,
}: ConversationTranscriptProps) {
  // The rows (who is forkable, which reply carries the switch, which text the
  // active version shows) are decided in lib/fork-replay.ts and proven there.
  // This function only maps a row onto a kit component.
  const rows = transcriptRows(snapshot, { canFork: Boolean(onFork) && !forkDisabled });
  return (
    <div data-testid="facet-conversation" className="mx-auto flex max-w-4xl flex-col gap-6">
      {rows.map((row) =>
        row.kind === "user" ? (
          <ForkableTurn
            key={row.turnId}
            turnId={row.turnId}
            onFork={row.forkable ? onFork : undefined}
            disabled={forkDisabled}
            labels={labels?.fork}
          >
            <UserTurn text={row.text} />
          </ForkableTurn>
        ) : (
          <AssistantTurnWithVersions
            key={row.turnId}
            turn={row.turn}
            toggle={row.toggle}
            textOverride={row.textOverride}
            onSelectVersion={onSelectVersion}
            labels={labels?.version}
          />
        ),
      )}
    </div>
  );
}

/** One assistant turn plus its version switch (when the round was re-asked).
 *  The switch sits ABOVE the reply so the reader sees which version they are
 *  in before reading it. */
function AssistantTurnWithVersions({
  turn,
  toggle,
  textOverride,
  onSelectVersion,
  labels,
}: {
  turn: Extract<ConversationSnapshot["turns"][number], { role: "assistant" }>;
  toggle: { originalTurnId: string; replacementTurnId: string; active: ForkVersion } | null;
  textOverride: string | null;
  onSelectVersion?: (version: ForkVersion) => void;
  labels?: { group: string; original: string; replacement: string };
}) {
  const shown =
    textOverride === null ? turn : { ...turn, blocks: [{ kind: "text" as const, text: textOverride }] };
  return (
    <div className="flex flex-col" data-replay-version={toggle?.active ?? "none"}>
      {toggle ? (
        <VersionToggle
          originalTurnId={toggle.originalTurnId}
          replacementTurnId={toggle.replacementTurnId}
          active={toggle.active}
          onChange={(version) => onSelectVersion?.(version)}
          labels={labels}
        />
      ) : null}
      <AssistantTurn turn={shown} />
    </div>
  );
}

/** Re-asked-round banner: the lineage, read-side, in the conversation head. */
function ForkLineageNote({ snapshot }: { snapshot: ConversationSnapshot }) {
  const { t } = useTranslation();
  const replay = snapshot.replay;
  if (!replay) return null;
  return (
    <p
      className="mb-3 rounded-md bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground"
      data-testid="facet-conversation-lineage"
      data-forked-from={replay.forkedFrom.sessionId}
      data-forked-turn={replay.forkedFrom.turnId}
    >
      {t("facetShell.conversation.forkedFromBanner", { turn: forkedRoundNumber(snapshot) ?? 1 })}
    </p>
  );
}

export interface ConversationWindowProps {
  open: boolean;
  onClose: () => void;
  /** The window's own name (pack / team scoped, supplied by the host). */
  title: string;
  /** One line of context: which pack or team this conversation is about. */
  context?: string;
  /** The secondary escape hatch kept from the old jump: 去壹座做更多. The
   *  conversation itself stays here. */
  platformUrl: string;
  /** C2 local gateway override (`VITE_FACET_CONVERSATION_GATEWAY`); the
   *  hosted lane is the default. */
  gateway?: string | null;
  /** Whether this deployment can honour a sign-in (whoami loginEnabled). */
  loginEnabled?: boolean;
}

const FAILURE_TEXT: Record<FailureKind, string> = {
  unreachable: "facetShell.conversation.failure.unreachable",
  unauthenticated: "facetShell.conversation.failure.unauthenticated",
  "no-provider": "facetShell.conversation.failure.noProvider",
  "invalid-provider": "facetShell.conversation.failure.invalidProvider",
  "provider-auth": "facetShell.conversation.failure.providerAuth",
  limit: "facetShell.conversation.failure.limit",
  busy: "facetShell.conversation.failure.busy",
  "session-gone": "facetShell.conversation.failure.sessionGone",
  "stream-closed": "facetShell.conversation.failure.streamClosed",
  "turn-failed": "facetShell.conversation.failure.turnFailed",
  "endpoint-config": "facetShell.conversation.failure.gatewayInvalid",
  "endpoint-error": "facetShell.conversation.failure.endpointError",
};

const STEP_TEXT: Record<NextStep, string> = {
  retry: "facetShell.conversation.retry",
  login: "facetShell.conversation.loginPath",
  "configure-provider": "facetShell.conversation.configure",
  "new-session": "facetShell.conversation.newSession",
  "fix-endpoint": "facetShell.conversation.fixEndpoint",
  "open-platform": "facetShell.conversation.gotoPlatform",
};

export function ConversationWindow({
  open,
  onClose,
  title,
  context,
  platformUrl,
  gateway = null,
  loginEnabled = false,
}: ConversationWindowProps) {
  const { t } = useTranslation();
  const { snapshot, clientRef } = useConversationSession(open, gateway);
  const [provider, setProvider] = useState<ByokProvider | null>(null);
  const [providerFormOpen, setProviderFormOpen] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // A fresh window starts with a fresh conversation: the provider (a secret,
  // held in component state only) must not outlive the panel that used it.
  useEffect(() => {
    if (open) return;
    setProvider(null);
    setProviderFormOpen(false);
    setDraft("");
  }, [open]);

  // facet-settings-surface 3.3: a provider saved in the settings pane (this
  // browser's localStorage) starts the hosted session without re-typing the
  // key. It still rides request bodies only — read at open, never persisted
  // server-side (the endpoint keeps it request-scoped, session-routes.js).
  useEffect(() => {
    if (!open) return;
    setProvider((cur) => cur ?? readLocalProvider());
  }, [open]);

  // Start the session as soon as a provider exists. No provider = we do not
  // fire a doomed request; the panel renders the two ways out instead.
  useEffect(() => {
    if (!open || !provider) return;
    const client = clientRef.current;
    if (!client || client.getSnapshot().sessionId) return;
    void client.start({ provider });
  }, [open, provider, clientRef]);

  const failure = snapshot.failure;
  const streaming = snapshot.phase === "streaming";
  const noProvider = !provider && !failure;

  const lastUserTurn = [...snapshot.turns].reverse().find((turn) => turn.role === "user");
  const lastUserText = lastUserTurn && lastUserTurn.role === "user" ? lastUserTurn.text : null;

  const newSession = () => {
    const client = clientRef.current;
    if (!client) return;
    client.reset();
    if (provider) void client.start({ provider });
  };

  const retry = () => {
    const client = clientRef.current;
    if (!client) return;
    if (!client.getSnapshot().sessionId) {
      newSession();
      return;
    }
    if (lastUserText) void client.sendTurn(lastUserText);
  };

  const onStep = (step: NextStep) => {
    switch (step) {
      case "retry":
        retry();
        return;
      case "new-session":
        newSession();
        return;
      case "configure-provider":
        setProviderFormOpen(true);
        return;
      case "login":
        window.location.href = failure?.loginUrl ?? "/auth/login";
        return;
      case "open-platform":
        window.open(platformUrl, "_blank", "noopener");
        return;
      case "fix-endpoint":
        // Nothing the panel can repair: the value is deployment config.
        return;
    }
  };

  const send = () => {
    const text = draft.trim();
    if (!text || streaming) return;
    const client = clientRef.current;
    if (!client) return;
    setDraft("");
    void client.sendTurn(text);
  };

  // conversation-editor-replay 4.2: the fork entry. The endpoint swaps the live
  // session for one that already owns the prefix, and the edited wording lands
  // in the composer — never auto-sent, so the user chooses the new phrasing.
  // A refusal is NOT swallowed: the client folds it into `snapshot.failure`
  // and the window renders it like any other honest state.
  const forkAt = async (turnId: string) => {
    const client = clientRef.current;
    if (!client) return;
    const result = await client.fork(turnId);
    if (result.ok) setDraft(result.prefill);
  };

  const selectVersion = (version: ForkVersion) => {
    clientRef.current?.showVersion(version);
  };

  const forkLabels = {
    forkFromHere: t("facetShell.conversation.forkFromHere"),
    hint: t("facetShell.conversation.forkHint"),
  };
  const versionLabels = {
    group: t("facetShell.conversation.versionGroup"),
    original: t("facetShell.conversation.versionOriginal"),
    replacement: t("facetShell.conversation.versionNew"),
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter is a newline — the composer contract 壹座 users
    // already have. IME composition is not a send.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="facet-conversation-window">
      <button
        type="button"
        aria-label={t("facetShell.conversation.close")}
        className="absolute inset-0 bg-black/30"
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-border bg-background shadow-xl"
      >
        <header className="flex items-start gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            {context && <p className="truncate text-xs text-muted-foreground">{context}</p>}
          </div>
          <button
            type="button"
            aria-label={t("facetShell.conversation.close")}
            data-testid="facet-conversation-close"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>

        <div className="flex-1 overflow-auto px-4 py-4" data-testid="facet-conversation-body">
          <ForkLineageNote snapshot={snapshot} />
          {snapshot.turns.length > 0 && (
            <ConversationTranscript
              snapshot={snapshot}
              onFork={provider && snapshot.sessionId ? (turnId) => void forkAt(turnId) : undefined}
              onSelectVersion={selectVersion}
              forkDisabled={streaming}
              labels={{ fork: forkLabels, version: versionLabels }}
            />
          )}

          {noProvider ? (
            <NoProviderState
              formOpen={providerFormOpen}
              loginEnabled={loginEnabled}
              onOpenForm={() => setProviderFormOpen(true)}
              onCancel={() => setProviderFormOpen(false)}
              loginUrl={failure?.loginUrl ?? "/auth/login"}
              onSubmit={(next) => {
                setProvider(next);
                setProviderFormOpen(false);
              }}
              platformUrl={platformUrl}
            />
          ) : failure ? (
            <FailureState failure={failure} loginEnabled={loginEnabled} onStep={onStep} />
          ) : snapshot.turns.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="facet-conversation-empty">
              {t(snapshot.phase === "starting" ? "facetShell.conversation.starting" : "facetShell.conversation.empty")}
            </p>
          ) : null}
        </div>

        {provider && snapshot.sessionId && (
          <div className="border-t border-border px-4 py-3">
            <ComposerShell
              layout="row"
              cardClassName="items-end rounded-xl border border-border bg-background px-3 py-2 focus-within:border-primary"
              controls={
                streaming ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="facet-conversation-stop"
                    onClick={() => clientRef.current?.cancelTurn()}
                  >
                    {t("facetShell.conversation.stop")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    data-testid="facet-conversation-send"
                    disabled={!draft.trim()}
                    onClick={send}
                  >
                    {t("facetShell.conversation.send")}
                  </Button>
                )
              }
            >
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                data-testid="facet-conversation-input"
                placeholder={t("facetShell.conversation.placeholder")}
                className="min-h-[24px] w-full resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
            </ComposerShell>
          </div>
        )}

        <footer className="flex items-center justify-between gap-2 border-t border-border px-4 py-2">
          <span className="text-[11px] text-muted-foreground">{t("facetShell.conversation.localNote")}</span>
          {/* The old jump survives as a SECONDARY link: the conversation stays
              in 千面; 壹座 is where you go for the rest. */}
          <a
            href={platformUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="facet-conversation-platform-link"
            className="shrink-0 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {t("facetShell.conversation.gotoPlatform")}
          </a>
        </footer>
      </section>
    </div>
  );
}

// ── client wiring (kept out of the JSX so the lifecycle is one readable block)

/** ONE client per open window: it owns the fold the transcript renders and the
 *  requests the composer fires. Closing the panel stops the session, which is
 *  also where the endpoint drops every provider reference. */
function useConversationSession(open: boolean, gateway: string | null) {
  const [snapshot, setSnapshot] = useState<ConversationSnapshot>(idleConversationSnapshot);
  const clientRef = useRef<ConversationClient | null>(null);

  useEffect(() => {
    if (!open) return;
    const resolution = resolveConversationEndpoint({ gateway, origin: window.location.origin });
    if (!resolution.ok) {
      // An unusable gateway is an honest config failure; it must NOT
      // silently fall back to the hosted lane with the visitor's key.
      setSnapshot({ ...idleConversationSnapshot(), phase: "error", failure: resolution.failure });
      return;
    }
    const client = createConversationClient({ endpoint: resolution.endpoint });
    clientRef.current = client;
    setSnapshot(client.getSnapshot());
    const unsubscribe = client.subscribe(() => setSnapshot(client.getSnapshot()));
    return () => {
      unsubscribe();
      client.cancelTurn();
      void client.stop();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [open, gateway]);

  return { snapshot, clientRef };
}

// ── the honest states ──────────────────────────────────────────────────────

function FailureState({
  failure,
  loginEnabled,
  onStep,
}: {
  failure: ConversationFailure;
  loginEnabled: boolean;
  onStep: (step: NextStep) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4" data-testid="facet-conversation-unavailable">
      <h3 className="text-sm font-medium" data-testid="facet-conversation-unavailable-title">
        {t("facetShell.conversation.unavailableTitle")}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground" data-failure-kind={failure.kind}>
        {t(FAILURE_TEXT[failure.kind])}
      </p>
      {failure.detail && (
        <p className="mt-1 break-words text-xs text-muted-foreground/80" data-testid="facet-conversation-unavailable-detail">
          {failure.detail}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {failure.nextSteps.map((step) => {
          // "login" is only a real path when the deployment can log someone in.
          if (step === "login" && !loginEnabled) return null;
          // "fix-endpoint" is deployment config — a button would be a dead
          // control, so the detail line above carries it instead.
          if (step === "fix-endpoint") return null;
          return (
            <Button key={step} size="sm" variant="outline" data-testid={`facet-conversation-step-${step}`} onClick={() => onStep(step)}>
              {t(STEP_TEXT[step])}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

/** No provider: the two ways out the spec names — bring your own, or sign in
 *  to the platform. The panel never invents a session to fill the space. */
function NoProviderState({
  formOpen,
  loginEnabled,
  loginUrl,
  platformUrl,
  onOpenForm,
  onCancel,
  onSubmit,
}: {
  formOpen: boolean;
  loginEnabled: boolean;
  loginUrl: string;
  platformUrl: string;
  onOpenForm: () => void;
  onCancel: () => void;
  onSubmit: (provider: ByokProvider) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4" data-testid="facet-conversation-no-provider">
      <h3 className="text-sm font-medium">{t("facetShell.conversation.noProviderTitle")}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t("facetShell.conversation.noProviderBody")}</p>
      {!formOpen ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" data-testid="facet-conversation-provider-open" onClick={onOpenForm}>
            {t("facetShell.conversation.configure")}
          </Button>
          {loginEnabled && (
            <Button
              size="sm"
              variant="outline"
              data-testid="facet-conversation-login"
              onClick={() => {
                window.location.href = loginUrl;
              }}
            >
              {t("facetShell.conversation.loginPath")}
            </Button>
          )}
          <a href={platformUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground underline-offset-2 hover:underline">
            {t("facetShell.conversation.gotoPlatform")}
          </a>
        </div>
      ) : (
        <ProviderForm onCancel={onCancel} onSubmit={onSubmit} />
      )}
    </div>
  );
}

/** BYOK entry. The key lives in this component's state until submit; it is
 *  never written to storage and the form says so. */
function ProviderForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (provider: ByokProvider) => void }) {
  const { t } = useTranslation();
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = normalizeByokProvider({ baseUrl, apiKey, model });
    if (!normalized.ok) {
      const missing = normalized.failure.missing;
      setError(
        missing?.length
          ? t("facetShell.conversation.providerIncomplete", { missing: missing.join(", ") })
          : normalized.failure.detail,
      );
      return;
    }
    setError(null);
    onSubmit(normalized.provider);
  };

  return (
    <form className="mt-3 flex flex-col gap-2" onSubmit={submit} data-testid="facet-conversation-provider-form">
      <input
        value={baseUrl}
        onChange={(event) => setBaseUrl(event.target.value)}
        placeholder={t("facetShell.conversation.providerBaseUrl")}
        aria-label={t("facetShell.conversation.providerBaseUrl")}
        data-testid="facet-conversation-provider-baseurl"
        className="rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
      />
      <input
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
        type="password"
        autoComplete="off"
        placeholder={t("facetShell.conversation.providerApiKey")}
        aria-label={t("facetShell.conversation.providerApiKey")}
        data-testid="facet-conversation-provider-apikey"
        className="rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
      />
      <input
        value={model}
        onChange={(event) => setModel(event.target.value)}
        placeholder={t("facetShell.conversation.providerModel")}
        aria-label={t("facetShell.conversation.providerModel")}
        data-testid="facet-conversation-provider-model"
        className="rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
      />
      <p className="text-[11px] text-muted-foreground">{t("facetShell.conversation.providerNote")}</p>
      {error && (
        <p className="text-xs text-destructive" data-testid="facet-conversation-provider-error">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" type="submit" data-testid="facet-conversation-provider-submit">
          {t("facetShell.conversation.providerSubmit")}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          {t("facetShell.conversation.providerCancel")}
        </Button>
      </div>
    </form>
  );
}
