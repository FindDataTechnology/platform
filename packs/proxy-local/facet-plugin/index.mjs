// ── proxy-local 插件入口（openspec: local-plugin-set D2）──────────────────────
//
// 这是插件宿主 **exec 面**的第一个真实消费者。此前 `provides.exec` 只有声明与
// 校验（lib/plugin-contribution-spec.js 的闭集、facet-kernel 的 harness registry），
// 没有任何插件往里注册过东西——面是通的，但没有活体证明。
//
// 语法上的一个事实要先说清楚：**exec kind 是闭集 `["local", "k8s"]`，不是
// `["spawn"]`**。change 的 tasks/design 里写的 `provides.exec: ["spawn"]` 指的是
// 「spawn 形态的本地适配器」，但宿主的校验（validateExec）只收闭集里的值；适配器
// **名字**才是自由的那个（host 逐条核对「注册的名字 ∈ provides.exec」）。所以这里
// 声明 `["local"]`（= 单机 spawn 形态），适配器名同为 `local`——语义不变，形状
// 服从宿主契约。改闭集是 lib/plugin-contribution-spec.js 的事，不在本簇。
//
// 语义：本地不需要代理提供者池（ships-dark 的 FD_PROXY_FORWARDER 设计）。这个
// 插件把一个「本地直连、代理关闭」的**声明式** harness 注册进来：
//
//   · start/stop 可调用（生命周期形状成立），pid 恒为 null（它不起进程）；
//   · turn 结构性拒答——声明式适配器不跑模型回合，谁调用谁拿到明确的 code；
//   · capabilities() 返回空表（不声称任何能力，调用方按 absence 降级）。
//
// 卸载语义由宿主保证：deactivate 把同名工厂换成一个抛 unsupportedHarness 的
// 拒答工厂（-32005），所以「卸后 create() 拒答」不是本插件的自觉，是宿主结构。

/** 执行形态（宿主闭集 `FACET_EXEC_KINDS` 里的单机值）。 */
export const EXEC_KIND = "local";
/** harness registry 里的适配器名（声明里的 exec 值必须能解释注册的名字）。 */
export const ADAPTER_NAME = EXEC_KIND;

/** 声明式适配器的拒答 code：调用方据此区分「没有这个 harness」与「它不是运行时」。 */
export const DECLARATIVE_CODE = "PROXY_LOCAL_DECLARATIVE";

/**
 * 最小 harness 工厂：返回一个形状合法（assertAdapter 过）的**声明式**适配器。
 * 纯对象、无 IO——`create()` 什么时候调、调几次都不产生副作用。
 */
export function createDeclarativeSpawnAdapter(options = {}) {
  const name = typeof options?.name === "string" && options.name ? options.name : ADAPTER_NAME;
  let started = false;
  return {
    name,
    mode: "declarative-direct",
    async start() {
      started = true;
      return { mode: "direct", proxy: "off" };
    },
    async turn() {
      throw Object.assign(new Error(`proxy-local 是声明式适配器（本地直连、代理关闭），不执行 turn（'${name}'）`), {
        code: DECLARATIVE_CODE,
        adapter: name,
      });
    },
    async stop() {
      started = false;
    },
    pid() {
      return null;
    },
    capabilities() {
      // 空表 = 不声称任何能力；调用方按 absence 降级（kernel 的合同）。
      return {};
    },
    status() {
      return { started, proxy: "off", mode: "declarative-direct" };
    },
  };
}

export const plugin = {
  id: "proxy-local",

  // 没有 HTTP 面：这个插件贡献的是 exec 适配器，不是路由（provides 里也没有 routes）。
  routes: [],

  /**
   * 宿主在激活 exec 插件时调用。`register` 由宿主注入，且只接受声明里列出的名字
   * （`kinds.includes(name)`）——声明与实现不一致会在激活期直接抛，不留给运行期。
   */
  registerAdapter({ register } = {}) {
    if (typeof register !== "function") {
      throw new TypeError("proxy-local registerAdapter needs { register(name, factory) } from the host");
    }
    register(ADAPTER_NAME, (options) => createDeclarativeSpawnAdapter(options));
  },
};
