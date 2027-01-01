// Environment pool — shadow accounting (openspec: virtualized-agent-environments).
//
// design D3 + spec `environment-pool`: 用户设定总量，池内自动切分；热底与超卖
// 必须显式。这是那份账本的纯计算核心：给定每个环境的声明容量与是否处于热态，
// 算出「声明总量 / 热集真实物理 / 与池上限的对比 / 谁最占」。它不驱动任何迁移、
// 不写库——旁观模式（tasks 1.2）只读它，接管后（tasks 3.x）调节器也读它。
//
// 钱的单位是整数微-美元（见 team-serving-quota.js 既有纪律），其余维度用
// 整数基本单位，避免浮点累加漂移。

/** 池与环境的容量维度。缺省一律按 0 处理，不让 undefined 污染求和。 */
export const POOL_DIMS = Object.freeze(["vcpu", "memMB", "diskMB", "egressGB", "budgetMicros"]);

/** 热集占池上限多少比例时告警（物理逼近上限，不可再超卖）。 */
export const ALERT_RATIO = 0.9;

function dim(obj, key) {
  const n = Number(obj?.[key]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 把一个容量对象规整到全部维度都用整数 0 兜底。 */
export function normalizeDims(dims) {
  const out = {};
  for (const d of POOL_DIMS) out[d] = dim(dims, d);
  return out;
}

/**
 * 池账本旁观计算。
 *
 * @param {object} args
 * @param {Array<{envId:string, hot?:boolean, dims:object}>} args.environments
 * @param {object} args.pool 用户设定的总上限（同 POOL_DIMS）
 * @param {number} [args.topN] 告警点名的占用最高环境数，默认 5
 * @returns {object} 账本读数
 */
export function computePoolShadow({ environments = [], pool = {}, topN = 5 } = {}) {
  const cap = normalizeDims(pool);

  const declaredTotals = normalizeDims({});
  const hotFloor = normalizeDims({});
  const hotEnvs = [];

  for (const env of environments) {
    const d = normalizeDims(env?.dims);
    for (const k of POOL_DIMS) declaredTotals[k] += d[k];
    if (env?.hot) {
      hotEnvs.push({ envId: String(env.envId ?? ""), dims: d });
      for (const k of POOL_DIMS) hotFloor[k] += d[k];
    }
  }

  // 每维：热集真实物理 vs 池上限。ratio 以「真实物理」为分子——超卖只在冷态，
  // 冷态不占物理，所以物理逼近上限才是不能再接活的信号。
  const vsCap = {};
  const alerts = [];
  const overCap = [];
  for (const k of POOL_DIMS) {
    const used = hotFloor[k];
    const limit = cap[k];
    const ratio = limit > 0 ? used / limit : used > 0 ? Infinity : 0;
    vsCap[k] = { used, cap: limit, ratio, ok: limit === 0 ? used === 0 : used <= limit };
    if (limit > 0 && ratio >= ALERT_RATIO) {
      alerts.push({ dim: k, code: "hot_floor_near_cap", ratio, used, cap: limit });
    }
    // 声明总量超上限是「超卖」，是 D3 允许的形态，但要如实暴露，不得沉默。
    if (limit > 0 && declaredTotals[k] > limit) {
      overCap.push({ dim: k, declared: declaredTotals[k], cap: limit, over: declaredTotals[k] - limit });
    }
  }

  const topConsumers = [...hotEnvs]
    .sort((a, b) => b.dims.memMB - a.dims.memMB)
    .slice(0, Math.max(0, topN))
    .map((e) => ({ envId: e.envId, memMB: e.dims.memMB, vcpu: e.dims.vcpu }));

  return {
    envCount: environments.length,
    hotCount: hotEnvs.length,
    declaredTotals,
    hotFloor,
    vsCap,
    overCap,
    topConsumers,
    alerts,
  };
}

/**
 * 新增/扩容是否会使声明总量超出池上限（tasks 3.1 的「超总量被拒」）。
 * 返回超出的维度；空数组表示可分配。
 *
 * @param {object} newDims 待加入环境的容量
 * @param {Array<{dims:object}>} existingEnvs 已在池内的环境
 * @param {object} pool 用户总上限
 * @returns {Array<{dim:string, declared:number, cap:number, over:number}>}
 */
export function allocationOverflow(newDims, existingEnvs = [], pool = {}) {
  const cap = normalizeDims(pool);
  const total = normalizeDims(newDims);
  for (const env of existingEnvs) {
    const d = normalizeDims(env?.dims);
    for (const k of POOL_DIMS) total[k] += d[k];
  }
  const over = [];
  for (const k of POOL_DIMS) {
    if (cap[k] > 0 && total[k] > cap[k]) {
      over.push({ dim: k, declared: total[k], cap: cap[k], over: total[k] - cap[k] });
    }
  }
  return over;
}
