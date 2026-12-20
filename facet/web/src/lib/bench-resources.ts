// ── 知验台资源主视图的投影（openspec: bench-contract-parity §3）──────────────
//
// `facet-bench-resources` spec 把谦面定为知验台数据的**客户主视图**：已发布本体 +
// 覆盖率 + 按可见性裁剪。本文件只做那三件事的**判定**，一行 JSX 都没有 ——
// 组件（`BenchResourcesSection.tsx`）只负责把这里的结果画出来。
//
// 为什么判定要单独成一个纯模块（与 catalog-model.ts / dashboard-resources.ts 同
// 理由）：`.tsx` 在 Node 里 import 不了，判定住在 `.tsx` 里就等于「只能靠眼看」。
// 可见性裁剪尤其不能靠前端隐藏 —— spec 的原话是「裁剪在服务端或共享 render，
// 不靠前端隐藏」，所以裁剪发生在 `projectBenchOverview` 里，组件拿到的就是
// 已经裁好的列表。
//
// ── 数据源 ──────────────────────────────────────────────────────────────────
// 既有 distribution 摘要端点是生产方的匿名总览 `GET /api/public/overview`
// （law-bench `src/web/routes/public_overview.py`），它给的是**已发布**快照：
//
//   { as_of, ontology_versions: [{ domain_key, version, digest, published_at, counts }],
//     totals: { domains, entities, relations, by_tier } }
//
// 「只呈现已发布本体」因此由上游保证（overview 只投影 ontology_publications 的
// 最新行），本模块不重复判断发布状态；它只做三件上游没做的事：
//   1. 可见性裁剪（`visibility` 字段；缺省按 spec 的默认值 `public`）；
//   2. 覆盖率换算（payload 有对齐计数才算，没有就是「未取得」，绝不编造）；
//   3. 新鲜度判定（`as_of` 是数据的发布时间，不是查询时钟）。

/** 每域可见性。`login` = 匿名目录可见摘要、明细需登录；缺省 `public`。 */
export type BenchVisibility = "public" | "login" | "private";

export type BenchCoverage = {
  /** 已对齐。 */
  aligned: number;
  /** 有意不对齐（不计入待补，spec「覆盖率三态分计」）。 */
  intentional: number;
  /** 待补。 */
  pending: number;
  /** aligned / (aligned + intentional + pending)，分母 0 时为 null。 */
  ratio: number | null;
};

export type BenchDomainCard = {
  /** 域键（payload 的 domain_key）。 */
  key: string;
  /** 给人看的名字：已知域按 locale 取，未知域回退键名（不臆造）。 */
  title: string;
  version: number | null;
  /** 已发布概念数（实体）。payload 缺该字段时为 null（「未取得」）。 */
  entities: number | null;
  relations: number | null;
  /** 数据的发布时间（payload 的 published_at / as_of）。 */
  asOf: string | null;
  /** 陈旧？asOf 不可解析时为 null（不知道，不伪装新鲜）。 */
  stale: boolean | null;
  /** 覆盖率；payload 未带对齐计数时为 null（「未取得」）。 */
  coverage: BenchCoverage | null;
  visibility: BenchVisibility;
};

export type BenchResourcesView =
  | { state: "not-connected" }
  | { state: "empty" }
  | {
      state: "ok";
      /** 数据的发布时间（payload 的 as_of），不是渲染时刻。 */
      asOf: string | null;
      /** 已按可见性裁好的列表 —— 组件不再做任何过滤。 */
      domains: BenchDomainCard[];
      /** 因可见性被裁掉的域数（让「少了几条」可解释，而不是静默消失）。 */
      hiddenByVisibility: number;
      totals: { domains: number; entities: number; relations: number };
    };

/** 陈旧阈值：超过它就在卡片上标「陈旧」，不伪装新鲜。 */
export const STALE_AFTER_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

const VISIBILITIES: BenchVisibility[] = ["public", "login", "private"];

/**
 * Where the facet reads the bench overview from, or null when this host cannot.
 *
 * Same shape and same reason as `dashboard-resources.ts`: embedded in 壹座 the
 * facet SPA is same-origin, so a relative path works; the standalone facet host
 * has no such route, so it needs an explicit base (`VITE_BENCH_BASE_URL`) and
 * makes **no request at all** without one — the caller degrades to 「未接入」
 * instead of a 404 per visit.
 */
export const FACET_STANDALONE_ORIGIN = "https://facet.finddatatech.cloud";

const OVERVIEW_PATH = "/api/public/overview";

export function resolveBenchOverviewUrl(
  env: Record<string, string | undefined>,
  origin: string,
): string | null {
  const base = (env.VITE_BENCH_BASE_URL ?? "").replace(/\/+$/, "");
  if (base) return `${base}${OVERVIEW_PATH}`;
  // Any origin other than the standalone facet host is the platform's own
  // (embedded proxy / local dev proxy), where relative paths stay same-origin.
  return origin === FACET_STANDALONE_ORIGIN ? null : OVERVIEW_PATH;
}

/** 已知域的本地化显示名；未知域回退键名（不臆造一个更好听的名字）。 */
const DOMAIN_LABELS: Record<string, Record<string, string>> = {
  legal: { zh: "法律", en: "Legal", ja: "法務", es: "Legal", fr: "Juridique" },
  gov: { zh: "政务", en: "Government", ja: "行政", es: "Gobierno", fr: "Public" },
  finance: { zh: "金融", en: "Finance", ja: "金融", es: "Finanzas", fr: "Finance" },
  "data-ontology": { zh: "数据本体", en: "Data ontology", ja: "データオントロジー", es: "Ontología de datos", fr: "Ontologie de données" },
  erp: { zh: "ERP", en: "ERP", ja: "ERP", es: "ERP", fr: "ERP" },
};

export function domainLabel(key: string, locale: string): string {
  const k = String(key ?? "").trim();
  if (!k) return "";
  const want = String(locale ?? "en").toLowerCase();
  const row = DOMAIN_LABELS[k];
  if (!row) return k;
  return row[want] ?? row[want.split("-")[0]] ?? row.en ?? k;
}

function visibilityOf(raw: unknown): BenchVisibility {
  const v = String(raw ?? "").trim().toLowerCase();
  // spec「默认公开」：未显式配置的域按 public 处理。未知值也走默认 —— 与其把一条
  // 配置笔误读成「私有」让域静默消失，不如按文档默认公开（误报可见 > 静默不可见）。
  return (VISIBILITIES as string[]).includes(v) ? (v as BenchVisibility) : "public";
}

function numOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Coverage from the payload's alignment counts, or null.
 *
 * The three states are counted separately (spec「覆盖率三态分计」): folding
 * 「有意不对齐」into 「待补」is the one arithmetic mistake this reading exists to
 * prevent, so `intentional` is carried and only the SUM is the denominator.
 * Recomputable by hand from the card: ratio = aligned / (aligned+intentional+pending).
 */
export function coverageOf(raw: unknown): BenchCoverage | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as Record<string, unknown>;
  const aligned = numOrNull(src.aligned);
  const intentional = numOrNull(src.intentional);
  const pending = numOrNull(src.pending);
  if (aligned === null || intentional === null || pending === null) return null;
  const total = aligned + intentional + pending;
  return {
    aligned,
    intentional,
    pending,
    ratio: total > 0 ? aligned / total : null,
  };
}

/**
 * The coverage reading the card prints — `"60%"`, or null when the payload carried
 * no alignment counts (the caller then says 「未取得」).
 *
 * The arithmetic lives here, not in the component, so `ratio` and the printed
 * percent cannot disagree, and so the rounding is testable without a DOM.
 */
export function coveragePercent(coverage: BenchCoverage | null): string | null {
  if (!coverage || coverage.ratio === null) return null;
  return `${Math.round(coverage.ratio * 100)}%`;
}

/** `asOf` vs `now`, in whole days; null when `asOf` cannot be parsed. */
export function isStale(asOf: string | null | undefined, now: Date, maxAgeDays = STALE_AFTER_DAYS): boolean | null {
  const t = Date.parse(String(asOf ?? ""));
  if (!Number.isFinite(t)) return null;
  return now.getTime() - t > maxAgeDays * DAY_MS;
}

/**
 * Project the overview payload into the view the section renders.
 *
 * `signedIn` decides the trimming for `login`/`private` domains: an anonymous
 * visitor gets neither (spec scenario「某域可见性为“需登录”且访客未登录 ⇒ 该域条目
 * 不出现在主视图中」). A signed-in visitor gets all three — the fine-grained
 * per-domain authorization is the upstream's job, not a client-side filter.
 *
 * `hiddenByVisibility` keeps the trim explainable: a domain that disappears
 * without a count reads like a bug, and the spec's whole point is that the
 * console never silently drops a published domain.
 */
export function projectBenchOverview(
  payload: unknown,
  { signedIn = false, now = new Date(), locale = "en" }: { signedIn?: boolean; now?: Date; locale?: string } = {},
): BenchResourcesView {
  if (!payload || typeof payload !== "object") return { state: "empty" };
  const src = payload as Record<string, unknown>;
  const rows = Array.isArray(src.ontology_versions) ? src.ontology_versions : [];

  const cards: BenchDomainCard[] = [];
  let hidden = 0;
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const key = String(row.domain_key ?? "").trim();
    if (!key) continue;
    const visibility = visibilityOf(row.visibility);
    if (!signedIn && visibility !== "public") { hidden += 1; continue; }
    const counts = (row.counts ?? {}) as Record<string, unknown>;
    const asOf = row.published_at === null || row.published_at === undefined ? null : String(row.published_at);
    cards.push({
      key,
      title: domainLabel(key, locale),
      version: numOrNull(row.version),
      entities: numOrNull(counts.entities),
      relations: numOrNull(counts.relations),
      asOf,
      stale: isStale(asOf, now),
      // 对齐计数在哪：payload 的 `counts.alignment`（三态）—— 生产方的匿名总览
      // 今天不带它，那时就是 null（「未取得」），绝不拿 tier 数冒充覆盖率。
      coverage: coverageOf(counts.alignment),
      visibility,
    });
  }

  if (!cards.length) {
    // 一条都没有：可能是「未发布」，也可能是「全被可见性裁掉」。后者带数就不空。
    return hidden ? { state: "ok", asOf: null, domains: [], hiddenByVisibility: hidden, totals: { domains: 0, entities: 0, relations: 0 } } : { state: "empty" };
  }

  cards.sort((a, b) => a.key.localeCompare(b.key));
  // totals 由行复算，不取 payload 的 totals —— 同一个数有两个来源就会有两个答案，
  // 而卡片上的计数必须与合计对得上（spec「来源字段可从 payload 复算」）。
  const totals = {
    domains: cards.length,
    entities: cards.reduce((n, c) => n + (c.entities ?? 0), 0),
    relations: cards.reduce((n, c) => n + (c.relations ?? 0), 0),
  };
  return {
    state: "ok",
    asOf: src.as_of === null || src.as_of === undefined ? null : String(src.as_of),
    domains: cards,
    hiddenByVisibility: hidden,
    totals,
  };
}
