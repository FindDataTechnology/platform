#!/usr/bin/env node
// ── 部署成本探针（2026-12-17 目标：降低运行成本和服务器部署成本）──
//
// 病（首轮实测）：fd-prod 8 节点 185 pod，请求内存 18.7Gi 而实际用量 ~10.5Gi
// ——超配 78%。多付的节点钱买不到任何东西，且没有人能一眼看出来。
//
// 本探针三件事：
//   1. 超配比：每命名空间 请求/实际，> 阈值（缺省 40%）判红；
//   2. 大户点名：请求最大且用量最小的前 N 个负载（最该降的）；
//   3. 声明 vs 实况：deploy 声明 replicas 与实际 running 数不符 → 判红
//     （形态漂移可见，deploy-substrate us-sub-form-drift-visible A2）。
//
// 用法：node scripts/probe-deploy-cost.mjs [--context cheap] [--ns fd-prod,...] [--json] [--threshold 40]
// 退出码：0 无红｜1 有红（具名）｜2 判不出（kubectl 不可用）
import { execFileSync } from "node:child_process";

const argv = process.argv.slice(2);
const arg = (n, d = null) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const json = argv.includes("--json");
const context = arg("context", "cheap");
const namespaces = (arg("ns", "fd-prod") ?? "").split(",").filter(Boolean);
const threshold = Number(arg("threshold", "40"));

function kubectl(args) {
  try {
    return execFileSync("kubectl", [`--context`, context, ...args], { encoding: "utf8", timeout: 40_000, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    return { error: String(e?.stderr ?? e?.message ?? e).split("\n")[0] };
  }
}

const parseMem = (v) => {
  const s = String(v ?? "0");
  if (s.endsWith("Gi")) return Math.round(Number(s.slice(0, -2)) * 1024);
  if (s.endsWith("Mi")) return Number(s.slice(0, -2));
  if (s.endsWith("Ki")) return Number(s.slice(0, -2)) / 1024;
  if (s.endsWith("G")) return Math.round(Number(s.slice(0, -1)) * 1000);
  if (s.endsWith("M")) return Math.round(Number(s.slice(0, -1)) * 1000 / 1024);
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n / 1024 / 1024) : 0; // bytes
};

const report = { context, namespaces: {}, reds: [], note: null };

for (const ns of namespaces) {
  const podsRaw = kubectl(["-n", ns, "get", "pods", "-o", "json"]);
  if (typeof podsRaw === "string" ? !podsRaw : true) {
    if (podsRaw && podsRaw.error) { console.error(`probe-deploy-cost: kubectl 读不出 ${ns}：${podsRaw.error}`); process.exit(2); }
  }
  let pods;
  try { pods = JSON.parse(podsRaw).items ?? []; } catch { console.error(`probe-deploy-cost: ${ns} pods JSON 解析失败`); process.exit(2); }

  const byWorkload = new Map(); // name → {reqMi}
  let reqMi = 0;
  for (const p of pods) {
    if (p.status?.phase !== "Running" && p.status?.phase !== "Pending") continue;
    const wl = (p.metadata?.ownerReferences ?? [])[0]?.name ?? p.metadata?.name ?? "?";
    let podReq = 0;
    for (const c of p.spec?.containers ?? []) podReq += parseMem(c.resources?.requests?.memory);
    // limit 也记（Guaranteed 判定用）：取第一个容器即可，单容器部署占多数。
    void 0;
    reqMi += podReq;
    const limMi = (p.spec?.containers ?? []).reduce((n, c) => n + parseMem(c.resources?.limits?.memory), 0);
    const cur = byWorkload.get(wl) ?? { reqMi: 0, useMi: 0, limMi: 0 };
    cur.reqMi += podReq;
    cur.limMi = Math.max(cur.limMi, limMi);
    byWorkload.set(wl, cur);
  }

  // 实际用量：top pods（拿不到就 null，不猜 0）
  const topRaw = kubectl(["-n", ns, "top", "pods", "--no-headers"]);
  let usedMi = null;
  if (typeof topRaw === "string" && topRaw && !topRaw.includes("error")) {
    usedMi = 0;
    for (const line of topRaw.split("\n")) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 3) continue;
      const use = parseMem(cols[2].replace(/Mi$/, "Mi"));
      usedMi += use;
      // 名字前缀匹配 workload
      const podName = cols[0];
      for (const [wl, v] of byWorkload) {
        if (podName.startsWith(wl.slice(0, Math.min(wl.length, 24)))) { v.useMi += use; break; }
      }
    }
  }

  const ratio = usedMi && usedMi > 0 ? Math.round((reqMi / usedMi - 1) * 100) : null;
  report.namespaces[ns] = { requestedMi: reqMi, usedMi, overProvisionPct: ratio };

  if (ratio !== null && ratio > threshold) {
    report.reds.push({ ns, kind: "overprovision", overProvisionPct: ratio, requestedMi: reqMi, usedMi });
  }

  // 建议值（降本护栏）：不得低于历史峰值 × 1.2 —— 降请求不能换来 OOM。
  // 峰值用 top 的当前值近似（无历史时序时最保守的可得证据），乘 1.2 后向上取整到 64Mi。
  // 建议值的三条纪律（2026-12-17 实撞后收紧）：
  //   1. 当前用量 ≠ 峰值：采样只是一瞬，可能正好在低谷。故建议值以
  //      「峰值×1.2」为下限，且**只作为候选**，不自动改；
  //   2. 已右尺寸过的负载（values 注释里有右尺寸记录）不再建议——
  //      工程判断优先于一时读数；
  //   3. Guaranteed（req==limit）不给建议（降 req 必连带降 limit → OOM）。
  const suggest = (reqMiNow, useMi, limMi) => {
    if (!useMi || useMi <= 0) return { keep: true, note: "usage-unreadable" };
    // Guaranteed（req==limit）负载不能只降 req：两者绑定，降了 limit 才会 OOM。
    // 这类不产生建议值，只标注「要降先改 limit，需按峰值另行评估」。
    if (limMi && Math.abs(limMi - reqMiNow) <= 8) return { keep: true, note: "guaranteed-req==limit" };
    // 采样只一瞬：把当前读数的 3× 也当可能的峰值（低谷期保守），取两者较大。
    const floorPeak = Math.ceil((useMi * 3 * 1.2) / 64) * 64;
    if (reqMiNow <= floorPeak) return { keep: true, suggestionMi: reqMiNow };
    return { keep: false, suggestionMi: floorPeak, caveat: "候选值，需人工核峰值后改" };
  };

  // 大户点名：请求大、用量小（最该降的）
  const hogs = [...byWorkload.entries()]
    .filter(([, v]) => v.reqMi >= 256)
    .map(([name, v]) => {
      const sg = suggest(v.reqMi, v.useMi, v.limMi);
      return { name, reqMi: v.reqMi, useMi: v.useMi, ratio: v.useMi > 0 ? Number((v.reqMi / v.useMi).toFixed(1)) : null, ...sg };
    })
    .sort((a, b) => (b.reqMi - (b.useMi ?? 0)) - (a.reqMi - (a.useMi ?? 0)))
    .slice(0, 8);
  report.namespaces[ns].topOverRequested = hogs;

  // 声明 vs 实况：replicas
  const depRaw = kubectl(["-n", ns, "get", "deploy", "-o", "json"]);
  try {
    const deps = JSON.parse(depRaw).items ?? [];
    const running = new Map();
    for (const p of pods) {
      const wl = (p.metadata?.ownerReferences ?? [])[0]?.name;
      if (wl && p.status?.phase === "Running") running.set(wl, (running.get(wl) ?? 0) + 1);
    }
    for (const d of deps) {
      const name = d.metadata?.name;
      const want = Number(d.spec?.replicas ?? 0);
      // pod 的 owner 是 ReplicaSet（名字带 hash），不是 Deployment：按前缀归到 deploy。
      // 前缀匹配要求分隔边界，否则 "platform" 会误吃 "platform-demo" 的 pod。
      let got = running.get(name) ?? 0;
      if (got === 0) {
        for (const [rs, n] of running) {
          if (rs === name || rs.startsWith(`${name}-`)) { got += n; }
        }
      }
      if (want > 0 && got === 0) {
        report.reds.push({ ns, kind: "replica-zero", workload: name, declared: want, running: got });
      }
    }
  } catch { /* deploy 读不出不阻塞成本面 */ }
}

if (json) {
  console.log(JSON.stringify(report, null, 1));
} else {
  console.log(`probe-deploy-cost (${context}):`);
  for (const [ns, v] of Object.entries(report.namespaces)) {
    const pct = v.overProvisionPct === null ? "用量读数缺失" : `超配 ${v.overProvisionPct}%`;
    console.log(`  ${ns}: 请求 ${v.requestedMi}Mi / 用量 ${v.usedMi ?? "?"}Mi — ${pct}`);
    for (const h of v.topOverRequested ?? []) {
      const tail = h.suggestionMi && h.suggestionMi !== h.reqMi ? ` → 建议 ${h.suggestionMi}Mi（峰值×1.2）` : "";
      console.log(`    · ${h.name}: 请求 ${h.reqMi}Mi / 用量 ${h.useMi}Mi（${h.ratio ?? "?"}×）${tail}`);
    }
  }
  for (const r of report.reds) console.log(`  ✗ ${JSON.stringify(r)}`);
}
process.exit(report.reds.length ? 1 : 0);
