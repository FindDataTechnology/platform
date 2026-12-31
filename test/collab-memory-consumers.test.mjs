// Consumer tests: context pack integration + facet collab-memory CLI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildContextPack, loadNarrativeContext, renderContextPackMarkdown } from "../lib/work-narrative-context.js";
import { entryToCitation } from "../lib/collab-memory.js";
import { writebackDigest } from "../lib/collab-memory-service.js";
import { collabMemoryMain } from "../facet/cli/collab-memory-commands.mjs";
import { makeFakeMemoryAdapters, makeFakeMemoryStore } from "./collab-memory-fakes.mjs";

const NOW = 1_800_000_000_000;

function narrative(id = "goal:g-mem") {
  return {
    narrativeId: id,
    kind: "goal",
    subjectId: id.replace(/^goal:/, ""),
    title: "目标：长期记忆与知识库",
    objective: "让上下文包检索本租户长期记忆与文档库",
    status: "active",
    phase: "local_converging",
    summary: "进行中 · 第 1 轮",
    nextAction: "写回并检索",
    evidence: [],
    metadata: {
      refs: [id],
      memoryCitations: ["memory:existing:1"],
      standards: [{ id: "std.arch", version: "3" }],
    },
    lastSeq: 1,
    updatedAt: NOW,
  };
}

const events = [
  {
    eventId: "ev-1",
    narrativeId: "goal:g-mem",
    seq: 1,
    kind: "progress",
    title: "完成写回",
    body: "",
    refs: ["memory:existing:1"],
    evidence: [{ kind: "knowledge", label: "设计", value: "knowledge:design:1" }],
    occurredAt: NOW - 1000,
  },
];

const entryFor = (target, digestId = "dig-1", tenant = "t1") => ({
  entryId: `entry:${tenant}:${target}:${digestId}`,
  tenantId: tenant,
  target,
  ref: `${target}:collab:${tenant}:${digestId}`,
  externalRef: target === "memory" ? "page:1" : `knowledge:collab:${tenant}:${digestId}`,
  digestId,
  narrativeId: "goal:g-mem",
  title: "长期记忆摘要",
  body: "完成写回与检索",
  metadata: { eventIds: ["ev-1"], standardVersions: ["std.arch@3"], asOf: new Date(NOW).toISOString() },
  asOf: NOW,
  asOfIso: new Date(NOW).toISOString(),
  status: "active",
});

test("buildContextPack merges extra memory/knowledge citations and renders explicit retrieval section", () => {
  const extra = [entryToCitation(entryFor("memory")), entryToCitation(entryFor("knowledge")), entryToCitation({ ...entryFor("memory", "dup"), ref: "memory:existing:1", title: "已有引用" })];
  const descriptor = {
    schema: "collab-memory-retrieval/1",
    tenantId: "t1",
    narrativeId: "goal:g-mem",
    query: "长期记忆",
    status: "degraded",
    degraded: true,
    available: true,
    reason: "role_token_missing",
    sources: { memory: { status: "unavailable", reason: "role_token_missing" }, knowledge: { status: "ok" } },
    counts: { memory: 2, knowledge: 1, total: 3 },
    refs: { memory: ["memory:collab:t1:dig-1", "memory:existing:1"], knowledge: ["knowledge:collab:t1:dig-1"] },
  };
  const pack = buildContextPack({
    narrative: narrative(),
    events,
    role: "worker",
    harness: "doubao-acp",
    tokenBudget: 2400,
    tenantId: "t1",
    extraCitations: extra,
    memoryRetrieval: descriptor,
  });
  const memRefs = pack.citations.memory.map((c) => c.ref);
  assert.equal(new Set(memRefs).size, memRefs.length, "memory citations deduped");
  assert.ok(memRefs.includes("memory:existing:1"));
  assert.ok(memRefs.includes("memory:collab:t1:dig-1"));
  assert.equal(pack.citations.memory.find((c) => c.ref === "memory:existing:1").title, "已有引用");
  assert.ok(pack.citations.knowledge.some((c) => c.ref === "knowledge:collab:t1:dig-1"));
  assert.ok(pack.citations.knowledge.some((c) => c.ref === "knowledge:design:1"));
  assert.equal(pack.memoryRetrieval.status, "degraded");
  assert.equal(pack.memoryRetrieval.degraded, true);
  assert.ok(pack.evidenceEventIds.includes("ev-1"));
  const md = renderContextPackMarkdown(pack);
  assert.match(md, /## 长期记忆与知识检索/);
  assert.match(md, /检索 degraded/);
  assert.match(md, /memory=unavailable\(role_token_missing\)/);
  assert.match(md, /knowledge=ok/);
  assert.match(md, /memory:collab:t1:dig-1/);
  assert.match(md, /knowledge:collab:t1:dig-1/);

  const tight = buildContextPack({
    narrative: narrative(),
    events,
    role: "worker",
    harness: "doubao-acp",
    tokenBudget: 420,
    tenantId: "t1",
    extraCitations: extra,
    memoryRetrieval: descriptor,
  });
  assert.equal(tight.memoryRetrieval.counts.memory, tight.citations.memory.length, "descriptor memory count matches trimmed pack");
  assert.equal(tight.memoryRetrieval.counts.knowledge, tight.citations.knowledge.length, "descriptor knowledge count matches trimmed pack");
  assert.deepEqual(tight.memoryRetrieval.refs.memory, tight.citations.memory.map((c) => c.ref));
  assert.deepEqual(tight.memoryRetrieval.refs.knowledge, tight.citations.knowledge.map((c) => c.ref));

  const plain = buildContextPack({ narrative: narrative(), events, role: "worker", tokenBudget: 2400 });
  assert.equal(plain.memoryRetrieval, undefined);
  assert.ok(!renderContextPackMarkdown(plain).includes("## 长期记忆与知识检索"));
});

test("loadNarrativeContext retrieves tenant-scoped citations, logs audit, and shows explicit degraded/unavailable", async () => {
  const memoryStore = makeFakeMemoryStore();
  const state = { writes: [], failMemory: false, failHealth: null };
  const adapters = makeFakeMemoryAdapters(state);
  const nar = narrative();
  const narrativeStore = {
    async getNarrative(id) { return id === nar.narrativeId ? nar : null; },
    async listEvents() { return events; },
  };
  await writebackDigest({
    store: memoryStore,
    digest: { digestId: "dig-ctx", narrativeId: nar.narrativeId, title: "上下文摘要", text: "# 上下文摘要\n\n- 本租户长期记忆", eventIds: ["ev-1"], standardVersions: ["std.arch@3"], asOf: NOW },
    tenantId: "t1",
    actor: "agent-a",
    adapters,
    now: NOW,
  });
  const baseline = await loadNarrativeContext({ store: narrativeStore, narrativeId: nar.narrativeId, tenantId: "t1" });
  assert.equal(baseline.pack.memoryRetrieval, undefined);

  const ok = await loadNarrativeContext({
    store: narrativeStore,
    narrativeId: nar.narrativeId,
    tenantId: "t1",
    withMemoryRetrieval: true,
    memoryStore,
    memoryAdapters: adapters,
    memoryActor: "agent-a",
    profileId: "ops-concise",
    profileVersion: "v2",
  });
  assert.equal(ok.pack.memoryRetrieval.status, "ok");
  assert.equal(ok.pack.memoryRetrieval.degraded, false);
  assert.ok(ok.pack.memoryRetrieval.refs.memory.includes("memory:collab:t1:dig-ctx"));
  assert.ok(ok.pack.memoryRetrieval.refs.knowledge.includes("knowledge:collab:t1:dig-ctx"));
  assert.ok(ok.pack.citations.memory.some((c) => c.ref === "memory:collab:t1:dig-ctx" && c.tenantId === "t1" && c.digestId === "dig-ctx"));
  assert.ok(ok.pack.citations.knowledge.some((c) => c.ref === "knowledge:collab:t1:dig-ctx"));
  assert.match(ok.markdown, /## 长期记忆与知识检索/);
  assert.match(ok.markdown, /检索 ok/);
  assert.match(ok.markdown, /memory:collab:t1:dig-ctx/);
  assert.equal(memoryStore.retrievals.length, 1);
  assert.equal(memoryStore.retrievals[0].tenantId, "t1");
  assert.equal(memoryStore.retrievals[0].actor, "agent-a");
  assert.equal(memoryStore.retrievals[0].profileId, "ops-concise");
  assert.equal(memoryStore.retrievals[0].profileVersion, "v2");
  assert.equal(memoryStore.retrievals[0].narrativeId, nar.narrativeId);
  assert.equal(memoryStore.retrievals[0].status, "ok");

  // Cross-tenant context pack on the same narrativeId must not return t1 entries.
  const cross = await loadNarrativeContext({
    store: narrativeStore,
    narrativeId: nar.narrativeId,
    tenantId: "t2",
    withMemoryRetrieval: true,
    memoryStore,
    memoryAdapters: adapters,
    memoryActor: "agent-b",
  });
  assert.ok(!cross.pack.citations.memory.some((c) => c.ref.includes("collab:t1:")));
  assert.ok(!cross.pack.citations.knowledge.some((c) => c.ref.includes("collab:t1:")));
  assert.ok(!JSON.stringify(cross.pack.citations).includes("dig-ctx"));
  assert.equal(cross.pack.memoryRetrieval.refs.memory.length, 0);
  assert.equal(memoryStore.retrievals[0].tenantId, "t1", "t1 audit unchanged");
  assert.ok(memoryStore.retrievals.some((r) => r.tenantId === "t2" && r.actor === "agent-b"));

  // Adapters unavailable + indexed entries → degraded, local indexed citations still returned.
  state.failHealth = "both";
  const degraded = await loadNarrativeContext({
    store: narrativeStore,
    narrativeId: nar.narrativeId,
    tenantId: "t1",
    withMemoryRetrieval: true,
    memoryStore,
    memoryAdapters: adapters,
    memoryActor: "agent-a",
  });
  assert.equal(degraded.pack.memoryRetrieval.status, "degraded");
  assert.equal(degraded.pack.memoryRetrieval.degraded, true);
  assert.equal(degraded.pack.memoryRetrieval.sources.memory.status, "unavailable");
  assert.equal(degraded.pack.memoryRetrieval.sources.knowledge.status, "unavailable");
  assert.ok(degraded.pack.citations.memory.some((c) => c.ref === "memory:collab:t1:dig-ctx"));
  assert.match(degraded.markdown, /检索 degraded/);
  assert.match(degraded.markdown, /degraded=true/);

  // Memory store unavailable: explicit unavailable reason, never throws, never fabricates.
  const noStore = await loadNarrativeContext({
    store: narrativeStore,
    narrativeId: nar.narrativeId,
    tenantId: "t1",
    withMemoryRetrieval: true,
    memoryStore: null,
    memoryAdapters: adapters,
  });
  assert.equal(noStore.pack.memoryRetrieval.status, "unavailable");
  assert.equal(noStore.pack.memoryRetrieval.available, false);
  assert.equal(noStore.pack.memoryRetrieval.reason, "memory_store_unavailable");
  assert.ok(!noStore.pack.citations.memory.some((c) => c.ref.includes("collab:t1:")));
  assert.match(noStore.markdown, /检索 unavailable/);
  assert.match(noStore.markdown, /memory_store_unavailable/);
});

test("facet collab-memory CLI: writeback/list/search/retrievals/stats/retry + errors", async () => {
  const store = makeFakeMemoryStore();
  const state = { writes: [], failMemory: false, failHealth: null };
  const adapters = makeFakeMemoryAdapters(state);
  const nar = narrative("goal:g-cli");
  const narrativeStore = {
    async getNarrative(id) { return id === nar.narrativeId ? nar : null; },
    async listEvents() { return events; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "collab-memory-cli-"));
  try {
    const digestFile = path.join(dir, "digest.json");
    const digest = {
      digestId: "dig-cli-1",
      narrativeId: nar.narrativeId,
      title: "CLI 摘要",
      text: "# CLI 摘要\n\n- 从文件回写",
      eventIds: ["ev-1"],
      standardVersions: ["std.arch@3"],
      asOf: NOW,
    };
    fs.writeFileSync(digestFile, JSON.stringify(digest));

    const run = async (argv) => {
      const logs = [];
      const errs = [];
      const code = await collabMemoryMain(argv, {
        store,
        narrativeStore,
        adapters,
        log: (l) => logs.push(l),
        error: (l) => errs.push(l),
      });
      return { code, logs, errs, json: logs[0] && !logs[0].startsWith("usage") ? JSON.parse(logs[0]) : null };
    };

    const wb = await run(["writeback", "--digest-file", digestFile, "--tenant", "t1", "--actor", "agent-cli"]);
    assert.equal(wb.code, 0);
    assert.equal(wb.json.ok, true);
    assert.equal(wb.json.command, "writeback");
    assert.equal(wb.json.status, "succeeded");
    assert.equal(wb.json.tenantId, "t1");
    assert.equal(wb.json.digestId, "dig-cli-1");
    assert.equal(wb.json.metadata.narrativeId, nar.narrativeId);
    assert.deepEqual(wb.json.metadata.eventIds, ["ev-1"]);
    assert.ok(wb.json.results.every((r) => r.status === "succeeded"));

    const dup = await run(["writeback", "--digest-file", digestFile, "--tenant", "t1"]);
    assert.equal(dup.code, 0);
    assert.ok(dup.json.results.every((r) => r.duplicate === true));

    const fromNar = await run(["writeback", "--narrative-id", nar.narrativeId, "--tenant", "t1", "--to", String(NOW)]);
    assert.equal(fromNar.code, 0);
    assert.equal(fromNar.json.status, "succeeded");
    assert.deepEqual(fromNar.json.metadata.standardVersions, ["std.arch@3"]);

    const list = await run(["list", "--tenant", "t1", "--digest-id", "dig-cli-1"]);
    assert.equal(list.code, 0);
    assert.equal(list.json.total, 2);
    assert.ok(list.json.jobs.every((j) => j.status === "succeeded"));

    const search = await run(["search", "CLI 摘要", "--tenant", "t1", "--narrative-id", nar.narrativeId]);
    assert.equal(search.code, 0);
    assert.equal(search.json.descriptor.status, "ok");
    const activeDigestId = fromNar.json.digestId;
    assert.ok(search.json.citations.some((c) => c.kind === "memory" && c.digestId === activeDigestId && c.ref === `memory:collab:t1:${activeDigestId}`));
    assert.ok(search.json.citations.every((c) => c.tenantId === "t1"));
    assert.equal(search.json.descriptor.audited, true);

    const retrievals = await run(["retrievals", "--tenant", "t1", "--narrative-id", nar.narrativeId]);
    assert.equal(retrievals.code, 0);
    assert.ok(retrievals.json.total >= 1);
    assert.ok(retrievals.json.retrievals.some((r) => r.status === "ok" && r.actor === "owner@local"));

    const stats = await run(["stats", "--tenant", "t1"]);
    assert.equal(stats.code, 0);
    assert.equal(stats.json.tenantId, "t1");
    assert.ok(stats.json.entries.total >= 4);
    assert.ok(stats.json.jobs.succeeded >= 4);

    // Failure + retry via CLI.
    state.failMemory = true;
    const failDigestFile = path.join(dir, "digest-fail.json");
    fs.writeFileSync(failDigestFile, JSON.stringify({ ...digest, digestId: "dig-cli-fail", text: "# CLI 失败重试\n\n- 失败后重试" }));
    const failed = await run(["writeback", "--digest-file", failDigestFile, "--tenant", "t1"]);
    assert.equal(failed.code, 0);
    assert.equal(failed.json.status, "partial");
    assert.equal(failed.json.retriable, true);
    state.failMemory = false;
    const retried = await run(["retry", "dig-cli-fail", "--tenant", "t1"]);
    assert.equal(retried.code, 0);
    assert.equal(retried.json.status, "succeeded");
    assert.equal(retried.json.results.length, 1);
    assert.equal(retried.json.results[0].target, "memory");

    const ud = await run(["bogus"]);
    assert.equal(ud.code, 2);
    assert.ok(ud.errs[0].includes("COLLAB_MEMORY_INVALID"));
    const noFile = await run(["writeback", "--tenant", "t1"]);
    assert.equal(noFile.code, 2);
    assert.ok(noFile.errs[0].includes("COLLAB_MEMORY_INVALID"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});