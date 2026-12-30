// ── mcp-local 插件入口（openspec: local-plugin-set D1）─────────────────────────
//
// 这是第一个**从核心迁出**的插件：本地 MCP 目录源此前写死在 facet/index.js 的
// initSupplyCatalog 里（createLocalMcpCatalogSource 直调），装不装插件都一样。
// 迁出后它有了自己的面（`/mcp-local/*`）与自己的 surface 声明
// （`mcp-local-catalog`，见 SURFACE 处的命名说明），核心只问宿主「谁装着这个 surface」。
//
// 三条形状上的选择，读代码时看不出来：
//
//   1. **投影逻辑一行都不复制。** 这个文件 import 核心的 `facet/mcp-catalog-local.js`
//      （同一个 module 实例）：species 字段表、快照归一、pack 声明聚合都只有一份。
//      两份真源的教训见 decouple-local-from-registry 的 design D1。
//   2. **库怎么找到：`FACET_CORE_DIR` 优先，仓库内相对路径兜底。** 插件被装到
//      `<插件仓根>/plugins/mcp-local/<hash>/` 之后，`../../..` 不再指向仓库——所以
//      核心在启动时把「自己的 facet/ 目录」发到 `FACET_CORE_DIR`（同进程、只读）。
//      仓库内直接 import 这个文件（测试）时走相对路径，两条都能跑。
//   3. **取数环境由核心发布（`publishLocalCatalogEnvironment`）。** 插件不自己猜
//      DATA_ROOT、不自己开 sqlite：它读核心发布的那一份函数与路径（已装 pack 的
//      DB 读数、快照路径、mcp.json 的 mcpServers）。没发布 = 空态，不编造。
//
// 失败语义：库取不到 ⇒ activate 抛错 ⇒ 宿主记 error、摘面；核心的 gate 因此报
// `failed`（不是「未装」）并让目录面为空——两种空态可区分，是 spec 要的诚实降级。

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PLUGIN_ID = "mcp-local";
// spec 写的是 `mcp-catalog-local`，但宿主的 surface 命名空间规则（validateSurfaces）
// 要求 surface ∈ `<id>` / `<id>-…` / `<id>/…`；id 是 `mcp-local`（路由必须在
// `/mcp-local/*`），所以那个字面名装不上。改的是名字，不是语义——判定记入
// openspec/changes/local-plugin-set/design.md「实施偏差」。
export const SURFACE = "mcp-local-catalog";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 库的候选路径：核心发布的 facet/ 目录优先，仓库内相对路径兜底（测试/源码直跑）。 */
export function libraryCandidates({ coreDir = (process.env.FACET_CORE_DIR || "").trim(), here = HERE } = {}) {
  const out = [];
  if (coreDir) out.push(path.join(coreDir, "mcp-catalog-local.js"));
  // packs/mcp-local/facet-plugin/index.mjs → ../../../facet/mcp-catalog-local.js
  out.push(path.resolve(here, "..", "..", "..", "facet", "mcp-catalog-local.js"));
  return [...new Set(out)];
}

let libraryPromise = null;

async function loadLibrary() {
  let lastError = null;
  for (const file of libraryCandidates()) {
    try {
      return await import(pathToFileURL(file).href);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `mcp-local cannot resolve the core catalog library (facet/mcp-catalog-local.js): ${lastError?.message ?? "not found"}; ` +
      "set FACET_CORE_DIR to the core's facet/ directory",
  );
}

/** 惰性解析库（激活时 await 一次；失败即激活失败，不给半个面）。 */
export function coreLibrary() {
  libraryPromise ??= loadLibrary();
  return libraryPromise;
}

// 当前激活拿到的目录源。宿主一个进程一个插件实例，模块级变量就是「这一个实例的源」。
let catalogSource = null;

function respond(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

/** 一次调用取一份快照（entries 与 sources 必须同源同时刻，不能两次组装漂移）。 */
function payload() {
  const snapshot = catalogSource.snapshot();
  return { plugin: PLUGIN_ID, surface: SURFACE, entries: snapshot.entries, sources: snapshot.sources };
}

export const plugin = {
  id: PLUGIN_ID,

  // 路由只在自己的 `/mcp-local/` 命名空间里（宿主逐条核对「挂上去的面 ⊆ 声明」）。
  routes: [
    {
      method: "GET",
      path: "/mcp-local/catalog",
      handler: (_req, res) => {
        try {
          respond(res, 200, payload());
        } catch (err) {
          respond(res, 500, { error: `mcp-local catalog unreadable: ${err?.message ?? err}` });
        }
      },
    },
    {
      method: "GET",
      path: "/mcp-local/catalog/sources",
      handler: (_req, res) => {
        try {
          const { sources } = payload();
          respond(res, 200, { plugin: PLUGIN_ID, surface: SURFACE, sources });
        } catch (err) {
          respond(res, 500, { error: `mcp-local catalog sources unreadable: ${err?.message ?? err}` });
        }
      },
    },
  ],

  /**
   * 宿主在装载/启用时调用。先把核心库解析出来（解析不到 = 激活失败，面不挂），
   * 再用核心发布的环境建源。ctx 本身不带取数配置——发布的环境是唯一入口，
   * 插件与核心读的是同一份。
   */
  async activate() {
    const lib = await coreLibrary();
    catalogSource = lib.createPublishedLocalCatalogSource();
    return { plugin: PLUGIN_ID, surface: SURFACE, environment: Boolean(lib.currentLocalCatalogEnvironment()) };
  },
};
