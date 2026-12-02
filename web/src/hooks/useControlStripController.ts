// 壹座 binding for chat-kit's ControlStrip (openspec: unify-conversation-surface
// 2.7). The kit renders a host contract; this is the one place that projects
// useChatStore (plus the optional-SSO flag) onto it. Other hosts bind their own.
import { savePersonalModel, useChatStore } from "@platform/core";
import { useAuthStore } from "@/hooks/useAuth";
import type { ControlStripController } from "@/components/chat-kit/ControlStrip";

export function useControlStripController(): ControlStripController {
  const status = useChatStore((s) => s.status);
  const models = useChatStore((s) => s.models);
  const currentModel = useChatStore((s) => s.currentModel);
  const currentEffort = useChatStore((s) => s.currentEffort);
  const currentWorkspace = useChatStore((s) => s.currentWorkspace);
  const workspaceRecents = useChatStore((s) => s.workspaceRecents);
  const pendingConfig = useChatStore((s) => s.pendingConfig);
  const setPendingConfig = useChatStore((s) => s.setPendingConfig);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const hasTurns = useChatStore((s) => s.turns.length > 0);
  const permissionOptions = useChatStore((s) => s.permissionOptions);
  const currentPermission = useChatStore((s) => s.currentPermission);
  const userBindings = useChatStore((s) => s.userBindings);
  const runtimePending = useChatStore((s) => s.runtimePending);
  const liveControl = useChatStore((s) => s.liveControl);
  const websearchEnabled = useChatStore((s) => s.websearchEnabled);
  const ssoConfigured = useAuthStore((s) => s.ssoConfigured);
  // Primitive selector — re-renders only when the numbers actually move.
  const ctxTokens = useChatStore((s) => {
    for (let i = s.turns.length - 1; i >= 0; i--) {
      const u = s.turns[i] && s.turns[i]!.role === "assistant" ? (s.turns[i] as { usage?: { inputTokens: number } }).usage : undefined;
      if (u) return u.inputTokens;
    }
    return 0;
  });

  return {
    status,
    models,
    currentModel,
    currentEffort,
    currentWorkspace,
    workspaceRecents,
    pendingConfig,
    setPendingConfig,
    isStreaming,
    hasTurns,
    ctxTokens,
    permissionOptions,
    currentPermission,
    userBindings,
    runtimePending: runtimePending !== null,
    liveControl,
    websearchEnabled,
    ssoConfigured,
    savePersonalModel: (provider, id) => savePersonalModel(provider, id),
  };
}
