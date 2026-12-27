// lib/video-creation-prompt-record —— 提示词与产物成对账本 + 原样重跑
// （product-blueprints/video-creation.yaml us-jc-prompt-reproduce）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  GenerationRecordLedger,
  LANE_STATUS,
  SCHEMA,
  VideoCreationRecordError,
  normalizeParams,
} from "./video-creation-prompt-record.js";

const T0 = "2026-12-01T00:00:00.000Z";
const ASSET = "c4c3c226-62c0-4232-8b8b-eb48716fcb6e";
const FILE_PATH = "/domain-demo/video-creation/clip-i2v.mp4";
const PROMPT = "电影感写实画风，柔和自然光影，35mm 胶片质感｜赛博夜航；航拍者穿行霓虹夜色中的城市上空";

function expectError(fn, code, messagePart = null) {
  let error;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error instanceof VideoCreationRecordError, `expected VideoCreationRecordError ${code}, got ${error}`);
  assert.equal(error.code, code, `error code: ${error.code} (${error.message})`);
  if (messagePart) assert.ok(error.message.includes(messagePart), `message must include ${messagePart}: ${error.message}`);
  return error;
}

function onlineLedger(producer = null) {
  return new GenerationRecordLedger({
    lanes: [{ lane: "vaas-i2v", status: LANE_STATUS.ONLINE }],
    producer,
    clock: () => T0,
  });
}

function recordDemo(ledger) {
  return ledger.recordGeneration({
    asset_id: ASSET,
    file_path: FILE_PATH,
    prompt: PROMPT,
    params: { lane: "vaas-i2v", width: 960, height: 960 },
    recorded_at: "2026-12-01",
  });
}

test("recordGeneration 成对落账，readGenerationRecord 原样回读提示词与关键参数（车道/尺寸）", () => {
  const ledger = onlineLedger();
  const record = recordDemo(ledger);
  assert.equal(record.schema, SCHEMA);
  assert.equal(record.record_id, "vcr-0001");
  assert.equal(record.asset_id, ASSET);
  assert.equal(record.file_path, FILE_PATH);
  assert.equal(record.prompt, PROMPT);
  assert.deepEqual(record.params, { lane: "vaas-i2v", width: 960, height: 960 });
  assert.equal(record.source_asset_id, null);
  assert.equal(record.recorded_at, T0);

  const read = ledger.readGenerationRecord(ASSET);
  assert.deepEqual(read, record);

  // 读回的是副本：改返回对象不污染账本。
  read.prompt = "被篡改";
  read.params.width = 1;
  assert.equal(ledger.readGenerationRecord(ASSET).prompt, PROMPT);
  assert.equal(ledger.readGenerationRecord(ASSET).params.width, 960);

  const list = ledger.listGenerationRecords();
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], record);
  assert.equal(ledger.listGenerationRecords({ lane: "vaas-i2v" }).length, 1);
  assert.equal(ledger.listGenerationRecords({ lane: "other" }).length, 0);
});

test("提示词与产物必须成对：缺 prompt / lane / 尺寸非法一律具名报错且不落记录", () => {
  const ledger = onlineLedger();
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, file_path: FILE_PATH, params: { lane: "vaas-i2v", width: 960, height: 960 } }),
    "MISSING_PROMPT",
    "prompt",
  );
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, prompt: PROMPT, params: { lane: "vaas-i2v", width: 960, height: 960 } }),
    "MISSING_FILE_PATH",
    "file_path",
  );
  expectError(
    () => ledger.recordGeneration({ file_path: FILE_PATH, prompt: PROMPT, params: { lane: "vaas-i2v", width: 960, height: 960 } }),
    "MISSING_ASSET_ID",
    "asset_id",
  );
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, file_path: FILE_PATH, prompt: PROMPT, params: { width: 960, height: 960 } }),
    "MISSING_LANE",
    "params.lane",
  );
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, file_path: FILE_PATH, prompt: PROMPT, params: { lane: "vaas-i2v", width: 0, height: 960 } }),
    "INVALID_SIZE",
    "params.width",
  );
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, file_path: FILE_PATH, prompt: "   ", params: { lane: "vaas-i2v", width: 960, height: 960 } }),
    "MISSING_PROMPT",
  );
  expectError(
    () => ledger.recordGeneration({ asset_id: ASSET, file_path: FILE_PATH, prompt: PROMPT, params: "960x960" }),
    "INVALID_PARAMS",
  );
  assert.equal(ledger.listGenerationRecords().length, 0);
  expectError(() => ledger.readGenerationRecord(ASSET), "GENERATION_RECORD_NOT_FOUND", ASSET);
  expectError(() => ledger.readGenerationRecord(""), "MISSING_ASSET_ID");
});

test("normalizeParams 接受数字串像素并拒绝小数/负数；recordGeneration 同内容幂等、异内容冲突", () => {
  const params = normalizeParams({ lane: " vaas-i2v ", width: "960", height: 960 });
  assert.deepEqual(params, { lane: "vaas-i2v", width: 960, height: 960 });
  expectError(() => normalizeParams({ lane: "vaas-i2v", width: 960.5, height: 960 }), "INVALID_SIZE");
  expectError(() => normalizeParams({ lane: "vaas-i2v", width: -1, height: 960 }), "INVALID_SIZE");

  const ledger = onlineLedger();
  const first = recordDemo(ledger);
  const again = recordDemo(ledger);
  assert.deepEqual(again, first);
  assert.equal(ledger.listGenerationRecords().length, 1);

  expectError(
    () =>
      ledger.recordGeneration({
        asset_id: ASSET,
        file_path: FILE_PATH,
        prompt: `${PROMPT}（改写）`,
        params: { lane: "vaas-i2v", width: 960, height: 960 },
      }),
    "ASSET_RECORD_CONFLICT",
    ASSET,
  );
  assert.equal(ledger.readGenerationRecord(ASSET).prompt, PROMPT);
});

test("reproduceGeneration 原样重跑：执行器收到同一提示词与参数，产出新 asset 且新记录参数一致", () => {
  const calls = [];
  const ledger = onlineLedger((input) => {
    calls.push(input);
    return {
      asset_id: "replay-0001-asset",
      file_path: "/domain-demo/video-creation/replay-0001.mp4",
    };
  });
  recordDemo(ledger);

  const result = ledger.reproduceGeneration(ASSET, { recorded_at: "2026-12-28T01:00:00Z" });
  assert.equal(result.ok, true);
  assert.equal(result.schema, SCHEMA);
  assert.equal(result.params_identical, true);

  // 执行器拿到的是记录里的原样提示词 + 参数（车道/尺寸），并带源产物回链。
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, PROMPT);
  assert.deepEqual(calls[0].params, { lane: "vaas-i2v", width: 960, height: 960 });
  assert.equal(calls[0].source_asset_id, ASSET);
  assert.equal(calls[0].original.asset_id, ASSET);

  // 新 asset 是新标识，不能复用原 asset_id。
  assert.equal(result.asset.asset_id, "replay-0001-asset");
  assert.equal(result.asset.file_path, "/domain-demo/video-creation/replay-0001.mp4");
  assert.notEqual(result.asset.asset_id, ASSET);

  // 新记录参数与原始逐字段一致，提示词一致，source_asset_id 回链原产物。
  assert.equal(result.record.asset_id, "replay-0001-asset");
  assert.equal(result.record.source_asset_id, ASSET);
  assert.equal(result.record.prompt, PROMPT);
  assert.deepEqual(result.record.params, { lane: "vaas-i2v", width: 960, height: 960 });
  assert.equal(result.record.record_id, "vcr-0002");
  assert.equal(result.record.recorded_at, "2026-12-28T01:00:00.000Z");

  // 原记录未被改写；两条记录并存，回读新产物拿到同一参数。
  assert.deepEqual(result.original, ledger.readGenerationRecord(ASSET));
  assert.equal(ledger.readGenerationRecord(ASSET).source_asset_id, null);
  const newRead = ledger.readGenerationRecord("replay-0001-asset");
  assert.deepEqual(newRead.params, ledger.readGenerationRecord(ASSET).params);
  assert.equal(ledger.listGenerationRecords().length, 2);
});

test("车道已下线时原样重跑明确报 LANE_UNAVAILABLE，不调用执行器、不产新 asset、不落记录", () => {
  let called = 0;
  const ledger = onlineLedger(() => {
    called += 1;
    return { asset_id: "should-not-exist", file_path: "/nope.mp4" };
  });
  recordDemo(ledger);
  ledger.setLaneStatus("vaas-i2v", LANE_STATUS.OFFLINE, { reason: "VAAS 图生视频车道维护下线" });
  assert.deepEqual(ledger.laneState("vaas-i2v"), {
    lane: "vaas-i2v",
    status: "offline",
    label: "已下线",
    available: false,
    reason: "VAAS 图生视频车道维护下线",
  });

  const error = expectError(
    () => ledger.reproduceGeneration(ASSET),
    "LANE_UNAVAILABLE",
    "车道「vaas-i2v」已下线",
  );
  assert.ok(error.message.includes("VAAS 图生视频车道维护下线"), `message must include reason: ${error.message}`);
  assert.equal(error.lane, "vaas-i2v");
  assert.equal(error.lane_status, "offline");
  assert.equal(error.reason, "VAAS 图生视频车道维护下线");
  assert.equal(error.asset_id, ASSET);
  assert.equal(called, 0);
  assert.equal(ledger.listGenerationRecords().length, 1);
  expectError(() => ledger.readGenerationRecord("should-not-exist"), "GENERATION_RECORD_NOT_FOUND");

  // 重新上线后可再重跑。
  ledger.setLaneStatus("vaas-i2v", LANE_STATUS.ONLINE);
  const ok = ledger.reproduceGeneration(ASSET);
  assert.equal(ok.ok, true);
  assert.equal(called, 1);
  assert.equal(ledger.listGenerationRecords().length, 2);
});

test("未登记车道 fail-closed：明确报 LANE_UNAVAILABLE（未登记），不调用执行器", () => {
  let called = 0;
  const ledger = new GenerationRecordLedger({
    producer: () => {
      called += 1;
      return { asset_id: "x", file_path: "/x.mp4" };
    },
    clock: () => T0,
  });
  recordDemo(ledger);
  const error = expectError(
    () => ledger.reproduceGeneration(ASSET),
    "LANE_UNAVAILABLE",
    "车道「vaas-i2v」不可用（未登记）",
  );
  assert.equal(error.lane_status, "unregistered");
  assert.equal(called, 0);
  assert.equal(ledger.listGenerationRecords().length, 1);
});

test("执行器异常 / lane_down / 缺产物 / 复用原 asset_id 均具名报错且不落假记录", () => {
  recordDemo(onlineLedger());

  const boom = onlineLedger(() => {
    throw new Error("上游 502");
  });
  recordDemo(boom);
  const failed = expectError(() => boom.reproduceGeneration(ASSET), "REPRODUCE_FAILED", "上游 502");
  assert.equal(failed.cause_code, null);
  assert.equal(boom.listGenerationRecords().length, 1);

  const laneDown = onlineLedger(() => {
    const err = new Error("VAAS lane_down: i2v 车道下线");
    err.category = "lane_down";
    throw err;
  });
  recordDemo(laneDown);
  const down = expectError(() => laneDown.reproduceGeneration(ASSET), "LANE_UNAVAILABLE", "已下线");
  assert.equal(down.lane, "vaas-i2v");
  assert.equal(down.cause_code, "lane_down");
  assert.equal(laneDown.listGenerationRecords().length, 1);

  const missing = onlineLedger(() => ({ asset_id: "", file_path: "" }));
  recordDemo(missing);
  expectError(() => missing.reproduceGeneration(ASSET), "REPRODUCE_FAILED", "缺少 asset_id 或 file_path");
  assert.equal(missing.listGenerationRecords().length, 1);

  const sameAsset = onlineLedger(() => ({ asset_id: ASSET, file_path: "/dup.mp4" }));
  recordDemo(sameAsset);
  expectError(() => sameAsset.reproduceGeneration(ASSET), "REPRODUCE_SAME_ASSET", ASSET);
  assert.equal(sameAsset.listGenerationRecords().length, 1);

  const noProducer = onlineLedger(null);
  recordDemo(noProducer);
  expectError(() => noProducer.reproduceGeneration(ASSET), "REPRODUCE_UNAVAILABLE", "producer");
  assert.equal(noProducer.listGenerationRecords().length, 1);

  expectError(() => boom.reproduceGeneration("ghost-asset"), "GENERATION_RECORD_NOT_FOUND", "ghost-asset");
});

test("setLaneStatus 拒绝非法状态与空车道名；错误 toJSON 携带具名字段", () => {
  const ledger = onlineLedger();
  expectError(() => ledger.setLaneStatus("", "online"), "MISSING_LANE");
  expectError(() => ledger.setLaneStatus("vaas-i2v", "paused"), "INVALID_LANE_STATUS", "online / offline");
  recordDemo(ledger);
  const error = expectError(() => ledger.reproduceGeneration(ASSET), "REPRODUCE_UNAVAILABLE");
  assert.deepEqual(error.toJSON(), {
    code: "REPRODUCE_UNAVAILABLE",
    message: error.message,
    asset_id: ASSET,
    lane: "vaas-i2v",
  });
});