// ── 本地 MCP 目录源（openspec: decouple-local-from-registry，ADR-0007 D5）──────
//
// 问题（proposal Why）：facet 的 MCP 目录只有一条来源——registry-bridge 按
// REGISTRY_URL 远程拉我们的 registry。未配置 REGISTRY_URL 时目录面是空的，
// 于是「本地不依赖我们的服务器」在结构上不成立：断网 = 本地 facet 没有可装清单。
//
// 本模块把「目录从哪来」变成一个**本地优先**的组合：
//
//   ① installed —— 已装 pack 的 `mcpServers` 声明（最真实的「用户已经有的」）；
//   ② snapshot  —— 本地快照（`market-catalog.json` 的 mcpServers，30 条；catalog.json
//                  的 mcp 物种落地后同形接入，见 proposal「快照来源」）；
//   ③ registry  —— 远程 registry，**可选增强**：只有配置了 REGISTRY_URL 才并入，
//                  失败降级为 ①② 单独工作，并在来源报告里标 unavailable。
//
// 纪律（spec local-first-catalog）：
//   · 未配置远程时**不得**发起任何网络请求获取目录——本模块只在显式传入
//     remoteEntriesFn 时才读远程，且只读调用方已经拿到的快照；
//   · 条目统一投影为 catalog 物种形状（与 registry-bridge 的 mapServer 同字段集），
//     消费方（卡片、搜索、深度视图）不感知来源差异；
//   · 来源标注走 `origin`（`local-installed` / `local-snapshot`），**不加新键**——
//     新键会让本地条目与远程条目的字段集不同，正是 1.2 要钉住的那种漂移；
//   · 空态诚实：本地没有声明、没有快照时返回空数组 + 来源报告里的 absent，
//     不伪造条目、不远程兜底（兜底是 index.js 的显式组合，不是这里的隐式行为）。

import fs from "node:fs";

// 物种契约版本：本地投影形状变化时递增（快照/消费方按它判断兼容）。
export const MCP_SPECIES_VERSION = 1;

// catalog 物种形状（mcp）的字段全集。这张表就是契约本身：
// registry-bridge 的 mapServer() 每条都带这 18 个键（部分值为 null），本地投影
// 必须逐键对齐——多一个键（比如 `provenance`/`packId`）就会让「两源同形」不成立。
// 需要标注来源/归属时用 `origin` 与 `installInstructions` 文本，不要开新键。
export const MCP_SPECIES_FIELDS = Object.freeze([
  "name",
  "displayName",
  "description",
  "category",
  "icon",
  "configTemplate",
  "installInstructions",
  "origin",
  "groups",
  "toolList",
  "toolDetails",
  "license",
  "providerOrganization",
  "numTools",
  "tags",
  "deployment",
  "annotations",
  "credentialRef",
]);

// 来源标注（`origin` 的取值）。market-origin 判定据此把本地条目当「非市场条目」，
// 安装链路因此走本地绑定语义而不是再去市场取一次——这正是「已经装了的」该有的含义。
export const LOCAL_ORIGIN_INSTALLED = "local-installed";
export const LOCAL_ORIGIN_SNAPSHOT = "local-snapshot";

export const SOURCE_INSTALLED = "installed";
export const SOURCE_SNAPSHOT = "snapshot";
export const SOURCE_REGISTRY = "registry";

// 物种形状构造器：**唯一**允许的字段全集出口。所有投影都从这里过，
// 于是「字段集相同」不靠各投影各自自觉，而靠一处定义（第二真源的教训见 design D1）。
function speciesEntry({
  name,
  displayName = null,
  description = "",
  category = "Catalog",
  icon = "box",
  endpoint = "",
  headers = { Authorization: "Bearer <your_token>" },
  installInstructions = "",
  origin,
  groups = [],
  toolList = null,
  toolDetails = null,
  license = null,
  providerOrganization = null,
  numTools = null,
  tags = [],
  deployment = null,
  annotations = null,
  credentialRef = null,
}) {
  const entry = {
    name,
    displayName: displayName || name,
    description: description || "",
    category,
    icon,
    configTemplate: { url: endpoint || "", headers },
    installInstructions,
    origin,
    groups: Array.isArray(groups) ? groups : [],
    toolList: Array.isArray(toolList) ? toolList : null,
    toolDetails: Array.isArray(toolDetails) ? toolDetails : null,
    license: typeof license === "string" && license ? license : null,
    providerOrganization: typeof providerOrganization === "string" && providerOrganization ? providerOrganization : null,
    numTools: Number.isFinite(Number(numTools)) ? Number(numTools) : null,
    tags: Array.isArray(tags) ? tags.map((t) => String(t)) : [],
    deployment: typeof deployment === "string" && deployment ? deployment : null,
    annotations: annotations && typeof annotations === "object" && !Array.isArray(annotations) ? annotations : null,
    credentialRef: typeof credentialRef === "string" && credentialRef ? credentialRef : null,
  };
  return entry;
}

// 条目字段集（判据用；测试与探针都读它，避免各写一份 sort/join）。
export function speciesFieldSet(entry) {
  return Object.keys(entry ?? {}).sort();
}

// 操作者层（mcp.json 的 mcpServers 映射）：name → {url} | {command,args}。
// 这是**本地实际怎么连**的唯一真源（catalog.js 的自定义预设资源汇总读的也是它）。
// 返回 {endpoint, deployment}；没有配置就是「未声明」，不编造地址。
function operatorEndpointFor(operatorServers, name) {
  const cfg = operatorServers?.[name];
  if (!cfg || typeof cfg !== "object") return { endpoint: "", deployment: null };
  if (typeof cfg.url === "string" && cfg.url) return { endpoint: cfg.url, deployment: "remote" };
  if (typeof cfg.command === "string" && cfg.command) return { endpoint: "", deployment: "local" };
  return { endpoint: "", deployment: null };
}

// ① 已装 pack 的 `mcpServers` 声明聚合。
// packs 接受两种形状：db.listInstalledPacks() 的行（{packId,name,manifest,report}），
// 或裸 manifest（带 id/name 与 mcpServers）。同 name 先到先得（调用方按「最真实」排序，
// 见 projectLocalCatalog：installed 在 snapshot 之前）。
export function projectPackDeclarations(packs = [], { operatorServers = {} } = {}) {
  const entries = [];
  const seen = new Map(); // name → 声明它的 pack 名（重复声明只记第一处，报告里可查）
  for (const pack of Array.isArray(packs) ? packs : []) {
    if (!pack || typeof pack !== "object") continue;
    const manifest = pack.manifest && typeof pack.manifest === "object" ? pack.manifest : pack;
    const manifests = Array.isArray(manifest.mcpServers) ? manifest.mcpServers : [];
    if (manifests.length === 0) continue;
    const packName = String(pack.name || pack.packId || manifest.name || manifest.id || "pack");
    // 措辞按真实状态给：已装（有 install report）才说「已物化」，随包没说 —— 一句
    // 「已经装好了」在只随包没安装时会变成假话，而目录面正是读者用来判断这件事的地方。
    const installedNow = Boolean(pack.report) || pack.source === "market";
    const provenanceText = installedNow
      ? `Declared by installed pack "${packName}" — already materialized in this facet; nothing to install.`
      : `Declared by bundled pack "${packName}" (shipped with this facet image).`;
    for (const m of manifests) {
      if (!m || typeof m !== "object") continue;
      const name = typeof m.registryName === "string" ? m.registryName.trim() : "";
      if (!name) continue;
      if (seen.has(name)) continue;
      seen.set(name, packName);
      const { endpoint, deployment } = operatorEndpointFor(operatorServers, name);
      entries.push(
        speciesEntry({
          name,
          displayName: name,
          description: typeof m.description === "string" ? m.description : "",
          category: "Installed",
          endpoint,
          // 声明不代表有工具面：allowTools 是**收窄**声明，不是服务器工具快照。
          // 把收窄当快照会让深度视图报出这台服务器根本没有的工具——保持 null（诚实）。
          installInstructions: provenanceText,
          origin: LOCAL_ORIGIN_INSTALLED,
          deployment,
        }),
      );
    }
  }
  return entries;
}

// ② 本地快照（market-catalog.json：{_meta:{as_of,source}, mcpServers:[market entry]}）。
// 快照条目已经是 market entry 形状（registry-bridge 的 mapFacetServer 产物被导出），
// 这里只做「物种形状归一」：补齐 19 键，端点/分组/标注原样带过，不改值。
export function projectSnapshotDoc(doc = null) {
  const rows = Array.isArray(doc?.mcpServers) ? doc.mcpServers : [];
  const entries = [];
  const seen = new Set();
  for (const s of rows) {
    if (!s || typeof s !== "object") continue;
    const name = typeof s.name === "string" ? s.name.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    entries.push(
      speciesEntry({
        name,
        displayName: s.displayName ?? null,
        description: s.description ?? "",
        category: s.category ?? "Catalog",
        icon: s.icon ?? "box",
        endpoint: s.configTemplate?.url ?? "",
        headers: s.configTemplate?.headers ?? { Authorization: "Bearer <your_token>" },
        installInstructions: s.installInstructions ?? "Served through your MCP gateway. Fill in your gateway access token.",
        origin: LOCAL_ORIGIN_SNAPSHOT,
        groups: s.groups ?? [],
        toolList: s.toolList ?? null,
        toolDetails: s.toolDetails ?? null,
        license: s.license ?? null,
        providerOrganization: s.providerOrganization ?? null,
        numTools: s.numTools ?? null,
        tags: s.tags ?? [],
        deployment: s.deployment ?? null,
        annotations: s.annotations ?? null,
        credentialRef: s.credentialRef ?? null,
      }),
    );
  }
  return entries;
}

// 本地目录 = ① + ②（同 name 时 ① 赢：它在跑，快照只是「可装」）。
// 返回来源报告（计数 + 状态 + 快照 as-of），供 `/api/mcp-catalog-sources` 与探针断言。
export function projectLocalCatalog({ installedPacks = [], snapshot = null, operatorServers = {} } = {}) {
  const installed = projectPackDeclarations(installedPacks, { operatorServers });
  const fromSnapshot = projectSnapshotDoc(snapshot);
  // 声明了 mcpServers 的 pack 名（来源报告用：读者要知道「这 3 条来自哪几个 pack」）。
  const declaringPacks = [];
  for (const pack of Array.isArray(installedPacks) ? installedPacks : []) {
    if (!pack || typeof pack !== "object") continue;
    const manifest = pack.manifest && typeof pack.manifest === "object" ? pack.manifest : pack;
    if (!Array.isArray(manifest.mcpServers) || manifest.mcpServers.length === 0) continue;
    const name = String(pack.name || pack.packId || manifest.name || manifest.id || "pack");
    if (!declaringPacks.includes(name)) declaringPacks.push(name);
  }
  const names = new Set(installed.map((e) => e.name));
  const shadowedByInstalled = [];
  const entries = [...installed];
  for (const e of fromSnapshot) {
    if (names.has(e.name)) {
      shadowedByInstalled.push(e.name);
      continue;
    }
    names.add(e.name);
    entries.push(e);
  }
  return {
    entries,
    sources: {
      installed: {
        id: SOURCE_INSTALLED,
        state: installed.length > 0 ? "present" : "absent",
        count: installed.length,
        packs: declaringPacks,
      },
      snapshot: {
        id: SOURCE_SNAPSHOT,
        state: fromSnapshot.length > 0 ? "present" : "absent",
        count: fromSnapshot.length,
        asOf: typeof snapshot?._meta?.as_of === "string" ? snapshot._meta.as_of : null,
        upstream: typeof snapshot?._meta?.source === "string" ? snapshot._meta.source : null,
        // 快照压掉的名字（被已装 pack 声明覆盖）——来源报告里要说出来，不能静默。
        shadowedByInstalled,
      },
    },
  };
}

// ③ 远程（可选增强）：调用方把**已经拿到的**快照交进来（index.js 走 registry-bridge，
// 探针走打桩/受限 fetch）。这里不做 IO，所以「有没有网络请求」完全由调用方的
// remoteEntriesFn 决定——零依赖判据因此是可判的，而不是靠读代码猜。
//
// 合并语义（两句话，写清楚免得下一轮再猜）：
//   · 远程条目**逐字段原样**保留（线上行为不变：spec「远程配置时行为不变」）；
//   · 同名时远程赢（它是在线真源），被压掉的本地条目记进 `shadowed`——这是
//     「远程配置时逐字段一致」与 D1「pack 优先」的交界，spec 的判据在这里更硬。
//   · 本地独有的名字照常并入（远程没有的，正是本地能补的）。
export function composeCatalogSources({ local, remote = null } = {}) {
  const localEntries = Array.isArray(local?.entries) ? local.entries : [];
  const remoteEntries = Array.isArray(remote?.entries) ? remote.entries : [];
  const remoteState = remote?.state ?? { id: SOURCE_REGISTRY, state: "skipped", count: 0, reason: null };
  const remoteNames = new Set(remoteEntries.map((e) => e?.name).filter(Boolean));
  const shadowed = localEntries.filter((e) => remoteNames.has(e.name)).map((e) => e.name);
  const entries = [...remoteEntries.filter(Boolean)];
  for (const e of localEntries) {
    if (!e?.name || remoteNames.has(e.name)) continue;
    entries.push(e);
  }
  return {
    entries,
    sources: {
      ...(local?.sources ?? {}),
      registry: { ...remoteState },
      shadowed,
    },
  };
}

// ── 薄 I/O 层（纯投影之外的读盘部分，各有独立失败面）────────────────────────

// 读一个快照文件；按 mtime 缓存（目录面每请求都会读，不能每请求都 stat+parse 30 条）。
// 文件不存在 ⇒ null（诚实空态，不是错误）。解析失败 ⇒ 警告 + null。
const snapshotCache = new Map(); // path → {mtimeMs, doc}
export function readSnapshotFile(file) {
  if (!file) return null;
  try {
    const st = fs.statSync(file);
    const hit = snapshotCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.doc;
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    snapshotCache.set(file, { mtimeMs: st.mtimeMs, doc });
    return doc;
  } catch (err) {
    if (err?.code !== "ENOENT") {
      console.warn(`[mcp-catalog-local] snapshot ${file} unreadable (${err?.message ?? err}); serving without it`);
    }
    snapshotCache.delete(file);
    return null;
  }
}

// 读仓库自带的 pack 目录（packs/<id>/manifest.json）。发行镜像里这些是随包资产，
// 于是「干净机器上目录面非空」不需要任何已装状态——这是 ac-lzd-1 的结构前提。
export function readBundledPacks(dir) {
  if (!dir) return [];
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    const file = `${dir}/${name}/manifest.json`;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      out.push({ packId: manifest.id || name, name: manifest.name || name, manifest, source: "bundle" });
    } catch {
      // 单个 pack 读不动不影响别的 pack：目录面少一条，不整体失败。
    }
  }
  return out;
}

// ── 运行时组合（index.js 用的门面，保持一处在算）────────────────────────────

/**
 * 建一个「本地优先 + 远程可选」的 MCP 目录源。
 *
 * @param {object} opts
 * @param {() => Array} [opts.installedPacksFn] 已装 pack 行（db.listInstalledPacks）
 * @param {string} [opts.bundledPacksDir] 随包 pack 目录（packs/）
 * @param {string[]} [opts.snapshotPaths] 快照候选（先到先得：catalog.json → market-catalog.json）
 * @param {() => object} [opts.operatorServersFn] mcp.json 的 mcpServers 映射
 * @param {string} [opts.registryUrl] 配置了才并入远程（这是「可选增强」的唯一开关）
 * @param {() => {entries:Array, error?:Error}} [opts.remoteEntriesFn] 远程快照读取器
 */
export function createLocalMcpCatalogSource({
  installedPacksFn = () => [],
  bundledPacksDir = null,
  snapshotPaths = [],
  operatorServersFn = () => ({}),
  registryUrl = "",
  remoteEntriesFn = null,
} = {}) {
  const snapshotAt = () => {
    for (const p of snapshotPaths) {
      const doc = readSnapshotFile(p);
      if (doc) return doc;
    }
    return null;
  };

  const localCabinet = () => {
    let installed = [];
    try {
      installed = installedPacksFn() ?? [];
    } catch (err) {
      // DB 没起来（干净机器 / 无 sqlite）不是错误：随包 pack 与快照仍然构成目录面。
      console.warn(`[mcp-catalog-local] installed packs unavailable (${err?.message ?? err}); continuing with bundled packs + snapshot`);
      installed = [];
    }
    const bundled = readBundledPacks(bundledPacksDir);
    let operatorServers = {};
    try {
      operatorServers = operatorServersFn() ?? {};
    } catch {
      operatorServers = {};
    }
    // 已装行在前（本机真装过的），随包 pack 在后（镜像自带、尚未安装），快照兜底。
    return projectLocalCatalog({ installedPacks: [...installed, ...bundled], snapshot: snapshotAt(), operatorServers });
  };

  const composed = () => {
    const local = localCabinet();
    if (!registryUrl) {
      return composeCatalogSources({
        local,
        remote: { entries: [], state: { id: SOURCE_REGISTRY, state: "skipped", count: 0, reason: "REGISTRY_URL not configured" } },
      });
    }
    let remote = { entries: [], state: { id: SOURCE_REGISTRY, state: "unavailable", count: 0, reason: "remote reader not wired" } };
    if (typeof remoteEntriesFn === "function") {
      try {
        const got = remoteEntriesFn() ?? {};
        const entries = Array.isArray(got.entries) ? got.entries : [];
        remote = {
          entries,
          state: {
            id: SOURCE_REGISTRY,
            // 远程可达但一条都没有 = unavailable（空目录不该被当成成功——last-good 纪律）。
            state: entries.length > 0 ? "ok" : "unavailable",
            count: entries.length,
            reason: entries.length > 0 ? null : (got.error?.message ?? "registry snapshot is empty"),
          },
        };
      } catch (err) {
        // 远程失败降级：本地照常供目录，远程标 unavailable（spec「远程失败不拖垮本地」）。
        remote = {
          entries: [],
          state: { id: SOURCE_REGISTRY, state: "unavailable", count: 0, reason: String(err?.message ?? err) },
        };
      }
    }
    return composeCatalogSources({ local, remote });
  };

  return {
    // 目录条目（每个请求读一次；pack/快照量级小，快照按 mtime 缓存）。
    entries: () => composed().entries,
    // 来源报告（计数/状态/压掉的同名条目）——「空态诚实」与「远程 unavailable」的读面。
    report: () => composed().sources,
    // 组装后的完整结果（探针断言一份就够，避免两次调用之间状态漂移）。
    snapshot: () => composed(),
  };
}
