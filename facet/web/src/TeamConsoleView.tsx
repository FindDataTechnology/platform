// TeamConsoleView — the facet's share page for one team's console
// (add-pack-console: facet-platform "千面提供团队控制台分享页").
//
// Path-addressed (`/t/<slug>`), not hash-addressed: a shared link must look like
// a page, and the facet server's SPA fallback already serves index.html for any
// non-API GET, so no server route is needed.
//
// Two rules this file exists to keep:
//   · it mounts the SHARED `TeamConsole` with surface="share" — the same
//     component and the same view model the 壹座 page uses, so a block cannot
//     look different on the two hosts;
//   · it offers no write action. A share page is a reading surface: no start,
//     no pause, no dispatch, no decision answer.
//
// Conversation (openspec: facet-market-conversation-surface 2.3): a reader
// who wants to TALK about this team gets the same in-page window the pack
// detail has — the conversation is not a write action on the team, so it does
// not break the reading-surface rule. It runs on the session endpoint, not by
// jumping to 壹座.
//
// Degradation: the share page reads the facet's OWN fleet store (fleet-owns-its
// fleets). If the slug is not in this deployment's `fleets.db` the page says
// so — it does NOT fall back to proxying another host, because a deployment
// with no platform behind it must behave identically.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TeamConsole } from "@platform/core/shared/components/console/TeamConsole";
import type { ConsoleViewModel } from "@platform/core/shared/components/console/console-types";
import { Button } from "@platform/core/shared/components/ui/button";
import { ConversationWindow } from "./ConversationTranscript";

/** The secondary escape hatch; the conversation itself is in-page. */
const PLATFORM_CHAT_URL = "https://platform.finddatatech.cloud/chat";
/** C2 local gateway override; absent = this deployment's hosted endpoint. */
const CONVERSATION_GATEWAY = import.meta.env.VITE_FACET_CONVERSATION_GATEWAY ?? null;

function slugFromPath(pathname: string): string | null {
  const match = /^\/t\/([^/?#]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : null;
}

export function TeamConsoleView({ loginEnabled = false }: { loginEnabled?: boolean } = {}) {
  const { t } = useTranslation();
  const [slug, setSlug] = useState<string | null>(() => slugFromPath(window.location.pathname));
  // The team's name once the console has loaded — the window's context line.
  const [teamName, setTeamName] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);

  // Plain anchors may change the path without a reload; keep the slug honest.
  useEffect(() => {
    const onPop = () => setSlug(slugFromPath(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  if (!slug) return null;
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 md:px-6" data-testid="facet-team-console">
      <div className="mb-3 flex justify-end">
        <Button
          size="sm"
          variant="outline"
          data-testid="facet-team-chat"
          onClick={() => setChatOpen(true)}
        >
          {t("facetShell.conversation.open")}
        </Button>
      </div>
      <TeamConsole
        slug={slug}
        surface="share"
        // Direct read against this host's own fleet store (facet-owns-its-fleets
        // 3.1). `/api/fleets/by-slug/:slug/console` is the facet's API — no proxy
        // hop, so the page renders with 壹座 entirely down.
        endpoint={`/api/fleets/by-slug/${encodeURIComponent(slug)}/console`}
        onView={(view: ConsoleViewModel) => setTeamName(view.fleet.name)}
      />
      <ConversationWindow
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        title={t("facetShell.conversation.teamTitle")}
        context={teamName ?? slug}
        platformUrl={PLATFORM_CHAT_URL}
        gateway={CONVERSATION_GATEWAY}
        loginEnabled={loginEnabled}
      />
    </div>
  );
}

export { slugFromPath };
