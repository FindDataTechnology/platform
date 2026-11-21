#!/usr/bin/env node
// Switch a cell's bot rows to the fd-bot transport (unify-im-solution 2.2/3.1).
//
// The migrate script (migrate-bots-to-fd-bot.mjs) only CREATES bindings and
// leaves the row on legacy by design ("switching is a separate step after
// verify-fd-bot-doublewrite"). This is that separate step, made explicit and
// reversible in one shot: for each bot it creates (or reuses) the binding, then
// `setBotTransport(id, "fd-bot", bindingId)`. `--revert` puts every switched row
// back to legacy (bindings left on fd-bot are inert; that is accepted).
//
// Dry run by default. --apply writes. Needs:
//   DB_PATH            the cell's app.db
//   FD_BOT_URL         e.g. http://100.64.0.8:31915
//   FD_BOT_SECRET      caller credential (fd-bot currently does not enforce it)
//   FD_BOT_SUBSCRIBER_URL  <PUBLIC_BASE_URL>/api/bots/events
//   BOTS_EVENTS_TOKEN  the shared delivery token
//
// Usage:
//   node scripts/switch-bots-to-fd-bot.mjs                 # dry run, all
//   node scripts/switch-bots-to-fd-bot.mjs --apply         # create + switch
//   node scripts/switch-bots-to-fd-bot.mjs --apply --only <id>
//   node scripts/switch-bots-to-fd-bot.mjs --apply --revert  # back to legacy

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const revert = args.includes("--revert");
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;

for (const k of ["FD_BOT_URL", "FD_BOT_SUBSCRIBER_URL"]) {
  if (!process.env[k]) { console.error(`${k} is required`); process.exit(2); }
}

const db = await import("../db.js");
await db.initDb();
const { createBinding } = await import("../server/fd-bot-client.js");

const rows = db.listBots().filter((b) => (only ? b.id === only : true));
if (!rows.length) { console.error("no bot rows"); process.exit(2); }

if (revert) {
  console.log(`${apply ? "REVERT" : "revert dry-run"} — ${rows.length} row(s)\n`);
  for (const b of rows) {
    if (b.transport !== "fd-bot") { console.log(`  · ${b.name} already legacy`); continue; }
    console.log(`  · ${b.name} (${b.id}) ${b.type} fd-bot → legacy`);
    if (apply) db.setBotTransport(b.id, "legacy");
  }
  process.exit(0);
}

console.log(`${apply ? "APPLY" : "dry run"} — switching ${rows.length} row(s) to fd-bot\n`);
let failed = 0;
for (const bot of rows) {
  // Create a binding unless the row already has one (idempotent re-run).
  let bindingId = bot.fdBotBindingId;
  console.log(`  · ${bot.name} (${bot.id}) ${bot.type}` + (bindingId ? ` [reuse ${bindingId}]` : ""));
  if (!apply) { console.log("      would create binding + setBotTransport(fd-bot)"); continue; }
  try {
    if (!bindingId) {
      const created = await createBinding({
        platform: bot.type,
        credentials: bot.credentials,
        subscriberUrl: process.env.FD_BOT_SUBSCRIBER_URL,
        deliveryToken: process.env.BOTS_EVENTS_TOKEN || null,
        label: bot.name,
      });
      bindingId = created.id;
      console.log(`      binding ${bindingId}`);
    }
    db.setBotTransport(bot.id, "fd-bot", bindingId);
    console.log(`      switched → fd-bot`);
  } catch (err) {
    failed += 1;
    console.log(`      FAILED: ${err.message}`);
  }
}
console.log(`\n${apply ? "Switched" : "Planned"} ${rows.length - failed}/${rows.length}.`);
process.exit(failed ? 1 : 0);
