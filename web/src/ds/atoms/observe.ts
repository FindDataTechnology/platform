// 观测面：原子件把「谁被用了、用了哪个口径、点了几次」报给一个可插拔的 sink。
//
// 为什么在组件里做，而不是在页面里埋点：
//   页面埋点只能记到「这个按钮点了」，记不到「它是哪个配方」。配方是全站视觉口径的最小单位，
//   也是 agent 判断「哪个口径是死的 / 哪个口径在禁用态被反复点」的唯一依据。
//   埋点写在原子件里，调用方一行都不用加，也不会漏。
//
// 三条硬约束（都写在这里，因为改这个文件的人最容易破坏它们）：
//   1. **默认关闭**。没有 setObserver 就没有任何事件，不做「先采集再删」的那套。
//   2. **只发结构，不发内容**。永远不发输入框里的字、不发 className 原文、不发节点文本。
//      需要定位时发 propsKeys（字段名）与 recipe（口径名），这两样是代码而不是用户数据。
//   3. **绝不抛错**。观测失败不能影响交互：sink 自己炸了要吞掉，不能让点击变成异常。

export type DsEvent = {
  /** 事件格式版本，加字段不换版本，改语义换 */
  v: 1
  /** 毫秒时间戳 */
  ts: number
  /** 同一次页面会话的 id，用来把一串交互串起来 */
  sid: string
  /** 应用名（如 wire / tide / lex），由 installDevObserver 传入 */
  app?: string
  /** 组件名：Button / Input / Select / Textarea */
  comp: string
  /** 语义事件：press / change / focus / blur / pick */
  evt: string
  /** 配方名（已归一才有） */
  recipe?: string
  /** 状态叠加名（active / selected / invalid …） */
  state?: string
  /** 原子件自带的 variant / size（未归一的老路径才有） */
  variant?: string
  size?: string
  /** 交互结果：ok / canceled 之类，别放自由文本 */
  outcome?: string
  /** 传进来的 props 字段名（排序后），不含值 */
  propsKeys?: string[]
}

export type DsSink = (e: DsEvent) => void

let sink: DsSink | null = null

/** 接一个 sink；传 null 关掉（默认就是关的）。 */
export function setObserver(next: DsSink | null): void {
  sink = next
}

export function getObserver(): DsSink | null {
  return sink
}

let sid = ''
function sessionId(): string {
  if (sid) return sid
  const c = (globalThis as { crypto?: Crypto }).crypto
  sid =
    c && typeof c.randomUUID === 'function'
      ? c.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return sid
}

/** 发一个事件。sink 为空时是一次布尔判断，成本可以忽略。 */
export function emit(e: Omit<DsEvent, 'v' | 'ts' | 'sid'>): void {
  if (!sink) return
  try {
    sink({ v: 1, ts: Date.now(), sid: sessionId(), ...e })
  } catch {
    // 观测不能影响交互
  }
}

/** 取 props 的字段名（不含值），用于「这个控件接了哪些能力」的统计。 */
export function propsKeys(props: Record<string, unknown>): string[] {
  return Object.keys(props).sort()
}

export type DevObserverOptions = {
  app?: string
  /** 环缓冲长度，默认 200 条；只留在内存里，刷新即失 */
  capacity?: number
  /** 给一个 POST 端点就把事件顺手推过去（keepalive，不阻塞交互） */
  endpoint?: string
}

/**
 * 开发期观测：事件进 `window.__DS_EVENTS` 环形缓冲，方便 agent / 人当场取数。
 *
 * ```ts
 * import { installDevObserver } from './observe'
 * if (import.meta.env.DEV) installDevObserver({ app: 'wire' })
 * // 之后在控制台 / CDP 里读：window.__DS_EVENTS
 * ```
 *
 * 返回卸载函数。生产构建默认不调用它 —— 观测是「开发期取证」，不是「线上采集」。
 */
export function installDevObserver(opts: DevObserverOptions = {}): () => void {
  const cap = opts.capacity ?? 200
  const g = globalThis as { __DS_EVENTS?: DsEvent[] }
  if (!g.__DS_EVENTS) g.__DS_EVENTS = []
  const buf: DsEvent[] = g.__DS_EVENTS
  const prev = sink
  sink = (e) => {
    buf.push({ ...e, app: opts.app ?? e.app })
    if (buf.length > cap) buf.splice(0, buf.length - cap)
    if (opts.endpoint && typeof fetch === 'function') {
      try {
        void fetch(opts.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(e),
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }
    if (prev) {
      try {
        prev(e)
      } catch {}
    }
  }
  return () => {
    sink = prev
  }
}
