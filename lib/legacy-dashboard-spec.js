// ── Legacy board → workbench-spec/1 外壳（add-dashboard-spec-migration 收尾）────
//
// The 12 hand-written builtin / layer boards are real pages (facet static routes,
// SPA routes like #/rbac, or platform workbench URLs). Until each grows an
// ability-op backed dashboard, they are wrapped in a validated workbench-spec/1:
// the original page is embedded through the `iframe` provider and its URL is
// explicitly registered in `spec.sources` (the validator rejects undeclared
// iframe urls). Nothing is faked: the spec says the page is hosted by the
// original route, and the iframe src is the exact declared route.

function embedUrl(href) {
  const h = String(href ?? "").trim();
  if (!h) return "";
  if (h.startsWith("http://") || h.startsWith("https://")) return h;
  if (h.startsWith("#/")) return `/${h}`;
  return h.startsWith("/") ? h : `/${h}`;
}

function specIdFor(id) {
  const slug = String(id ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `board-${slug || "legacy"}`;
}

export function legacyWorkbenchSpec({ id, title, description, href, kind } = {}) {
  const url = embedUrl(href);
  if (!url) return undefined;
  const name = String(title ?? id ?? "看板");
  const desc = String(description ?? "");
  return {
    schema: "workbench-spec/1",
    id: specIdFor(id),
    surface: "dashboard",
    domain: kind === "external" ? "platform" : "facet",
    title: name,
    subtitle: desc,
    sources: { page: url },
    groups: [
      {
        id: "overview",
        title: "说明",
        widgets: [
          {
            id: "about",
            type: "text",
            title: "说明",
            static: true,
            span: { col: 3 },
            text: `${desc}${desc ? "\n\n" : ""}本看板由原页面承载（${href}），经 workbench-spec/1 外壳接入统一入口与渲染；后续迭代再逐步替换为 ability 数据 widget。`,
          },
        ],
      },
      {
        id: "page",
        title: "看板页面",
        widgets: [
          {
            id: "page",
            type: "iframe",
            title: name,
            static: true,
            span: { col: 3, minHeight: 640 },
            url,
          },
        ],
      },
    ],
  };
}
