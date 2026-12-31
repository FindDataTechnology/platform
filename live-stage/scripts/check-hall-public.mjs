// 入场地址公开可达性判定（S-live-hall-public-join）
// 读出当前公开基址（--base 或 HALL_BASE / hall-config.json），判定外网手机能否扫码进场：
//   PUBLIC_ENTRY ACHIEVED      exit 0 —— 公网地址
//   PUBLIC_ENTRY NOT_ACHIEVED  exit 1 —— tailscale / 私网 / 回环 / 局域网主机名（A2 判未达成，应当红）
//   PUBLIC_ENTRY UNKNOWN       exit 2 —— 缺基址 / 读配置失败 / 用法错
import { resolveHallBase, classifyHallBase } from "../server/hall.mjs";

const args = process.argv.slice(2);
const usage = "用法: node live-stage/scripts/check-hall-public.mjs [--base <公开入场基址>] [--json]";
let base = "";
let from = "";
if (args[0] === "--base") {
  base = String(args[1] || "").trim();
  from = "--base";
  if (!base) { console.error(usage); process.exit(2); }
} else if (args.length && args[0] !== "--json") {
  console.error(usage);
  process.exit(2);
} else {
  try {
    base = resolveHallBase();
    from = "HALL_BASE/hall-config.json";
  } catch (e) {
    console.error("PUBLIC_ENTRY UNKNOWN: " + e.message);
    process.exit(2);
  }
}

const r = classifyHallBase(base);
if (args.includes("--json")) {
  console.log(JSON.stringify({ base, from, ...r }, null, 2));
} else if (r.publicReachable) {
  console.log("PUBLIC_ENTRY ACHIEVED " + base + " (" + r.kind + " — " + r.reason + "; from " + from + ")");
} else {
  console.log("PUBLIC_ENTRY NOT_ACHIEVED " + base + " :: " + r.kind + " — " + r.reason + " (S-live-hall-public-join A2 判未达成)");
}
process.exit(r.publicReachable ? 0 : 1);
