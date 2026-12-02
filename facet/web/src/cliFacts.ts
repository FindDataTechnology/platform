// The published CLI facts, single-sourced across the shell: the intro view
// renders the install form, the footer carries only the help pointer
// (facet-platform spec: "the intro view carries the published package name
// and install form, and the footnote carries only the `facet help` pointer"),
// and the docs view (add-facet-docs-view) renders per-target directories and
// native MCP config paths from FACET_TARGETS.
//
// Harness facts now come from the canonical catalog (openspec:
// unify-harness-capability-domain). The CLI keeps its own runtime tables and
// scripts/test-facet-docs-facts.mjs pins them to this same catalog, so the docs
// cannot drift from the shipped CLI.
import HARNESS_CATALOG from "../../../lib/harness-catalog.json" with { type: "json" };

export const FACET_CLI_PACKAGE = "@finddatatechnology/facet";
export const FACET_INSTALL_COMMAND = `npx ${FACET_CLI_PACKAGE} install`;
// Discovery comes before install (fix-supply-machine-faces 5.x): a user who
// does not know an id starts here, and the printed id feeds install verbatim.
export const FACET_LIST_COMMAND = `npx ${FACET_CLI_PACKAGE} list`;
export const FACET_SEARCH_COMMAND = `npx ${FACET_CLI_PACKAGE} search`;
export const FACET_HELP_COMMAND = `npx ${FACET_CLI_PACKAGE} help`;
export const FACET_CONNECT_COMMAND = `npx ${FACET_CLI_PACKAGE} connect`;

// Defaults the CLI itself uses (facet/cli/facet.js DEFAULT_BASE/DEFAULT_REGISTRY).
export const FACET_MARKET_URL = "https://facet.finddatatech.cloud";
export const FACET_REGISTRY_URL = "https://mcp.finddatatech.cloud";

// The deep-guide links point into the public repository that ships
// docs/ecosystem/*.md (and docs/creating-packs.md) with the OSS snapshot.
const DOCS_REPO_BASE = "https://github.com/FindDataTechnology/platform/blob/main/docs";
export const FACET_CLIENT_GUIDE_URL = (target: string) => `${DOCS_REPO_BASE}/ecosystem/${target}.md`;
export const FACET_CREATING_GUIDE_URL = `${DOCS_REPO_BASE}/creating-packs.md`;
/** Kept for anything that still needs the repo copy of the matrix, but the docs
 *  page no longer links out to it: every cell's source now lives in the catalog
 *  and renders in this page. */
export const FACET_CLIENT_MATRIX_URL = `${DOCS_REPO_BASE}/ecosystem/client-matrix.md`;

export type FacetTargetId =
  | "claude-code"
  | "cursor"
  | "zcode"
  | "codex"
  | "gemini-cli"
  | "workbuddy"
  | "qwen"
  | "opencode"
  | "qoder"
  | "trae"
  | "hermes"
  | "openclaw"
  | "pi";

type CatalogInstall = {
  skillsDir: string;
  mcpFile: string;
  projectMcpFile: string | null;
  marketplace: boolean;
  llmConfig: "full" | "config-only" | "none";
  mcpShape: {
    format: "json" | "toml" | "yaml";
    container: string[];
    urlKey: "url" | "httpUrl";
    declaresType: boolean;
    kind?: "command";
    transport?: "streamable-http";
    extraKeys?: string[];
  };
};
type CatalogHarness = {
  id: string;
  aliases: string[];
  install: CatalogInstall | null;
  execute: unknown;
  verified: { install: "full" | "config-only" | "none" | null; execute: "full" | "config-only" | "none" | null };
};

const CATALOG = HARNESS_CATALOG as { harnesses: CatalogHarness[] };
const INSTALL_HARNESSES = CATALOG.harnesses.filter((h) => h.install) as (CatalogHarness & { install: CatalogInstall })[];

export type FacetTargetFacts = {
  id: FacetTargetId;
  /** Skills directory (user level), tilde-collapsed for display. */
  skillsDir: string;
  /** Native MCP configuration file the CLI writes (user level). */
  mcpFile: string;
};

export const FACET_TARGETS: FacetTargetFacts[] = INSTALL_HARNESSES.map((h) => ({
  id: h.id as FacetTargetId,
  skillsDir: h.install.skillsDir,
  mcpFile: h.install.mcpFile,
}));

/** Harnesses the fleet plane may declare as a post's execution runtime
 *  (catalog records carrying an `execute` facet, canonical ids). */
export const EXECUTE_HARNESS_IDS: string[] = CATALOG.harnesses.filter((h) => h.execute).map((h) => h.id);

export type FacetCapabilityTier = "full" | "config-only" | "none";

export type FacetCapabilityFacts = {
  id: FacetTargetId;
  /** Project-level MCP config file the CLI writes, if the target has one. */
  mcpProjectFile: string | null;
  /** Claude-plugin marketplace form availability. */
  marketplace: boolean;
  /** Real-environment verification tier for install, from the catalog. */
  verified: FacetCapabilityTier;
  /** Model-call key (sk-) LLM config the CLI can write, from the catalog. */
  llmConfig: FacetCapabilityTier;
};

export const FACET_CAPABILITIES: FacetCapabilityFacts[] = INSTALL_HARNESSES.map((h) => ({
  id: h.id as FacetTargetId,
  mcpProjectFile: h.install.projectMcpFile,
  marketplace: h.install.marketplace,
  verified: (h.verified.install ?? "none") as FacetCapabilityTier,
  llmConfig: h.install.llmConfig,
}));

// ── Native MCP entry shapes (overhaul-facet-shell-ia-and-space 5.3) ──────────
// Shapes come from the catalog's install.mcpShape; the docs snippet is rendered
// from THIS table so the page cannot teach a shape the CLI does not write.
export type McpShape = CatalogInstall["mcpShape"];

/** Targets facet installs skills for but which have no MCP entry to write.
 *  Empty today; kept explicit so a new skills-only target declares itself. */
export const NO_MCP_TARGETS: readonly string[] = [];

export const FACET_MCP_SHAPES = Object.fromEntries(
  INSTALL_HARNESSES.map((h) => [h.id, h.install.mcpShape]),
) as Record<FacetTargetId, McpShape>;

const PLACEHOLDER_URL = "https://mcp.finddatatech.cloud/mcp";
const PLACEHOLDER_KEY = "wgk-调用键";

/** The snippet the docs show for one client. Placeholders are visibly
 *  placeholders (the caller key is minted per viewer, never shipped here). */
export function mcpSample(id: FacetTargetId): string {
  const shape = FACET_MCP_SHAPES[id];
  const name = "<server-name>";
  if (shape.kind === "command") {
    // trae: a stdio bridge entry plus the allow list that makes it usable.
    return [
      `${shape.container[0]}:`,
      `  ${name}:`,
      "    command: npx",
      "    args:",
      '      - "-y"',
      "      - supergateway",
      '      - "--streamableHttp"',
      `      - "${PLACEHOLDER_URL}"`,
      '      - "--oauth2Bearer"',
      `      - "${PLACEHOLDER_KEY}"`,
      "allow_mcp_servers:",
      `  - "${name}"`,
    ].join("\n");
  }
  if (shape.format === "yaml") {
    return [
      `${shape.container[0]}:`,
      `  ${name}:`,
      `    ${shape.urlKey}: "${PLACEHOLDER_URL}"`,
      "    headers:",
      `      Authorization: "Bearer ${PLACEHOLDER_KEY}"`,
    ].join("\n");
  }
  if (shape.format === "toml") {
    return [
      `[${shape.container[0]}.${name}]`,
      `${shape.urlKey} = "${PLACEHOLDER_URL}"`,
      `http_headers = { Authorization = "Bearer ${PLACEHOLDER_KEY}" }`,
    ].join("\n");
  }
  const entry: Record<string, string> = {};
  if (shape.declaresType) entry.type = "http";
  if (shape.transport) entry.transport = shape.transport;
  entry[shape.urlKey] = PLACEHOLDER_URL;
  const body = {
    ...entry,
    headers: { Authorization: `Bearer ${PLACEHOLDER_KEY}` },
  };
  let node: unknown = { [name]: body };
  for (const key of [...shape.container].reverse()) node = { [key]: node };
  return JSON.stringify(node, null, 2);
}
