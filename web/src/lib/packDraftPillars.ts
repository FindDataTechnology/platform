// Pure shaping rules for the draft editor's pillar declarations.
//
// Kept out of the .tsx component so the round-trip rule (declarations survive
// a save, absent stays absent) is testable without a DOM. The server remains
// the validator; these functions only avoid dropping or inventing keys.

export type PillarEntries = {
  memory?: unknown;
  console?: unknown;
  fleet?: unknown;
};

export type AgentResources = {
  skills?: string[];
  mcpServers?: string[];
  mcpTools?: Record<string, string[]>;
};

function isNonEmptyObject(v: unknown): boolean {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length > 0;
}

/**
 * Copy the assembled entries, carrying `memory` / `console` / `fleet`.
 * An absent or empty declaration removes the key rather than writing `{}` —
 * "not declared" and "declared empty" are different facts, and the validator
 * refuses the second shape.
 */
export function withPillarEntries<T extends Record<string, unknown>>(base: T, pillars: PillarEntries): T {
  const out: Record<string, unknown> = { ...base };
  for (const key of ["memory", "console", "fleet"] as const) {
    const value = pillars[key];
    if (isNonEmptyObject(value)) out[key] = value;
    else delete out[key];
  }
  return out as T;
}

/**
 * Set one server's per-role tool leaves. `undefined` removes the server entry
 * (inherit the pack-level face); an array — including `[]` — is the explicit
 * declaration (empty means no tools from that server).
 */
export function setAgentToolLeaves(
  resources: AgentResources | undefined,
  server: string,
  tools: string[] | undefined,
): AgentResources | undefined {
  const map = { ...(resources?.mcpTools ?? {}) };
  if (tools === undefined) delete map[server];
  else map[server] = [...tools];
  const next: Record<string, unknown> = { ...(resources ?? {}) };
  if (Object.keys(map).length > 0) next.mcpTools = map;
  else delete next.mcpTools;
  return Object.keys(next).length > 0 ? (next as AgentResources) : undefined;
}

/** Toggle one tool leaf; a server with no declaration starts from `fallback`. */
export function toggleAgentTool(
  resources: AgentResources | undefined,
  server: string,
  tool: string,
  fallback: string[],
): AgentResources | undefined {
  const current = resources?.mcpTools?.[server] ?? fallback;
  const next = current.includes(tool) ? current.filter((t) => t !== tool) : [...current, tool];
  return setAgentToolLeaves(resources, server, next);
}
