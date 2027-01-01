// Pack Workbench — pure projection of the two host read faces into the
// workbench's navigation model. No fetch, no window, no React: every decision
// (pack grouping, embeddable check, hash deep link, filter) is testable with
// plain node --test.
//
// Inputs:
//   GET /api/dashboards  → builtin / layer / pack boards (registry projection)
//   GET /api/mypacks     → installed packs with manifests (description, counts)
//
// The workbench itself knows no particular pack. Install a pack with a
// dashboard → a Pack workspace appears; uninstall it → it disappears.

export const WORKBENCH_HASH = "#/dashboards";
export const WORKBENCH_SIDEBAR_STORAGE_KEY = "facet.workbench.sidebar-collapsed";
export const WORKBENCH_HEADER_STORAGE_KEY = "facet.shell.header-collapsed";

export type WorkbenchBoardSource = "builtin" | "layer" | "pack";

export interface WorkbenchBoard {
  key: string;
  id: string;
  dashboardId: string | null;
  legacy: boolean;
  title: string;
  description: string | null;
  source: WorkbenchBoardSource;
  href: string;
  openMode: "new-tab" | "same-tab";
  packId: string | null;
  packName: string | null;
  providerName: string | null;
  owner: string | null;
  version: number | null;
  height: number | null;
  /** "workbench" 的 board 有 workbench-spec/1，可以现场渲染；其余只能开原页面。 */
  renderMode: "spec" | "workbench" | "href" | null;
}

export interface WorkbenchPackProfile {
  packId: string;
  name: string;
  version: number | null;
  description: string | null;
  source: string | null;
  skillCount: number;
  agentCount: number;
  toolkitCount: number;
}

export interface WorkbenchPackGroup extends WorkbenchPackProfile {
  boards: WorkbenchBoard[];
}

export interface WorkbenchModel {
  packs: WorkbenchPackGroup[];
  platform: WorkbenchBoard[];
  sources: string[];
  sampledAt: number | null;
  packWarning: string | null;
}

export interface DashboardPayloadLike {
  ok?: boolean;
  dashboards?: unknown;
  sources?: unknown;
  sampledAt?: unknown;
  store?: { ready?: boolean; reason?: string } | null;
  error?: { reason?: string; detail?: string } | null;
}

export interface MyPacksPayloadLike {
  ok?: boolean;
  packs?: unknown;
  sources?: unknown;
  sampledAt?: unknown;
  store?: { ready?: boolean; reason?: string } | null;
  error?: { reason?: string; detail?: string } | null;
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function nullableStr(value: unknown): string | null {
  const s = str(value);
  return s || null;
}

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function msOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = str(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

/** `/api/dashboards` → normalized board entries. Unknown shapes yield []. */
export function boardsOf(payload: DashboardPayloadLike | null | undefined): WorkbenchBoard[] {
  const raw = payload?.dashboards;
  if (!Array.isArray(raw)) return [];
  const out: WorkbenchBoard[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const href = str(item.href);
    const source = str(item.source);
    if (!href || (source !== "builtin" && source !== "layer" && source !== "pack")) continue;
    const id = str(item.id);
    const key = str(item.key) || `${source}:${id || href}`;
    const title = str(item.title) || id || key;
    const version = typeof item.version === "number" && Number.isFinite(item.version) ? item.version : null;
    const height = typeof item.height === "number" && Number.isFinite(item.height) ? item.height : null;
    out.push({
      key,
      id,
      dashboardId: nullableStr(item.dashboardId),
      legacy: item.legacy === true,
      title,
      description: nullableStr(item.description),
      source,
      href,
      openMode: item.openMode === "same-tab" ? "same-tab" : "new-tab",
      packId: source === "pack" ? nullableStr(item.packId) : null,
      packName: source === "pack" ? nullableStr(item.packName) : null,
      providerName: nullableStr(item.providerName),
      owner: nullableStr(item.owner),
      version,
      height,
      renderMode:
        item.renderMode === "workbench" || item.renderMode === "spec" || item.renderMode === "href"
          ? item.renderMode
          : null,
    });
  }
  return out;
}

/** `/api/mypacks` → installed pack profiles (manifest description + counts). */
export function packProfilesOf(payload: MyPacksPayloadLike | null | undefined): WorkbenchPackProfile[] {
  const raw = payload?.packs;
  if (!Array.isArray(raw)) return [];
  const out: WorkbenchPackProfile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isObject(item)) continue;
    const packId = str(item.packId);
    if (!packId || seen.has(packId)) continue;
    seen.add(packId);
    const manifest = isObject(item.manifest) ? item.manifest : {};
    const version = typeof item.version === "number" && Number.isFinite(item.version) ? item.version : null;
    out.push({
      packId,
      name: str(item.name) || str(manifest.name) || packId,
      version,
      description: nullableStr(manifest.description) || nullableStr(manifest.summary),
      source: nullableStr(item.source),
      skillCount: countOf(manifest.skills),
      agentCount: countOf(manifest.agents),
      toolkitCount: countOf(manifest.toolkits),
    });
  }
  return out;
}

/** Merge the two read faces into one navigation model. Pure and total. */
export function buildWorkbenchModel(
  dashboardsPayload: DashboardPayloadLike | null | undefined,
  mypacksPayload: MyPacksPayloadLike | null | undefined,
): WorkbenchModel {
  const boards = boardsOf(dashboardsPayload);
  const profiles = packProfilesOf(mypacksPayload);
  const profileById = new Map(profiles.map((p, i) => [p.packId, { profile: p, order: i }]));

  const groups = new Map<string, WorkbenchPackGroup>();
  for (const board of boards) {
    if (board.source !== "pack") continue;
    const packId = board.packId || board.packName || "unknown";
    const meta = profileById.get(packId)?.profile;
    let group = groups.get(packId);
    if (!group) {
      group = {
        packId,
        name: meta?.name || board.packName || packId,
        version: meta?.version ?? board.version ?? null,
        description: meta?.description ?? null,
        source: meta?.source ?? null,
        skillCount: meta?.skillCount ?? 0,
        agentCount: meta?.agentCount ?? 0,
        toolkitCount: meta?.toolkitCount ?? 0,
        boards: [],
      };
      groups.set(packId, group);
    }
    group.boards.push(board);
  }

  const packs = [...groups.values()].sort((a, b) => {
    const ao = profileById.get(a.packId)?.order ?? Number.MAX_SAFE_INTEGER;
    const bo = profileById.get(b.packId)?.order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return a.name.localeCompare(b.name);
  });

  const platform = boards.filter((b) => b.source === "builtin" || b.source === "layer");
  const sources = [...new Set([...stringsOf(dashboardsPayload?.sources), ...stringsOf(mypacksPayload?.sources)])];
  const times = [msOf(dashboardsPayload?.sampledAt), msOf(mypacksPayload?.sampledAt)].filter((n): n is number => n !== null);
  const sampledAt = times.length ? Math.max(...times) : null;

  const warnings: string[] = [];
  const dashReason = str(dashboardsPayload?.error?.reason);
  if (dashReason) warnings.push(dashReason);
  if (dashboardsPayload?.store?.ready === false) warnings.push(str(dashboardsPayload.store.reason) || "store_not_ready");
  if (mypacksPayload?.ok === false) warnings.push(str(mypacksPayload.error?.reason) || "installed_packs_unreadable");
  if (mypacksPayload?.store?.reason) warnings.push(str(mypacksPayload.store.reason));

  return {
    packs,
    platform,
    sources,
    sampledAt,
    packWarning: warnings.length ? [...new Set(warnings)].join(", ") : null,
  };
}

/** A pack dashboard is embedded in the workbench canvas only when the host
 *  serves it from the same-origin pack-dashboard prefix. Builtin/layer boards
 *  are host or external pages and render as launch surfaces instead. */
export function isEmbeddableBoard(board: WorkbenchBoard): boolean {
  return board.source === "pack" && board.href.startsWith("/api/pack-dashboard/");
}

/** Stable per-dashboard id used for tabs and deep links (`default` = legacy). */
export function boardViewId(board: WorkbenchBoard): string {
  if (board.dashboardId) return board.dashboardId;
  if (board.legacy) return "default";
  return board.id || board.key;
}

export type PackWorkbenchView = "overview" | { boardId: string };

export type WorkbenchSelection =
  | { kind: "home" }
  | { kind: "pack"; packId: string; view: PackWorkbenchView | null }
  | { kind: "platform"; key: string };

/** `#/dashboards?pack=<id>&board=<dashboardId>` / `...&tab=overview` /
 *  `...?platform=<key>` / `...?home=1`. No explicit selection → null (the
 *  resolver picks the first Pack workspace with a dashboard). */
export function selectionFromHash(hash: string | null | undefined): WorkbenchSelection | null {
  const [path, query] = String(hash ?? "").split("?");
  if (path !== WORKBENCH_HASH || !query) return null;
  const params = new URLSearchParams(query);
  const packId = (params.get("pack") ?? "").trim();
  if (packId) {
    if (params.get("tab") === "overview") return { kind: "pack", packId, view: "overview" };
    const boardId = (params.get("board") ?? "").trim();
    return { kind: "pack", packId, view: boardId ? { boardId } : null };
  }
  const platformKey = (params.get("platform") ?? "").trim();
  if (platformKey) return { kind: "platform", key: platformKey };
  if (params.get("home") === "1") return { kind: "home" };
  return null;
}

/** Deep link for one selection (always query-addressed, reload-stable). */
export function workbenchHash(selection: WorkbenchSelection): string {
  const params = new URLSearchParams();
  if (selection.kind === "home") {
    params.set("home", "1");
  } else if (selection.kind === "platform") {
    params.set("platform", selection.key);
  } else {
    params.set("pack", selection.packId);
    if (selection.view === "overview") params.set("tab", "overview");
    else if (selection.view && typeof selection.view === "object") params.set("board", selection.view.boardId);
  }
  return `${WORKBENCH_HASH}?${params.toString()}`;
}

/** Resolve loose/explicit selection against the live model. Unknown packs or
 *  boards never blank the canvas: fall back to the first pack workspace, then
 *  the first platform board, then the home overview. */
export function resolveSelection(
  selection: WorkbenchSelection | null | undefined,
  model: WorkbenchModel,
): WorkbenchSelection {
  if (selection?.kind === "home") return { kind: "home" };
  if (selection?.kind === "pack") {
    const pack = model.packs.find((p) => p.packId === selection.packId);
    if (pack) {
      if (selection.view === "overview") return { kind: "pack", packId: pack.packId, view: "overview" };
      const wanted = selection.view && typeof selection.view === "object" ? selection.view.boardId : null;
      if (wanted) {
        const hit = pack.boards.find((b) => boardViewId(b) === wanted);
        if (hit) return { kind: "pack", packId: pack.packId, view: { boardId: boardViewId(hit) } };
      }
      const first = pack.boards[0];
      return { kind: "pack", packId: pack.packId, view: first ? { boardId: boardViewId(first) } : "overview" };
    }
  }
  if (selection?.kind === "platform") {
    const hit = model.platform.find((b) => b.key === selection.key);
    if (hit) return { kind: "platform", key: hit.key };
  }
  // 没有显式选择时落在「看板总览」而不是替用户挑某个 pack 的第一个看板：
  // 后者会直接打开一块（可能未安装/加载失败的）pack 看板，总览才是入口。
  return { kind: "home" };
}

/** Case-insensitive filter over pack / board names, ids and descriptions.
 *  Empty query returns the model unchanged (same reference). */
export function filterWorkbench(model: WorkbenchModel, query: string): WorkbenchModel {
  const needle = query.trim().toLowerCase();
  if (!needle) return model;
  const has = (...parts: (string | null | undefined)[]) =>
    parts.some((part) => typeof part === "string" && part.toLowerCase().includes(needle));

  const packs: WorkbenchPackGroup[] = [];
  for (const pack of model.packs) {
    const packHit = has(pack.name, pack.packId, pack.description, pack.source);
    const boards = packHit
      ? pack.boards
      : pack.boards.filter((b) => has(b.title, b.description, b.dashboardId, b.id, b.key));
    if (packHit || boards.length > 0) packs.push({ ...pack, boards });
  }
  const platform = model.platform.filter((b) => has(b.title, b.description, b.id, b.dashboardId, b.providerName, b.owner, b.key));
  return { ...model, packs, platform };
}

/** First glyph/initials shown on a pack tile (CJK → one character). */
export function packGlyph(name: string): string {
  const chars = Array.from(name.trim());
  if (chars.length === 0) return "P";
  const first = chars[0]!;
  if (/[\u3400-\u9fff]/.test(first)) return first;
  return chars.slice(0, 2).join("").toUpperCase();
}