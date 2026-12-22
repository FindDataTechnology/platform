import test from "node:test";
import assert from "node:assert/strict";
import { nextFreeSlotId } from "./tide-slot-seat.mjs";

test("后续补员跳过已占用席位，不再重复发 slot-p<pid>-1", () => {
  assert.equal(nextFreeSlotId(["slot-p9-1", "slot-p9-2"], { supervisorPid: 9, want: 4 }), "slot-p9-3");
  assert.equal(nextFreeSlotId(["slot-p9-1", "slot-p9-2", "slot-p9-3"], { supervisorPid: 9, want: 4 }), "slot-p9-4");
  assert.equal(nextFreeSlotId(["slot-p9-1", "slot-p9-3", "slot-p9-4"], { supervisorPid: 9, want: 4 }), "slot-p9-2");
});

test("旧 supervisor 留下的席位也算占用，只填 1..want 内的空号", () => {
  assert.equal(nextFreeSlotId(["slot-p6843-7", "slot-p9-99", "bogus"], { supervisorPid: 9, want: 9 }), "slot-p9-1");
  assert.equal(nextFreeSlotId(
    ["slot-p1-1", "slot-p1-2", "slot-p1-3", "slot-p1-4", "slot-p1-5"],
    { supervisorPid: 9, want: 5 },
  ), null);
});

test("重复的已占用 id 不放大占用数：仍有空位返回空号", () => {
  assert.equal(nextFreeSlotId(["slot-p9-1", "slot-p9-1", "slot-p9-1"], { supervisorPid: 9, want: 3 }), "slot-p9-2");
});