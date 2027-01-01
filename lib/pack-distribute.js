// ── pack.distribute — pack 分发与推广的计划/发布包生成器 ────────────────────
//
// 这是平台级 Ability `pack.distribute` 的纯构建内核（只读 manifest，产出
// `pack-distribution-plan/1` 与一组可托管/可转发的静态文件）。它不调用
// WorkBuddy / Codex / Claude / 豆包工作 的私有接口，也不假装已经对外发布：
// 有公开 API 的目标交给适配器（如 `facet install`、fd-pages），没有公开 API
// 的目标生成确定性的导入包与人工步骤清单。
//
// 设计边界（与 product-blueprints/pack-distribution.yaml 对齐）：
//   · 不重做 `facet install`（技能/MCP 安装）或 fd-pages（静态托管/分享/QR）；
//   · 不把核心数据、RBAC、审计搬出 FACET；生成的页面只放 pack 自身公开信息；
//   · 每个目标都标明 `mode: auto|semi-auto|manual`，未真实发布前 `status: ready`
//     而不是 `published`；
//   · 输出可离线打开、可重复构建（同一输入 + now 产出同一内容）。

import crypto from "node:crypto";
import QRCode from "qrcode";

export const PACK_DISTRIBUTION_ABILITY = Object.freeze({ id: "pack.distribute", version: "1.5.0" });
export const PACK_DISTRIBUTION_PLAN_SCHEMA = "pack-distribution-plan/1";
export const DEFAULT_BASE_URL = "https://facet.finddatatech.cloud";

/**
 * 目标适配器登记表。这里只描述「怎么把 pack 投影到目标」以及「自动化程度」，
 * 不包含任何需要账号 cookie / 模拟点击的逻辑。
 */
export const DISTRIBUTION_TARGETS = Object.freeze({
  workbuddy: {
    id: "workbuddy",
    label: "WorkBuddy",
    kind: "harness",
    mode: "semi-auto",
    harness: "workbuddy",
    installable: true,
    summary: "用 facet install 把技能与 MCP 配置写进 WorkBuddy，再把 index.html 通过轻量发布/网站应用对外分享。",
    steps: [
      "运行安装命令，把技能写入 ~/.workbuddy/skills，并按需把 MCP 配置写入 ~/.workbuddy/mcp.json。",
      "把本目录的 index.html 上传到 WorkBuddy 轻量发布，得到 workbuddy.link 分享链接；需要看板整套文件时改用网站应用或 fd-pages 托管整个目录。",
      "重新打开页面确认链接可访问；如果只上传了 index.html，看板相对链接不可用属于预期，不是发布失败。",
    ],
  },
  codex: {
    id: "codex",
    label: "Codex",
    kind: "harness",
    mode: "semi-auto",
    harness: "codex",
    installable: true,
    summary: "用 facet install 安装技能，按需写 Codex MCP 配置；对外页面可放 Codex Sites 或任意静态托管。",
    steps: [
      "运行安装命令；需要 MCP 时追加 --write-mcp，并确认 ~/.codex/config.toml 里的条目已写入。",
      "把 index.html（或整个目录）发布到 Codex Sites 或其他静态托管；Codex Sites 的运行时约束以其当前官方文档为准。",
      "核对发布后的 URL，并把 --public-url 填回后重新生成二维码与分享文案。",
    ],
  },
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    kind: "harness",
    mode: "semi-auto",
    harness: "claude-code",
    installable: true,
    summary: "用 facet install 安装技能与 MCP 配置；页面可发布为 Claude Artifact 或独立静态站点。",
    steps: [
      "运行安装命令；需要 MCP 时追加 --write-mcp，确认写入目标配置。",
      "把 index.html 发布为 Claude Artifact（适合交互页）或上传到静态托管；需要后端的数据接口不要塞进 Artifact，应部署到自己的基础设施。",
      "核对公开范围/组织范围设置，避免把内部页面误设为公开。",
    ],
  },
  doubao: {
    id: "doubao",
    label: "豆包工作 工作台",
    kind: "workbench",
    mode: "manual",
    harness: null,
    installable: false,
    summary: "导出工作台说明与技能文件，供在豆包工作里创建/分享工作台时导入；它是配置包，不是公网网页。",
    steps: [
      "打开 targets/doubao-workbench.md，按说明创建或编辑豆包工作工作台。",
      "把 targets/doubao/skills/ 下的技能逐个添加到工作台；没有内置导入入口时，按文档中的技能正文粘贴。",
      "工作台分享受豆包工作可用范围限制；对外公开访问请使用本目录发布后的页面链接。",
    ],
  },
  wechat: {
    id: "wechat",
    label: "微信 / 企业微信",
    kind: "share",
    mode: "manual",
    harness: null,
    installable: false,
    summary: "用 index.html 的公开链接 + 二维码 + 分享文案在微信/企业微信转发；不自动调用微信接口。",
    steps: [
      "先把 index.html 发布到可公开访问的静态托管，拿到 HTTPS 链接。",
      "用 --public-url 重新生成后，把 index.html 里的二维码、qr.svg 和 share-copy.md 的「微信 / 企业微信」段落一起转发。",
      "遵守平台外链与合规规则：不要在禁止站外链接的场景硬塞链接，不要伪造访问量或效果数据。",
    ],
  },
  feishu: {
    id: "feishu",
    label: "飞书",
    kind: "share",
    mode: "manual",
    harness: null,
    installable: false,
    summary: "用公开页面链接 + 飞书分享文案转发；不自动调用飞书开放接口。",
    steps: [
      "先把页面发布到 HTTPS 静态托管，拿到可访问链接。",
      "复制 share-copy.md 的「飞书」段落，按需附上页面链接。",
      "如果要在飞书内沉淀为在线文档，由人工新建文档并粘贴内容；本工具不写飞书文档。",
    ],
  },
  "fd-pages": {
    id: "fd-pages",
    label: "fd-pages 静态托管",
    kind: "hosting",
    mode: "auto",
    harness: null,
    installable: false,
    summary: "通过 fd-pages API 把整个输出目录发布为版本化静态站点与受控分享链接，回填真实公网 URL 并生成二维码。",
    steps: [
      "设置 FD_PAGES_URL / PAGES_API_TOKEN（以及可选 FD_PAGES_CLI），运行 facet distribute ... --publish fd-pages --json 自动完成 preflight、publish、回填公网链接、重建二维码与 version upload。",
      "返回结果中的 publish.publicUrl 是真实公网链接，publish.qrUrl 是二维码地址；release.json 的 fd-pages 目标会标记 status=published 并带 siteId/shareId/version。",
      "如果不使用自动发布，也可以手工运行 fd-pages preflight <本目录> --strict --json 与 fd-pages publish <本目录> --name \"<pack 名称>\" --json；默认 noindex，只有明确要求时才加 --allow-index。",
    ],
  },
});

export const DEFAULT_DISTRIBUTION_TARGETS = Object.freeze([
  "workbuddy",
  "codex",
  "claude-code",
  "doubao",
  "wechat",
  "feishu",
]);

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function array(value) {
  return Array.isArray(value) ? value : [];
}

function stripTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function slugify(value, fallback = "pack") {
  const slug = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || fallback;
}

function shellQuote(value) {
  const raw = String(value);
  return /^[A-Za-z0-9._:@/+-]+$/.test(raw) ? raw : `'${raw.replaceAll("'", "'\\''")}'`;
}

/** 安全相对路径：禁止绝对路径、NUL、`..` 段与反斜杠逃逸。 */
export function sanitizeBundlePath(input) {
  const raw = String(input ?? "").replaceAll("\\", "/").trim();
  if (!raw || raw.startsWith("/") || raw.includes("\0")) throw new Error(`unsafe bundle path: ${String(input)}`);
  const parts = raw.split("/").filter((part) => part && part !== ".");
  if (!parts.length || parts.some((part) => part === "..")) throw new Error(`unsafe bundle path: ${String(input)}`);
  return parts.join("/");
}

export function parseDistributionTargets(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
  const picked = list.length ? list : [...DEFAULT_DISTRIBUTION_TARGETS];
  const unique = [];
  for (const item of picked) {
    if (!DISTRIBUTION_TARGETS[item]) {
      throw new Error(`unknown distribution target '${item}' (supported: ${Object.keys(DISTRIBUTION_TARGETS).join(", ")})`);
    }
    if (!unique.includes(item)) unique.push(item);
  }
  return unique;
}

function normalizeSkill(skill, index) {
  if (typeof skill === "string") {
    const name = text(skill);
    return { name: name || `skill-${index + 1}`, description: "", content: "" };
  }
  if (!skill || typeof skill !== "object") return null;
  const name = text(skill.name) || text(skill.id) || `skill-${index + 1}`;
  return {
    name,
    description: text(skill.description),
    content: typeof skill.content === "string" ? skill.content : "",
  };
}

function normalizeDashboard(dashboard, index) {
  if (!dashboard || typeof dashboard !== "object") return null;
  const id = text(dashboard.id) || `dashboard-${index + 1}`;
  const files = dashboard.files && typeof dashboard.files === "object" && !Array.isArray(dashboard.files) ? dashboard.files : null;
  return {
    id,
    title: text(dashboard.title) || id,
    entry: text(dashboard.entry) || "index.html",
    assetsDir: text(dashboard.assetsDir) || "",
    height: Number.isFinite(dashboard.height) ? dashboard.height : null,
    url: text(dashboard.url) || null,
    files,
  };
}

function normalizeOutcome(outcome) {
  if (typeof outcome === "string") return { title: outcome, detail: "" };
  if (!outcome || typeof outcome !== "object") return null;
  const title = text(outcome.title) || text(outcome.text);
  const detail = text(outcome.detail) || text(outcome.description);
  if (!title && !detail) return null;
  return { title: title || detail, detail: title ? detail : "" };
}

export function normalizePackManifest(manifest, opts = {}) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("pack manifest must be a JSON object");
  }
  const name = text(manifest.name);
  const version = text(manifest.version);
  if (!name) throw new Error("pack manifest requires name");
  if (!version) throw new Error("pack manifest requires version");

  const explicitId = text(opts.packId);
  const rawId = explicitId || text(manifest.id) || text(manifest.packId) || text(manifest?.identity?.id) || null;
  const id = rawId && ID_RE.test(rawId) ? rawId : rawId || null;
  const baseUrl = stripTrailingSlash(opts.baseUrl || DEFAULT_BASE_URL) || DEFAULT_BASE_URL;
  const packUrl = id ? `${baseUrl}/#/packs/${encodeURIComponent(id)}` : null;
  const publicUrl = text(opts.publicUrl) || null;
  const shareUrl = publicUrl || packUrl || null;

  const skills = array(manifest.skills).map(normalizeSkill).filter(Boolean);
  const dashboards = array(manifest.dashboards).map(normalizeDashboard).filter(Boolean);
  const mcpServers = array(manifest.mcpServers).filter((server) => server && typeof server === "object");
  const outcomes = array(manifest.outcomes).map(normalizeOutcome).filter(Boolean);
  const tags = array(manifest.tags).map(text).filter(Boolean);

  return {
    id,
    name,
    version,
    description: text(manifest.description) || text(manifest.promise) || "",
    promise: text(manifest.promise) || "",
    category: text(manifest.category) || "",
    visibility: text(manifest.visibility) || "private",
    tags,
    outcomes,
    skills,
    dashboards,
    mcpServers,
    counts: {
      skills: skills.length,
      dashboards: dashboards.length,
      mcpServers: mcpServers.length,
      outcomes: outcomes.length,
    },
    baseUrl,
    packUrl,
    publicUrl,
    shareUrl,
  };
}

function buildInstallCommand(target, pack) {
  const ref = pack.id || "<packId>";
  return `npx @finddatatechnology/facet install ${shellQuote(ref)} --target ${target.harness} --write-mcp`;
}

import { PACK_DISTRIBUTION_EVENT_TYPES } from "./pack-distribution-events.js";

function normalizeTelemetryConfig(opts, baseUrl) {
  const raw = opts.telemetry;
  if (!raw || raw === false) return null;
  const enabled = typeof raw === "object" ? raw.enabled !== false : Boolean(raw);
  if (!enabled) return null;
  const endpointRaw = (typeof raw === "object" && text(raw.endpoint)) || text(opts.telemetryEndpoint) || `${baseUrl}/api/pack-distribute/events`;
  let parsed;
  try {
    parsed = new URL(endpointRaw);
  } catch {
    throw new Error("telemetry endpoint must be an http(s) URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("telemetry endpoint must be an http(s) URL");
  }
  return {
    enabled: true,
    endpoint: parsed.toString(),
    attribution: "siteId+shareId",
    cookies: false,
    events: [...PACK_DISTRIBUTION_EVENT_TYPES],
  };
}

export function buildDistributionPlan(manifest, opts = {}) {
  const pack = normalizePackManifest(manifest, opts);
  const targetIds = parseDistributionTargets(opts.targets);
  const now = text(opts.now) || new Date().toISOString();
  const telemetry = normalizeTelemetryConfig(opts, text(opts.baseUrl) || DEFAULT_BASE_URL);
  const targets = targetIds.map((id) => {
    const def = DISTRIBUTION_TARGETS[id];
    const installCommand = def.installable ? buildInstallCommand(def, pack) : null;
    const artifactPath = `targets/${id}.md`;
    return {
      id,
      label: def.label,
      kind: def.kind,
      mode: def.mode,
      harness: def.harness,
      installable: Boolean(def.installable),
      installCommand,
      installUrl: pack.packUrl,
      artifactPath,
      status: "ready",
      summary: def.summary,
      steps: [...def.steps],
    };
  });
  const plan = {
    schema: PACK_DISTRIBUTION_PLAN_SCHEMA,
    ability: { ...PACK_DISTRIBUTION_ABILITY },
    generatedAt: now,
    pack: {
      id: pack.id,
      name: pack.name,
      version: pack.version,
      description: pack.description,
      category: pack.category,
      visibility: pack.visibility,
      tags: pack.tags,
      counts: pack.counts,
      packUrl: pack.packUrl,
      skills: pack.skills.map((skill) => ({ name: skill.name, description: skill.description })),
      dashboards: pack.dashboards.map((dashboard) => ({ id: dashboard.id, title: dashboard.title, entry: dashboard.entry, url: dashboard.url })),
      outcomes: pack.outcomes,
    },
    share: {
      publicUrl: pack.publicUrl,
      packUrl: pack.packUrl,
      shareUrl: pack.shareUrl,
      qrPath: pack.shareUrl ? "qr.svg" : null,
    },
    targets,
    ...(telemetry ? { telemetry } : {}),
    artifacts: [],
    guardrails: [
      "生成的页面只使用 pack manifest 的公开描述与已声明内容，不编造客户、数字、排名或实测结果。",
      "未真实调用目标平台发布接口时，target.status 只标记为 ready，不写成 published。",
      "需要登录、没有稳定公开 API 的平台只生成导入包与人工步骤，不模拟点击、不保存账号 cookie。",
      "核心数据、RBAC、审计与调用留在 FACET；本目录不包含任何密钥、令牌或私有连接串。",
      ...(telemetry ? ["访问统计为可选启用：只上报 siteId/shareId 与事件类型（view/qr_click/copy_command），不使用 Cookie，不采集身份信息。"] : []),
    ],
    nextActions: [
      "本地打开 index.html 核对文案、安装命令与看板链接。",
      "用 fd-pages 或目标平台的静态托管发布整个目录，拿到 HTTPS 公开链接。",
      "把公开链接通过 --public-url 传回并重新生成二维码与分享文案。",
      "FACET 只执行 facet install 或已配置的适配器；手工目标按 targets/<target>.md 操作。",
    ],
  };
  return opts.publication && opts.publication.publicUrl ? applyFdPagesPublication(plan, opts.publication) : plan;
}

/**
 * 把 fd-pages 真实发布结果写入 plan：只有拿到平台返回的 publicUrl/siteId 才允许
 * status=published；其他目标保持 ready/manual。
 */
export function applyFdPagesPublication(plan, publication = {}) {
  const publicUrl = text(publication.publicUrl);
  if (!publicUrl) throw new Error("fd-pages publication requires publicUrl");
  const record = {
    target: "fd-pages",
    siteId: text(publication.siteId) || null,
    shareId: text(publication.shareId) || null,
    slug: text(publication.slug) || null,
    publicUrl,
    qrUrl: text(publication.qrUrl) || `${publicUrl.replace(/\/+$/, "")}/qr.svg`,
    version: Number.isFinite(publication.version) ? publication.version : null,
    publishedAt: text(publication.publishedAt) || new Date().toISOString(),
    expiresAt: text(publication.expiresAt) || null,
    publishedVia: "fd-pages-cli",
  };
  return {
    ...plan,
    share: { ...plan.share, publicUrl, shareUrl: publicUrl, qrPath: "qr.svg" },
    publish: record,
    targets: plan.targets.map((target) =>
      target.id === "fd-pages"
        ? {
            ...target,
            status: "published",
            mode: "auto",
            publishedVia: record.publishedVia,
            siteId: record.siteId,
            shareId: record.shareId,
            slug: record.slug,
            publicUrl: record.publicUrl,
            qrUrl: record.qrUrl,
            version: record.version,
            publishedAt: record.publishedAt,
            expiresAt: record.expiresAt,
          }
        : target,
    ),
  };
}

function renderSkillFiles(skill) {
  const content = skill.content || "";
  if (content.trim().startsWith("---")) return content;
  const desc = (skill.description || "").replace(/\s+/g, " ").slice(0, 240);
  return [`---`, `name: ${skill.name}`, `description: ${JSON.stringify(desc)}`, `---`, ``, content].join("\n");
}

function renderDashboardSection(dashboards) {
  if (!dashboards.length) return "";
  const cards = dashboards
    .map((dashboard) => {
      const href = dashboard.bundleEntry ? `./${dashboard.bundleEntry}` : dashboard.url || "";
      const title = escapeHtml(dashboard.title || dashboard.id);
      const meta = dashboard.bundleEntry ? "静态看板 · 随本目录托管" : dashboard.url ? "外部看板链接" : "未附带静态文件";
      const action = href
        ? `<a class="btn btn-small" href="${escapeHtml(href)}" target="_blank" rel="noopener">打开看板</a>`
        : `<span class="muted">未附带入口</span>`;
      return `<article class="card item-card" data-dashboard="${escapeHtml(dashboard.id)}">
        <div><h3>${title}</h3><p class="muted">${escapeHtml(meta)}</p></div>
        ${action}
      </article>`;
    })
    .join("\n");
  return `<section class="section" id="dashboards">
    <div class="section-head"><span class="eyebrow">DASHBOARDS</span><h2>可交互看板</h2></div>
    <div class="stack">${cards}</div>
  </section>`;
}

function renderSkillSection(skills) {
  if (!skills.length) return "";
  const items = skills
    .map((skill) => {
      const desc = skill.description ? escapeHtml(skill.description) : `<span class="muted">未提供描述</span>`;
      return `<li class="skill-row"><span class="skill-name">${escapeHtml(skill.name)}</span><span class="skill-desc">${desc}</span></li>`;
    })
    .join("");
  return `<section class="section" id="skills">
    <div class="section-head"><span class="eyebrow">SKILLS</span><h2>包含的技能</h2></div>
    <ul class="skill-list">${items}</ul>
  </section>`;
}

function renderOutcomeSection(outcomes) {
  if (!outcomes.length) return "";
  const cards = outcomes
    .map(
      (outcome) =>
        `<article class="card outcome-card"><h3>${escapeHtml(outcome.title)}</h3>${outcome.detail ? `<p>${escapeHtml(outcome.detail)}</p>` : ""}</article>`,
    )
    .join("");
  return `<section class="section" id="outcomes">
    <div class="section-head"><span class="eyebrow">OUTCOMES</span><h2>它能帮你做什么</h2></div>
    <div class="grid grid-2">${cards}</div>
  </section>`;
}

function renderTargetSection(targets) {
  const cards = targets
    .map((target) => {
      const command = target.installCommand
        ? `<div class="command"><pre><code>${escapeHtml(target.installCommand)}</code></pre><button class="btn btn-copy" type="button" data-copy="${escapeHtml(target.installCommand)}">复制命令</button></div>`
        : `<p class="muted">这个目标不使用命令行安装；按 <code>${escapeHtml(target.artifactPath)}</code> 的步骤操作。</p>`;
      const modeLabel = target.mode === "manual" ? "人工步骤" : target.mode === "auto" ? "自动" : "半自动";
      return `<article class="card target-card" data-target="${escapeHtml(target.id)}">
        <div class="target-head"><h3>${escapeHtml(target.label)}</h3><span class="pill">${modeLabel}</span></div>
        <p>${escapeHtml(target.summary)}</p>
        ${command}
        <p class="target-artifact">步骤文件：<code>${escapeHtml(target.artifactPath)}</code></p>
      </article>`;
    })
    .join("");
  return `<section class="section" id="targets">
    <div class="section-head"><span class="eyebrow">DISTRIBUTION</span><h2>分发到你的工作台</h2></div>
    <div class="stack">${cards}</div>
  </section>`;
}

export function renderLandingPage({ pack, plan, dashboardEntries = [], qrSvg = null }) {
  const shareUrl = plan.share?.shareUrl || "";
  const marketUrl = plan.share?.packUrl || "";
  const qrData = qrSvg ? `data:image/svg+xml;base64,${Buffer.from(qrSvg, "utf8").toString("base64")}` : null;
  const tags = pack.tags.map((tag) => `<span class="pill pill-soft">${escapeHtml(tag)}</span>`).join("");
  const outcomeCards = renderOutcomeSection(pack.outcomes);
  const skillSection = renderSkillSection(pack.skills);
  const dashboardSection = renderDashboardSection(dashboardEntries);
  const targetSection = renderTargetSection(plan.targets);
  const primaryHref = plan.share.publicUrl || marketUrl || "#targets";
  const primaryLabel = plan.share.publicUrl ? "打开分享页" : marketUrl ? "在 FACET 市场查看" : "查看安装方式";
  const qrBlock = qrData
    ? `<div class="qr-wrap"><img class="qr" src="${qrData}" alt="分享链接二维码" width="176" height="176" /><div><strong>扫码打开</strong><p class="muted break">${escapeHtml(shareUrl)}</p></div></div>`
    : `<div class="qr-empty"><strong>还没有公开链接</strong><p class="muted">发布本目录后，用 <code>--public-url &lt;https://…&gt;</code> 重新生成二维码。</p></div>`;
  const telemetry = plan.telemetry && plan.telemetry.enabled && plan.publish?.siteId && plan.publish?.shareId
    ? {
        endpoint: plan.telemetry.endpoint,
        siteId: plan.publish.siteId,
        shareId: plan.publish.shareId,
      }
    : null;
  const telemetryDisclosure = telemetry
    ? "页面启用无 Cookie 访问统计（浏览、二维码点击、复制命令），只上报发布站点 ID 与事件类型，不采集身份信息。"
    : "页面为静态快照，不自动采集访问数据。";
  const telemetryScript = telemetry
    ? `<script>
    (function () {
      var cfg = ${JSON.stringify(telemetry).replace(/</g, "\\u003c")};
      function send(name) {
        var body = JSON.stringify({ siteId: cfg.siteId, shareId: cfg.shareId, event: name, path: location.pathname, referrer: document.referrer || null });
        try {
          if (navigator.sendBeacon && typeof Blob !== "undefined") {
            var blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
            if (navigator.sendBeacon(cfg.endpoint, blob)) return;
          }
          fetch(cfg.endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: body, keepalive: true, credentials: "omit" }).catch(function () {});
        } catch (e) {}
      }
      send("view");
      document.addEventListener("click", function (event) {
        var el = event.target && event.target.closest ? event.target : null;
        if (!el) return;
        if (el.closest("[data-copy]")) send("copy_command");
        if (el.closest(".qr")) send("qr_click");
      }, true);
    })();
  </script>`
    : "";

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#0b1b3a">
  <title>${escapeHtml(pack.name)} · Pack 分发页</title>
  <style>
    :root { --bg:#f3f6fb; --surface:#fff; --ink:#0f1c33; --muted:#5d6f86; --line:#dfe7f1; --brand:#2456e6; --brand-2:#3b82f6; --navy:#0b1b3a; --navy-2:#12356f; --radius:18px; --font:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Segoe UI",sans-serif; --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; }
    * { box-sizing:border-box; }
    html { scroll-behavior:smooth; }
    body { margin:0; background:radial-gradient(950px 420px at 12% -140px,rgba(59,130,246,.24),transparent 65%),var(--bg); color:var(--ink); font-family:var(--font); line-height:1.65; }
    a { color:var(--brand); }
    code,pre { font-family:var(--mono); }
    .page { max-width:900px; margin:0 auto; padding:0 18px 52px; }
    .hero { margin:0; padding:30px 22px 28px; color:#fff; background:linear-gradient(135deg,var(--navy) 0%,var(--navy-2) 58%,#0a3b4c 100%); }
    .hero-inner { max-width:864px; margin:0 auto; }
    .kicker { display:flex; align-items:center; gap:10px; font-size:12px; letter-spacing:.12em; text-transform:uppercase; opacity:.78; }
    .hero h1 { margin:12px 0 10px; font-size:clamp(28px,6vw,42px); line-height:1.18; letter-spacing:-.02em; }
    .hero p { margin:0; max-width:720px; color:rgba(255,255,255,.84); font-size:16px; }
    .hero-actions { display:flex; flex-wrap:wrap; gap:10px; margin-top:22px; }
    .btn { display:inline-flex; align-items:center; justify-content:center; min-height:40px; padding:0 16px; border:1px solid var(--line); border-radius:999px; background:var(--surface); color:var(--ink); font:inherit; font-size:14px; font-weight:600; text-decoration:none; cursor:pointer; }
    .btn-primary { border-color:transparent; background:#fff; color:var(--navy); }
    .btn-ghost { border-color:rgba(255,255,255,.35); background:transparent; color:#fff; }
    .btn-small { min-height:34px; padding:0 12px; font-size:13px; }
    .btn-copy { min-height:32px; padding:0 12px; font-size:12px; }
    .hero-tags { display:flex; flex-wrap:wrap; gap:8px; margin-top:18px; }
    .pill { display:inline-flex; align-items:center; border-radius:999px; padding:3px 9px; font-size:12px; line-height:1.4; background:#eef3fb; color:#334867; white-space:nowrap; }
    .pill-soft { background:rgba(255,255,255,.14); color:#fff; }
    .stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; margin:18px 0 4px; }
    .stat { background:rgba(255,255,255,.1); border:1px solid rgba(255,255,255,.16); border-radius:14px; padding:12px; }
    .stat strong { display:block; font-size:22px; line-height:1.2; }
    .stat span { font-size:12px; opacity:.78; }
    .section { margin-top:28px; }
    .section-head { margin-bottom:10px; }
    .eyebrow { display:block; font-size:11px; letter-spacing:.14em; color:var(--brand); font-weight:700; }
    h2 { margin:2px 0 0; font-size:22px; letter-spacing:-.01em; }
    h3 { margin:0; font-size:16px; line-height:1.4; }
    .card { min-width:0; background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:16px; box-shadow:0 1px 2px rgba(15,28,51,.04),0 8px 20px rgba(15,28,51,.04); }
    .stack { display:grid; gap:10px; min-width:0; }
    .grid-2 { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
    .item-card { display:flex; align-items:center; justify-content:space-between; gap:12px; }
    .item-card .muted { margin:4px 0 0; }
    .muted { color:var(--muted); font-size:13px; }
    .break { overflow-wrap:anywhere; }
    .skill-list { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
    .skill-row { display:flex; flex-wrap:wrap; gap:6px 12px; align-items:baseline; background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:12px 14px; }
    .skill-name { font-family:var(--mono); font-size:13px; font-weight:700; color:var(--brand); }
    .skill-desc { color:var(--muted); font-size:13px; }
    .target-head { display:flex; align-items:center; justify-content:space-between; gap:10px; }
    .target-card p { margin:8px 0 0; font-size:14px; color:#2b3c55; }
    .command { display:flex; gap:8px; align-items:flex-start; margin-top:10px; min-width:0; }
    .command pre { flex:1; min-width:0; max-width:100%; margin:0; padding:11px 12px; border-radius:10px; overflow-x:auto; background:#0b1b3a; color:#e8f1ff; font-size:12px; line-height:1.55; }
    .command pre code { white-space:pre; }
    .target-artifact { color:var(--muted); font-size:12px !important; }
    .share-card { display:grid; gap:14px; }
    .qr-wrap { display:flex; align-items:center; gap:14px; flex-wrap:wrap; }
    .qr { border:1px solid var(--line); border-radius:12px; background:#fff; padding:6px; width:132px; height:132px; }
    .qr-empty { border:1px dashed var(--line); border-radius:12px; padding:14px; }
    .qr-empty p { margin:4px 0 0; }
    .footer { margin-top:30px; padding-top:16px; border-top:1px solid var(--line); color:var(--muted); font-size:12px; }
    .footer code { color:#334867; }
    @media (max-width:640px) { .page { padding:0 14px 42px; } .hero { margin:0; padding:24px 16px 22px; } .stats { grid-template-columns:repeat(2,minmax(0,1fr)); } .grid-2 { grid-template-columns:1fr; } .item-card { align-items:flex-start; flex-direction:column; } .command { flex-direction:column; align-items:stretch; } .command pre { overflow-x:visible; } .command pre code { white-space:pre-wrap; overflow-wrap:anywhere; } .command .btn-copy { align-self:flex-start; } }
  </style>
</head>
<body>
  <header class="hero">
    <div class="hero-inner">
      <div class="kicker"><span>FACET Pack</span><span>·</span><span>v${escapeHtml(pack.version)}</span></div>
      <h1>${escapeHtml(pack.name)}</h1>
      <p>${escapeHtml(pack.description || pack.promise || "来自 FACET 的 Pack 分发页")}</p>
      <div class="hero-actions">
        <a class="btn btn-primary" href="${escapeHtml(primaryHref)}"${shareUrl ? ' target="_blank" rel="noopener"' : ""}>${primaryLabel}</a>
        <a class="btn btn-ghost" href="#targets">看安装方式</a>
      </div>
      <div class="hero-tags">${tags || `<span class="pill pill-soft">${escapeHtml(pack.category || "pack")}</span>`}</div>
      <div class="stats" aria-label="pack 摘要">
        <div class="stat"><strong>${plan.pack.counts.skills}</strong><span>技能</span></div>
        <div class="stat"><strong>${plan.pack.counts.dashboards}</strong><span>看板</span></div>
        <div class="stat"><strong>${plan.pack.counts.mcpServers}</strong><span>MCP 服务</span></div>
        <div class="stat"><strong>${plan.targets.length}</strong><span>分发目标</span></div>
      </div>
    </div>
  </header>
  <main class="page">
    ${outcomeCards}
    ${skillSection}
    ${dashboardSection}
    ${targetSection}
    <section class="section" id="share">
      <div class="section-head"><span class="eyebrow">SHARE</span><h2>分享与二维码</h2></div>
      <div class="card share-card">
        ${qrBlock}
        <p class="muted">分享文案在 <code>share-copy.md</code>，发布包元数据在 <code>release.json</code>。${telemetryDisclosure}</p>
      </div>
    </section>
    <footer class="footer">
      <p>由 <code>pack.distribute</code> 生成 · 生成时间 ${escapeHtml(plan.generatedAt)} · 模式：静态发布包 + 人工确认，未调用任何平台私有接口。</p>
    </footer>
  </main>
  <script>
    (function () {
      function fallbackCopy(text) {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
      }
      document.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-copy]') : null;
        if (!btn) return;
        var text = btn.getAttribute('data-copy') || '';
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
        else fallbackCopy(text);
        var old = btn.textContent; btn.textContent = '已复制'; setTimeout(function () { btn.textContent = old; }, 1400);
      });
    })();
  </script>
  ${telemetryScript}
</body>
</html>
`;
  return html;
}

export function renderShareCopy({ pack, plan }) {
  const url = plan.share.shareUrl || "（发布后的链接：请先用 --public-url 生成）";
  const desc = pack.description || pack.promise || "";
  const line = `${pack.name} v${pack.version}${desc ? `：${desc}` : ""}`;
  return `# ${pack.name} · 分享文案

> 用法：先把 index.html 发布成 HTTPS 链接，再用 \`--public-url\` 重新生成。下面的文案只基于 manifest 中已有的公开描述，不添加未经验证的数字、客户或排名。

## 微信 / 企业微信

**标题**：${pack.name} v${pack.version}

**正文**：
${line}

可以在这里看介绍和安装方式：${url}

## 飞书

**标题**：${pack.name} v${pack.version}

${line}

介绍页：${url}

## WorkBuddy

在 WorkBuddy 里安装：\`${plan.targets.find((t) => t.id === "workbuddy")?.installCommand || "npx @finddatatechnology/facet install <packId> --target workbuddy --write-mcp"}\`

页面：${url}

## Codex

在 Codex 里安装：\`${plan.targets.find((t) => t.id === "codex")?.installCommand || "npx @finddatatechnology/facet install <packId> --target codex --write-mcp"}\`

页面：${url}

## Claude Code

在 Claude Code 里安装：\`${plan.targets.find((t) => t.id === "claude-code")?.installCommand || "npx @finddatatechnology/facet install <packId> --target claude-code --write-mcp"}\`

页面：${url}

## 豆包工作

工作台说明见 \`targets/doubao-workbench.md\` 与 \`targets/doubao/skills/\`。豆包工作工作台是配置包，不是公网页面；对外分享请使用：${url}
`;
}

export function renderReadme({ pack, plan, artifacts = [] }) {
  const files = artifacts.length
    ? artifacts.map((item) => `- \`${item.path}\`（${item.bytes} bytes）`).join("\n")
    : "";
  const targetLines = plan.targets.map((t) => `- **${t.label}**（${t.mode}）：\`${t.artifactPath}\`${t.installCommand ? `；安装命令 \`${t.installCommand}\`` : ""}`).join("\n");
  return `# ${pack.name} · pack 分发包

- pack：${pack.name} v${pack.version}${pack.id ? `（${pack.id}）` : ""}
- 生成器：\`pack.distribute@${PACK_DISTRIBUTION_ABILITY.version}\`（\`${PACK_DISTRIBUTION_PLAN_SCHEMA}\`）
- 生成时间：${plan.generatedAt}

## 这个目录是什么

这是从 pack manifest 生成的可独立托管/转发的发布包，不是 FACET 运行时必需依赖。\`index.html\` 自包含样式与脚本，离线双击可打开；\`dashboard/\` 下是 manifest 内嵌的静态看板文件；\`targets/\` 是各 Harness 的安装/人工步骤。

## 目录

- \`index.html\`：移动端优先的分发页
- \`release.json\`：机器可读的发布计划（\`pack-distribution-plan/1\`）与文件指纹
- \`share-copy.md\`：微信/企业微信、飞书、WorkBuddy、Codex、Claude Code、豆包工作的分享文案
- \`qr.svg\`：有公开链接时生成的二维码
- \`targets/<target>.md\`：逐目标安装/发布步骤
- \`targets/doubao/skills/\`：供豆包工作工作台使用的技能文件
- \`dashboard/\`：pack 自带看板的静态文件（如果 manifest 提供了 \`dashboards[].files\`）

## 目标

${targetLines}

## 怎么发布

1. 本地打开 \`index.html\` 核对文案、安装命令和看板链接。
2. 优先把**整个目录**交给 fd-pages 或其他静态托管（\`fd-pages preflight . --strict --json\` → \`fd-pages publish . --name "${pack.name}" --json\`）。WorkBuddy 轻量发布等只接受单页的入口可以只上传 \`index.html\`，此时页面主体可用，但 \`dashboard/\` 相对链接不可用。
3. 拿到 HTTPS 链接后，在 FACET 仓库重新生成：\`facet distribute <pack目录或manifest.json> --out <输出目录> --public-url <HTTPS链接>\`，把 QR 和分享文案一起更新。
4. 需要安装到 Harness 时，只运行 \`targets/<target>.md\` 里列出的命令；其余按人工步骤执行，不模拟点击平台客户端。

## 产物清单

${files || "- (未列出)"}

## 护栏

${plan.guardrails.map((g) => `- ${g}`).join("\n")}
`;
}

export function renderTargetDoc({ target, pack, plan }) {
  const lines = [
    `# ${target.label} · 分发步骤`,
    "",
    `- pack：${pack.name} v${pack.version}${pack.id ? `（${pack.id}）` : ""}`,
    `- 模式：${target.mode}（${target.kind}）`,
    `- 状态：${target.status}（未调用平台私有接口；需要人工完成发布时以实际结果为准）`,
    `- 分发页：\`index.html\`；公开链接：${plan.share.shareUrl || "尚未生成，发布后用 --public-url 重新生成"}`,
    "",
    "## 说明",
    "",
    target.summary,
    "",
  ];
  if (target.installCommand) {
    lines.push("## 安装命令", "", "```bash", target.installCommand, "```", "");
  }
  lines.push("## 步骤", "");
  target.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step}`);
  });
  lines.push("", "## 边界", "", ...plan.guardrails.map((g) => `- ${g}`), "");
  return lines.join("\n");
}

function renderDoubaoWorkbenchDoc({ pack, plan }) {
  const skills = pack.skills.length
    ? pack.skills
        .map((skill) => `- \`${skill.name}\`${skill.description ? `：${skill.description}` : ""}（文件：\`targets/doubao/skills/${slugify(skill.name)}/SKILL.md\`）`)
        .join("\n")
    : "- 该 pack 没有声明技能。";
  return `# 豆包工作 工作台 · 导入说明

- pack：${pack.name} v${pack.version}${pack.id ? `（${pack.id}）` : ""}
- 这是**工作台配置包**，不是公网网页；豆包工作的分享受账号可用范围限制。

## 建议的工作台内容

**名称**：${pack.name}

**说明**：${pack.description || pack.promise || ""}

**技能**：

${skills}

## 操作步骤

1. 在豆包工作中新建或编辑工作台，把上面的名称与说明填入。
2. 按可用入口逐个添加技能：优先使用 \`targets/doubao/skills/<skill>/SKILL.md\` 的正文；如果当前版本只支持粘贴，直接复制文件正文。
3. 需要对外分享页面时，发布 \`index.html\` 成公开链接后再转发；不要把工作台配置包当作公网页面。
4. 完成后按团队自己的可用范围设置分享对象，不要把内部资料发给无关人员。

## 边界

${plan.guardrails.map((g) => `- ${g}`).join("\n")}
`;
}

function computeArtifacts(files) {
  return Object.keys(files)
    .sort()
    .map((path) => {
      const content = files[path];
      const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      return { path, bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
    });
}

/**
 * 生成完整发布包（文件内容在内存中返回，由 CLI 写盘）。
 * @param {{ manifest: object, targets?: string[]|string, packId?: string, baseUrl?: string, publicUrl?: string, now?: string }} input
 * @returns {Promise<{ plan: object, files: Record<string,string>, releaseJson: string }>}
 */
export async function buildPackDistributionBundle(input = {}) {
  const pack = normalizePackManifest(input.manifest, input);
  const plan = buildDistributionPlan(input.manifest, input);
  const files = {};

  const dashboardEntries = [];
  for (let i = 0; i < pack.dashboards.length; i += 1) {
    const dashboard = pack.dashboards[i];
    const safeId = slugify(dashboard.id, `dashboard-${i + 1}`);
    let bundleEntry = null;
    if (dashboard.files) {
      for (const [rawPath, content] of Object.entries(dashboard.files)) {
        let safePath;
        try {
          safePath = sanitizeBundlePath(rawPath);
        } catch (err) {
          throw new Error(`dashboard ${dashboard.id}: ${err.message}`);
        }
        const targetPath = `dashboard/${safeId}/${safePath}`;
        files[targetPath] = String(content);
      }
      try {
        bundleEntry = `dashboard/${safeId}/${sanitizeBundlePath(dashboard.entry)}`;
      } catch {
        bundleEntry = null;
      }
    }
    dashboardEntries.push({ ...dashboard, id: safeId, bundleEntry });
  }

  for (const target of plan.targets) {
    files[target.artifactPath] = renderTargetDoc({ target, pack, plan });
  }

  if (plan.targets.some((target) => target.id === "doubao")) {
    files["targets/doubao-workbench.md"] = renderDoubaoWorkbenchDoc({ pack, plan });
    for (let i = 0; i < pack.skills.length; i += 1) {
      const skill = pack.skills[i];
      if (!skill.content.trim()) continue;
      const safeName = slugify(skill.name, `skill-${i + 1}`);
      files[`targets/doubao/skills/${safeName}/SKILL.md`] = renderSkillFiles(skill);
    }
  }

  let qrSvg = null;
  if (plan.share.shareUrl) {
    qrSvg = await QRCode.toString(plan.share.shareUrl, { type: "svg", margin: 1, width: 220, errorCorrectionLevel: "M" });
    files["qr.svg"] = qrSvg;
  }

  files["share-copy.md"] = renderShareCopy({ pack, plan });
  const landingPlan = { ...plan, pack: { ...plan.pack, dashboards: plan.pack.dashboards.map((d, i) => ({ ...d, bundleEntry: dashboardEntries[i]?.bundleEntry || null })) } };
  // index.html 只依赖 pack/plan；先放进 files，后面统一算指纹。
  const indexHtml = renderLandingPage({ pack, plan: landingPlan, dashboardEntries, qrSvg });
  files["index.html"] = indexHtml;

  // Plan 的元数据也记录随包携带的看板入口，方便消费方不解析 HTML。
  landingPlan.pack.dashboards = plan.pack.dashboards.map((d, i) => ({
    ...d,
    bundleEntry: dashboardEntries[i]?.bundleEntry || null,
  }));
  landingPlan.artifacts = computeArtifacts(files);
  files["README.md"] = renderReadme({ pack, plan: landingPlan, artifacts: landingPlan.artifacts });
  // README 生成后，artifacts 仍只列内容文件（release.json / README 之外的哈希以主清单为准）。
  landingPlan.artifacts = computeArtifacts(files);
  const releaseJson = `${JSON.stringify(landingPlan, null, 2)}\n`;
  return { plan: landingPlan, files, releaseJson };
}
