// homeRoot 下的平台命名空间（execution-plane-decoupling P1 / 2.5）。
//
// ACP home 根目录过去只放「一个 agent 一个目录」的 home（`<homeRoot>/<key>`），
// 以及 ACP 的 `ws/<agentKey>`。会话级能力挂载之后，根下多了两类**平台自己**的目录：
//   - `sessions/<sid>`  —— 会话独占的能力树（session-workspace.js）；
//   - `exports/<name>@<digest>` —— 技能的内容寻址缓存（skill-cache.js）。
// 它们不是 agent home，不能被当作「孤儿 home」统计或回收。
//
// 这些名字集中在这里，是为了让生产者（session-workspace / skill-cache）与消费者
// （orphan-homes 的扫描排除）读同一份清单，而不是各自写一个字面量然后漂移。
export const WS_NAMESPACE = "ws";
export const SESSIONS_NAMESPACE = "sessions";
export const EXPORTS_NAMESPACE = "exports";

// 平级挂在 homeRoot 下的平台目录（不含 ws —— 它另有既有的扫描规则）。
export const PLATFORM_HOME_NAMESPACES = Object.freeze([SESSIONS_NAMESPACE, EXPORTS_NAMESPACE]);
