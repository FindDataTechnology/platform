// Runtime readiness (openspec: copilot-wake-latency 3.x).
//
// "Socket connected" is NOT "the runtime can take a prompt": a hosted cell
// accepts WS while dsh is still booting, and a prompt sent in that window can
// come back as a failure (measured on a cold pod 2026-12-01). `/api/ready` is
// the server's own readiness answer (503 until the child is up), so the chat
// page polls it after connecting and only then flushes queued prompts or sends
// fresh ones. Polling stops the moment it flips — one request per second at
// most, and none after ready.
import { useEffect, useState } from "react";
import type { ConnStatus } from "@platform/core";

export function useRuntimeReady(status: ConnStatus, resetKey: unknown = null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // A config switch (preset/model/agent) restarts the child AFTER readiness
    // first read true; `resetKey` re-arms the poll so a stale `true` never
    // covers a restart window.
    setReady(false);
    if (status !== "connected") return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const res = await fetch("/api/ready", { cache: "no-store" });
        if (!alive) return;
        if (res.ok) {
          setReady(true);
          return;
        }
      } catch {
        /* unreachable is "not ready yet", not an error to surface */
      }
      if (alive) timer = setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [status, resetKey]);
  return ready;
}
