// Store→props adapter for the in-tree ChatHeader (unify-outward-conversation-
// windows §1.2). 壹座's store stays the source of truth; this pure projection
// turns the active-session view into the injected props the package expects, so
// the kit component never reaches for a host store.
import type { ChatHeaderLabels, ChatHeaderProps } from "@finddatatechnology/facet-components/chat/primitives";
import type { ReactNode } from "react";

export interface ChatHeaderStoreView {
  title?: string | null;
  presetLabel?: string | null;
  boundCluster?: { name: string; title?: string } | null;
}

export interface ChatHeaderAdapterInput {
  view: ChatHeaderStoreView;
  onRename?: (title: string) => void;
  onOpenMenu?: () => void;
  actions?: ReactNode;
  labels?: ChatHeaderLabels;
}

export function toChatHeaderProps(input: ChatHeaderAdapterInput): ChatHeaderProps {
  return {
    slice: {
      title: input.view.title ?? null,
      presetLabel: input.view.presetLabel ?? undefined,
    },
    boundCluster: input.view.boundCluster ?? null,
    onRename: input.onRename,
    onOpenMenu: input.onOpenMenu,
    actions: input.actions,
    labels: input.labels,
  };
}
