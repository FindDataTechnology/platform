// ── 视频创作（剧创）提示词与产物成对账本 + 原样重跑（product-blueprints/video-creation.yaml us-jc-prompt-reproduce）──
//
// 三条纪律：
//   1. 提示词与产物成对：每条生成记录必须同时携带产物（asset_id + file_path）、
//      当时提示词（prompt）与关键参数（车道 lane、尺寸 width×height）；
//      缺任一或不合法 → 具名报错且不落记录，不存在「只有产物没有提示词」的记录。
//   2. 回读完整：readGenerationRecord(assetId) 原样返回当时提示词与关键参数；
//      未知产物明确抛 GENERATION_RECORD_NOT_FOUND，不返回空记录冒充。
//   3. 原样重跑：reproduceGeneration(assetId) 用记录里的 prompt/params 原样提交
//      注入的生成执行器（producer）；成功产出新 asset（asset_id 必须为新）并落
//      一条新记录，参数与原始逐字段一致、source_asset_id 回链原产物；车道已下线/
//      未登记 → 明确抛 LANE_UNAVAILABLE（带车道与原因），不调用执行器、不产新
//      asset、不落假记录。
//
// 范围边界：剧创产品本体在 juchuang.finddatatech.cloud / fd-juchuang，本模块不是
// 剧创管线或 VAAS 的替代品；它是仓内故事判据用的生成记录账本与重跑口径器（与
// erp-three-way-match / securities-limit-order 同款），不接真实生成服务、不伪造
// 线上实测——生成执行器由调用方注入（producer），未接入时显式报不可用。

export const SCHEMA = "video-creation-generation-record/1";

export const LANE_STATUS = Object.freeze({
  ONLINE: "online",
  OFFLINE: "offline",
});

export const LANE_STATUS_LABELS = Object.freeze({
  online: "可用",
  offline: "已下线",
});

export class VideoCreationRecordError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "VideoCreationRecordError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    const out = { code: this.code, message: this.message };
    for (const key of ["asset_id", "lane", "lane_status", "reason", "field", "cause_code"]) {
      if (this[key] !== undefined && this[key] !== null) out[key] = this[key];
    }
    return out;
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

function requireText(value, field, code) {
  if (isBlank(value)) {
    throw new VideoCreationRecordError(code, `${field} 必填，不能为空`, { field });
  }
  return String(value).trim();
}

function requireSize(value, field) {
  let n = value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) n = Number(value.trim());
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
    throw new VideoCreationRecordError("INVALID_SIZE", `${field} 必须是正整数像素：${JSON.stringify(value)}`, {
      field,
    });
  }
  return n;
}

function normalizeTimestamp(value, clock) {
  const raw = isBlank(value) ? clock() : value;
  const date = new Date(String(raw).trim());
  if (Number.isNaN(date.getTime())) {
    throw new VideoCreationRecordError("INVALID_TIMESTAMP", `时间戳不可解析：${JSON.stringify(value)}`, {
      field: "recorded_at",
    });
  }
  return date.toISOString();
}

function cloneRecord(record) {
  return {
    ...record,
    params: { ...record.params },
  };
}

// 关键参数只认车道与尺寸两维；缺车道 / 尺寸非法具名拒绝，不静默补默认值。
export function normalizeParams(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new VideoCreationRecordError("INVALID_PARAMS", "params 必须是 { lane, width, height } 对象", {
      field: "params",
    });
  }
  const lane = requireText(raw.lane, "params.lane", "MISSING_LANE");
  const width = requireSize(raw.width, "params.width");
  const height = requireSize(raw.height, "params.height");
  return Object.freeze({ lane, width, height });
}

export class GenerationRecordLedger {
  constructor({ lanes = [], producer = null, clock = () => new Date().toISOString() } = {}) {
    this._records = new Map();
    this._order = [];
    this._seq = 0;
    this._lanes = new Map();
    this._producer = typeof producer === "function" ? producer : null;
    this._clock = typeof clock === "function" ? clock : () => new Date().toISOString();
    for (const entry of Array.isArray(lanes) ? lanes : []) {
      if (typeof entry === "string") {
        this.setLaneStatus(entry, LANE_STATUS.ONLINE);
      } else if (entry && typeof entry === "object") {
        this.setLaneStatus(entry.lane, entry.status ?? LANE_STATUS.ONLINE, { reason: entry.reason });
      } else {
        throw new VideoCreationRecordError("INVALID_LANE", "lanes 条目必须是车道名或 { lane, status, reason }");
      }
    }
  }

  // 车道状态由运营/调用方显式登记；未登记车道 fail-closed 视为不可用。
  setLaneStatus(lane, status, { reason = null } = {}) {
    const id = requireText(lane, "lane", "MISSING_LANE");
    const value = String(status ?? "").trim();
    if (!Object.hasOwn(LANE_STATUS_LABELS, value)) {
      throw new VideoCreationRecordError(
        "INVALID_LANE_STATUS",
        `车道状态只支持 online / offline：${JSON.stringify(status)}`,
        { lane: id, field: "status" },
      );
    }
    const cleanReason = isBlank(reason) ? null : String(reason).trim();
    const state = Object.freeze({
      lane: id,
      status: value,
      label: LANE_STATUS_LABELS[value],
      available: value === LANE_STATUS.ONLINE,
      reason: cleanReason,
    });
    this._lanes.set(id, state);
    return state;
  }

  laneState(lane) {
    const id = String(lane ?? "").trim();
    const known = this._lanes.get(id);
    if (known) return known;
    return Object.freeze({
      lane: id,
      status: "unregistered",
      label: "未登记",
      available: false,
      reason: "车道未登记（fail-closed）",
    });
  }

  // 产物 + 提示词 + 关键参数成对落账：缺任一具名报错；同一 asset 同内容幂等，
  // 同 asset 异内容报 ASSET_RECORD_CONFLICT（不静默覆盖既有配对）。
  recordGeneration(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new VideoCreationRecordError("INVALID_RECORD", "生成记录必须是对象", { field: "record" });
    }
    const assetId = requireText(input.asset_id, "asset_id", "MISSING_ASSET_ID");
    const filePath = requireText(input.file_path, "file_path", "MISSING_FILE_PATH");
    if (isBlank(input.prompt)) {
      throw new VideoCreationRecordError("MISSING_PROMPT", "prompt 必填，不能为空", { field: "prompt" });
    }
    // 提示词原文保留（不做 trim/归一），回读才是「当时提示词」。
    const prompt = String(input.prompt);
    const params = normalizeParams(input.params);
    const sourceAssetId = isBlank(input.source_asset_id) ? null : String(input.source_asset_id).trim();
    if (sourceAssetId && sourceAssetId === assetId) {
      throw new VideoCreationRecordError("INVALID_SOURCE_ASSET", "source_asset_id 不能等于 asset_id 自身", {
        asset_id: assetId,
        field: "source_asset_id",
      });
    }
    const recordedAt = normalizeTimestamp(input.recorded_at, this._clock);

    const existing = this._records.get(assetId);
    if (existing) {
      const same =
        existing.file_path === filePath &&
        existing.prompt === prompt &&
        existing.params.lane === params.lane &&
        existing.params.width === params.width &&
        existing.params.height === params.height &&
        existing.source_asset_id === sourceAssetId;
      if (same) return cloneRecord(existing);
      throw new VideoCreationRecordError(
        "ASSET_RECORD_CONFLICT",
        `产物「${assetId}」已有生成记录且内容不同——提示词与产物必须一一成对`,
        { asset_id: assetId },
      );
    }

    this._seq += 1;
    const record = Object.freeze({
      schema: SCHEMA,
      record_id: `vcr-${String(this._seq).padStart(4, "0")}`,
      asset_id: assetId,
      file_path: filePath,
      prompt,
      params,
      source_asset_id: sourceAssetId,
      recorded_at: recordedAt,
    });
    this._records.set(assetId, record);
    this._order.push(assetId);
    return cloneRecord(record);
  }

  readGenerationRecord(assetId) {
    if (isBlank(assetId)) {
      throw new VideoCreationRecordError("MISSING_ASSET_ID", "asset_id 必填，不能为空", { field: "asset_id" });
    }
    const id = String(assetId).trim();
    const record = this._records.get(id);
    if (!record) {
      throw new VideoCreationRecordError("GENERATION_RECORD_NOT_FOUND", `未找到产物「${id}」的生成记录`, {
        asset_id: id,
      });
    }
    return cloneRecord(record);
  }

  listGenerationRecords(filter = {}) {
    const lane = isBlank(filter?.lane) ? null : String(filter.lane).trim();
    return this._order
      .map((id) => this._records.get(id))
      .filter((record) => !lane || record.params.lane === lane)
      .map(cloneRecord);
  }

  // 原样重跑：提示词、车道、尺寸逐字段取自记录；成功产出新 asset 并落新记录参数一致。
  // 车道不可用（已下线/未登记）或执行器报 lane_down → 明确 LANE_UNAVAILABLE，不产假产物。
  reproduceGeneration(assetId, options = {}) {
    const original = this.readGenerationRecord(assetId);
    const lane = original.params.lane;
    const state = this.laneState(lane);
    if (!state.available) {
      const reason = state.reason ?? "车道当前不可用";
      const detail =
        state.status === LANE_STATUS.OFFLINE
          ? `车道「${lane}」已下线，无法原样重跑`
          : `车道「${lane}」不可用（未登记），无法原样重跑`;
      throw new VideoCreationRecordError("LANE_UNAVAILABLE", `${detail}：${reason}`, {
        asset_id: original.asset_id,
        lane,
        lane_status: state.status,
        reason,
      });
    }
    const producer = typeof options.producer === "function" ? options.producer : this._producer;
    if (!producer) {
      throw new VideoCreationRecordError(
        "REPRODUCE_UNAVAILABLE",
        "未接入生成执行器（producer），无法产出新 asset；不伪造产物",
        { asset_id: original.asset_id, lane },
      );
    }

    let output;
    try {
      output = producer({
        prompt: original.prompt,
        params: { ...original.params },
        source_asset_id: original.asset_id,
        original: cloneRecord(original),
      });
    } catch (err) {
      const causeCode = String(err?.code ?? err?.category ?? "").trim();
      if (causeCode === "LANE_UNAVAILABLE" || causeCode === "lane_down") {
        const reason = String(err?.message ?? err);
        throw new VideoCreationRecordError(
          "LANE_UNAVAILABLE",
          `车道「${lane}」已下线，无法原样重跑：${reason}`,
          {
            asset_id: original.asset_id,
            lane,
            lane_status: LANE_STATUS.OFFLINE,
            reason,
            cause_code: causeCode,
          },
        );
      }
      throw new VideoCreationRecordError("REPRODUCE_FAILED", `原样重跑失败：${err?.message ?? err}`, {
        asset_id: original.asset_id,
        lane,
        cause_code: causeCode || null,
      });
    }

    if (!output || typeof output !== "object" || Array.isArray(output)) {
      throw new VideoCreationRecordError("REPRODUCE_FAILED", "生成执行器未返回产物（需 { asset_id, file_path }）", {
        asset_id: original.asset_id,
        lane,
      });
    }
    const newAssetId = isBlank(output.asset_id) ? "" : String(output.asset_id).trim();
    const newFilePath = isBlank(output.file_path) ? "" : String(output.file_path).trim();
    if (!newAssetId || !newFilePath) {
      throw new VideoCreationRecordError(
        "REPRODUCE_FAILED",
        "生成执行器返回的产物缺少 asset_id 或 file_path，不落记录",
        { asset_id: original.asset_id, lane },
      );
    }
    if (newAssetId === original.asset_id) {
      throw new VideoCreationRecordError(
        "REPRODUCE_SAME_ASSET",
        `原样重跑必须产出新 asset（收到与原产物相同的 asset_id「${newAssetId}」）`,
        { asset_id: original.asset_id, lane },
      );
    }
    if (this._records.has(newAssetId)) {
      throw new VideoCreationRecordError(
        "ASSET_RECORD_CONFLICT",
        `新产物「${newAssetId}」已存在生成记录，不覆盖既有配对`,
        { asset_id: newAssetId, lane },
      );
    }

    const record = this.recordGeneration({
      asset_id: newAssetId,
      file_path: newFilePath,
      prompt: original.prompt,
      params: { ...original.params },
      source_asset_id: original.asset_id,
      recorded_at: options.recorded_at,
    });
    return {
      ok: true,
      schema: SCHEMA,
      original: cloneRecord(original),
      record,
      asset: { asset_id: record.asset_id, file_path: record.file_path },
      params_identical: JSON.stringify(record.params) === JSON.stringify(original.params),
    };
  }
}