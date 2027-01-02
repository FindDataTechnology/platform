// home-model.ts — 工作台首页的取数与归并（纯函数，React 之外）。
//
// 首页不自己发明「最近用过什么」：外壳没有本地使用账本（Studio/Chat 的会话在
// 别的域），编一份"最近"就是假数据。首页只做四件可核对的事：
//   1. 这台宿主到底能打开哪些看板（/api/dashboards，与 #/dashboards 同一份投影）
//   2. 有哪些 workbench-spec 样板（/api/workbench-specs）
//   3. 已发布能力规模与领域分布（/api/abilities，版本化注册表单源；/api/ability-catalog 只补领域名称）
//   4. 已装功能集（/api/mypacks）
// 每项各自成败：一项读不到只让那一块显式报错，不把整页变成空白。
import {
  buildWorkbenchModel,
  type DashboardPayloadLike,
  type MyPacksPayloadLike,
  type WorkbenchBoard,
  type WorkbenchModel,
} from "./pack-workbench-model";

export interface WorkbenchSpecSummary {
  id: string;
  title: string;
  surface: string;
  groups: number;
  digest: string | null;
}

export interface SpecsPayloadLike {
  ok?: boolean;
  specs?: unknown;
  error?: string | null;
}

export interface AbilityCatalogLike {
  ok?: boolean;
  schema?: string;
  summary?: Record<string, unknown>;
  domains?: unknown;
}

export interface DomainAbilityRow {
  id: string;
  label: string;
  abilities: number;
}

export interface PublishedAbilitiesLike {
  ok?: boolean;
  abilities?: unknown;
}

export interface HomeFacts {
  boards: WorkbenchBoard[];
  model: WorkbenchModel;
  specs: WorkbenchSpecSummary[];
  domains: DomainAbilityRow[];
  counts: {
    boards: number;
    specs: number;
    abilities: number;
    domains: number;
    packs: number;
  };
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** `/api/workbench-specs` → dashboard-usable summaries. Unknown shapes yield []. */
export function specsOf(payload: SpecsPayloadLike | null | undefined): WorkbenchSpecSummary[] {
  const raw = payload?.specs;
  if (!Array.isArray(raw)) return [];
  const out: WorkbenchSpecSummary[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const id = str(item.id);
    if (!id) continue;
    out.push({
      id,
      title: str(item.title) || id,
      surface: str(item.surface) || "dashboard",
      groups: num(item.groups) || 1,
      digest: str(item.digest) || null,
    });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** `/api/ability-catalog` → 领域 × 能力行，按能力数降序。 */
export function domainAbilityRows(payload: AbilityCatalogLike | null | undefined): DomainAbilityRow[] {
  const raw = payload?.domains;
  if (!Array.isArray(raw)) return [];
  const out: DomainAbilityRow[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const id = str(item.domainId);
    if (!id) continue;
    const label = str(item.domainLabel) || str(item.domainLabel_en) || id;
    const abilities = Array.isArray(item.abilities)
      ? item.abilities.length
      : num((isObject(item.summary) ? item.summary.abilities : 0));
    out.push({ id, label, abilities });
  }
  return out.sort((a, b) => b.abilities - a.abilities || a.label.localeCompare(b.label));
}

/** `/api/abilities` → 已发布 Ability 的领域分布；用 catalog 的领域标签补齐显示名。 */
const PUBLISHED_DOMAIN_LABELS: Record<string, string> = {
  "model-training": "模型训练",
  "commercial-analysis": "商业分析",
  platform: "平台能力",
  "fd-pages": "站点发布",
};

export function publishedAbilityRows(
  published: PublishedAbilitiesLike | null | undefined,
  catalog: AbilityCatalogLike | null | undefined,
): DomainAbilityRow[] | null {
  if (!Array.isArray(published?.abilities)) return null;
  const labelByDomain = new Map<string, string>(Object.entries(PUBLISHED_DOMAIN_LABELS));
  if (Array.isArray(catalog?.domains)) {
    for (const item of catalog.domains) {
      if (!isObject(item)) continue;
      const id = str(item.domainId);
      if (!id) continue;
      labelByDomain.set(id, str(item.domainLabel) || str(item.domainLabel_en) || id);
    }
  }
  const counts = new Map<string, number>();
  for (const item of published.abilities) {
    if (!isObject(item)) continue;
    const domain = str(item.domain) || "unassigned";
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([id, abilities]) => ({ id, label: labelByDomain.get(id) || id, abilities }))
    .sort((a, b) => b.abilities - a.abilities || a.label.localeCompare(b.label));
}

/** 五份读面 → 首页事实。任何一份缺失都只影响它自己那一块。 */
export function buildHomeFacts(input: {
  dashboards?: DashboardPayloadLike | null;
  mypacks?: MyPacksPayloadLike | null;
  specs?: SpecsPayloadLike | null;
  catalog?: AbilityCatalogLike | null;
  published?: PublishedAbilitiesLike | null;
}): HomeFacts {
  const model = buildWorkbenchModel(input.dashboards, input.mypacks);
  const boards = [...model.platform, ...model.packs.flatMap((pack) => pack.boards)];
  const specs = specsOf(input.specs);
  const declaredDomains = domainAbilityRows(input.catalog);
  const publishedDomains = publishedAbilityRows(input.published, input.catalog);
  const domains = publishedDomains ?? declaredDomains;
  const summary = isObject(input.catalog?.summary) ? input.catalog?.summary : {};
  const abilitiesFromSummary = num(summary.abilities);
  const abilitiesFromRows = declaredDomains.reduce((sum, row) => sum + row.abilities, 0);
  const packsFromSummary = num(summary.packs);
  return {
    boards,
    model,
    specs,
    domains,
    counts: {
      boards: boards.length,
      specs: specs.length,
      abilities: publishedDomains
        ? publishedDomains.reduce((sum, row) => sum + row.abilities, 0)
        : abilitiesFromSummary || abilitiesFromRows,
      domains: num(summary.domains) || declaredDomains.length,
      packs: packsFromSummary || model.packs.length,
    },
  };
}

/** 一块看板的可点地址。
 *
 *   - 功能集的看板 → `#/dashboards?pack=&board=`：进「按 pack 运营」的画布，
 *     不在首页直接怼 `/api/pack-dashboard/...`（那是数据面，不是页面）；
 *   - 自带 workbench-spec 的看板 → `#/dashboards/<key>` 现场渲染；
 *   - 其余带 href 的内建/图层看板 → 原地址（`#/tide`、`/connector` 等）。
 */
export function boardHref(board: WorkbenchBoard): string {
  if (board.source === "pack") {
    const handle = board.packId || board.packName || "";
    const params = new URLSearchParams();
    if (handle) params.set("pack", handle);
    if (board.dashboardId) params.set("board", board.dashboardId);
    const query = params.toString();
    return `#/dashboards${query ? `?${query}` : ""}`;
  }
  if (board.renderMode === "workbench" || board.renderMode === "spec") {
    return `#/dashboards/${encodeURIComponent(board.key)}`;
  }
  return board.href || `#/dashboards/${encodeURIComponent(board.key)}`;
}

/** 新窗口打开的看板：只有**最终地址**是站内页面路径时才新开标签。
 *
 *  spec/内嵌板与 pack 板都被 boardHref 归到壳内 hash（`#/dashboards/...`），
 *  给它们 `target="_blank"` 会在新标签里再开一份同一个 SPA——点着像没反应。
 */
export function boardOpensNewTab(board: WorkbenchBoard, href = boardHref(board)): boolean {
  if (board.source === "pack") return false;
  if (href.startsWith("#")) return false;
  return board.openMode === "new-tab";
}

export function specHref(spec: WorkbenchSpecSummary): string {
  return `#/workbench/${encodeURIComponent(spec.id)}`;
}

export function domainHref(row: DomainAbilityRow): string {
  return `#/domains/${encodeURIComponent(row.id)}`;
}
