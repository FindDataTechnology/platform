// ── facet surface：人的信息面 CLI（human-brief/1）─────────────────────────
//
//   facet surface validate --file brief.json
//   facet surface submit --file brief.json [--actor <who>]
//   facet surface list [--state s] [--kind k] [--owner o] [--needs-human] [--open] [--q kw]
//   facet surface show --id <briefId>
//   facet surface act --id <briefId> --action <seen|read|decide|do|reply|snooze|dismiss|delegate|ask_back>
//                     [--option <id>] [--text <t>] [--until <iso>] [--reason <r>] [--to <who>] [--note <n>]
//   facet surface search <query...> [--q kw]
//   facet surface ask [question...]
//   facet surface budget
//
// 输出单行 JSON；exit code 0 成功 / 1 执行失败 / 2 用法错误。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HUMAN_BRIEF_ERROR_CODES,
  filterHumanBriefs,
  humanBriefCounts,
  humanBriefLoad,
  isBriefOpenState,
  summarizeHumanBrief,
  validateHumanBrief,
} from "../../lib/human-brief.js";
import {
  applyHumanBriefActionRecord,
  createHumanBrief,
  listHumanBriefRecords,
  readHumanBriefRecord,
} from "../../lib/human-brief-store.js";

export const SURFACE_USAGE = [
  "facet surface validate --file brief.json",
  "facet surface submit --file brief.json [--actor who]",
  "facet surface list [--state s] [--kind k] [--owner o] [--needs-human] [--open] [--q kw]",
  "facet surface show --id briefId",
  "facet surface act --id briefId --action seen|read|decide|do|reply|snooze|dismiss|delegate|ask_back [--option id] [--text t] [--until iso] [--reason r] [--to who] [--note n]",
  "facet surface search <query...>",
  "facet surface ask [question...]",
  "facet surface budget",
];

const BOOLEAN_FLAGS = new Set(["json", "help", "open", "needs-human"]);
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

function parseSurfaceArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`missing value for --${name}`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function readJsonFile(file) {
  if (!file) throw Object.assign(new Error("missing --file path"), { code: "USAGE" });
  let text;
  try {
    text = file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(file), "utf8");
  } catch (e) {
    throw Object.assign(new Error(`cannot read file ${file}: ${e?.message || e}`), { code: "BRIEF_FILE_INVALID" });
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error(`invalid JSON in ${file}: ${e?.message || e}`), { code: "BRIEF_FILE_INVALID" });
  }
}

function formatError(err) {
  const base = {
    ok: false,
    error: {
      code: err?.code ?? "HUMAN_BRIEF_ERROR",
      message: err?.message ?? String(err),
    },
  };
  if (Array.isArray(err?.details)) base.error.errors = err.details;
  else if (Array.isArray(err?.errors)) base.error.errors = err.errors;
  if (err?.details && !Array.isArray(err.details)) base.error.details = err.details;
  return base;
}

function defaultActor(deps, flags) {
  return (
    deps.actor ??
    flags.actor ??
    process.env.FACET_HUMAN_ACTOR ??
    (() => {
      try {
        return os.userInfo().username;
      } catch {
        return "unknown";
      }
    })()
  );
}

function resolveNow(deps) {
  const n = typeof deps.now === "function" ? deps.now() : deps.now;
  return typeof n === "number" ? n : Date.now();
}

function sortForHuman(briefs) {
  return [...briefs].sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 1;
    const pb = PRIORITY_RANK[b.priority] ?? 1;
    if (pa !== pb) return pa - pb;
    const da = Date.parse(a.asks?.deadline ?? a.expiresAt ?? "") || Number.MAX_SAFE_INTEGER;
    const db = Date.parse(b.asks?.deadline ?? b.expiresAt ?? "") || Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return (Date.parse(b.producedAt ?? "") || 0) - (Date.parse(a.producedAt ?? "") || 0);
  });
}

function actionInputFromFlags(flags) {
  const input = { action: flags.action };
  if (flags.option !== undefined) input.option = flags.option;
  if (flags.text !== undefined) input.text = flags.text;
  if (flags.until !== undefined) input.until = flags.until;
  if (flags.reason !== undefined) input.reason = flags.reason;
  if (flags.to !== undefined) input.to = flags.to;
  if (flags.note !== undefined) input.note = flags.note;
  return input;
}

export async function surfaceMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  const { flags, positional } = (() => {
    try {
      return parseSurfaceArgs(argv);
    } catch (err) {
      logError(JSON.stringify(formatError(err)));
      return { _failed: true, err };
    }
  })();
  if (flags?._failed) return 2;

  const cmd = String(positional[0] ?? (flags.help ? "help" : "")).trim();
  const now = resolveNow(deps);
  const dir = deps.dir ?? null;
  const actor = defaultActor(deps, flags);

  try {
    if (!cmd || cmd === "help" || flags.help) {
      log(JSON.stringify({ ok: true, usage: SURFACE_USAGE }));
      return 0;
    }

    if (cmd === "validate") {
      const raw = readJsonFile(flags.file);
      const v = validateHumanBrief(raw, { now });
      log(
        JSON.stringify({
          ok: v.ok,
          valid: v.ok,
          errors: v.errors,
          ...(v.brief
            ? { briefId: v.brief.briefId, summary: v.ok ? summarizeHumanBrief(v.brief, { now }) : null }
            : {}),
        }),
      );
      return v.ok ? 0 : 1;
    }

    if (cmd === "submit") {
      if (positional.length > 1) {
        throw Object.assign(new Error("unexpected positional arguments for surface submit"), { code: "USAGE" });
      }
      const raw = readJsonFile(flags.file);
      const record = createHumanBrief(raw, { dir, now, actor });
      log(
        JSON.stringify({
          ok: true,
          briefId: record.brief.briefId,
          brief: record.brief,
          summary: summarizeHumanBrief(record.brief, { now }),
          history: record.history,
        }),
      );
      return 0;
    }

    if (cmd === "list") {
      const records = listHumanBriefRecords({ dir });
      const state = typeof flags.state === "string" && flags.state ? flags.state : null;
      const kind = typeof flags.kind === "string" && flags.kind ? flags.kind : null;
      const owner = typeof flags.owner === "string" && flags.owner ? flags.owner : null;
      const q = typeof flags.q === "string" && flags.q ? flags.q : null;
      const needsHuman = flags["needs-human"] ? true : null;
      const includeClosed = flags.open ? false : true;
      const filtered = filterHumanBriefs(records, { q, state, kind, owner, needsHuman, includeClosed });
      const byId = new Map(records.map((r) => [r.brief.briefId, r]));
      const briefs = filtered
        .map((b) => byId.get(b.briefId))
        .filter(Boolean)
        .map((r) => ({
          ...summarizeHumanBrief(r.brief, { now }),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));
      log(
        JSON.stringify({
          ok: true,
          count: briefs.length,
          counts: humanBriefCounts(records, { now }),
          load: humanBriefLoad(records, { now }),
          briefs,
        }),
      );
      return 0;
    }

    if (cmd === "show") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("missing --id briefId"), { code: "USAGE" });
      const record = readHumanBriefRecord(id, { dir });
      if (!record) {
        throw Object.assign(new Error(`human brief not found: ${id}`), { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_NOT_FOUND });
      }
      log(
        JSON.stringify({
          ok: true,
          briefId: id,
          brief: record.brief,
          summary: summarizeHumanBrief(record.brief, { now }),
          history: record.history ?? [],
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        }),
      );
      return 0;
    }

    if (cmd === "act") {
      const id = String(flags.id ?? positional[1] ?? "").trim();
      if (!id) throw Object.assign(new Error("missing --id briefId"), { code: "USAGE" });
      if (!flags.action) throw Object.assign(new Error("missing --action"), { code: "USAGE" });
      const record = applyHumanBriefActionRecord(id, actionInputFromFlags(flags), { dir, now, actor: String(actor) });
      log(
        JSON.stringify({
          ok: true,
          briefId: id,
          brief: record.brief,
          summary: summarizeHumanBrief(record.brief, { now }),
          history: record.history ?? [],
          updatedAt: record.updatedAt,
        }),
      );
      return 0;
    }

    if (cmd === "search") {
      const q = String(flags.q ?? positional.slice(1).join(" ")).trim();
      if (!q) throw Object.assign(new Error("missing search query (e.g. facet surface search 合同)"), { code: "USAGE" });
      const records = listHumanBriefRecords({ dir });
      const matched = filterHumanBriefs(records, {
        q,
        state: typeof flags.state === "string" && flags.state ? flags.state : null,
        kind: typeof flags.kind === "string" && flags.kind ? flags.kind : null,
        owner: typeof flags.owner === "string" && flags.owner ? flags.owner : null,
        includeClosed: !flags.open,
      });
      const byId = new Map(records.map((r) => [r.brief.briefId, r]));
      const briefs = matched.map((b) => byId.get(b.briefId)).filter(Boolean).map((r) => summarizeHumanBrief(r.brief, { now }));
      log(JSON.stringify({ ok: true, query: q, count: briefs.length, briefs }));
      return 0;
    }

    if (cmd === "budget" || cmd === "ask") {
      const records = listHumanBriefRecords({ dir });
      const counts = humanBriefCounts(records, { now });
      const load = humanBriefLoad(records, { now });
      const openBriefs = records
        .map((r) => r.brief)
        .filter((b) => isBriefOpenState(b.state) && !(b.expiresAt && Date.parse(b.expiresAt) <= now));
      const pending = sortForHuman(openBriefs.filter((b) => b.needsHuman));
      const question = cmd === "ask" ? positional.slice(1).join(" ").trim() : "";
      const related = question
        ? filterHumanBriefs(records, { q: question, includeClosed: true }).map((b) => summarizeHumanBrief(b, { now }))
        : [];

      if (cmd === "budget") {
        log(JSON.stringify({ ok: true, counts, load, pending: pending.map((b) => summarizeHumanBrief(b, { now })) }));
        return 0;
      }

      const lines = pending.slice(0, 5).map((b, i) => {
        const ask =
          b.asks?.what === "decide" && Array.isArray(b.asks.options)
            ? `（选项：${b.asks.options.map((o) => `${o.id}=${o.label}`).join(" / ")}）`
            : "";
        return `${i + 1}. [${b.kind}] ${b.title}${ask}`;
      });
      const headline = pending.length
        ? `有 ${pending.length} 条需要你处理（预计 ${Math.max(1, Math.round((pending.reduce((s, b) => s + (Number(b.estSeconds) || 0), 0) / 60) * 10) / 10)} 分钟；今日预算 ${load.budgetMinutes} 分钟）：\n${lines.join("\n")}`
        : "当前没有需要你处理的条目。";
      log(
        JSON.stringify({
          ok: true,
          question: question || null,
          answer: headline,
          counts,
          load,
          needsHuman: pending.map((b) => summarizeHumanBrief(b, { now })),
          related,
        }),
      );
      return 0;
    }

    throw Object.assign(new Error(`unknown surface subcommand: ${cmd}`), { code: "USAGE" });
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default surfaceMain;