// 壹座 binding for chat-kit's ControlStrip (openspec: unify-conversation-surface
// 2.7). The kit renders a host contract; this is the one place that projects
// useChatStore (plus the optional-SSO flag) onto it. Other hosts bind their own.
import { useEffect, useState } from "react";
import { savePersonalModel, useChatStore } from "@platform/core";
import { useAuthStore } from "@/hooks/useAuth";
import { useProjectsStore } from "@/hooks/useProjectsStore";
import type { ControlStripController } from "@/components/chat-kit/ControlStrip";

interface MachineOption {
  deviceId: string;
  label: string;
  online: boolean;
}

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
  // First-class project + machine context for the strip. The project roster is
  // the same zustand store the sidebar/projects page read. The machine roster
  // is polled from /api/machines; `undefined` until the first successful read
  // so a failed API never masquerades as "no paired machines".
  const projects = useProjectsStore((s) => s.projects);
  const loadProjects = useProjectsStore((s) => s.load);
  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);
  const [machines, setMachines] = useState<MachineOption[] | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const fetchMachines = async () => {
      try {
        const r = await fetch("/api/machines");
        if (!r.ok) return;
        const body = await r.json();
        if (!alive || !Array.isArray(body?.machines)) return;
        setMachines(
          (body.machines as { deviceId?: string; label?: string; health?: { silence?: string } }[]).map((m) => ({
            deviceId: String(m.deviceId ?? ""),
            label: String(m.label ?? m.deviceId ?? ""),
            online: m.health?.silence === "online",
          })),
        );
      } catch {
        /* keep the last good roster / stay hidden when unknown */
      }
    };
    void fetchMachines();
    const timer = setInterval(fetchMachines, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const activeProject = projects.find((p) => p.backingPath && p.backingPath === currentWorkspace);
  const currentProjectName =
    activeProject?.name ??
    (currentWorkspace ? (currentWorkspace.split(/[/\\]/).filter(Boolean).pop() ?? null) : null);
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
    projects: projects.map((p) => ({ id: p.id, name: p.name, backingPath: p.backingPath })),
    currentProjectName,
    machines,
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
