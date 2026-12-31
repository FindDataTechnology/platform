// ── image-gc 护栏（execution-plane-decoupling 7.2）─────────────────────────────
//
// 7.1 的 shouldReclaimImage 只回答「现在能不能回收」这一个全局判断（有没有 Pending、
// 租约最小年龄够不够）。节点上真正的 GC 还要回答「哪些镜像能删」：工作负载引用的镜像
// 和正在被会话租约引用的镜像必须钉住，任何一项探测失败都按保守跳过处理（宁可少删，不删错）。
//
// decideImageGc() 把两件事合成一个可解释的决定：
//   - action: "reclaim" | "skip"，exitCode: 0 | 3（3 = 守卫说不，不删任何东西）
//   - reclaimable: 候选镜像里不在钉住集中的那些（guard CLI 的 --reclaimable-out 就是它）
// 这里只做纯计算，不碰 kubectl / crictl / 文件系统；CLI 在 scripts/image-gc-guard.mjs。

import { shouldReclaimImage } from "./quota.js";

export const IMAGE_GC_GUARD_SCHEMA = "image-gc-guard/1";
export const IMAGE_GC_EXIT = { RECLAIM: 0, SKIP: 3, USAGE: 2 };

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list ?? []) {
    const v = String(raw ?? "").trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** 逗号/换行/空白分隔的引用清单 → 去重数组（CLI 参数与文件行共用）。 */
export function splitImageRefs(input) {
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const part of list) {
    for (const s of String(part ?? "").split(/[\s,]+/)) {
      if (s) out.push(s);
    }
  }
  return uniqueStrings(out);
}

/** 从 kubectl get ... -o json 的任意对象里递归收集所有 image 字段（含 Job/CronJob 模板、initContainers）。 */
export function extractImagesFromK8sJson(doc) {
  const seen = [];
  const walk = (o) => {
    if (Array.isArray(o)) {
      for (const v of o) walk(v);
      return;
    }
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (k === "image" && typeof v === "string" && v.trim()) seen.push(v.trim());
      else walk(v);
    }
  };
  walk(doc);
  return uniqueStrings(seen);
}

/** crictl images -o json → 候选引用（优先 repoDigests，没有 digest 才用 repoTags；跳过 <none>）。 */
export function parseCrictlImages(doc) {
  const out = [];
  for (const img of doc?.images ?? []) {
    const digests = Array.isArray(img?.repoDigests) ? img.repoDigests.filter((d) => typeof d === "string" && d && !d.includes(":<none>")) : [];
    const tags = Array.isArray(img?.repoTags) ? img.repoTags.filter((t) => typeof t === "string" && t && !t.endsWith(":<none>") && t !== "<none>") : [];
    const refs = digests.length ? digests : tags;
    for (const r of refs) out.push(r);
  }
  return uniqueStrings(out);
}

export function decideImageGc({
  pendingPods = 0,
  pendingUnknown = false,
  pinnedUnknown = false,
  candidatesUnknown = false,
  leaseMinAgeSec = 0,
  pullWorstCaseSec = 0,
  pullWorstCaseGuard = 1.5,
  inUse = [],
  candidates = [],
} = {}) {
  const keep = uniqueStrings(inUse);
  const cand = uniqueStrings(candidates);
  const base = { schema: IMAGE_GC_GUARD_SCHEMA, keep, candidates: cand.length };

  if (pendingUnknown) {
    return { ...base, action: "skip", exitCode: IMAGE_GC_EXIT.SKIP, decision: { reclaim: false, reason: "pending-unknown", detail: "查不到 Pending pod 状态，按有 Pending 保守跳过" }, reclaimable: [] };
  }
  if (pinnedUnknown) {
    return { ...base, action: "skip", exitCode: IMAGE_GC_EXIT.SKIP, decision: { reclaim: false, reason: "pinned-unknown", detail: "算不出钉住集（工作负载镜像读不到或为空），保守跳过：宁可少删，不删错" }, reclaimable: [] };
  }
  if (candidatesUnknown) {
    return { ...base, action: "skip", exitCode: IMAGE_GC_EXIT.SKIP, decision: { reclaim: false, reason: "candidates-unknown", detail: "crictl images 读不到，不知道节点上有哪些镜像，跳过" }, reclaimable: [] };
  }

  // 7.1 内核：只有这一个判断入口（pending 感知 + LEASE_MIN_AGE 不等式）；inUse 在这里按
  // 「钉住集」逐镜像过滤，而不是一刀切整轮不回收。
  const decision = shouldReclaimImage({
    pendingPods: Number(pendingPods) || 0,
    leaseMinAgeSec: Number(leaseMinAgeSec) || 0,
    pullWorstCaseSec: Number(pullWorstCaseSec) || 0,
    inUse: false,
    pullWorstCaseGuard: Number(pullWorstCaseGuard) || 1.5,
  });
  if (!decision.reclaim) {
    return { ...base, action: "skip", exitCode: IMAGE_GC_EXIT.SKIP, decision, reclaimable: [] };
  }
  const keepSet = new Set(keep);
  const reclaimable = cand.filter((c) => !keepSet.has(c));
  if (!reclaimable.length) {
    return {
      ...base,
      action: "skip",
      exitCode: IMAGE_GC_EXIT.SKIP,
      decision: {
        ...decision,
        reclaim: false,
        reason: cand.length ? "all-in-use" : "nothing-to-reclaim",
        detail: cand.length ? `${cand.length} 个候选镜像全部在钉住集里` : "节点上没有候选镜像",
      },
      reclaimable: [],
    };
  }
  return { ...base, action: "reclaim", exitCode: IMAGE_GC_EXIT.RECLAIM, decision, reclaimable };
}
