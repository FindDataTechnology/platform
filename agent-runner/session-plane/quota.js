// 配额、回压、镜像回收护栏：多租户下「不让一个用户拖垮所有人」的那一层。
//
// 设计 v2 §5.5：超限必须显式拒绝并可解释，不许排队到超时；image-gc 必须感知 Pending pod，
// 否则会重演「拉镜像期间被回收 → ErrImagePull → 0 副本 38 分钟」那次事故。

export const QUOTA_REASONS = ["concurrent-limit", "cpu-seconds-exhausted", "disk-limit", "cluster-capacity"];

export function decideAdmission({
  limits = { maxConcurrent: 3, cpuSecondsPerDay: 7200, diskGiB: 20 },
  usage = { activeSessions: 0, cpuSecondsToday: 0, diskGiB: 0 },
  request = { cpuSecondsEstimate: 60, diskGiBEstimate: 1 },
} = {}) {
  if (usage.activeSessions >= limits.maxConcurrent) {
    return { admit: false, reason: "concurrent-limit", detail: `并发会话 ${usage.activeSessions}/${limits.maxConcurrent}` };
  }
  if (usage.cpuSecondsToday + request.cpuSecondsEstimate > limits.cpuSecondsPerDay) {
    return {
      admit: false,
      reason: "cpu-seconds-exhausted",
      detail: `今日 CPU·秒 ${usage.cpuSecondsToday}+${request.cpuSecondsEstimate} > ${limits.cpuSecondsPerDay}`,
    };
  }
  if (usage.diskGiB + request.diskGiBEstimate > limits.diskGiB) {
    return { admit: false, reason: "disk-limit", detail: `磁盘 ${usage.diskGiB}+${request.diskGiBEstimate}GiB > ${limits.diskGiB}GiB` };
  }
  return { admit: true, remaining: { sessions: limits.maxConcurrent - usage.activeSessions } };
}

// 镜像回收护栏。返回 {reclaim, reason}，理由必须能直接给运维看。
export function shouldReclaimImage({
  pendingPods = 0,
  leaseMinAgeSec = 0,
  pullWorstCaseSec = 0,
  inUse = false,
  pullWorstCaseGuard = 1.5,
} = {}) {
  if (pendingPods > 0) return { reclaim: false, reason: "pending-pod", detail: `${pendingPods} 个 pod 在等镜像，回收会把它钉死在 ErrImagePull` };
  if (inUse) return { reclaim: false, reason: "in-use" };
  const need = Math.ceil(pullWorstCaseSec * pullWorstCaseGuard);
  if (leaseMinAgeSec < need) {
    return {
      reclaim: false,
      reason: "lease-too-short",
      detail: `LEASE_MIN_AGE=${leaseMinAgeSec}s < 最坏拉取 ${pullWorstCaseSec}s×${pullWorstCaseGuard}=${need}s（这个不等式反了就会边拉边回收）`,
      minRequiredSec: need,
    };
  }
  return { reclaim: true, reason: "ok", minRequiredSec: need };
}
