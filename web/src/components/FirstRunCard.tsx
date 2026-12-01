// FirstRunCard — the "first agent" observation card (first-agent-steward-default).
//
// On the first-run welcome state the resident steward should not greet a blank
// screen: it shows ONE small, checkable observation derived from real state
// (fleets / failed seats / business profile) via GET /api/steward/first-run, plus
// a start-here fork that REUSES the existing agent-switch path (set_agent /
// prefill) — nothing installs or starts here.
//
// Honest states: loading ("生成中…"), read failure ("读取失败" + retry), and the
// derivation's own empty/observations. The card NEVER invents an observation;
// the text comes verbatim from the server derivation.

import { useEffect, useState } from "react";
import { Users, Bot, ArrowRight } from "lucide-react";
import { useChatStore } from "@platform/core";
import type { ClientMessage } from "@platform/core";

interface Observation {
  observations: string[];
  gap: { kind?: string; memberId?: string; text?: string } | null;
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
  const agents = useChatStore((s) => s.agents);
  const currentAgent = useChatStore((s) => s.currentAgent);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const pendingConfig = useChatStore((s) => s.pendingConfig);

  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [data, setData] = useState<Observation | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const load = () => {
    setState("loading");
    fetch("/api/steward/first-run", { headers: { accept: "application/json" } })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as Observation;
        setData(j);
        setState("ready");
      })
      .catch(() => setState("error"));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (dismissed) return null;

  const hasAgent = (id: string) => agents.some((a) => a.id === id);
  const switchTo = (id: string, prefill: string) => {
    if (hasAgent(id) && id !== currentAgent && !isStreaming && !pendingConfig) {
      send({ type: "set_agent", id });
    }
    onPrefill(prefill);
    setDismissed(true);
  };

  return (
    <section
      data-testid="chat-welcome-firstrun"
      className="rounded-xl border border-border bg-card/60 p-4"
      aria-labelledby="firstrun-heading"
    >
      <h2 id="firstrun-heading" className="text-sm font-medium text-foreground">
        先看一眼我能帮你的地方
      </h2>

      {state === "loading" && (
        <p className="mt-2 text-xs text-muted-foreground">生成中…</p>
      )}

      {state === "error" && (
        <div className="mt-2 flex items-center gap-2">
          <p className="text-xs text-muted-foreground">读取失败。</p>
          <button
            type="button"
            onClick={load}
            className="text-xs text-primary hover:underline"
            data-testid="firstrun-retry"
          >
            重试
          </button>
        </div>
      )}

      {state === "ready" && data && (
        <div className="mt-2 flex flex-col gap-2">
          {data.observations?.length ? (
            <ul className="flex flex-col gap-1">
              {data.observations.map((line, i) => (
                <li key={i} className="text-xs text-foreground/90">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
          {data.gap?.text ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">卡点：{data.gap.text}</p>
          ) : null}

          <div className="mt-1 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="firstrun-start-team"
              onClick={() => switchTo(TEAM_EXPERT_ID, "帮我搭一支团队，负责")}
              className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              <Users className="h-3.5 w-3.5" /> 起一队
            </button>
            <button
              type="button"
              data-testid="firstrun-start-expert"
              onClick={() => switchTo(EXPERT_EXPERT_ID, "帮我做一个专家，专门处理")}
              className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              <Bot className="h-3.5 w-3.5" /> 造一个专家
            </button>
            <button
              type="button"
              data-testid="firstrun-just-chat"
              onClick={() => setDismissed(true)}
              className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              直接聊 <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
