// 观测面（JS 版）：原子件把「谁被用了、用了哪个口径、点了几次」报给一个可插拔的 sink。
//
// 与 atoms/observe.ts 是同一份契约的两种语言形态。三条硬约束一模一样：
//   1. 默认关闭：没有 setObserver 就零事件，不做「先采集再删」。
//   2. 只发结构：永不发输入框里的字、不发 className 原文、不发节点文本。
//   3. 绝不抛错：观测失败不能影响交互。
//
// 事件形状（v1）：
//   { v, ts, sid, app?, comp, evt, recipe?, state?, variant?, size?, outcome?, propsKeys? }

let sink = null

/** 接一个 sink；传 null 关掉（默认就是关的）。 */
export function setObserver(next) {
  sink = next
}

export function getObserver() {
  return sink
}

let sid = ""
function sessionId() {
  if (sid) return sid
  const c = globalThis.crypto
  sid = c && typeof c.randomUUID === "function" ? c.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)
  return sid
}

/** 发一个事件。sink 为空时是一次布尔判断，成本可以忽略。 */
export function emit(e) {
  if (!sink) return
  try {
    sink({ v: 1, ts: Date.now(), sid: sessionId(), ...e })
  } catch {
    // 观测不能影响交互
  }
}

/** 取 props 的字段名（不含值），用于「这个控件接了哪些能力」的统计。 */
export function propsKeys(props) {
  return Object.keys(props).sort()
}

/**
 * 开发期观测：事件进 `window.__DS_EVENTS` 环形缓冲，方便 agent / 人当场取数。
 *
 *   import { installDevObserver } from "./components/ui/observe"
 *   if (import.meta.env.DEV) installDevObserver({ app: "wire" })
 *
 * 返回卸载函数。生产构建默认不调用它 —— 观测是「开发期取证」，不是「线上采集」。
 */
export function installDevObserver(opts = {}) {
  const cap = opts.capacity ?? 200
  const g = globalThis
  if (!g.__DS_EVENTS) g.__DS_EVENTS = []
  const buf = g.__DS_EVENTS
  const prev = sink
  sink = (e) => {
    buf.push({ ...e, app: opts.app ?? e.app })
    if (buf.length > cap) buf.splice(0, buf.length - cap)
    if (opts.endpoint && typeof fetch === "function") {
      try {
        void fetch(opts.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(e),
          keepalive: true,
        }).catch(() => {})
      } catch {
        /* 推不出去不影响本地缓冲 */
      }
    }
    if (prev) {
      try {
        prev(e)
      } catch {
        /* 上一个 sink 炸了也不能冒出去 */
      }
    }
  }
  return () => {
    sink = prev
  }
}
