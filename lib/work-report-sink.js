// Structured work reports: submit / query / aggregate. In-memory by default;
// callers can persist or project it into their own DB later without changing
// the producer contract.

import { randomUUID } from "node:crypto";

/** @param {{now?: () => string, newId?: () => string}} [opts] */
export function createWorkReportSink(opts = {}) {
  const now = opts.now ?? (() => new Date().toISOString());
  const newId = opts.newId ?? (() => `wr-${randomUUID()}`);
  const reports = [];

  return {
    async submit(input) {
      for (const field of ["reporter", "scope", "scopeId", "startedAt", "completedAt", "status"]) {
        if (input[field] === undefined || input[field] === null) throw new Error(`work report missing ${field}`);
      }
      const report = {
        ...input,
        reportId: input.reportId ?? newId(),
        artifacts: input.artifacts ?? [],
        metrics: input.metrics ?? {},
        memoryPagesCreated: input.memoryPagesCreated ?? [],
        knowledgeConceptsPublished: input.knowledgeConceptsPublished ?? [],
        handoffsCreated: input.handoffsCreated ?? [],
        notificationsSent: input.notificationsSent ?? [],
        errors: input.errors ?? [],
        nextSteps: input.nextSteps ?? [],
        indexedAt: now(),
      };
      reports.push(report);
      return {accepted: true, reportId: report.reportId, indexedAt: report.indexedAt};
    },

    async query(filter = {}) {
      return reports.filter((r) => Object.entries(filter).every(([key, value]) => r[key] === value));
    },

    async aggregate({byReporter = false, byScope = false} = {}) {
      const buckets = new Map();
      for (const r of reports) {
        const key = [byReporter ? r.reporter : "*", byScope ? r.scope : "*"].join("/");
        if (!buckets.has(key)) buckets.set(key, {key, count: 0, success: 0, failed: 0, memoryPages: 0, concepts: 0});
        const bucket = buckets.get(key);
        bucket.count += 1;
        if (r.status === "success") bucket.success += 1;
        if (r.status === "failed") bucket.failed += 1;
        bucket.memoryPages += r.memoryPagesCreated.length;
        bucket.concepts += r.knowledgeConceptsPublished.length;
      }
      return [...buckets.values()].map((b) => ({
        ...b,
        successRate: b.count ? b.success / b.count : 0,
      }));
    },
  };
}
