// 待办 badge poll (openspec: wire-mobile-gaps-found-in-audit, design D1).
//
// Same posture as web's sidebar badge: fetch /api/inbox immediately, re-arm on
// navigation (entering the inbox refreshes at once), then every 60s. The
// reading lands in the store, so the tab shell and the inbox screen share one
// number — inbox.tsx publishes its own fetchInbox result through the same
// setter, and this hook keeps it fresh while the user is on another tab.
//
// Degradation is explicit: 404 (an instance older than the aggregation) clears
// the count to null so the badge disappears; any other failure (offline, 5xx)
// keeps the last count, as web does.

import { useEffect } from "react";
import { usePathname } from "expo-router";
import { fetchInbox } from "@platform/core";
import { inboxWaitingFrom, isInboxAbsent } from "./inbox-badge";
import { useAppStore } from "@/store/app-store";

export const INBOX_POLL_MS = 60_000;

/** Poll the waiting count into the app store while `enabled` (i.e. after pairing). */
export function useInboxWaiting(enabled = true): void {
  const pathname = usePathname();
  const setInboxWaiting = useAppStore((s) => s.setInboxWaiting);

  // pathname is the re-arm trigger (navigation refresh), not a value this effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional re-arm dep
  useEffect(() => {
    if (!enabled) {
      setInboxWaiting(null);
      return;
    }
    let alive = true;
    const tick = async () => {
      try {
        const body = await fetchInbox();
        if (alive) setInboxWaiting(inboxWaitingFrom(body));
      } catch (e) {
        if (!alive) return;
        if (isInboxAbsent(e)) setInboxWaiting(null);
        // Other failures keep the last count: an unreachable server is not
        // evidence that the queue emptied.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), INBOX_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // pathname re-arms the poll on navigation — an intentional trigger, not a
    // value this effect reads (web parity).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pathname, setInboxWaiting]);
}
