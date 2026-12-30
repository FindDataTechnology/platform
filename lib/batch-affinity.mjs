// 批的领域亲和（2026-12-17 用户：「rework 的领域合并其实很重要」）。
//
// 存量 change 大多没有 stories 声明（早于强制），领域标签不存在；但白名单
// 文件路径本身就带领域信号——改 lib/ci-tiering 的和改 lib/mattermost-notify
// 的不是一个问题域。本模块把「文件路径 → 领域族」做成可注入的纯函数：
//   · affinityOf(files) → 排序后的族集合（同族 = 可同批）；
//   · compatible(a, b) → 两批的族集合相交或任一为空（空=未知，不拦）。
// 族表刻意小而可读，未知前缀归 "core"——宁可并错也不因未知把能并的拆散。
const FAMILIES = [
  [/^fd-payments\/|^gateway\/|^server\/turn-pricing|^server\/sub2api-|^lib\/sub2api-|^packs\/host-settle|^openspec\/changes\/(add-payment|.*payment|.*billing)/, "payments"],
  [/^lib\/ci-tier|^scripts\/tide-ci-reader|^scripts\/test-tide-ci|^openspec\/changes\/tide-ci-/, "tide-ci"],
  [/^lib\/wave-ledger|^lib\/tide-|^scripts\/tide-drive|^scripts\/tide-run-backlog|^scripts\/tide\.mjs|^server\/tide-|^openspec\/changes\/tide-/, "tide-core"],
  [/^lib\/mattermost|^lib\/wire-|^openspec\/changes\/wire-/, "wire"],
  [/^facet\/|^packs\/|^openspec\/changes\/facet-/, "facet"],
  [/^fd-infra-deploy|^\.github\/workflows|^Dockerfile|^openspec\/changes\/(deploy|platform|edge)-/, "deploy"],
  [/^product-blueprints\/|^scripts\/test-.*-stories|^openspec\/changes\/.*-story-evidence/, "blueprint"],
  [/^app\/|^miniapp\/|^\.github\/workflows\/app-|^\.github\/workflows\/miniapp-/, "mobile"],
  [/^docs\/|^resources\//, "docs"],
];

/** 文件列表 → 领域族集合（排序去重；未知前缀归 core）。 */
export function affinityOf(files = []) {
  const out = new Set();
  for (const f of Array.isArray(files) ? files : []) {
    const s = String(f ?? "").trim();
    if (!s) continue;
    const hit = FAMILIES.find(([re]) => re.test(s));
    out.add(hit ? hit[1] : "core");
  }
  return [...out].sort();
}

/**
 * 两个族集合是否亲和：**真实族**（非 core）相交，或任一方没有真实族（未知不拦）。
 * 2026-12-17 实测：存量 change 的白名单混着几百条垃圾路径（tmp/…、Users/…），
 * 全落 core；若把 core 当普通族，任何两个 change 都"相交"——领域合并就失效了。
 * core 因此只作兜底标签，不参与相容判定。
 */
export function affinityCompatible(a = [], b = []) {
  const real = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => x && x !== "core");
  const A = real(a);
  const B = real(b);
  if (A.length === 0 || B.length === 0) return true;
  return A.some((x) => B.includes(x));
}
