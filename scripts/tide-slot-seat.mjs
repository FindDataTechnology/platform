// ── 槽位补员席位号分配 ───────────────────────────────────────────────────────
// 固定 18 席取自 TIDE_SLOT_ID 后缀 1..want。旧 supervisor 每次 refill 把 i
// 重置为 0，导致多批补员重复发 slot-p$$-1 / -2，看板按 seat 去重后把实际在跑
// 的 4 个 worker 折成 idle 席位（02:47 实测 18 进程只显示 14 working）。
// 这里按“当前已占用席位”选下一个空闲编号；纯函数可测，CLI 供
// tide-slot-supervisor.sh 每次补员前调用。

/**
 * @param {string[]} usedSlotIds 当前在跑 worker 的 TIDE_SLOT_ID
 * @param {{supervisorPid: number|string, want: number}} opts
 * @returns {string|null} 形如 slot-p28122-4；无空位返回 null
 */
export function nextFreeSlotId(usedSlotIds = [], { supervisorPid, want = 18 } = {}) {
  const used = new Set();
  for (const raw of Array.isArray(usedSlotIds) ? usedSlotIds : []) {
    const m = /-(\d+)\s*$/.exec(String(raw ?? "").trim());
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n >= 1 && n <= want) used.add(n);
  }
  for (let seat = 1; seat <= want; seat += 1) {
    if (!used.has(seat)) return `slot-p${supervisorPid}-${seat}`;
  }
  return null;
}

import { fileURLToPath } from "node:url";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const [pid, wantRaw, ...used] = process.argv.slice(2);
  const want = Number(wantRaw);
  if (!pid || !Number.isInteger(want) || want <= 0) {
    console.error("usage: tide-slot-seat.mjs <supervisor-pid> <want> [used-slot-id...]");
    process.exit(2);
  }
  const id = nextFreeSlotId(used, { supervisorPid: pid, want });
  if (id) process.stdout.write(id);
}