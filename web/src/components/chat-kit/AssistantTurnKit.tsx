// AssistantTurnKit — 壹座's assistant turn rendered through the published
// @finddatatechnology/chat-kit primitive (unify-outward-conversation-windows
// §1.2). Mounted only when VITE_CHAT_KIT_COMPONENTS is on; the store-bound
// AssistantTurn stays the default and the rollback.
//
// The store still owns every value: this component reads it, projects it with
// `toAssistantTurnController`, and renders the host's Markdown / machinery
// blocks through the package's `renderBlock` seam.
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
// shortcut: imports the kit source directly because npm latest (0.1.1) predates
// AssistantTurn. Switch back to the package name once a newer version publishes.
import {
  AssistantTurn as KitAssistantTurn,
  type AssistantTurnLabels,
  type TurnBlockLike,
} from "../../../../packages/chat-kit/src/AssistantTurn";
import { useChatStore, type Turn } from "@platform/core";
import { useBranding } from "@/hooks/useAppConfig";
import { ConnectCta } from "@/components/ConnectCta";
import { Markdown } from "./Markdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolBlock } from "./ToolBlock";
import { SkillBlock } from "./SkillBlock";
import { toAssistantTurnController } from "./assistant-turn-adapter";

type HostTurn = Extract<Turn, { role: "assistant" }>;

function AssistantTurnKitBase({ turn }: { turn: HostTurn }) {
  const { t } = useTranslation();
  const { assistant } = useBranding();
  const status = useChatStore((s) => s.status);
  const toggleBlock = useChatStore((s) => s.toggleBlock);

  const controller = useMemo(() => toAssistantTurnController({ turn, status }), [turn, status]);

  const labels: AssistantTurnLabels = {
    thinking: t("turn.thinkingStreaming"),
    connectionLost: t("turn.connectionLost"),
    resumedLag: t("turn.resumedLag"),
    interrupted: t("turn.interrupted"),
  };

  // The package delegates every non-text/error block here; the adapter renamed
  // the two it does own so 壹座's Markdown and error card stay in this host.
  const renderBlock = (_block: TurnBlockLike, index: number) => {
    const b = turn.blocks[index];
    if (!b) return null;
    const toggle = () => toggleBlock(turn.id, index);
    switch (b.kind) {
      case "text":
        return <Markdown key={index} text={b.text} />;
      case "thinking":
        return <ThinkingBlock key={index} text={b.text} open={b.open} onToggle={toggle} />;
      case "tool":
        return <ToolBlock key={index} block={b} onToggle={toggle} />;
      case "skill":
        return <SkillBlock key={index} name={b.name} args={b.args} open={b.open} onToggle={toggle} />;
      case "error":
        return (
          <div
            key={index}
            data-testid="turn-error-block"
            className="flex items-start gap-1.5 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="min-w-0 break-words">{b.message}</span>
            {b.connect?.panel && <ConnectCta panel={b.connect.panel} />}
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <KitAssistantTurn
      controller={controller}
      assistantName={t("turn.assistantName", { assistant })}
      renderBlock={renderBlock}
      labels={labels}
    />
  );
}

export const AssistantTurnKit = memo(AssistantTurnKitBase);
