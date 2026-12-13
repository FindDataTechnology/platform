// Pure summary of a POST /api/knowledge/bulk report. Kept out of the component
// so the "which ids failed" logic is unit-tested without a React renderer.

export interface BulkReportLike {
  succeeded: number;
  failed: number;
  results: { id: string; ok: boolean }[];
}

export function summarizeBulkReport(report: BulkReportLike): {
  ok: number;
  failed: number;
  failedIds: string[];
} {
  const failedIds = report.results.filter((r) => !r.ok).map((r) => r.id);
  return { ok: report.succeeded, failed: report.failed, failedIds };
}
