// ChatHeaderKit — 壹座's session header rendered through the in-tree
// @finddatatechnology/chat-kit source (unify-outward-conversation-windows
// §1.2). Mounted only when VITE_CHAT_KIT_COMPONENTS is on; the store-bound
// ChatHeader stays the default and the rollback.
//
// shortcut: imports the kit source directly because npm latest (0.1.1) predates
// ChatHeader. Switch back to the package name once a newer version publishes.
//
// The store still owns every value: this component reads it, projects it with
// `toChatHeaderProps`, and passes callbacks back down. The package renders the
// chrome; 壹座's picker/file/widget controls ride in via `actions`.
import { useCallback, useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ChatHeader as KitChatHeader } from "../../../../packages/chat-kit/src/ChatHeader";
import { useChatStore } from "@platform/core";
import type { ClientMessage } from "@platform/core";
import { ChatSessionMenu } from "@/components/ChatSessionMenu";
import { LocalFileButton } from "@/components/preview/LocalFileButton";
import { AssistantPicker, presetDisplayName } from "@/components/AssistantPicker";
import { toChatHeaderProps } from "./chat-header-adapter";

interface Props {
  send: (m: ClientMessage) => void;
}

export function ChatHeaderKit({ send }: Props) {
  const { t } = useTranslation();
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const sessions = useChatStore((s) => s.sessions);
  const renameSession = useChatStore((s) => s.renameSession);

  const session = sessions.find((s) => s.id === currentSessionId);
  const presets = useChatStore((s) => s.presets);
  const currentPreset = useChatStore((s) => s.currentPreset);
  const boundCluster = useChatStore((s) => s.boundCluster);
  const setBoundCluster = useChatStore((s) => s.setBoundCluster);

  // Same cold-state reconcile as the legacy header: the binding lives server-
  // side, so a reconnecting client derives it from /mine.
  useEffect(() => {
    let cancelled = false;
    setBoundCluster(null);
    if (!currentSessionId) return;
    fetch("/api/clusters/mine")
      .then((r) => (r.ok ? r.json() : { clusters: [] }))
      .then(({ clusters }) => {
        if (cancelled) return;
        const hit = (clusters || []).find(
          (c: { sessionId?: string | null; status: string }) =>
            c.sessionId === currentSessionId && c.status === "ready",
        );
        if (hit) setBoundCluster({ clusterId: hit.clusterId, clusterName: hit.name });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentSessionId, setBoundCluster]);

  const [menuOpen, setMenuOpen] = useState(false);
  const overflowRef = useRef<HTMLButtonElement>(null);

  const handleDeleteSession = useCallback(async (id: string) => {
    const r = await fetch(`/api/chat-history/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${r.status}`);
    }
  }, []);

  if (!session) return null;

  const sessionPresetId = session.agentPreset || currentPreset;
  const rosterRow = presets.find((p) => p.id === sessionPresetId);
  const presetLabel =
    sessionPresetId &&
    (rosterRow
      ? presetDisplayName(rosterRow, t)
      : sessionPresetId === "standard"
        ? t("chat.assistant.plainName")
        : sessionPresetId);

  const props = toChatHeaderProps({
    view: {
      title: session.title,
      presetLabel,
      boundCluster: boundCluster
        ? {
            name: boundCluster.clusterName,
            title: boundCluster.expiresAt
              ? t("chat.header.clusterExpiring", {
                  name: boundCluster.clusterName,
                  time: new Date(boundCluster.expiresAt).toLocaleTimeString(),
                })
              : t("chat.header.clusterBound", { name: boundCluster.clusterName }),
          }
        : null,
    },
    onRename: (title) => {
      if (!currentSessionId) return;
      renameSession(currentSessionId, title);
      send({ type: "rename_session", id: currentSessionId, title });
    },
    actions: (
      <>
        <AssistantPicker send={send} variant="header" />
        <LocalFileButton className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" />
        <button
          type="button"
          ref={overflowRef}
          onClick={() => setMenuOpen(true)}
          data-testid="chat-header-overflow"
          aria-label={t("chat.header.sessionActions")}
          aria-haspopup="menu"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </>
    ),
    labels: {
      editTitle: t("chat.header.editTitle"),
      rename: t("chat.header.rename"),
      cancel: t("common.cancel"),
      sessionActions: t("chat.header.sessionActions"),
    },
  });

  return (
    <>
      <KitChatHeader {...props} />
      {menuOpen && overflowRef.current && (
        <ChatSessionMenu
          sessionId={session.id}
          isCurrent
          onDelete={handleDeleteSession}
          triggerRef={{ current: overflowRef.current }}
          onClose={() => setMenuOpen(false)}
        />
      )}
    </>
  );
}
