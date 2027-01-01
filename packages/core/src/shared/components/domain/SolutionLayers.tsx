// Shared five-layer solution stack for FACET / 壹座 detail pages.
// Mirrors the official website's solution-catalog architecture so every surface
// explains a solution in the same order: entry → agents/packs → abilities →
// capability domains → data/runtime foundation, with governance across layers.
import { abilityRows, capabilityUsesRows, packLabels, type Domain, type DomainCapability } from "../../lib/domainsRender";
import { localizeAbilityLabel } from "../../lib/localizedContent";

const FACE_LABELS: Record<string, { zh: string; en: string }> = {
  site: { zh: "产品站", en: "Product site" },
  web: { zh: "网页", en: "Web" },
  console: { zh: "控制台", en: "Console" },
  workspace: { zh: "工作区", en: "Workspace" },
  board: { zh: "看板", en: "Board" },
  mcp: { zh: "MCP 工具面", en: "MCP face" },
  gateway_mcp: { zh: "网关 MCP", en: "Gateway MCP" },
  cli: { zh: "命令行", en: "CLI" },
  embed: { zh: "嵌入件", en: "Embed" },
  facet_pack: { zh: "千面套装", en: "FACET pack" },
  product: { zh: "产品入口", en: "Product" },
  in_platform: { zh: "平台内", en: "In-platform" },
};

function faceLabel(kind: string, zh: boolean): string {
  const item = FACE_LABELS[kind];
  return item ? (zh ? item.zh : item.en) : kind;
}

export function SolutionLayers({
  d,
  capabilities,
  zh,
  locale,
}: {
  d: Domain;
  capabilities?: DomainCapability[];
  zh: boolean;
  locale?: string;
}) {
  const abilities = abilityRows(d.abilities);
  const capabilityRows = capabilityUsesRows(d.dossier?.uses ?? d.uses ?? [], capabilities ?? [], zh);
  const packs = packLabels(d.backing);
  const entryItems = Array.from(
    new Set([
      ...(d.faces ?? []).map((f) => faceLabel(f.kind, zh)),
      ...(d.entry?.kind ? [faceLabel(d.entry.kind, zh)] : []),
    ]),
  );
  const resolvedLocale = locale ?? (zh ? "zh-CN" : "en");
  const abilityItems = abilities.map((a) => localizeAbilityLabel(a, resolvedLocale) || a.label);
  const layers = [
    {
      id: "entry",
      label: zh ? "入口与交互" : "Entry & interaction",
      summary: zh ? "用户从哪里进入方案，以及方案对外暴露的形态。" : "Where users enter the solution and the surfaces it exposes.",
      items: entryItems,
      empty: zh ? "暂无公开入口" : "No public entry yet",
    },
    {
      id: "agents",
      label: zh ? "智能体与团队" : "Agents & teams",
      summary: zh ? "承载方案的智能体、岗位与套装。" : "The agents, roles and packs that carry the solution.",
      items: packs.length ? packs : abilities.length ? [zh ? "可单独调用" : "Directly invocable"] : [],
      empty: zh ? "暂无登记套装" : "No pack registered yet",
    },
    {
      id: "abilities",
      label: zh ? "Ability 能力层" : "Ability layer",
      summary: zh ? `${abilityItems.length} 个已登记的 Ability 能力原子。` : `${abilityItems.length} registered abilities.`,
      items: abilityItems,
      empty: zh ? "尚未在该方案下登记独立 Ability" : "No standalone Ability registered under this solution yet",
    },
    {
      id: "capabilities",
      label: zh ? "Capability 能力域" : "Capability domains",
      summary: zh ? `${capabilityRows.length} 个能力域及对应工具面。` : `${capabilityRows.length} capability domains and tool surfaces.`,
      items: capabilityRows.map((r) => r.label),
      empty: zh ? "尚未关联能力域" : "No capability domain linked yet",
    },
    {
      id: "foundation",
      label: zh ? "数据与运行底座" : "Data & runtime foundation",
      summary: zh ? "由壹座 Base、千面 FACET 与万星 Constellation 提供运行、数据与模型基础设施。" : "Runs on the Base, FACET and Constellation foundation for runtime, data and models.",
      items: zh ? ["壹座 Base", "千面 FACET", "万星 Constellation"] : ["Base", "FACET", "Constellation"],
      empty: "",
    },
  ];
  const indents = ["", "sm:ml-3", "sm:ml-6", "sm:ml-9", "sm:ml-12"];
  const governance = zh ? ["证据", "权限", "安全", "观测", "边界"] : ["Evidence", "RBAC", "Security", "Observability", "Boundaries"];

  return (
    <section id="domain-stack" className="mt-8 scroll-mt-24 border-t border-border pt-6" data-testid="domain-stack">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="m-0 font-mono text-[0.68rem] uppercase tracking-[0.14em] text-primary">SOLUTION STACK</p>
          <h2 className="mt-1 text-[1.3rem] font-semibold tracking-tight">{zh ? "方案的分层结构" : "How this solution is layered"}</h2>
        </div>
        <p className="m-0 max-w-[46ch] text-[0.84rem] leading-6 text-muted-foreground">
          {zh ? "官网、千面与每个方案详情页使用同一套五层口径：入口、智能体与团队、Ability、能力域、数据与运行底座。" : "The site, FACET and every detail page share one five-layer model."}
        </p>
      </div>
      <ol className="mt-4 flex list-none flex-col gap-2 p-0">
        {layers.map((layer, i) => (
          <li
            key={layer.id}
            className={`flex items-start gap-4 rounded-xl border px-4 py-3 ${layer.id === "abilities" ? "border-primary/40 bg-primary/[0.04]" : "border-border bg-muted/20"} ${indents[i]}`}
          >
            <span className="flex-none pt-0.5 font-mono text-[0.72rem] text-primary">{String(i + 1).padStart(2, "0")}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="m-0 text-[0.93rem] font-semibold">{layer.label}</h3>
                <p className="m-0 text-[0.78rem] leading-6 text-muted-foreground">{layer.summary}</p>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {layer.items.length ? (
                  <>
                    {layer.items.slice(0, 12).map((item) => (
                      <span key={item} className="inline-flex rounded-full border border-border bg-background/70 px-2.5 py-0.5 text-[0.75rem] text-foreground">
                        {item}
                      </span>
                    ))}
                    {layer.items.length > 12 ? (
                      <span className="inline-flex rounded-full border border-border px-2.5 py-0.5 font-mono text-[0.72rem] text-primary">+{layer.items.length - 12}</span>
                    ) : null}
                  </>
                ) : (
                  <span className="text-[0.76rem] text-muted-foreground">{layer.empty}</span>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-border px-4 py-2.5 text-[0.78rem] text-muted-foreground">
        <span>{zh ? "横向治理" : "Cross-cutting governance"}</span>
        {governance.map((g) => (
          <span key={g} className="rounded-full border border-border px-2.5 py-0.5 font-mono text-[0.7rem] text-foreground">{g}</span>
        ))}
        <span className="sm:ml-auto">{zh ? "每一层都带证据、权限、安全、观测与明确边界。" : "Every layer carries evidence, permissions, safety, observability and explicit boundaries."}</span>
      </div>
    </section>
  );
}