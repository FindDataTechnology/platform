// The pure half of the adopt gate (conversational-build-and-trial 1.1):
// deriving adoptable fields from a draft and narrowing a pick to what can
// actually be written. No React, so the unit lane can pin it.
export interface DraftField {
  key: "name" | "description" | "persona" | "mcpServers" | "skills" | "fleet";
  labelKey: string;
  preview: string;
  enabled: boolean;
  disabledReasonKey?: string;
}

export function draftFields(draft: Record<string, unknown> | null): DraftField[] {
  if (!draft) return [];
  return [
    typeof draft.name === "string" && draft.name.trim()
      ? { key: "name" as const, labelKey: "studio.workspace.draft.field.name", preview: draft.name, enabled: true }
      : null,
    typeof draft.description === "string" && draft.description
      ? { key: "description" as const, labelKey: "studio.workspace.draft.field.description", preview: draft.description, enabled: true }
      : null,
    typeof draft.persona === "string" && draft.persona
      ? { key: "persona" as const, labelKey: "studio.workspace.draft.field.persona", preview: draft.persona, enabled: true }
      : null,
    Array.isArray(draft.mcpServers) && draft.mcpServers.length
      ? {
          key: "mcpServers" as const,
          labelKey: "studio.workspace.draft.field.mcpServers",
          preview: (draft.mcpServers as { registryName?: string }[]).map((m) => m?.registryName ?? "?").join(", "),
          enabled: true,
        }
      : null,
    (() => {
      const f = draft.fleet as { members?: unknown[]; name?: string } | undefined;
      if (!f || typeof f !== "object" || !Array.isArray(f.members)) return null;
      return {
        key: "fleet" as const,
        labelKey: "studio.workspace.draft.field.fleet",
        preview: `${f.members.length} × ${(f as { name?: string }).name ?? "fleet"}`,
        enabled: true,
      };
    })(),
    Array.isArray(draft.skills) && draft.skills.length
      ? {
          key: "skills" as const,
          labelKey: "studio.workspace.draft.field.skills",
          preview: (draft.skills as { name?: string }[]).map((s) => s?.name ?? "?").join(", "),
          enabled: true,
        }
      : null,
  ].filter((f): f is DraftField => f != null);
}

/** The keys a non-empty pick actually writes: picked AND still adoptable. */
export function adoptedKeys(fields: DraftField[], picked: Set<DraftField["key"]>): Set<DraftField["key"]> {
  return new Set([...picked].filter((k) => fields.some((f) => f.key === k && f.enabled)));
}

