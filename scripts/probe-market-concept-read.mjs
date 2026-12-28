#!/usr/bin/env node
// Probe the read-only market-public MCP face for the verified-concept value
// read story (us-mkt-verified-value-read) and write a dated raw receipt.
//
// Usage:
//   node scripts/probe-market-concept-read.mjs --snapshot <receipt.json>
//   node scripts/probe-market-concept-read.mjs --from <receipt.json>
//
// Token resolution (never printed): MARKET_PUBLIC_MCP_TOKEN, then the local
// CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKET_PUBLIC_MCP_URL or the gateway's market-public route.
//
// Only read-only tools are called: tools/list, list_concepts, list_entities,
// read, read_series (fill_gaps is never set true; fetch/bind tools never called).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MARKET_PUBLIC_URL,
  READ_SCHEMA,
  READ_TOOLS,
  RECEIPT_SCHEMA,
  SERIES_SCHEMA,
  buildSeriesView,
  createMarketPublicClient,
  fetchConceptCatalog,
  flattenEntityRows,
  normalizeConcept,
  readMarketSeries,
  readMarketValue,
} from "../lib/market-concept-read.js";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};

function localRegistryKey() {
  try {
    const file = path.join(os.homedir(), ".facet", "credentials.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof doc?.key === "string" && doc.key.trim() ? doc.key.trim() : null;
  } catch {
    return null;
  }
}

async function probeCall(fn) {
  try {
    return { ok: true, result: await fn() };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 500), ...(err?.code ? { code: String(err.code) } : {}) };
  }
}

function normalizeSectionRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id ?? r.entity_id ?? null,
    entity_type: r.entity_type ?? null,
    code: r.code ?? null,
    name_en: r.name_en ?? null,
    name_zh: r.name_zh ?? r.name ?? null,
    anchors: Array.isArray(r.anchors) ? r.anchors : [],
  }));
}

async function captureDirectorySections(client, entityTypes) {
  const sections = [];
  for (const entityType of entityTypes) {
    const rows = [];
    let total = null;
    let offset = 0;
    let error = null;
    while (rows.length < 500) {
      try {
        const page = await client.callTool("list_entities", { entity_type: entityType, limit: 100, offset });
        const pageRows = Array.isArray(page?.rows) ? page.rows : [];
        if (Number.isFinite(Number(page?.total_count))) total = Number(page.total_count);
        rows.push(...pageRows);
        offset += pageRows.length;
        if (pageRows.length < 100) break;
        if (total != null && offset >= total) break;
      } catch (err) {
        error = String(err?.message || err).slice(0, 300);
        break;
      }
    }
    sections.push({
      entity_type: entityType,
      total_count: total,
      rows_count: rows.length,
      rows: normalizeSectionRows(rows),
      ...(error ? { error } : {}),
    });
  }
  return sections;
}

function replayClient(expectedTool, result, calls = null) {
  return {
    async callTool(tool, args) {
      if (calls) calls.push({ tool, args });
      if (tool !== expectedTool) throw new Error(`unexpected upstream tool ${tool} (expected ${expectedTool})`);
      return result;
    },
  };
}

function forbidClient(counter) {
  return {
    async callTool(tool) {
      counter.calls += 1;
      const err = new Error(`upstream must not be called for a gated read (tool=${tool})`);
      err.code = "UPSTREAM_CALLED_UNEXPECTEDLY";
      throw err;
    },
  };
}

function buildDiscrepancies({ concepts, probes, rawSeries, tools }) {
  const discrepancies = [];
  const deprecatedCount = concepts.filter((c) => c.deprecated === true).length;
  if (deprecatedCount === 0) {
    discrepancies.push({
      id: "deprecated_concepts_absent_live",
      note: "live list_concepts has 0 deprecated concepts at capture time; the deprecated rejection path is covered by a local synthetic fixture (wrapper_probes.read_deprecated_fixture) and unit tests, not fabricated live",
    });
  }
  if (rawSeries && typeof rawSeries === "object") {
    const keys = Object.keys(rawSeries);
    if ("coverage" in rawSeries || "degraded" in rawSeries || "note" in rawSeries) {
      discrepancies.push({
        id: "read_series_coverage_fields_added",
        note: "live read_series carries coverage/degraded/note beyond the 2026-09-27 shape; the wrapper expands coverage.missing into derived missing_dates and still derives source switches itself",
      });
    }
    const sources = [...new Set((rawSeries.points ?? []).map((p) => p.source_used).filter(Boolean))];
    if (sources.length <= 1) {
      discrepancies.push({
        id: "source_switch_not_observed_live",
        note: `sample window has a single source (${sources.join(",") || "none"}) so no live source switch was observed; multi-source switch detection is covered by a synthetic fixture in the story check and unit tests (marked derived)`,
      });
    }
    const pointKeys = new Set((rawSeries.points ?? []).flatMap((p) => Object.keys(p)));
    if (![...pointKeys].some((k) => /switch/i.test(k))) {
      discrepancies.push({
        id: "source_switch_field_absent_upstream",
        note: "read_series points carry no explicit source-switch field; source_switches is derived by this layer (source_switches_derived:true)",
      });
    }
    if (keys.length) {
      discrepancies.push({
        id: "read_series_measured_keys",
        note: `read_series top-level keys at capture: ${keys.join(",")}`,
      });
    }
  }
  const readRows = Array.isArray(probes?.read_verified?.result) ? probes.read_verified.result : [];
  const hasValue = readRows.some((r) => r && r.value != null);
  const gapRow = readRows.find((r) => r && r.value == null);
  if (hasValue && gapRow && /no confirmed binding/i.test(String(gapRow.detail ?? ""))) {
    discrepancies.push({
      id: "read_gap_detail_misleading",
      note: "gap row detail says no confirmed binding while the same read batch returned a value row for the same concept; the wrapper keeps value=null dates as missing and never estimates or rewrites bindings",
    });
  }
  if (probes?.read_code_string?.ok === false && /invalid input syntax for type integer/i.test(String(probes.read_code_string.error ?? ""))) {
    discrepancies.push({
      id: "read_non_numeric_concept_id_sql_error",
      note: "passing a concept code string as concept_id reaches an upstream SQL cast error; the wrapper resolves codes against list_concepts first and never passes unknown strings upstream",
    });
  }
  if (tools?.read?.input_schema && !tools.read.input_schema.properties?.dates) {
    discrepancies.push({ id: "read_schema_dates_missing", note: "read inputSchema did not list dates" });
  }
  return discrepancies;
}

export async function captureConceptReadReceipt({ client, endpoint = null, now = () => new Date() } = {}) {
  if (!client) throw new Error("captureConceptReadReceipt requires an MCP client");
  const descriptors = await client.listTools();
  const toolNames = descriptors.map((t) => t?.name).filter(Boolean).sort();
  const tools = {};
  for (const name of READ_TOOLS) {
    const d = descriptors.find((t) => t?.name === name);
    if (d) {
      tools[name] = {
        name,
        description: d.description ?? null,
        input_schema: d.inputSchema ?? d.input_schema ?? null,
      };
    }
  }

  const listConcepts = await fetchConceptCatalog(client, { maxConcepts: 1000, pageSize: 1000 });
  const concepts = listConcepts.map(normalizeConcept);
  const verified = concepts.filter((c) => c.verified === true && c.deprecated !== true);
  const unverified = concepts.filter((c) => c.verified !== true && c.deprecated !== true);
  const deprecated = concepts.filter((c) => c.deprecated === true);

  const verifiedTypes = [...new Set(verified.map((c) => c.entity_type).filter(Boolean))].sort();
  const entityTypes = verifiedTypes.length ? verifiedTypes : ["stock"];
  const sections = await captureDirectorySections(client, entityTypes);
  const directoryRows = flattenEntityRows(sections);

  const pickEntity = (entityType) => {
    const rows = directoryRows.filter((e) => e.entity_type === entityType && e.id != null);
    return rows.find((e) => e.code === "600000") ?? rows.find((e) => e.code === "000300") ?? rows[0] ?? null;
  };
  const sampleConcept =
    verified.find((c) => c.entity_type === "stock" && c.code === "price.close" && pickEntity("stock")) ??
    verified.find((c) => c.frequency === "daily" && pickEntity(c.entity_type)) ??
    verified.find((c) => pickEntity(c.entity_type)) ??
    verified[0] ??
    null;
  const sampleEntity = sampleConcept ? pickEntity(sampleConcept.entity_type) : null;
  if (!sampleConcept || !sampleEntity) {
    const err = new Error("no verified concept/entity pair available in the live catalog");
    err.code = "NO_VERIFIED_SAMPLE";
    throw err;
  }

  const freq = String(sampleConcept.frequency ?? "").toLowerCase();
  const start = freq === "yearly" || freq === "annual" ? "2010-01-01" : freq === "monthly" ? "2025-01-01" : "2025-01-01";
  const end = freq === "yearly" || freq === "annual" ? "2025-12-31" : freq === "monthly" ? "2025-06-30" : "2025-02-10";

  const probes = {};
  probes.read_series_verified = {
    label: "read_series_verified_window",
    args: {
      concept_id: sampleConcept.id,
      entity_type: sampleEntity.entity_type,
      entity_id: sampleEntity.id,
      start,
      end,
      fill_gaps: false,
    },
    ...(await probeCall(() =>
      client.callTool("read_series", {
        concept_id: sampleConcept.id,
        entity_type: sampleEntity.entity_type,
        entity_id: sampleEntity.id,
        start,
        end,
        fill_gaps: false,
      }),
    )),
  };

  let withDataDate = "2025-01-02";
  let withoutDataDate = "2025-01-01";
  if (probes.read_series_verified.ok) {
    const preview = buildSeriesView({
      concept: sampleConcept,
      entity: sampleEntity,
      start,
      end,
      raw: probes.read_series_verified.result,
      upstreamCalled: true,
    });
    const firstPointDate = preview.points[0]?.date;
    if (firstPointDate && /^\d{4}-\d{2}-\d{2}$/.test(firstPointDate)) withDataDate = firstPointDate;
    const firstMissing = preview.gaps?.missing_dates?.[0];
    if (firstMissing && firstMissing !== withDataDate) withoutDataDate = firstMissing;
  }
  const readDates = [withDataDate, withoutDataDate];

  probes.read_verified = {
    label: "read_verified_value_and_gap",
    args: { concept_id: sampleConcept.id, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, dates: readDates },
    ...(await probeCall(() =>
      client.callTool("read", {
        concept_id: sampleConcept.id,
        entity_type: sampleEntity.entity_type,
        entity_id: sampleEntity.id,
        dates: readDates,
      }),
    )),
  };

  const unverifiedSample = unverified[0] ?? null;
  if (unverifiedSample) {
    probes.read_unverified = {
      label: "read_unverified_concept_rejected",
      args: {
        concept_id: unverifiedSample.id,
        entity_type: unverifiedSample.entity_type ?? null,
        entity_id: null,
        dates: [withDataDate],
      },
      ...(await probeCall(() =>
        client.callTool("read", {
          concept_id: unverifiedSample.id,
          entity_type: unverifiedSample.entity_type ?? null,
          entity_id: null,
          dates: [withDataDate],
        }),
      )),
    };
    probes.read_series_unverified = {
      label: "read_series_unverified_concept_rejected",
      args: {
        concept_id: unverifiedSample.id,
        entity_type: unverifiedSample.entity_type ?? null,
        entity_id: null,
        start,
        end,
      },
      ...(await probeCall(() =>
        client.callTool("read_series", {
          concept_id: unverifiedSample.id,
          entity_type: unverifiedSample.entity_type ?? null,
          entity_id: null,
          start,
          end,
        }),
      )),
    };
  }

  probes.read_unknown = {
    label: "read_unknown_concept_id_rejected",
    args: { concept_id: 999999, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, dates: [withDataDate] },
    ...(await probeCall(() =>
      client.callTool("read", { concept_id: 999999, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, dates: [withDataDate] }),
    )),
  };
  probes.read_series_unknown = {
    label: "read_series_unknown_concept_id_rejected",
    args: { concept_id: 999999, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, start, end },
    ...(await probeCall(() =>
      client.callTool("read_series", { concept_id: 999999, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, start, end }),
    )),
  };
  probes.read_code_string = {
    label: "read_string_code_as_concept_id_documented",
    args: { concept_id: sampleConcept.code, entity_type: sampleEntity.entity_type, entity_id: sampleEntity.id, dates: [withDataDate] },
    ...(await probeCall(() =>
      client.callTool("read", {
        concept_id: sampleConcept.code,
        entity_type: sampleEntity.entity_type,
        entity_id: sampleEntity.id,
        dates: [withDataDate],
      }),
    )),
  };
  if (deprecated.length > 0) {
    probes.read_deprecated = {
      label: "read_deprecated_concept_rejected",
      args: { concept_id: deprecated[0].id, entity_type: deprecated[0].entity_type ?? null, entity_id: null, dates: [withDataDate] },
      ...(await probeCall(() =>
        client.callTool("read", {
          concept_id: deprecated[0].id,
          entity_type: deprecated[0].entity_type ?? null,
          entity_id: null,
          dates: [withDataDate],
        }),
      )),
    };
  } else {
    probes.read_deprecated = {
      label: "read_deprecated_concept_rejected",
      skipped: true,
      reason: "live list_concepts has 0 deprecated concepts at capture time; rejection path covered by wrapper_probes.read_deprecated_fixture (local synthetic deprecated concept) and unit tests",
    };
  }

  // Wrapper probes: replay the raw verified results through the library and
  // assert rejection gates never reach upstream.
  const wrapperProbes = {};
  const conceptsForWrapper = listConcepts;
  const directoryForWrapper = sections;

  if (probes.read_verified.ok) {
    wrapperProbes.read_verified = await readMarketValue({
      client: replayClient("read", probes.read_verified.result),
      concepts: conceptsForWrapper,
      directory: directoryForWrapper,
      conceptRef: sampleConcept.id,
      entityCode: sampleEntity.code,
      dates: readDates,
    });
  }
  if (probes.read_series_verified.ok) {
    const calls = [];
    const view = await readMarketSeries({
      client: replayClient("read_series", probes.read_series_verified.result, calls),
      concepts: conceptsForWrapper,
      directory: directoryForWrapper,
      conceptRef: sampleConcept.id,
      entityCode: sampleEntity.code,
      start,
      end,
    });
    wrapperProbes.read_series_verified = {
      ...view,
      replay_call: calls[0] ?? null,
    };
  }

  if (unverifiedSample) {
    const rejectCounter = { calls: 0 };
    wrapperProbes.read_unverified = await readMarketValue({
      client: forbidClient(rejectCounter),
      concepts: conceptsForWrapper,
      directory: directoryForWrapper,
      conceptRef: unverifiedSample.id,
      entityCode: sampleEntity.code,
      dates: [withDataDate],
    });
    wrapperProbes.read_unverified_code = await readMarketValue({
      client: forbidClient(rejectCounter),
      concepts: conceptsForWrapper,
      directory: directoryForWrapper,
      conceptRef: unverifiedSample.code,
      entityType: unverifiedSample.entity_type,
      dates: [withDataDate],
    });
    wrapperProbes.read_series_unverified = await readMarketSeries({
      client: forbidClient(rejectCounter),
      concepts: conceptsForWrapper,
      directory: directoryForWrapper,
      conceptRef: unverifiedSample.id,
      entityCode: sampleEntity.code,
      start,
      end,
    });
    wrapperProbes.unverified_rejection_upstream_calls = rejectCounter.calls;
  }

  const deprecatedFixture = {
    id: 900001,
    code: "legacy.demo.deprecated",
    name_en: "Legacy demo concept (deprecated fixture)",
    verified: true,
    deprecated: true,
    frequency: "daily",
    unit: "x",
    entity_type: sampleEntity.entity_type,
  };
  wrapperProbes.read_deprecated_fixture = await readMarketValue({
    client: forbidClient({ calls: 0 }),
    concepts: [...conceptsForWrapper, deprecatedFixture],
    directory: directoryForWrapper,
    conceptRef: deprecatedFixture.id,
    entityCode: sampleEntity.code,
    dates: [withDataDate],
  });
  wrapperProbes.read_unknown = await readMarketValue({
    client: forbidClient({ calls: 0 }),
    concepts: conceptsForWrapper,
    directory: directoryForWrapper,
    conceptRef: 999999,
    entityCode: sampleEntity.code,
    dates: [withDataDate],
  });
  wrapperProbes.read_ambiguous_code = await readMarketValue({
    client: forbidClient({ calls: 0 }),
    concepts: conceptsForWrapper,
    directory: directoryForWrapper,
    conceptRef: sampleConcept.code,
    entityId: sampleEntity.id,
    dates: [withDataDate],
  });

  const capturedAt = now().toISOString();
  const receipt = {
    schema: RECEIPT_SCHEMA,
    read_schema: READ_SCHEMA,
    series_schema: SERIES_SCHEMA,
    captured_at: capturedAt,
    ...(endpoint ? { endpoint } : {}),
    tool_names: toolNames,
    tools,
    sample: {
      concept_id: sampleConcept.id,
      concept_code: sampleConcept.code,
      entity_id: sampleEntity.id,
      entity_code: sampleEntity.code,
      entity_type: sampleEntity.entity_type,
      start,
      end,
      read_dates: readDates,
    },
    list_concepts: listConcepts,
    list_entities: sections,
    probes,
    wrapper_probes: wrapperProbes,
    discrepancies: buildDiscrepancies({
      concepts,
      probes,
      rawSeries: probes.read_series_verified?.result,
      tools,
    }),
  };
  return receipt;
}

async function main() {
  const snapshotPath = arg("snapshot");
  const fromPath = arg("from");

  if (fromPath) {
    const receipt = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    console.log(
      JSON.stringify(
        {
          captured_at: receipt.captured_at,
          sample: receipt.sample,
          discrepancies: receipt.discrepancies,
          wrapper_statuses: Object.fromEntries(
            Object.entries(receipt.wrapper_probes ?? {}).map(([k, v]) => [k, v && typeof v === "object" ? v.status : v]),
          ),
        },
        null,
        2,
      ),
    );
    return;
  }

  const url = String(process.env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim();
  const token = process.env.MARKET_PUBLIC_MCP_TOKEN?.trim() || localRegistryKey();
  if (!token) {
    console.error("missing token: set MARKET_PUBLIC_MCP_TOKEN or provide ~/.facet/credentials.json key");
    process.exit(2);
  }
  const client = createMarketPublicClient({ url, token, timeoutMs: 30_000 });
  const receipt = await captureConceptReadReceipt({ client, endpoint: url });
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  console.log(
    JSON.stringify(
      {
        captured_at: receipt.captured_at,
        sample: receipt.sample,
        discrepancies: receipt.discrepancies,
        wrapper_statuses: Object.fromEntries(
          Object.entries(receipt.wrapper_probes ?? {}).map(([k, v]) => [k, v && typeof v === "object" ? v.status : v]),
        ),
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`probe-market-concept-read failed: ${err?.message || err}`);
    process.exit(1);
  });
}