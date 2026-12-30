// Facet's conversation entry (#/chat) — conversation-multi-agent-ux 2.4.
//
// The page IS 壹座's ChatPage, reached through the `@` alias: same component,
// same chat store, same socket wiring (web/src/hooks/useWebSocket). So the
// transcript, composer, @ role picker, multi-role cards and usage footnotes
// are single-sourced by construction — facet adds only the shell-level gates
// 壹座's App applies before it renders any conversation (loading, auth-probe
// failure, sign-in required). There is no local conversation copy.
//
// "No provider" is not a facet-specific state: the mounted ChatPage is the
// component that owns 壹座's degraded surfaces (composer/model strip disabled
// with "No model", connection banner + retry), so those are the same by
// construction, not a second hand-written failure panel.
//
// JSX-free (createElement) on purpose: node --test imports this file through
// stripTypeScriptTypes, which does not transform JSX, and this repo's test lane
// has no esbuild — same reason MultiAgentGrid.tsx is written this way.
import { createElement, useEffect, useState, type ComponentType, type ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ClientMessage } from "@platform/core";
import { ChatPage } from "@platform/core/shared/pages/ChatPage";
import { Button } from "@platform/core/shared/components/ui/button";
import { useWebSocket } from "@platform/core/shared/hooks/useWebSocket";
import { useAuthStore } from "@platform/core/shared/hooks/useAuth";

/** The four shell states, in 壹座 App.tsx's exact order of gates:
 *  authReady → "loading", auth.mode === null (probe failed) → "auth-error",
 *  authEnabled && !authenticated → "login", otherwise the page renders. */
export type ChatEntryState = "loading" | "auth-error" | "login" | "ready";

export interface ChatEntryAuth {
  loading: boolean;
  mode: string | null;
  authenticated: boolean;
}

export function chatEntryState(auth: ChatEntryAuth): ChatEntryState {
  if (auth.loading) return "loading";
  if (auth.mode === null) return "auth-error";
  const authEnabled = auth.mode === "forward_auth" || auth.mode === "logto";
  return authEnabled && !auth.authenticated ? "login" : "ready";
}

/** Socket identity key — the formula 壹座's App uses, so an identity switch
 *  tears the socket down and rebuilds it here too (optional SSO ↔ anonymous). */
export function chatIdentityKey(auth: {
  authenticated: boolean;
  email?: string | null;
  ssoAuthenticated?: boolean;
  ssoEmail?: string | null;
}): string {
  if (auth.authenticated) return `fwd:${auth.email ?? ""}`;
  return auth.ssoAuthenticated ? `sso:${auth.ssoEmail ?? ""}` : "";
}

/** The shell's own login door (the same /auth/login?rd= the header uses). */
export const CHAT_LOGIN_HREF = "/auth/login?rd=/#/chat";

export type Translate = (key: string, opts?: Record<string, unknown>) => string;

export interface ChatEntryOps {
  send: (msg: ClientMessage) => void;
  error?: string;
  onRetry: () => void;
  onLogin: () => void;
}

const CARD = "mx-auto mt-10 max-w-md rounded-lg border border-border bg-card p-6 space-y-3";
const HEADING = "text-lg font-semibold";
const BODY = "text-sm text-muted-foreground";

/** State → element tree. Pure: the component below only feeds it hooks. */
export function chatEntryView(state: ChatEntryState, t: Translate, ops: ChatEntryOps): ReactElement {
  if (state === "loading") {
    return createElement(
      "div",
      { "data-testid": "facet-chat-loading", className: "mt-10 text-center text-sm text-muted-foreground" },
      t("common.loading"),
    );
  }
  if (state === "auth-error") {
    return createElement(
      "section",
      { "data-testid": "facet-chat-auth-error", className: CARD, role: "alert" },
      createElement("p", { className: "text-sm font-medium text-destructive" }, t("login.loadFailed", { error: ops.error ?? "" })),
      createElement(
        Button,
        { size: "sm", onClick: ops.onRetry, "data-testid": "facet-chat-retry" },
        t("chat.retry"),
      ),
    );
  }
  if (state === "login") {
    return createElement(
      "section",
      { "data-testid": "facet-chat-login", className: CARD },
      createElement("h1", { className: HEADING }, t("login.title")),
      createElement("p", { className: BODY }, t("facetShell.conversation.loginPath")),
      createElement(
        Button,
        { size: "sm", onClick: ops.onLogin, "data-testid": "facet-chat-signin" },
        t("auth.login"),
      ),
    );
  }
  // Scoped route table, the way StudioView mounts its borrowed page: ChatPage
  // reads useParams/useSearchParams, so it needs a router of its own here. The
  // optional session param matches 壹座's route (`/chat/:sessionId?`).
  return createElement(
    MemoryRouter,
    { initialEntries: ["/chat"] },
    createElement(
      Routes,
      null,
      createElement(Route, { path: "/chat/:sessionId?", element: createElement(ChatPage, { send: ops.send }) }),
    ),
  );
}

export function ChatEntryView() {
  const { t } = useTranslation();
  const auth = useAuthStore();
  const authEnabled = auth.mode === "forward_auth" || auth.mode === "logto";
  const { send } = useWebSocket(!auth.loading && (!authEnabled || auth.authenticated), chatIdentityKey(auth));
  const [classic, setClassic] = useState(false);
  const [AcpView, setAcpView] = useState<ComponentType<{ onOpenClassic?: () => void }> | null>(null);
  const state = chatEntryState(auth);

  // Load the ACP view lazily: 壹座's classic chat stays in the main bundle and
  // the node-test loader (which imports this module without a Vite transform)
  // never has to evaluate JSX components while only exercising the shell.
  useEffect(() => {
    if (state !== "ready" || classic || AcpView) return;
    let alive = true;
    void import("./AcpChatView").then((m) => {
      if (alive) setAcpView(() => m.AcpChatView);
    });
    return () => {
      alive = false;
    };
  }, [state, classic, AcpView]);

  // 2026-12-24: ready defaults to the multi-harness ACP conversation surface
  // (Orca-style: harness/model/cwd selectors, tool trail, thinking, sessions).
  // The shell states stay identical to 壹座; the classic ChatPage remains one
  // click away through the sidebar link for dsh multi-agent sessions.
  if (state !== "ready" || classic) {
    return chatEntryView(state, t, {
      send,
      error: auth.error ?? undefined,
      onRetry: () => void auth.refresh(),
      onLogin: () => {
        window.location.href = CHAT_LOGIN_HREF;
      },
    });
  }
  if (!AcpView) {
    return createElement(
      "div",
      { className: "mt-10 text-center text-sm text-muted-foreground", "data-testid": "facet-acp-chat-boot" },
      t("common.loading"),
    );
  }
  return createElement(AcpView, { onOpenClassic: () => setClassic(true) });
}
