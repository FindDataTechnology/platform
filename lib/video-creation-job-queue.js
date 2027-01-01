// ── 剧创生成任务队列（product-blueprints/video-creation.yaml us-jc-job-submit-poll / us-jc-quota-honest）──
//
// 三条纪律：
//   1. 状态机明确：running（进行中）→ completed（已完成）/ failed（失败）；终态不可改。
//      轮询（poll）读到 status 从 running 迁到 completed，完成后 asset 可取回。
//   2. 提交只计费一次：submit 受理时写一条 GENERATE 账本流水并扣额度；未登录、车道不可用、
//      额度不足或参数非法时具名拒绝并说明缺什么（missing=login/quota/lane + missing_label），
//      不建任务、不写流水、不扣额度。
//   3. 轮询只读：poll / retrieveAsset / capabilities 不写流水、不改额度、不改任务快照——
//      同一任务轮询 N 次账单与额度不变（查询不烧额度）。
//
// 生成需要登录态（us-jc-quota-honest）：submit 必须带已登录调用者（第二参数 { user }，
// 由 REST 层从会话解析，不信任请求体）；缺登录态报 LOGIN_REQUIRED（missing=login）。
//
// 范围边界：本模块是仓内的生成任务账本/口径器，不接真实 fd-juchuang-api，也不伪造
// 线上生成；完成回调（complete/fail）由外部生成面显式驱动，asset 必须带 asset_id
// 与 file_path 才允许落账。

export const SCHEMA = "video-creation-generation-job/1";

export const MISSING_LABELS = Object.freeze({
  login: "登录态",
  quota: "额度",
  lane: "车道",
});

export const JOB_STATUS = Object.freeze({
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
});

export const JOB_STATUS_LABELS = Object.freeze({
  RUNNING: "进行中",
  COMPLETED: "已完成",
  FAILED: "失败",
});

const JOB_STATUSES = new Set(Object.values(JOB_STATUS));

export class VideoJobError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "VideoJobError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.missing ? { missing: this.missing } : {}),
      ...(this.missing_label ? { missing_label: this.missing_label } : {}),
      ...(this.field ? { field: this.field } : {}),
      ...(this.job_id ? { job_id: this.job_id } : {}),
      ...(this.lane ? { lane: this.lane } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function callerEmailOf(user) {
  if (typeof user === "string") return user.trim() || null;
  const email = user && typeof user === "object" ? user.email : null;
  return typeof email === "string" && email.trim() ? email.trim() : null;
}

function normalizeTs(value, field = "ts") {
  if (isBlank(value)) return new Date().toISOString();
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new VideoJobError("INVALID_TS", `${field} 必须是可解析的 ISO 时间：${JSON.stringify(value)}`, { field });
  }
  return value.trim();
}

const DEFAULT_LANES = Object.freeze({
  generate: Object.freeze({ available: true, cost: 1 }),
  i2v: Object.freeze({ available: true, cost: 2 }),
});

function normalizeLanes(lanes) {
  const map = new Map();
  const entries = Array.isArray(lanes)
    ? lanes.map((item) => [item?.lane, item])
    : Object.entries(lanes ?? DEFAULT_LANES);
  for (const [name, cfg] of entries) {
    if (isBlank(name)) continue;
    const rawCost = cfg?.cost ?? 1;
    const cost = Number(rawCost);
    if (!Number.isFinite(cost) || cost <= 0) {
      throw new VideoJobError("INVALID_LANE_COST", `车道 ${name} 的 cost 必须是正数：${JSON.stringify(rawCost)}`, { lane: String(name) });
    }
    map.set(String(name), { lane: String(name), available: cfg?.available !== false, cost });
  }
  return map;
}

export class VideoGenerationJobQueue {
  constructor({ lanes, startingQuota = 10, quota } = {}) {
    this._lanes = normalizeLanes(lanes);
    const rawQuota = quota ?? startingQuota;
    const units = Number(rawQuota);
    if (!Number.isInteger(units) || units < 0) {
      throw new VideoJobError("INVALID_QUOTA", `startingQuota 必须是非负整数：${JSON.stringify(rawQuota)}`, { field: "startingQuota" });
    }
    this._quota = { starting: units, spent: 0 };
    this._jobs = new Map();
    this._billing = [];
    this._jobSeq = 0;
  }

  /**
   * 提交生成任务：校验登录态/参数/车道/额度 → 写一条 GENERATE 流水并扣额度 → 建 running 任务。
   * user 由 REST 层从会话解析传入（第二参数，不读 payload）；未登录 → LOGIN_REQUIRED（缺登录态）。
   * 任一拒绝形态都发生在建任务/写流水/扣额度之前。
   */
  submit(payload = {}, { user } = {}) {
    const body = payload ?? {};
    if (!callerEmailOf(user)) {
      throw new VideoJobError("LOGIN_REQUIRED", "未登录：生成需要登录态，请先登录后再提交", {
        missing: "login",
        missing_label: MISSING_LABELS.login,
      });
    }
    const {
      prompt,
      lane = "generate",
      route = null,
      width = null,
      height = null,
      duration_sec = null,
      job_id,
      ts,
    } = body;

    if (isBlank(prompt)) {
      throw new VideoJobError("MISSING_PROMPT", "prompt 必须是非空字符串", { field: "prompt" });
    }
    if (typeof prompt !== "string") {
      throw new VideoJobError("INVALID_PROMPT", `prompt 必须是字符串：${JSON.stringify(prompt)}`, { field: "prompt" });
    }
    const laneName = typeof lane === "string" ? lane.trim() : "";
    if (!laneName) {
      throw new VideoJobError("MISSING_LANE", "lane 必须是非空字符串", { field: "lane" });
    }
    const laneConfig = this._lanes.get(laneName);
    if (!laneConfig || !laneConfig.available) {
      throw new VideoJobError("LANE_UNAVAILABLE", `车道不可用：${laneName}`, {
        field: "lane",
        lane: laneName,
        missing: "lane",
        missing_label: MISSING_LABELS.lane,
      });
    }
    let id = null;
    if (!isBlank(job_id)) {
      if (typeof job_id !== "string") {
        throw new VideoJobError("INVALID_JOB_ID", `job_id 必须是字符串：${JSON.stringify(job_id)}`, { field: "job_id" });
      }
      id = job_id.trim();
      if (this._jobs.has(id)) {
        throw new VideoJobError("DUPLICATE_JOB_ID", `任务已存在：${id}`, { job_id: id });
      }
    }
    const cost = laneConfig.cost;
    const remaining = this._quota.starting - this._quota.spent;
    if (remaining < cost) {
      throw new VideoJobError("INSUFFICIENT_QUOTA", `额度不足：车道 ${laneName} 需要 ${cost}，剩余 ${remaining}`, {
        lane: laneName,
        missing: "quota",
        missing_label: MISSING_LABELS.quota,
      });
    }
    const at = normalizeTs(ts);

    if (id === null) {
      do {
        this._jobSeq += 1;
        id = `job-${String(this._jobSeq).padStart(6, "0")}`;
      } while (this._jobs.has(id));
    }

    // 计费只发生在受理这一刻，且只有这一条 GENERATE 流水。
    this._quota.spent += cost;
    this._billing.push({
      seq: this._billing.length + 1,
      type: "GENERATE",
      job_id: id,
      lane: laneName,
      route: route ?? null,
      units: cost,
      ts: at,
    });
    const job = {
      job_id: id,
      status: JOB_STATUS.RUNNING,
      status_label: JOB_STATUS_LABELS.RUNNING,
      lane: laneName,
      route: route ?? null,
      prompt,
      width: width ?? null,
      height: height ?? null,
      duration_sec: duration_sec ?? null,
      progress: 0,
      created_at: at,
      updated_at: at,
      completed_at: null,
      charged_units: cost,
      asset: null,
      error: null,
    };
    this._jobs.set(id, job);
    return clone(job);
  }

  /** 轮询任务状态：纯读，不写流水、不改额度、不改任务（同一任务轮询多次结果一致）。 */
  poll(jobId) {
    return clone(this._requireJob(jobId));
  }

  /** 按任务号取快照；不存在返回 null（路由层用 poll 抛 404）。 */
  job(jobId) {
    const id = typeof jobId === "string" ? jobId.trim() : "";
    const job = id ? this._jobs.get(id) : null;
    return job ? clone(job) : null;
  }

  /** 任务列表（可按 status 过滤）；非法状态具名报错。 */
  jobs({ status } = {}) {
    if (!isBlank(status) && !JOB_STATUSES.has(status)) {
      throw new VideoJobError("INVALID_STATUS", `status 只能是 running/completed/failed：${JSON.stringify(status)}`, { field: "status" });
    }
    const list = [];
    for (const job of this._jobs.values()) {
      if (!isBlank(status) && job.status !== status) continue;
      list.push(clone(job));
    }
    return list;
  }

  /** 完成回调：必须带 asset_id + file_path，落账为 completed 并置 progress=100。 */
  complete(jobId, { asset, ts } = {}) {
    const job = this._requireJob(jobId);
    if (job.status !== JOB_STATUS.RUNNING) {
      throw new VideoJobError("JOB_NOT_OPEN", `任务已终态，不可再完成：${job.job_id}（${job.status}）`, {
        job_id: job.job_id,
      });
    }
    const at = normalizeTs(ts);
    if (!asset || typeof asset !== "object" || Array.isArray(asset)) {
      throw new VideoJobError("INVALID_ASSET", "完成时必须带 asset 对象（含 asset_id 与 file_path）", { field: "asset" });
    }
    if (isBlank(asset.asset_id) || typeof asset.asset_id !== "string") {
      throw new VideoJobError("INVALID_ASSET", "asset 缺 asset_id（产物标识）", { field: "asset.asset_id" });
    }
    if (isBlank(asset.file_path) || typeof asset.file_path !== "string") {
      throw new VideoJobError("INVALID_ASSET", "asset 缺 file_path（可取回路径）", { field: "asset.file_path" });
    }
    job.status = JOB_STATUS.COMPLETED;
    job.status_label = JOB_STATUS_LABELS.COMPLETED;
    job.progress = 100;
    job.asset = clone(asset);
    job.error = null;
    job.completed_at = at;
    job.updated_at = at;
    return clone(job);
  }

  /** 失败回调：必须给原因，明确落 error，不产出带 asset_id 的占位产物。 */
  fail(jobId, { reason, ts } = {}) {
    const job = this._requireJob(jobId);
    if (job.status !== JOB_STATUS.RUNNING) {
      throw new VideoJobError("JOB_NOT_OPEN", `任务已终态，不可再判失败：${job.job_id}（${job.status}）`, {
        job_id: job.job_id,
      });
    }
    const at = normalizeTs(ts);
    if (isBlank(reason)) {
      throw new VideoJobError("MISSING_FAILURE_REASON", "失败必须给出原因（reason）", { field: "reason" });
    }
    job.status = JOB_STATUS.FAILED;
    job.status_label = JOB_STATUS_LABELS.FAILED;
    job.error = { code: "GENERATION_FAILED", message: String(reason) };
    job.asset = null;
    job.completed_at = at;
    job.updated_at = at;
    return clone(job);
  }

  /** 取回产物：only completed 可取；进行中/失败/不存在具名报错。纯读，不计费。 */
  retrieveAsset(jobId) {
    const job = this._requireJob(jobId);
    if (job.status === JOB_STATUS.RUNNING) {
      throw new VideoJobError("JOB_NOT_COMPLETED", `任务尚未完成，暂不能取回产物：${job.job_id}（${job.status_label}）`, {
        job_id: job.job_id,
      });
    }
    if (job.status === JOB_STATUS.FAILED) {
      throw new VideoJobError("JOB_FAILED", `任务失败，无产物可取回：${job.job_id}（${job.error?.message ?? "未说明原因"}）`, {
        job_id: job.job_id,
      });
    }
    return clone(job.asset);
  }

  /** 能力探测：只读，不写流水、不改额度。 */
  capabilities() {
    return {
      lanes: [...this._lanes.values()].map((lane) => clone(lane)),
      quota: this.quota(),
    };
  }

  /** 账本流水（可按 job_id 过滤）快照。 */
  billing({ job_id } = {}) {
    const filter = isBlank(job_id) ? null : String(job_id).trim();
    return this._billing.filter((entry) => !filter || entry.job_id === filter).map((entry) => clone(entry));
  }

  /** 额度快照。 */
  quota() {
    return {
      starting: this._quota.starting,
      spent: this._quota.spent,
      remaining: this._quota.starting - this._quota.spent,
    };
  }

  _requireJob(jobId) {
    const id = typeof jobId === "string" ? jobId.trim() : "";
    const job = id ? this._jobs.get(id) : null;
    if (!job) {
      throw new VideoJobError("JOB_NOT_FOUND", `任务不存在：${jobId ?? ""}`, { job_id: String(jobId ?? "") });
    }
    return job;
  }
}

export const defaultVideoGenerationJobQueue = new VideoGenerationJobQueue();
export default { VideoGenerationJobQueue, defaultVideoGenerationJobQueue };