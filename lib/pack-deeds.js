// ── pack deeds —「做过什么」的派生证据投影（surface-abilities-and-deeds）────────
//
// 展示面要把「这个智能体/团队真做成过什么」讲给读者听。证据分散在三处：
//   · 确定性验证：一次可复算的判定（run-card / evidence-bundle 的 pass/fail）。
//   · 团队报数：现役舰队岗位最近一次 report_status 的槽值快照与阻塞项。
//   · 使用聚合：一定窗口内的回合数与最近使用时间。
//   · 采纳：市场侧的订阅数与部署数（模板没有运行实绩，但有「被装了多少次」）。
//
// 本模块是**纯函数**：调用方各自把能拿到的读数传进来，它只负责分级、排序、
// 白名单投影，绝不取数、绝不编造。一条都拿不到就返回空——展示面据此如实说
// 「尚无实测记录」，而不是把声明当实绩。
//
// 三条纪律（spec: pack-deeds-evidence）：
//   1. 实绩只由读数派生；没有读数就没有条目。
//   2. 三路各带可信级别并独立降级：某一路没给，别的路照常。
//   3. 模板与运行实例分离：运行实绩（报数、用量）只属于实例；模板只呈现
//      验证与采纳，绝不被描述成跑过的实例。

export const DEED_LEVEL = Object.freeze({
  verification: "verification",
  report: "report",
  usage: "usage",
});

export const DEED_MODE = Object.freeze({
  template: "template",
  instance: "instance",
});

// 呈现顺序：可信度从高到低。排序用这个表，展示面不自己排。
const LEVEL_ORDER = {
  [DEED_LEVEL.verification]: 0,
  [DEED_LEVEL.report]: 1,
  [DEED_LEVEL.usage]: 2,
};

function isFiniteNumber(n) {
  return typeof n === "number" && Number.isFinite(n);
}

function nonEmptyString(s) {
  return typeof s === "string" && s.trim() !== "";
}

/**
 * 把各类读数折成有序、白名单的实绩数组。
 *
 * @param {object} input
 * @param {"template"|"instance"} [input.mode]  主体形态；默认 template
 * @param {string|null} [input.instanceId]      运行实例标识（仅 instance）
 * @param {Array} [input.benchRuns]   [{ passed:boolean, total?:number, at?:number, source?:string }]
 * @param {Array} [input.fleetReports] [{ slotValues?:object, blockers?:string[], at?:number, postId?:string, source?:string }]
 * @param {object|null} [input.usage]  { turns?:number, activeUsers?:number, lastUsedAt?:number, windowDays?:number }
 * @param {object|null} [input.adoption] { deployments?:number, subscribers?:number, lastAt?:number }
 * @returns {{ mode:string, instanceId:string|null, deeds:Array }}
 */
export function deriveDeeds(input = {}) {
  const mode = input.mode === DEED_MODE.instance ? DEED_MODE.instance : DEED_MODE.template;
  const instanceId = mode === DEED_MODE.instance && nonEmptyString(input.instanceId) ? input.instanceId : null;
  const deeds = [];

  // 1) 确定性验证——两种形态都可以有（它说的是资产，不是实例）。
  for (const run of Array.isArray(input.benchRuns) ? input.benchRuns : []) {
    // unknown 不算通过：没有布尔 passed 的跑次不产出实绩（诚实空态）。
    if (!run || typeof run.passed !== "boolean") continue;
    deeds.push({
      kind: "verification",
      level: DEED_LEVEL.verification,
      status: run.passed ? "passed" : "failed",
      passed: run.passed,
      total: isFiniteNumber(run.total) ? run.total : undefined,
      at: isFiniteNumber(run.at) ? run.at : undefined,
      source: nonEmptyString(run.source) ? run.source : "bench",
    });
  }

  if (mode === DEED_MODE.instance) {
    // 2) 团队报数——只属于实例。
    for (const r of Array.isArray(input.fleetReports) ? input.fleetReports : []) {
      if (!r) continue;
      const rawSlots = r.slotValues && typeof r.slotValues === "object" ? r.slotValues : null;
      const slotValues = rawSlots && Object.keys(rawSlots).length > 0 ? rawSlots : null;
      const blockers = Array.isArray(r.blockers) ? r.blockers.filter(nonEmptyString) : [];
      // 一条既无槽值又无摘要的报数不是「做成了什么」，跳过。
      if (!slotValues && blockers.length === 0) continue;
      deeds.push({
        kind: "report",
        level: DEED_LEVEL.report,
        at: isFiniteNumber(r.at) ? r.at : undefined,
        source: nonEmptyString(r.source) ? r.source : "fleet_report",
        slotValues: slotValues ?? undefined,
        blockers,
        postId: nonEmptyString(r.postId) ? r.postId : undefined,
        postTitle: nonEmptyString(r.postTitle) ? r.postTitle : undefined,
      });
    }

    // 3) 使用聚合——只属于实例，且必须有真实行（turns>0）。
    const usage = input.usage && typeof input.usage === "object" ? input.usage : null;
    if (usage && isFiniteNumber(usage.turns) && usage.turns > 0) {
      deeds.push({
        kind: "usage",
        level: DEED_LEVEL.usage,
        at: isFiniteNumber(usage.lastUsedAt) ? usage.lastUsedAt : undefined,
        source: "usage",
        turns: usage.turns,
        activeUsers: isFiniteNumber(usage.activeUsers) ? usage.activeUsers : undefined,
        windowDays: isFiniteNumber(usage.windowDays) ? usage.windowDays : undefined,
      });
    }
  } else {
    // 模板：只有采纳（被装/被订阅），措辞不是「做过」，级别记为 usage 以外
    // 仍用 usage——它就是「有人真的在用」的弱证据，不是运行实绩。
    const a = input.adoption && typeof input.adoption === "object" ? input.adoption : null;
    const deployments = a && isFiniteNumber(a.deployments) ? a.deployments : 0;
    const subscribers = a && isFiniteNumber(a.subscribers) ? a.subscribers : 0;
    if (deployments > 0 || subscribers > 0) {
      deeds.push({
        kind: "adoption",
        level: DEED_LEVEL.usage,
        at: a && isFiniteNumber(a.lastAt) ? a.lastAt : undefined,
        source: "market_records",
        deployments: deployments || undefined,
        subscribers: subscribers || undefined,
      });
    }
  }

  deeds.sort((x, y) => {
    const lv = (LEVEL_ORDER[x.level] ?? 9) - (LEVEL_ORDER[y.level] ?? 9);
    if (lv !== 0) return lv;
    // 同级按时间新到旧；无时间的排后。
    return (y.at ?? -Infinity) - (x.at ?? -Infinity);
  });

  return { mode, instanceId, deeds };
}

/** 是否有任何实绩。展示面据此在空态时说「尚无实测记录」。 */
export function hasDeeds(result) {
  return Boolean(result && Array.isArray(result.deeds) && result.deeds.length > 0);
}
