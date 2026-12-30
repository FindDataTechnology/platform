// Shared plaza export fixture (add-agent-materials-plaza): the offline
// listings/skills/mcp snapshot that scripts/test-plaza-export.mjs and
// scripts/test-plaza-site.mjs both export from. No network, no clock.

export const mkPack = (id, over = {}) => ({
  id,
  name: `Pack ${id}`,
  description: `Material ${id}: a versioned bundle of skills, MCP references, and personas.`,
  category: "demo",
  featured: false,
  official: false,
  badge: null,
  visibility: "public",
  ...over,
});

export const mkFixture = () => {
  const packs = [
    mkPack("alpha-suite", { featured: true, official: true, manifest: { skills: [{ name: "alpha-skill", description: "bundled skill" }], mcpServers: [{ registryName: "eco-mcp-fetch" }] } }),
    mkPack("beta-facade", { badge: "facade", category: "company" }),
    mkPack("gamma-private", { category: null, featured: false, visibility: "private" }), // fails the predicate: not visible, not curation
  ];
  const listingsByLocale = Object.fromEntries(
    ["zh-CN", "en", "es", "fr", "ja"].map((l) => [
      l,
      l === "en" ? packs : packs.map((p) => ({ ...p, name: `${p.name} (${l})`, description: `${p.description} [${l}]` })),
    ]),
  );
  const skills = [
    { name: "contract-review", displayName: "contract-review", description: "中文合同审查:风险维度系统审查商事合同条款", tags: ["法律"], version: "1.0.0", repositoryUrl: null },
    { name: "financial-statement-analysis", description: "上市公司财报分析:三表联动+比率分析", tags: ["金融"] },
  ];
  const mcpZh = [
    { name: "eco-mcp-fetch", displayName: "eco-mcp-fetch", description: "Fetch content from any URL — no configuration needed", endpoint: "https://mcp.example/eco-mcp-fetch/mcp", requiredGroups: [],
      annotation: { name: "网页抓取（托管版）", summary: "托管在平台上的网页抓取：取回指定网址内容并转成可读文本。", whenToUse: "不想在本机装进程时。", source: "finddata-supply-annotations" } },
    { name: "fd-daas-mcp", displayName: "fd-daas-mcp", description: "FindData data MCP: macro and financial real sources", endpoint: "https://mcp.example/fd-daas-mcp/mcp", requiredGroups: [] },
  ];
  const mcpEn = mcpZh.map((s) => s.name === "eco-mcp-fetch"
    ? { ...s, annotation: { name: "Web fetch (hosted)", summary: "Hosted web fetch: retrieve a URL's content.", whenToUse: "When you want page content without installing anything.", source: "finddata-supply-annotations" } }
    : s);
  return {
    listingsByLocale,
    skills,
    mcpServers: mcpZh,
    mcpByLocale: { "zh-CN": mcpZh, en: mcpEn },
    mcpDepths: {
      "eco-mcp-fetch": { name: "eco-mcp-fetch", tools: [{ name: "fetch", description: "Fetches a URL" }], toolCount: 1, license: "MIT", providerOrganization: "modelcontextprotocol", tags: [] },
      "fd-daas-mcp": { name: "fd-daas-mcp", tools: [{ name: "macro_query", description: "Query macro series" }, { name: "stock_query", description: "Query stock series" }], toolCount: 2, license: null, providerOrganization: "FindData", tags: ["数据"] },
    },
    marketplaceCount: 2,
    // The dynamic manifest face, relative sources and all — the export must
    // rewrite each `source` to an absolute URL in the static copy.
    marketplace: {
      name: "facet",
      plugins: [
        { name: "alpha-suite", source: "./packs/alpha-suite/v1.0.0", version: "1.0.0", description: "alpha" },
        { name: "beta-facade", source: "./packs/beta-facade/v1.0.0", version: "1.0.0", description: "beta" },
      ],
    },
  };
};
