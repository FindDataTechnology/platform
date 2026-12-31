/**
 * 传感面运行时 —— 组件库对 agent 的那一面。
 *
 * 为什么埋在适配器这一层而不是业务代码里：
 *   ① 适配器是每个页面唯一必经的缝（DS007 禁止业务直连底座），埋在这里 = 埋点覆盖率等于覆盖率本身；
 *   ② 业务代码零改动，迁移工具不需要顺手加埋点，也就不会「迁了一半忘了埋」；
 *   ③ 它随契约一起版本化：generated/telemetry.ts 是同一个 gen 出来的，契约变了埋点面跟着变。
 *
 * 三条硬纪律：
 *   1. 只发结构、不发内容 —— 字符串字段必须过 SHAPE 白名单，中文（任何非 ASCII）一律被擦掉并计数；
 *   2. 埋点永不抛错 —— sink 崩了只计数，不让观测把页面搞崩；
 *   3. 默认关闭 —— 没有 DSProvider 注入 sink 时全部是空操作，静态渲染与闸门不产生任何流量。
 */
import * as React from 'react';
import { DENY_FIELDS, EVENTS, PROPS, REQ, VARIANTS } from '../../generated/telemetry';

export type DsEvent = {
  v: 1;
  sid: string;
  ts: number;
  app?: string;
  build?: string;
  screen?: string;
  component: string;
  event: string;
  source?: 'app' | 'test';
  [field: string]: unknown;
};

export type Sink = (batch: DsEvent[]) => void | Promise<void>;

export type TelemetryConfig = {
  enabled?: boolean;
  sink?: Sink | null;
  app?: string;
  build?: string;
  screen?: string;
  source?: 'app' | 'test';
  /** 每个事件的采样率；缺省 render 0.25，其余 1（闸门里传 1 保证确定性） */
  sample?: Record<string, number>;
  /** 队列上限，超限丢最旧并计 dropped */
  maxQueue?: number;
  /** 满多少条刷一次 */
  batchSize?: number;
  /** 多少毫秒刷一次 */
  flushMs?: number;
  /** 关掉运行时契约自检（只在明确知道自己要越界时用，且要留理由） */
  detectViolations?: boolean;
};

type Stats = { emitted: number; sent: number; dropped: number; scrubbed: number; sinkErrors: number; violations: number };

// 值白名单：只放行「像枚举/标识符」的短 ASCII 串。中文、空格、标点一律被擦掉。
// 这不是为了 64 字节限制，而是为了让「把用户输入当字段发出去」这件事在类型上就做不到。
const SHAPE = /^[\w:./*<>@#+-]{1,64}$/;
// propsKeys 是逗号分隔的 prop 名清单（label,onPress），逗号本身不带信息，单独放行
const KEYS = /^[\w$-]{1,32}(,[\w$-]{1,32}){0,31}$/;
const isEnumLike = (v: unknown): v is string | number | boolean =>
  typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && SHAPE.test(v));

const now = () => Date.now();

function sid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().slice(0, 18);
  return Math.random().toString(36).slice(2, 12) + now().toString(36);
}

export function createTelemetry(init: TelemetryConfig = {}) {
  const cfg: Required<Pick<TelemetryConfig, 'maxQueue' | 'batchSize' | 'flushMs' | 'detectViolations' | 'source'>> &
    TelemetryConfig = {
    maxQueue: 500,
    batchSize: 20,
    flushMs: 5000,
    detectViolations: true,
    source: 'app',
    ...init,
  };
  const session = sid();
  const queue: DsEvent[] = [];
  const stats: Stats = { emitted: 0, sent: 0, dropped: 0, scrubbed: 0, sinkErrors: 0, violations: 0 };
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sampleOf = (event: string) =>
    cfg.sample?.[event] ?? (event === 'render' ? (cfg.source === 'test' ? 1 : 0.25) : 1);

  /** 内容擦除：denylist 键直接丢；字符串必须是 ASCII 形状，否则计数后丢。 */
  function scrub(payload: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (v === undefined || v === null) continue;
      if (DENY_FIELDS.has(k.toLowerCase())) {
        stats.scrubbed++;
        continue;
      }
      if (Array.isArray(v)) {
        const kept = v.filter((x) => isEnumLike(x));
        if (kept.length !== v.length) stats.scrubbed += v.length - kept.length;
        if (kept.length) out[k] = kept;
        continue;
      }
      if (k === 'propsKeys' && typeof v === 'string' && KEYS.test(v)) { out[k] = v; continue; }
      if (isEnumLike(v)) out[k] = v;
      else stats.scrubbed++;
    }
    return out;
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!cfg.sink || queue.length === 0) return;
    const batch = queue.splice(0, queue.length);
    stats.sent += batch.length;
    try {
      const r = cfg.sink(batch);
      if (r && typeof (r as Promise<void>).catch === 'function') {
        (r as Promise<void>).catch(() => {
          stats.sinkErrors++;
          requeue(batch);
        });
      }
    } catch {
      stats.sinkErrors++;
      requeue(batch);
    }
  }

  function requeue(batch: DsEvent[]) {
    queue.unshift(...batch);
    if (queue.length > cfg.maxQueue!) {
      stats.dropped += queue.length - cfg.maxQueue!;
      queue.splice(0, queue.length - cfg.maxQueue!);
    }
  }

  function emit(component: string, event: string, fields: Record<string, unknown> = {}) {
    if (!cfg.enabled || !cfg.sink) return;
    const allowed = EVENTS[component];
    if (!allowed) return; // 未登记组件：由闸门管，运行时静默
    if (!allowed.includes(event)) {
      // 发了契约里没声明的事件 = 埋点在撒谎，计为 violation 而不是静默发出去
      stats.violations++;
      fields = { prop: event, reason: 'unknown_prop' };
      event = 'violation';
    }
    if (Math.random() > sampleOf(event)) return;
    stats.emitted++;
    const ev: DsEvent = {
      v: 1,
      sid: session,
      ts: now(),
      app: cfg.app,
      build: cfg.build,
      screen: cfg.screen,
      component,
      event,
      source: cfg.source,
      ...scrub(fields),
    };
    queue.push(ev);
    if (event === 'violation') stats.violations++;
    if (queue.length >= cfg.batchSize!) flush();
    else if (!timer) timer = setTimeout(flush, cfg.flushMs);
  }

  return {
    emit,
    flush,
    stats,
    config: cfg,
    setScreen(screen?: string) {
      cfg.screen = screen;
    },
  };
}

export type Telemetry = ReturnType<typeof createTelemetry>;

const TelemetryCtx = React.createContext<Telemetry | null>(null);

export function TelemetryProvider({ telemetry, children }: { telemetry: Telemetry | null; children: React.ReactNode }) {
  return <TelemetryCtx.Provider value={telemetry}>{children}</TelemetryCtx.Provider>;
}

export function useTelemetry(): Telemetry | null {
  return React.useContext(TelemetryCtx);
}

/** 组件内部发语义事件的唯一入口：组件名写死在这里，事件名必须已在契约里声明（否则降级为 violation）。 */
export function useEmit(component: string) {
  const t = useTelemetry();
  return React.useCallback(
    (event: string, fields?: Record<string, unknown>) => t?.emit(component, event, fields),
    [t, component],
  );
}

/** 读一次当前组件是否越界：返回要发的事件负载数组（不直接发，便于闸门单测） */
/**
 * 这些键不算越界：它们是 React/无障碍/测试的通用通道，不属于组件契约的语义面。
 * 尤其 FormField 会 cloneElement 给子控件塞 id/aria-describedby/aria-required，
 * 若把它们算成越界，自检就在骂自己的接线（第一版就是 13 条误报，全来自这里）。
 * 刻意**不**放行 role/tabIndex/onClick 这类会改变语义的键 —— 那才是要抓的。
 */
const WIRING_KEYS = new Set(['children', 'id', 'key', 'ref', 'className', 'style']);
const isWiring = (k: string) => WIRING_KEYS.has(k) || k.startsWith('aria-') || k.startsWith('data-');

export function contractViolations(component: string, props: Record<string, unknown>): Array<{ prop: string; reason: string }> {
  const out: Array<{ prop: string; reason: string }> = [];
  const allowed = new Set(PROPS[component] || []);
  for (const k of Object.keys(props)) {
    if (props[k] === undefined) continue;
    if (isWiring(k)) continue;
    if (!allowed.has(k)) out.push({ prop: k, reason: 'unknown_prop' });
  }
  for (const [dim, values] of Object.entries(VARIANTS[component] || {})) {
    const v = props[dim];
    if (typeof v === 'string' && v && !values.includes(v)) out.push({ prop: dim, reason: 'undeclared_variant' });
  }
  for (const r of REQ[component] || []) {
    if (props[r] === undefined || props[r] === null) out.push({ prop: r, reason: 'missing_required' });
  }
  return out;
}

const keyList = (props: Record<string, unknown>) =>
  Object.keys(props).filter((k) => k !== 'children' && props[k] !== undefined);

/**
 * 每个导出组件都过这一层：挂载发一次 render（带 propsKeys），越界发 violation。
 * 交互事件由组件自己在语义点上调 emit（那需要知道业务含义，HOC 猜不出来）。
 */
export function withTelemetry<P extends object>(
  name: string,
  Comp: React.ComponentType<P>,
): React.ComponentType<P> {
  const Wrapped = React.forwardRef<unknown, P>((props, ref) => {
    const t = useTelemetry();
    const propsKeys = keyList(props as Record<string, unknown>).join(',');
    const started = typeof performance !== 'undefined' ? performance.now() : 0;
    React.useEffect(() => {
      if (!t) return;
      const ms = (typeof performance !== 'undefined' ? performance.now() : 0) - started;
      const bucket = ms < 16 ? '<16' : ms < 50 ? '16-50' : ms < 150 ? '50-150' : ms < 500 ? '150-500' : '500+';
      t.emit(name, 'render', { propsKeys, durationMsBucket: bucket });
      if (t.config.detectViolations) {
        for (const v of contractViolations(name, props as Record<string, unknown>)) {
          t.emit(name, 'violation', { prop: v.prop, reason: v.reason });
        }
      }
      // 只在挂载时发一次：依赖故意为空，props 变化由交互事件覆盖
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Comp 的 props 是各组件自己的 P，forwardRef 的 ref 只有少数组件（Input 等）真的接；这里统一透传，类型上放宽
    const Any = Comp as unknown as React.ComponentType<Record<string, unknown>>;
    return <Any ref={ref as never} {...(props as Record<string, unknown>)} />;
  });
  Wrapped.displayName = `withTelemetry(${name})`;
  return Wrapped as unknown as React.ComponentType<P>;
}
