#!/usr/bin/env node
// 信号 → 线索 → 战役复盘 的命令行入口（真实读写 SQLite 文件，node:sqlite 内置、零依赖）。
//
//   node scripts/marketing-lead-campaign.mjs convert --db <file> --signal <file|-> \
//        [--campaign <名称>] [--campaign-id <id>] [--at <ISO 时间>]
//   node scripts/marketing-lead-campaign.mjs lookup  --db <file> \
//        (--review <review_id> | --lead <lead_id> | --signal-ref <signal_ref>)
//   node scripts/marketing-lead-campaign.mjs review  --db <file> --campaign <campaign_id>
//
// 输出：成功 → stdout 一行 JSON（ok:true）；失败 → stderr 一行 JSON（ok:false, error），退出码 1；用法错 2。

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { LeadCampaignStore, LeadCampaignError, SCHEMA } from "../lib/marketing-lead-campaign.js";

const USAGE = `usage:
  node scripts/marketing-lead-campaign.mjs convert --db <file> --signal <file|-> [--campaign <name>] [--campaign-id <id>] [--at <iso>]
  node scripts/marketing-lead-campaign.mjs lookup --db <file> (--review <review_id> | --lead <lead_id> | --signal-ref <signal_ref>)
  node scripts/marketing-lead-campaign.mjs review --db <file> --campaign <campaign_id>`;

function argOf(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] ?? null : null;
}

function openDb(dbPath) {
  if (!dbPath) throw new LeadCampaignError("DB_REQUIRED", "需要 --db <SQLite 文件路径>", 400);
  return new DatabaseSync(dbPath);
}

function main(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return 0;
  }
  if (cmd !== "convert" && cmd !== "lookup" && cmd !== "review") {
    console.error(`marketing-lead-campaign: unknown command：${cmd}\n${USAGE}`);
    return 2;
  }

  let db;
  try {
    db = openDb(argOf(argv, "db"));
    const store = new LeadCampaignStore({ db });

    if (cmd === "convert") {
      const signalPath = argOf(argv, "signal");
      if (!signalPath) throw new LeadCampaignError("SIGNAL_REQUIRED", "convert 需要 --signal <JSON 文件路径|->", 400);
      const raw = signalPath === "-" ? readFileSync(0, "utf8") : readFileSync(signalPath, "utf8");
      let signal;
      try {
        signal = JSON.parse(raw);
      } catch (err) {
        throw new LeadCampaignError("INVALID_SIGNAL_JSON", `信号 JSON 解析失败：${err.message}`, 400);
      }
      const campaignId = argOf(argv, "campaign-id");
      const campaignName = argOf(argv, "campaign");
      const campaign = campaignId ? { id: campaignId, ...(campaignName ? { name: campaignName } : {}) } : campaignName;
      const out = store.convertSignalToLead({ signal, campaign, at: argOf(argv, "at") ?? undefined });
      console.log(JSON.stringify(out));
      return 0;
    }

    if (cmd === "lookup") {
      const query = {};
      if (argOf(argv, "review")) query.review_id = argOf(argv, "review");
      if (argOf(argv, "lead")) query.lead_id = argOf(argv, "lead");
      if (argOf(argv, "signal-ref")) query.signal_ref = argOf(argv, "signal-ref");
      const out = store.lookupChain(query);
      console.log(JSON.stringify(out));
      return 0;
    }

    if (cmd === "review") {
      const campaignId = argOf(argv, "campaign");
      if (!campaignId) throw new LeadCampaignError("CAMPAIGN_REQUIRED", "review 需要 --campaign <campaign_id>", 400);
      const reviews = store.listReviews(campaignId);
      console.log(JSON.stringify({ ok: true, schema: SCHEMA, campaign_id: campaignId, reviews }));
      return 0;
    }
  } catch (err) {
    const error =
      err?.name === "LeadCampaignError"
        ? err.toJSON()
        : { code: "INTERNAL", message: (err && err.message) || String(err) };
    console.error(JSON.stringify({ ok: false, schema: SCHEMA, error }));
    return 1;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore close error */
    }
  }
}

process.exitCode = main(process.argv.slice(2));