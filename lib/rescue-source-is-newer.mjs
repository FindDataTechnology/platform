// 前进性保护（2026-12-17 stale lane 整份回退事故）：
// rescue 闸的「缺导出 → 整份换掉」必须在源分支对该文件的最后改动严格晚于
// gitee/main 时才执行——实测一次旧版盖新版，scripts/tide-run-backlog.mjs
// 被回退 2908 行（写面探针接线全删）。同刻或更老、读不到，一律不覆盖。
export function sourceIsNewer(file, src, { timeOf }) {
  return timeOf(src) > timeOf("gitee/main");
}
