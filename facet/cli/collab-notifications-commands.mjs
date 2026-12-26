// ── facet collab-notifications: notification center CLI (collab-notification/1)
//
//   facet collab-notifications list [--recipient <id>] [--status <status>]
//                                   [--category <cat>] [--channel <ch>] [--unread]
//                                   [--tenant default] [--limit N] [--all-recipients]
//   facet collab-notifications emit --source-type <type> --source-id <id> --title <text>
//                                   [--body <text>] [--category attention] [--priority normal]
//                                   [--recipient <id>] [--narrative-id <id>] [--attention-id <id>]
//                                   [--link-url <url>] [--profile-id <id>] [--profile-version <vN>]
//                                   [--immediate] [--tenant default] [--now <ms>]
//   facet collab-notifications ack --id <notificationId> [--recipient <id>] [--channel <ch>]
//                                 [--actor <id>] [--tenant default] [--now <ms>]
//   facet collab-notifications feedback --id <notificationId> --verdict useful|noisy|muted
//                                       [--reason <text>] [--channel in_app] [--recipient <id>]
//                                       [--tenant default] [--now <ms>]
//   facet collab-notifications deliver-due [--tenant default] [--now <ms>]
//
// One JSON object per line on stdout. PG-only shared 5432 (facet database by
// default). The CLI goes through the same store + pure core as HTTP.

import { createCollabNotificationsStore, emitNotification } from "../../lib/collab-notifications-store.js";
import { createCollabProfilesStore } from "../../lib/collab-profiles-store.js";
import {
  COLLAB_NOTIFICATION_API_SCHEMA,
  COLLAB_NOTIFICATION_CATEGORIES,
  COLLAB_NOTIFICATION_FEEDBACK_VERDICTS,
  COLLAB_NOTIFICATION_STATUSES,
} from "../../lib/collab-notifications.js";

export const COLLAB_NOTIFICATIONS_USAGE = [
  "usage: facet collab-notifications <list|emit|ack|feedback|deliver-due> [options]",
  "",
  "  list [--recipient <id>] [--status scheduled|pending_adapter|delivered|acked] [--category <cat>]",
  "       [--channel in_app|zhiyu_topic|agent_message] [--unread] [--all-recipients] [--limit N]",
  "  emit --source-type <type> --source-id <id> --title <text> [--body <text>] [--category attention]",
  "       [--priority low|normal|high|urgent] [--recipient <id>] [--narrative-id <id>] [--attention-id <id>]",
  "       [--link-url <url>] [--profile-id <id>] [--profile-version <vN>] [--immediate] [--now <ms>]",
  "  ack --id <notificationId> [--recipient <id>] [--channel <ch>] [--actor <id>] [--now <ms>]",
  "  feedback --id <notificationId> --verdict useful|noisy|muted [--reason <text>] [--channel in_app]",
  "           [--recipient <id>] [--now <ms>]",
  "  deliver-due [--now <ms>]",
  "",
  "common options: --tenant <id> --url <postgres-url>",
  "statuses: " + COLLAB_NOTIFICATION_STATUSES.join("/"),
  "verdicts: " + COLLAB_NOTIFICATION_FEEDBACK_VERDICTS.join("/"),
  "categories: " + COLLAB_NOTIFICATION_CATEGORIES.join("/"),
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help", "unread", "all-recipients", "immediate"]);

function parseArgs(argv) {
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
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function formatError(err) {
  return {
    ok: false,
    schema: COLLAB_NOTIFICATION_API_SCHEMA,
    error: {
      code: err?.code ?? "COLLAB_NOTIFICATION_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function nonEmpty(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function numberFlag(raw, name) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw Object.assign(new Error(`--${name} 必须是数字`), { code: "USAGE" });
  return n;
}

export async function collabNotificationsMain(argv = [], { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr.write(`${JSON.stringify(formatError(err))}\n`);
    return 2;
  }
  const { flags, positional } = parsed;
  const sub = positional[0] ?? "list";
  if (flags.help || sub === "help") {
    stdout.write(`${COLLAB_NOTIFICATIONS_USAGE}\n`);
    return 0;
  }
  const tenantId = nonEmpty(flags.tenant) || "default";
  const url = nonEmpty(flags.url) || null;
  let store = null;
  let profilesStore = null;
  try {
    const ts = numberFlag(flags.now, "now") ?? Date.now();
    if (sub === "list") {
      store = createCollabNotificationsStore({ url, env });
      const recipient = flags["all-recipients"] ? null : nonEmpty(flags.recipient) || "owner@local";
      const result = await store.listNotifications({
        tenantId,
        recipient,
        status: nonEmpty(flags.status) || null,
        category: nonEmpty(flags.category) || null,
        channel: nonEmpty(flags.channel) || null,
        unreadOnly: Boolean(flags.unread),
        limit: numberFlag(flags.limit, "limit") ?? 100,
        now: ts,
      });
      stdout.write(`${JSON.stringify({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, recipient, ...result })}\n`);
      return 0;
    }
    if (sub === "emit") {
      profilesStore = createCollabProfilesStore({ url, env });
      const profile = await profilesStore.resolveProfile({
        profileId: nonEmpty(flags["profile-id"]) || null,
        profileVersion: nonEmpty(flags["profile-version"]) || null,
        tenantId,
        role: nonEmpty(flags.role) || null,
        generation: nonEmpty(flags.generation) || null,
      });
      store = createCollabNotificationsStore({ url, env });
      const emitted = await emitNotification({
        store,
        profile,
        now: ts,
        immediate: Boolean(flags.immediate),
        input: {
          tenantId,
          recipient: nonEmpty(flags.recipient) || "owner@local",
          category: nonEmpty(flags.category) || "attention",
          sourceType: nonEmpty(flags["source-type"]),
          sourceId: nonEmpty(flags["source-id"]),
          narrativeId: nonEmpty(flags["narrative-id"]) || null,
          attentionId: nonEmpty(flags["attention-id"]) || null,
          title: nonEmpty(flags.title),
          body: flags.body ?? "",
          linkUrl: nonEmpty(flags["link-url"]) || null,
          priority: nonEmpty(flags.priority) || "normal",
        },
      });
      const notification = await store.getNotification(emitted.notificationId);
      stdout.write(`${JSON.stringify({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, emitted, notification })}\n`);
      return 0;
    }
    if (sub === "ack") {
      store = createCollabNotificationsStore({ url, env });
      const id = nonEmpty(flags.id) || positional[1];
      const result = await store.ackNotification({
        notificationId: id,
        tenantId,
        recipient: nonEmpty(flags.recipient) || null,
        channel: nonEmpty(flags.channel) || null,
        actor: nonEmpty(flags.actor) || nonEmpty(flags.recipient) || "owner@local",
        source: "cli_ack",
        now: ts,
      });
      stdout.write(`${JSON.stringify({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, ...result })}\n`);
      return 0;
    }
    if (sub === "feedback") {
      store = createCollabNotificationsStore({ url, env });
      const id = nonEmpty(flags.id) || positional[1];
      const result = await store.recordFeedback({
        notificationId: id,
        tenantId,
        recipient: nonEmpty(flags.recipient) || null,
        channel: nonEmpty(flags.channel) || "in_app",
        verdict: nonEmpty(flags.verdict) || nonEmpty(flags.feedback),
        reason: flags.reason ?? flags.note ?? null,
        actor: nonEmpty(flags.actor) || nonEmpty(flags.recipient) || "owner@local",
        now: ts,
      });
      stdout.write(`${JSON.stringify({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, ...result })}\n`);
      return 0;
    }
    if (sub === "deliver-due") {
      store = createCollabNotificationsStore({ url, env });
      const result = await store.deliverDue({ now: ts, tenantId });
      stdout.write(`${JSON.stringify({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, ...result })}\n`);
      return 0;
    }
    throw Object.assign(new Error(`未知子命令：${sub}`), { code: "USAGE" });
  } catch (err) {
    stderr.write(`${JSON.stringify(formatError(err))}\n`);
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    try { await store?.close?.(); } catch { /* best-effort close */ }
    try { await profilesStore?.close?.(); } catch { /* best-effort close */ }
  }
}