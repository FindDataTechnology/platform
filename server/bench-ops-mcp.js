// ── Bench ops MCP server (stdio) ─────────────────────────────────────────────
//
// Four tools, one per machine endpoint, so a fleet turn can actually work the
// bench's queue instead of being told about it in prose:
//
//   bench_work_order_list      — what is waiting for me (read-only)
//   bench_work_order_claim     — take one
//   bench_work_order_complete  — close one
//   bench_run_report           — say what the round did
//
// Why tools and not prompt conventions: a prompt can be rewritten freely, but a
// tool is the thing that is enforced. There is no second path to the bench's
// fleet surface from a drop-in turn, and this child does no writes of its own
// beyond the one POST per call (the peer's gates authorize it).
//
// Attribution stays honest: `source`/`runner_ref` are built from the fleet ref
// the PEER reports for this credential plus the turn's own `post`/`round`. No
// env-only identity exists, because one MCP child serves every post in the cell
// — an env value could only ever name the wrong post.
//
// Refusal wording is load-bearing: `not_deployed` (404 with a generic body) means
// "wait for the peer's shard / fix BENCH_URL", while `forbidden`/`auth` mean "fix
// the credential". A caller that cannot tell those apart retries the wrong thing
// forever.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  BenchProposalError,
  VERDICT_GATES,
  VERDICT_OUTCOMES,
  claimWorkOrder,
  compareVerdictBatches,
  completeWorkOrder,
  exportVerdictBatch,
  getVerdict,
  listRulers,
  listVerdicts,
  listWorkOrders,
  recordRun,
} from "../lib/bench-ops-client.js";
import {
  listPipelineBatches,
  summarizePipelineDomains,
  crossDomainViewFromPipeline,
  domainListViewFromMcp,
  domainUnitsViewFromMcp,
  createDomainPrompt,
  getDomainPrompt,
  deleteDomainPrompt,
  runDomainSelfHeal,
  pipelineListForDomain,
} from "../lib/bench-pipeline-client.js";
import {
  listDomainEvalConfigs,
  setDomainEvalConfig,
} from "../lib/bench-rubric-config-store.js";
import { normalizeConfigDomain } from "../lib/bench-rubric-config.js";
import {
  listQuarantineStates,
  quarantineStatusOf,
} from "../lib/bench-batch-quarantine.js";
import {
  markBatchQuarantinedInStore,
  readQuarantineLedger,
  resolveQuarantineLedgerPath,
  revokeBatchQuarantineInStore,
} from "../lib/bench-quarantine-store.js";

// The stdio channel IS the protocol: stdout carries JSON-RPC and nothing else.
console.log = (...args) => console.error(...args);

const TOOLS = [
  {
    name: "bench_batch_list",
    description:
      "List recent evaluation batches from the bench MCP pipeline_list, grouped " +
      "by the three domains (legal / gov / ontology). Returns batches newest first " +
      "(by created_at, then id), each with id, contract_type, rubric_name, score, " +
      "max_score, n_passed, n_criteria, domain, and provenance (model_version, " +
      "prompt_fingerprint; null when the upstream batch did not record them); rows " +
      "without a domain field stay " +
      "in `unassigned` (never guessed into a domain). Optional `domain` filters to " +
      "one of legal / gov / ontology; `groups` always carries all three domains with " +
      "identical field sets so coverage is visible at a glance. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Narrow the flat batch list to one of the three domains.",
        },
        limit: {
          type: "integer",
          description: "Max batches requested from pipeline_list (default 20).",
        },
      },
    },
  },
  {
    name: "bench_work_order_list",
    description:
      "List the work orders the bench (知验台) has assigned to THIS fleet in " +
      "this domain: pending or in progress, nobody else's. Call it before " +
      "deciding what to do this round — it is the only view of the queue that " +
      "belongs to the fleet (the console page is for people, the ledger answers " +
      "'what ran'). Read-only on the peer: no status change, no event. " +
      "Returns {domain, fleet_ref, count, work_orders:[{id,target_kind," +
      "target_key,title,detail,status,created_at,claimed_by}]}. `claimed_by` " +
      "distinguishes 'nobody took it' from 'I took it last round'.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "bench_work_order_claim",
    description:
      "Claim one work order for this fleet. 409 means another fleet holds it " +
      "(do not retry — pick another order); 403 means the order is not assigned " +
      "to this fleet (do not retry). A repeat claim by the same fleet is an " +
      "idempotent hit: created=false. Claiming is a visible hand-off to the " +
      "human who dispatched it, so claim only what this round will actually do.",
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: {
        task_id: {
          type: "integer",
          description: "The `id` from bench_work_order_list.",
        },
      },
    },
  },
  {
    name: "bench_work_order_complete",
    description:
      "Close one work order after the round has done the work. Must be claimed " +
      "first (409 otherwise). Completing does NOT write knowledge units — it " +
      "records that the work is done, and the order's human owner still decides " +
      "what the products become. created=false means this is a repeat of a " +
      "closing you already sent.",
    inputSchema: {
      type: "object",
      required: ["task_id"],
      properties: {
        task_id: { type: "integer", description: "The order to close." },
        note: {
          type: "string",
          description: "One line for the human owner: what was actually produced.",
        },
        artifact_refs: {
          type: "array",
          items: { type: "string" },
          description:
            "Pointers to what you produced (paths, URLs, keys). Never inline content.",
        },
      },
    },
  },
  {
    name: "bench_run_report",
    description:
      "Report one round into the bench's run ledger: role, outcome, counts. " +
      "`runner_ref` is derived as fleet:<fleet>/<post>#<round> from the peer's " +
      "own answer for this credential plus the turn's identity line — it is " +
      "never passed in, so a report cannot be attributed to a fleet that did " +
      "not run it. Replaying the same round is an idempotent hit (created=false) " +
      "and changes nothing. `outcome` must be one of the peer's four run states; " +
      "anything else is refused 422. To record what this round was JUDGED to be, " +
      "pass `verdict` — a separate vocabulary (verdict.outcome is pass/fail/" +
      "inconclusive), never merged with the run outcome above.",
    inputSchema: {
      type: "object",
      required: ["post", "round", "role", "outcome"],
      properties: {
        post: {
          type: "string",
          description:
            "From the turn's identity line (`post=<ref>`). Single token, no whitespace.",
        },
        round: {
          type: "integer",
          description: "1-based round number of this run within the post.",
        },
        role: {
          type: "string",
          description: "Which seat ran (the role name from the fleet's roster).",
        },
        outcome: {
          type: "string",
          description: "One of the peer's four outcome states (e.g. ok / partial / failed / skipped).",
        },
        counts: {
          type: "object",
          description: "What was produced, as named counters (e.g. {\"drafts\": 2}).",
        },
        artifact_refs: {
          type: "array",
          items: { type: "string" },
          description: "Pointers to the round's outputs.",
        },
        remaining: { type: "string", description: "What is left, in the round's own words." },
        detail: { type: "string", description: "Free-form note for the ledger." },
        task_id: { type: "integer", description: "The work order this round served, if any." },
        turn_ref: {
          type: "string",
          description:
            "Optional this attempt's turn address (driver:source:run_id:turn_id). When " +
            "given it replaces the agent-remembered `round` as the idempotency anchor, " +
            "so a replay after a crash lands on the same row instead of a new one.",
        },
        verdict: {
          type: "object",
          description:
            "Optional evaluation identity: what judged this round's output, against " +
            "which ruler version, and what came out. Omit it to report a plain run. " +
            "When given, all six identity fields are required (a half-populated " +
            "verdict is unusable on the peer), and `ruling_domain_path` records which " +
            "layer the ruler came from so a template standard and a domain fork are " +
            "not indistinguishable by digest alone.",
          required: ["ruler_kind", "ruler_key", "ruler_digest", "ruling_domain_path", "gate", "outcome"],
          properties: {
            ruler_kind: { type: "string", description: "e.g. rubric / gold-set / checker-set." },
            ruler_key: { type: "string", description: "The ruler's stable key." },
            ruler_digest: {
              type: "string",
              description:
                "The ruler's canonical digest. Two scores are comparable ONLY when " +
                "their digests match; a different digest is a different ruler.",
            },
            ruling_domain_path: {
              type: "string",
              description:
                "The materialized path of the domain that owns the ruler (e.g. " +
                "'legal' or 'legal/contract-review'). Tells a platform template " +
                "standard apart from a domain's own fork.",
            },
            ruler_derived_from: {
              type: ["integer", "null"],
              description:
                "When the ruler is a fork, the parent rubric id it derives from; null " +
                "for a ruler that is not a fork.",
            },
            gate: {
              type: "string",
              enum: [...VERDICT_GATES],
              description: "Which gate this verdict was judged under.",
            },
            outcome: {
              type: "string",
              enum: [...VERDICT_OUTCOMES],
              description:
                "pass / fail / inconclusive. `inconclusive` means the evaluation " +
                "could not decide (too little evidence, lane down) — it is NOT a " +
                "failure and MUST NOT be reported as one.",
            },
          },
        },
      },
    },
  },
  {
    name: "bench_verdict_list",
    description:
      "Read the bench's verdict ledger (知验台's unified evaluation record) for " +
      "this domain. Each row names WHAT was evaluated (subject), WITH WHICH ruler " +
      "(and its digest), under which gate, and what came out. Filter by subject to " +
      "see one object's trend. `outcome` is three-state and includes " +
      "`inconclusive`; `provisional=true` means the judge behind it has not passed " +
      "calibration, so it is evidence, not a promotion reason. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        subject_kind: { type: "string", description: "Narrow to one subject kind (e.g. pack, contract, judge)." },
        subject_key: { type: "string", description: "Narrow to one subject key." },
        gate: { type: "string", enum: [...VERDICT_GATES], description: "Narrow to one gate." },
        outcome: { type: "string", enum: [...VERDICT_OUTCOMES], description: "Narrow to one outcome." },
        limit: { type: "integer", description: "Max rows (peer caps it)." },
      },
    },
  },
  {
    name: "bench_verdict_get",
    description:
      "One verdict with its per-criterion evidence and artifact references. Use " +
      "it instead of trusting a summary score: the summarized number is a " +
      "diagnostic, the individual criterion verdicts are the evidence.",
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: { type: "integer", description: "The verdict id from bench_verdict_list." },
      },
    },
  },
  {
    name: "bench_verdict_export",
    description:
      "Export one completed evaluation batch's verdict (a verdict detail with " +
      "per-criterion criteria_results) as a machine-readable JSON document for CI " +
      "gates and reports — not a screenshot. The document carries every per-item " +
      "verdict in `items` and an overall verdict in `overall` computed from those " +
      "items by a stated aggregation rule (pass only when all judged non-quarantined " +
      "items pass; fail if any fail/unknown; inconclusive if any invalid or no judged " +
      "items; invalid and quarantined entries are excluded from the pass-rate " +
      "denominator). Quarantined entries are separated into a `quarantined` section " +
      "with their reasons and never enter the pass-rate denominator; item-level " +
      "quarantine markers and active entries in the local quarantine ledger are " +
      "both honored. If the peer-reported outcome disagrees with the item aggregate, " +
      "the mismatch is surfaced in `warnings` while overall.verdict stays the " +
      "aggregate. Pass `output_path` to also write the JSON file atomically; the " +
      "response then carries `export_file`. Read-only on the peer.",
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: {
          type: "integer",
          description: "The verdict / batch id from bench_verdict_list.",
        },
        output_path: {
          type: "string",
          description:
            "Optional file path to write the machine-readable JSON export to " +
            "(atomic write; parent directories created).",
        },
        batch_id: {
          type: ["integer", "string"],
          description:
            "Optional batch identity to match against the quarantine ledger " +
            "(defaults to run_id).",
        },
      },
    },
  },
  {
    name: "bench_ruler_list",
    description:
      "The rulers (rubrics / gold sets / checker sets) this domain can be judged " +
      "by, with their digests. Call it before self-evaluating: a verdict that " +
      "names no digest cannot be compared with anything, and picking the wrong " +
      "ruler key produces a score nobody can reproduce.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "bench_batch_quarantine",
    description:
      "Mark one evaluation batch as an outlier and quarantine it with a mandatory " +
      "reason (e.g. wrong rubric or wrong sample set). The quarantine is appended to " +
      "the persistent append-only ledger (BENCH_QUARANTINE_LEDGER, default " +
      "~/.facet/bench-batch-quarantine.json); bench_domain_summary automatically " +
      "excludes the batch from that domain's numbers and annotates the reason. The " +
      "batch itself and its reason stay queryable via bench_batch_quarantine_list. " +
      "Refuses a missing reason and refuses re-marking an already-quarantined batch " +
      "(revoke first).",
    inputSchema: {
      type: "object",
      required: ["batch_id", "reason"],
      properties: {
        batch_id: {
          type: ["integer", "string"],
          description: "The batch id from bench_batch_list / pipeline_list.",
        },
        reason: {
          type: "string",
          description: "Why this batch is quarantined (required, non-empty).",
        },
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Optional domain tag for the audit event.",
        },
        actor: {
          type: "string",
          description: "Who marked the quarantine (optional).",
        },
        at: {
          type: "string",
          description: "Optional ISO timestamp; omitted when the caller does not supply one.",
        },
      },
    },
  },
  {
    name: "bench_batch_quarantine_revoke",
    description:
      "Review a previously quarantined batch and revoke its quarantine. A non-empty " +
      "review reason is mandatory — revocation is never silent. The revocation is " +
      "appended to the ledger (the original quarantine event is kept) and the " +
      "domain summary restores the batch into its numbers while still annotating " +
      "both the original quarantine reason and the revocation record. Refuses a " +
      "batch that is not currently quarantined.",
    inputSchema: {
      type: "object",
      required: ["batch_id", "reason"],
      properties: {
        batch_id: {
          type: ["integer", "string"],
          description: "The quarantined batch id to reinstate.",
        },
        reason: {
          type: "string",
          description: "Review reason for revoking the quarantine (required, non-empty).",
        },
        actor: {
          type: "string",
          description: "Who reviewed/revoked (optional).",
        },
        at: {
          type: "string",
          description: "Optional ISO timestamp of the review.",
        },
      },
    },
  },
  {
    name: "bench_batch_quarantine_list",
    description:
      "Read the quarantine ledger: active quarantines and reinstated batches with " +
      "their reasons, timestamps and full append-only event history (batch itself " +
      "plus quarantine reason stay queryable). Optional batch_id narrows to one batch. " +
      "Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        batch_id: {
          type: ["integer", "string"],
          description: "Optional: return only this batch's quarantine history/state.",
        },
      },
    },
  },
  {
    name: "bench_domain_summary",
    description:
      "Per-domain evaluation summary (legal / gov / ontology) from pipeline_list: " +
      "batch_count, n_passed, n_criteria, pass_rate, score, max_score, score_rate, " +
      "mean_score_ratio, computed ONLY over non-quarantined batches. Quarantined " +
      "batches are automatically excluded and annotated (excluded_count, " +
      "quarantined[].reason, note); batches whose quarantine was revoked by review " +
      "are included again and annotated in reinstated[]. The full quarantine event " +
      "ledger stays visible under `quarantine`. Read-only: fetches pipeline_list, " +
      "reads the local ledger, writes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Max batches requested from pipeline_list (default 20).",
        },
        default_domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description:
            "Explicit attribution for rows that carry no domain field (never overrides a row domain).",
        },
      },
    },
  },
  {
    name: "bench_cross_domain_view",
    description:
      "One-table cross-domain evaluation progress view (legal / gov / ontology) " +
      "from the bench MCP pipeline_list: for each domain, take its most recent " +
      "batch (newest by created_at then id) and show score, max_score, n_passed, " +
      "n_criteria, pass_rate, score_rate, rubric_name, created_at and provenance " +
      "in one row — all three rows carry the same field set so latest progress " +
      "is directly comparable. A domain with no batch still gets a row with " +
      "status='no_batch', status_text='暂无批次' and null metrics (never an " +
      "error or a blank row), and the remaining domains still render. Rows " +
      "without a domain stay in `unassigned` (never guessed into a domain). " +
      "Actively quarantined batches are skipped in favour of the latest " +
      "non-quarantined batch and annotated in excluded_quarantined / note; " +
      "revoked quarantines count again. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Max batches requested from pipeline_list (default 20).",
        },
        default_domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description:
            "Explicit attribution for rows that carry no domain field (never overrides a row domain).",
        },
      },
    },
  },
  {
    name: "bench_batch_compare",
    description:
      "Compare two evaluation batches (verdict runs) in this domain: their rubric " +
      "versions, provenance (model_version + prompt_fingerprint), score distribution, " +
      "and per-unit score changes with direction. Pass two run ids from " +
      "bench_verdict_list. When the rubric versions differ (ruler_digest / rubric key " +
      "differ), the result is comparable=false with the warning 「跨版本，分数不可直接比」 " +
      "and unit_changes=null — scores from two different rulers are not directly " +
      "comparable. Provenance gate: when the two batches' model version or prompt " +
      "fingerprint differ (or the provenance record is incomplete), the result leads " +
      "with the warning 「口径已变」, sets requires_confirmation=true, and withholds " +
      "every diff number (unit_changes / score_distribution.delta / bucket deltas are " +
      "null) until the caller explicitly confirms by passing " +
      "confirm_provenance_change=true — never silently show deltas across changed " +
      "provenance. After confirmation the deltas are returned with the warning still " +
      "present. When provenance matches, differences come from the evaluated subject. " +
      "When versions match, every unit is listed with its score delta and direction " +
      "(up / down / same / added / removed) so a single total cannot hide structural " +
      "differences. Read-only: two verdict reads, nothing written.",
    inputSchema: {
      type: "object",
      required: ["left_run_id", "right_run_id"],
      properties: {
        left_run_id: {
          type: "integer",
          description: "The first batch's verdict id (from bench_verdict_list).",
        },
        right_run_id: {
          type: "integer",
          description: "The second batch's verdict id (from bench_verdict_list).",
        },
        confirm_provenance_change: {
          type: "boolean",
          description:
            "Explicit confirmation to show diff numbers when the two batches' " +
            "provenance fingerprints differ (warning 「口径已变」). Default false: " +
            "deltas are withheld and requires_confirmation=true until passed as true.",
        },
      },
    },
  },
  {
    name: "bench_domain_list",
    description:
      "List the domains available in the 知验台 MCP domain_list and mark the three " +
      "evaluation domains (legal / gov / ontology — the live key for ontology is " +
      "data-ontology). Returns every domain row (key, name, path, parent_key) plus " +
      "eval_domains with availability and the live domain_key to pass to " +
      "bench_domain_units; a missing evaluation domain is listed in " +
      "missing_domains rather than silently omitted. Read-only.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "bench_domain_units",
    description:
      "List one evaluation domain's knowledge-unit declarations from the 知验台 " +
      "MCP domain_units (resolved through domain_list, so ontology maps to the " +
      "live key data-ontology). Every returned unit carries the fixed field set " +
      "external_key, kind, tier, keys, display_columns (plus preview, updated_at, " +
      "domain): keys/display_columns are normalised when upstream declares them " +
      "(entity declarations in data-ontology carry 「主键 (...) / 显示列 ...」 in " +
      "the preview text) and stay null when upstream does not — never invented. " +
      "Returns coverage (counts by kind and tier, entities, units with/missing " +
      "keys and display_columns, full-domain unit counts from domain_context when " +
      "available with truncated/scope flags) and gaps so a rubric author can see " +
      "what is reusable and what is missing. Unknown domains or invalid limits are " +
      "refused before any call. Read-only.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description:
            "Evaluation domain (legal / gov / ontology; data-ontology accepted as alias).",
        },
        kind: {
          type: "string",
          description: "Optional: restrict to one unit kind (e.g. entity / clause / law).",
        },
        query: {
          type: "string",
          description: "Optional substring filter over external_key or preview.",
        },
        include_deleted: {
          type: "boolean",
          description: "Include soft-deleted units (tombstones). Default false.",
        },
        limit: {
          type: "integer",
          description: "Page size (default 50, ceiling 500).",
        },
      },
    },
  },
  {
    name: "bench_domain_config_set",
    description:
      "Create/update ONE evaluation domain's (legal / gov / ontology) eval " +
      "config: rubric_name, prompt (name or {name, content, contract_type, " +
      "purpose, ...}) and temperature (0-2). Stored per domain in " +
      "BENCH_DOMAIN_CONFIG (default ~/.facet/bench-domain-config.json); " +
      "updating one domain never rewrites the other two. Unknown domain, " +
      "blank rubric/prompt or out-of-range temperature is refused before write.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Evaluation domain (data-ontology accepted as alias for ontology).",
        },
        rubric_name: {
          type: "string",
          description: "Rubric name this domain evaluates with (e.g. contract_sale_v2).",
        },
        prompt: {
          description:
            "Prompt name string, or prompt object {name, content, contract_type, purpose, description, prompt_type}.",
          anyOf: [{ type: "string" }, { type: "object" }],
        },
        prompt_name: { type: "string", description: "Prompt name (flat alternative to prompt)." },
        prompt_content: { type: "string", description: "Prompt body (flat alternative to prompt.content)." },
        prompt_contract_type: { type: "string", description: "Contract type the prompt drafts for." },
        prompt_purpose: { type: "string", description: "Prompt purpose label." },
        prompt_description: { type: "string", description: "Optional prompt description." },
        prompt_type: { type: "string", description: "Optional prompt type tag." },
        temperature: {
          type: "number",
          minimum: 0,
          maximum: 2,
          description: "Fill temperature for this domain (0-2).",
        },
        contract_type: {
          type: "string",
          description: "Contract class key the domain's self-heal pipeline drafts for (e.g. sale).",
        },
      },
    },
  },
  {
    name: "bench_domain_config_get",
    description:
      "Read the per-domain eval configs (legal / gov / ontology): rubric_name, " +
      "prompt, temperature, contract_type, configured flag, missing_fields and " +
      "shared_rubric_with. Omit domain to list all three (unconfigured slots " +
      "stay visible). Read-only; never returns another domain's config as this " +
      "domain's.",
    inputSchema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Optional: return only this domain's config.",
        },
      },
    },
  },
  {
    name: "bench_domain_prompt_create",
    description:
      "Create a generation prompt for one domain via the 知验台 MCP " +
      "prompt_create and bind it to that domain's config slot only. Missing " +
      "name / contract_type / purpose / content fall back to the domain's own " +
      "existing config; other domains are untouched.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Domain that owns the prompt binding.",
        },
        name: { type: "string", description: "Unique prompt name." },
        contract_type: { type: "string", description: "Contract class key the prompt drafts for." },
        purpose: { type: "string", description: "Short purpose label." },
        content: { type: "string", description: "Drafting instruction text." },
        description: { type: "string", description: "Optional human description." },
        prompt_type: { type: "string", description: "Optional type tag (e.g. baseline)." },
      },
    },
  },
  {
    name: "bench_domain_prompt_get",
    description:
      "Read the prompt configured for one domain via prompt_get (full record " +
      "including content). Refuses when the domain has no prompt configured.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Domain whose configured prompt should be read.",
        },
      },
    },
  },
  {
    name: "bench_domain_prompt_delete",
    description:
      "Delete the prompt configured for one domain: prompt_get resolves its " +
      "id, prompt_delete removes it upstream, then only this domain's prompt " +
      "binding is cleared in the config store.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Domain whose configured prompt should be deleted.",
        },
      },
    },
  },
  {
    name: "bench_domain_self_heal_run",
    description:
      "Run one self-heal pipeline for a domain using its configured rubric_name " +
      "and temperature (domain config is authoritative; conflicting rubric / " +
      "temperature / contract_type arguments are refused before any call). " +
      "First ensures the domain's configured prompt exists (prompt_get, creating " +
      "it with prompt_create if missing), then calls self_heal_pipeline_run and " +
      "returns run_id (upstream pipeline_run_id), eval_run_id, score, max_score, " +
      "n_passed, n_criteria, all_pass, iteration, rubric_name, prompt_name, " +
      "temperature, domain. Read-only on clauses; stores one pipeline run " +
      "upstream, like self_heal_pipeline_run itself.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Domain whose configured rubric / prompt / temperature to run with.",
        },
        tags: { type: "object", description: "Optional {scenario, stance} forwarded to generation/fill." },
        stance: { type: "string", description: "Convenience for tags.stance." },
        task_desc: { type: "string", description: "Original drafting request (judge input context)." },
        fill_mode: { type: "string", description: "Fill strategy (upstream currently supports llm)." },
        max_iterations: { type: "integer", description: "Self-heal cap (default upstream 3; 1 disables loop)." },
        custom_clause_ids: {
          type: "array",
          items: { type: "integer" },
          description: "Optional explicit custom-clause ids for the first generate.",
        },
      },
    },
  },
  {
    name: "bench_domain_pipeline_list",
    description:
      "Call the 知验台 MCP pipeline_list and return only the batches belonging " +
      "to one domain's configured rubric_name: every returned batch has " +
      "rubric_name equal to that domain's config, rows from other domains' " +
      "rubrics are excluded, and explicit-domain rows whose rubric mismatches " +
      "are listed under mismatched (never silently mixed in). shared_rubric_with " +
      "marks when two domains configure the same rubric_name (isolation_ok=false). " +
      "Refuses before any call when the domain has no rubric_name configured.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: {
          type: "string",
          enum: ["legal", "gov", "ontology"],
          description: "Domain whose configured rubric_name filters pipeline_list.",
        },
        limit: {
          type: "integer",
          description: "Max batches requested from pipeline_list (default 20).",
        },
      },
    },
  },
];

function errOut(text) {
  return { content: [{ type: "text", text }], isError: true };
}

function okOut(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

function fail(err) {
  if (err instanceof BenchProposalError) {
    // kind + retryable are what the round reporter needs to stop correctly.
    return errOut(`${err.kind}${err.retryable ? " (retryable)" : ""}: ${err.message}`);
  }
  return errOut(`${err?.name || "Error"}: ${err?.message || err}`);
}

export async function toolList(_args = {}, opts = {}) {
  try {
    const out = await listWorkOrders({ env: opts.env, transport: opts.transport });
    return okOut({
      domain: out.domain,
      fleet_ref: out.fleetRef,
      count: out.count,
      work_orders: out.workOrders,
    });
  } catch (err) {
    return fail(err);
  }
}

export async function toolClaim(args = {}, opts = {}) {
  try {
    const out = await claimWorkOrder(args.task_id, { env: opts.env, transport: opts.transport });
    return okOut({ ...out, result: out.created ? "已认领" : "幂等命中（本舰队已持有）" });
  } catch (err) {
    return fail(err);
  }
}

export async function toolComplete(args = {}, opts = {}) {
  try {
    const out = await completeWorkOrder(
      args.task_id,
      { note: args.note, artifactRefs: args.artifact_refs },
      { env: opts.env, transport: opts.transport },
    );
    return okOut({ ...out, result: out.created ? "已关单" : "幂等命中（此前已关）" });
  } catch (err) {
    return fail(err);
  }
}

export async function toolRunReport(args = {}, opts = {}) {
  try {
    const out = await recordRun(
      {
        post: args.post,
        round: args.round,
        role: args.role,
        outcome: args.outcome,
        counts: args.counts,
        artifactRefs: args.artifact_refs,
        remaining: args.remaining,
        detail: args.detail,
        taskId: args.task_id,
        verdict: args.verdict,
        turnRef: args.turn_ref,
      },
      { env: opts.env, transport: opts.transport },
    );
    // The receipt keeps two facts apart (openspec bind-fleet-turn-to-bench-verdict
    // D6). A round that carried a verdict identity and came back `dropped` did
    // NOT get judged — telling the caller "已记入台账" would be the exact
    // self-deception this exists to stop.
    const verdictNote =
      out.verdictState === "landed" ? "结论已入账"
      : out.verdictState === "dropped" ? "结论未落（对端尚未提供结论写面）"
      : out.verdictState === "write-face-absent" ? "结论写面未上线"
      : null;
    const result = out.created ? "已记入台账" : "幂等命中（同一 runner_ref）";
    return okOut({
      ...out,
      result: verdictNote ? `${result}；${verdictNote}` : result,
      verdict_landed: out.verdictState === "landed",
    });
  } catch (err) {
    return fail(err);
  }
}

export async function toolVerdictList(args = {}, opts = {}) {
  try {
    const out = await listVerdicts(
      {
        subjectKind: args.subject_kind,
        subjectKey: args.subject_key,
        gate: args.gate,
        outcome: args.outcome,
        limit: args.limit,
      },
      { env: opts.env, transport: opts.transport },
    );
    return okOut({ count: out.count, verdicts: out.verdicts });
  } catch (err) {
    return fail(err);
  }
}

export async function toolVerdictGet(args = {}, opts = {}) {
  try {
    const verdict = await getVerdict(args.run_id, { env: opts.env, transport: opts.transport });
    return okOut({ verdict });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_verdict_export` — machine-readable batch verdict export. */
export async function toolVerdictExport(args = {}, opts = {}) {
  try {
    const out = await exportVerdictBatch(
      args.run_id,
      {
        outputPath: args.output_path ?? args.outputPath ?? null,
        batchId: args.batch_id ?? args.batchId,
        quarantineLedger: opts.quarantineLedger,
        exportedAt: args.exported_at ?? args.exportedAt ?? null,
      },
      {
        env: opts.env,
        transport: opts.transport,
        ledgerPath: opts.ledgerPath,
      },
    );
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

export async function toolRulerList(_args = {}, opts = {}) {
  try {
    const out = await listRulers({ env: opts.env, transport: opts.transport });
    return okOut({ count: out.count, rulers: out.rulers });
  } catch (err) {
    return fail(err);
  }
}

export async function toolBatchCompare(args = {}, opts = {}) {
  try {
    const out = await compareVerdictBatches(args.left_run_id, args.right_run_id, {
      env: opts.env,
      transport: opts.transport,
      confirmProvenanceChange: args.confirm_provenance_change === true,
    });
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_batch_quarantine` — mark a batch quarantined with reason. */
export async function toolBatchQuarantine(args = {}, opts = {}) {
  try {
    const out = markBatchQuarantinedInStore(
      {
        batchId: args.batch_id ?? args.batchId,
        reason: args.reason,
        domain: args.domain,
        actor: args.actor,
        at: args.at,
      },
      { path: opts.ledgerPath, env: opts.env },
    );
    return okOut({
      result: "已隔离",
      batch_id: out.status.batch_id,
      domain: out.status.domain,
      reason: out.status.quarantine_reason,
      quarantined_at: out.status.quarantined_at,
      status: out.status.status,
      event: out.event,
      event_count: out.ledger.events.length,
      ledger_path: out.path,
      note: "该批次已从领域汇总排除，批次与隔离理由保留在隔离账本中",
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_batch_quarantine_revoke` — review and reinstate. */
export async function toolBatchQuarantineRevoke(args = {}, opts = {}) {
  try {
    const out = revokeBatchQuarantineInStore(
      {
        batchId: args.batch_id ?? args.batchId,
        reason:
          args.reason ??
          args.review_reason ??
          args.reviewReason ??
          args.revoke_reason,
        actor: args.actor ?? args.reviewed_by ?? args.reviewer,
        at: args.at,
      },
      { path: opts.ledgerPath, env: opts.env },
    );
    return okOut({
      result: "已复核撤销隔离",
      batch_id: out.status.batch_id,
      status: out.status.status,
      restored_to_summary: out.status.reinstated,
      quarantine_reason: out.status.quarantine_reason,
      revocation_reason: out.status.revocation_reason,
      revoked_at: out.status.revoked_at,
      event: out.event,
      event_count: out.ledger.events.length,
      history: out.status.events,
      ledger_path: out.path,
      note: "撤销已记入隔离账本（非静默），汇总数字恢复包含该批",
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_batch_quarantine_list` — audit/read the ledger. */
export async function toolBatchQuarantineList(args = {}, opts = {}) {
  try {
    const ledger = readQuarantineLedger({
      path: opts.ledgerPath,
      env: opts.env,
    });
    const ledgerPath = resolveQuarantineLedgerPath({
      path: opts.ledgerPath,
      env: opts.env,
    });
    if (args.batch_id !== undefined && args.batch_id !== null) {
      const status = quarantineStatusOf(ledger, args.batch_id);
      return okOut({
        ledger_path: ledgerPath,
        status,
        event_count: ledger.events.length,
        events: status.events,
      });
    }
    const states = listQuarantineStates(ledger);
    return okOut({
      ledger_path: ledgerPath,
      count: states.length,
      quarantined_count: states.filter((s) => s.quarantined).length,
      reinstated_count: states.filter((s) => s.reinstated).length,
      states,
      events: ledger.events,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_cross_domain_view` — one-table three-domain progress. */
export async function toolCrossDomainView(args = {}, opts = {}) {
  try {
    const out = await crossDomainViewFromPipeline(
      {
        limit: args.limit,
        defaultDomain: args.default_domain ?? args.defaultDomain ?? null,
      },
      {
        env: opts.env,
        transport: opts.transport,
        timeoutMs: opts.timeoutMs,
        ledgerPath: opts.ledgerPath,
        quarantineLedger: opts.quarantineLedger,
      },
    );
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_summary` — aggregate excluding quarantined. */
export async function toolDomainSummary(args = {}, opts = {}) {
  try {
    const out = await summarizePipelineDomains(
      {
        limit: args.limit,
        defaultDomain: args.default_domain ?? args.defaultDomain ?? null,
      },
      {
        env: opts.env,
        transport: opts.transport,
        timeoutMs: opts.timeoutMs,
        ledgerPath: opts.ledgerPath,
      },
    );
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_list` — available domains + eval availability. */
export async function toolDomainList(_args = {}, opts = {}) {
  try {
    const out = await domainListViewFromMcp({
      env: opts.env,
      transport: opts.transport,
      timeoutMs: opts.timeoutMs,
    });
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_units` — per-domain units + coverage/gaps. */
export async function toolDomainUnits(args = {}, opts = {}) {
  try {
    const out = await domainUnitsViewFromMcp(
      {
        domain: args.domain,
        kind: args.kind,
        query: args.query,
        includeDeleted: args.include_deleted === true,
        limit: args.limit,
      },
      {
        env: opts.env,
        transport: opts.transport,
        timeoutMs: opts.timeoutMs,
        includeContext: opts.includeContext,
      },
    );
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}

function domainConfigOpts(opts = {}) {
  return {
    env: opts.env,
    path: opts.configPath ?? opts.domainConfigPath,
  };
}

function domainClientOpts(opts = {}) {
  return {
    env: opts.env,
    transport: opts.transport,
    timeoutMs: opts.timeoutMs,
    configPath: opts.configPath ?? opts.domainConfigPath,
    at: opts.at,
  };
}

/** MCP handler for `bench_domain_config_set` — save one domain's eval config. */
export async function toolDomainConfigSet(args = {}, opts = {}) {
  try {
    const out = setDomainEvalConfig(args, {
      ...domainConfigOpts(opts),
      at: opts.at,
    });
    return okOut({
      result: out.view.configured
        ? `域 ${out.view.domain} 评测配置已保存`
        : `域 ${out.view.domain} 评测配置已保存（尚缺 ${out.view.missing_fields.join(", ")}）`,
      ...out.view,
      config_path: out.path,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_config_get` — one or all three domains. */
export async function toolDomainConfigGet(args = {}, opts = {}) {
  try {
    const listed = listDomainEvalConfigs(domainConfigOpts(opts));
    const requested = args.domain ?? args.domain_key;
    if (requested !== undefined && requested !== null && String(requested).trim() !== "") {
      const canonical = normalizeConfigDomain(requested);
      const view = listed.by_domain[canonical];
      return okOut({
        result: view.configured
          ? `域 ${canonical} 评测配置已就绪`
          : `域 ${canonical} 评测配置未配齐（缺 ${view.missing_fields.join(", ")}）`,
        ...view,
        config_path: listed.path,
      });
    }
    return okOut({
      result: `已配置 ${listed.count}/3 个评测域`,
      ...listed,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_prompt_create` — prompt_create + bind domain. */
export async function toolDomainPromptCreate(args = {}, opts = {}) {
  try {
    const out = await createDomainPrompt(args, domainClientOpts(opts));
    return okOut({
      result: `域 ${out.domain} 的提示词已创建并绑定`,
      ...out,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_prompt_get` — read domain's prompt via prompt_get. */
export async function toolDomainPromptGet(args = {}, opts = {}) {
  try {
    const out = await getDomainPrompt(args.domain, domainClientOpts(opts));
    return okOut({
      result: `已读取域 ${out.domain} 的提示词 ${out.prompt_name}`,
      ...out,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_prompt_delete` — prompt_get + prompt_delete. */
export async function toolDomainPromptDelete(args = {}, opts = {}) {
  try {
    const out = await deleteDomainPrompt(args.domain, domainClientOpts(opts));
    return okOut({
      result: `域 ${out.domain} 的提示词 ${out.prompt_name} 已删除并解除绑定`,
      ...out,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_self_heal_run` — domain config → self-heal run. */
export async function toolDomainSelfHealRun(args = {}, opts = {}) {
  try {
    const out = await runDomainSelfHeal(args.domain, args, domainClientOpts(opts));
    return okOut({
      result: `域 ${out.domain} 自愈流水线完成（run_id=${out.run_id}）`,
      ...out,
    });
  } catch (err) {
    return fail(err);
  }
}

/** MCP handler for `bench_domain_pipeline_list` — pipeline_list filtered per domain. */
export async function toolDomainPipelineList(args = {}, opts = {}) {
  try {
    const out = await pipelineListForDomain(
      args.domain,
      { limit: args.limit },
      domainClientOpts(opts),
    );
    return okOut({
      result: `域 ${out.domain} 命中 ${out.count} 条批次（rubric_name=${out.configured_rubric_name}）`,
      ...out,
    });
  } catch (err) {
    return fail(err);
  }
}

const HANDLERS = {
  bench_batch_list: toolBatchList,
  bench_work_order_list: toolList,
  bench_work_order_claim: toolClaim,
  bench_work_order_complete: toolComplete,
  bench_run_report: toolRunReport,
  bench_verdict_list: toolVerdictList,
  bench_verdict_get: toolVerdictGet,
  bench_verdict_export: toolVerdictExport,
  bench_ruler_list: toolRulerList,
  bench_batch_compare: toolBatchCompare,
  bench_batch_quarantine: toolBatchQuarantine,
  bench_batch_quarantine_revoke: toolBatchQuarantineRevoke,
  bench_batch_quarantine_list: toolBatchQuarantineList,
  bench_domain_summary: toolDomainSummary,
  bench_cross_domain_view: toolCrossDomainView,
  bench_domain_list: toolDomainList,
  bench_domain_units: toolDomainUnits,
  bench_domain_config_set: toolDomainConfigSet,
  bench_domain_config_get: toolDomainConfigGet,
  bench_domain_prompt_create: toolDomainPromptCreate,
  bench_domain_prompt_get: toolDomainPromptGet,
  bench_domain_prompt_delete: toolDomainPromptDelete,
  bench_domain_self_heal_run: toolDomainSelfHealRun,
  bench_domain_pipeline_list: toolDomainPipelineList,
};

export const server = new Server(
  { name: "bench-ops-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params ?? {};
  const handler = HANDLERS[name];
  if (!handler) return errOut(`unknown tool: ${name}`);
  return handler(args);
});

// Only start stdio when launched as the MCP child; importing the module (tests,
// tooling) must stay side-effect free. Same guard as bench-proposal-mcp.js.
const launchedDirectly = (() => {
  try {
    return (
      process.argv[1] &&
      import.meta.url === pathToFileURL(resolve(process.argv[1])).href
    );
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  await server.connect(new StdioServerTransport());
}

/** MCP handler for `bench_batch_list` — three-domain grouped eval batches. */
export async function toolBatchList(args = {}, opts = {}) {
  try {
    const out = await listPipelineBatches(
      {
        limit: args.limit,
        domain: args.domain,
      },
      { env: opts.env, transport: opts.transport, timeoutMs: opts.timeoutMs },
    );
    return okOut(out);
  } catch (err) {
    return fail(err);
  }
}
