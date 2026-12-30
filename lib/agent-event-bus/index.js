// In-process AgentEventBus with append-only persistence and wildcard routing.
// Durable across process restarts when a file is supplied; the default is an
// in-memory log so unit tests and minimal deployments have no external service.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const EVENT_TYPES = new Set([
  "agent.lifecycle", "task.execution", "memory.operation", "knowledge.lifecycle", "pack.operation",
]);

function topicOf(event) {
  return `${event.category}.${event.type}`;
}

function matches(pattern, topic) {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return topic.startsWith(pattern.slice(0, -1));
  return pattern === topic;
}

/**
 * @param {{file?: string, now?: () => string, newId?: () => string}} [opts]
 */
export function createAgentEventBus(opts = {}) {
  const now = opts.now ?? (() => new Date().toISOString());
  const newId = opts.newId ?? (() => `evt-${randomUUID()}`);
  const subscriptions = new Map();
  let log = [];

  if (opts.file) {
    if (existsSync(opts.file)) {
      log = readFileSync(opts.file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } else {
      mkdirSync(dirname(opts.file), {recursive: true});
    }
  }

  function persist(event) {
    if (!opts.file) return;
    appendFileSync(opts.file, `${JSON.stringify(event)}\n`, "utf8");
  }

  return {
    async publish(input) {
      if (!EVENT_TYPES.has(input.category)) throw new Error(`unknown event category: ${input.category}`);
      const event = {
        ...input,
        eventId: newId(),
        timestamp: now(),
      };
      log.push(event);
      persist(event);
      const topic = topicOf(event);
      const handlers = [...subscriptions.values()].filter((sub) => matches(sub.pattern, topic));
      for (const sub of handlers) {
        try {
          await sub.handler(event);
        } catch (err) {
          sub.deadLetters.push({event, error: err instanceof Error ? err.message : String(err), at: now()});
        }
      }
      return {eventId: event.eventId, accepted: true, subscribersNotified: handlers.length};
    },

    subscribe(pattern, handler) {
      const id = `sub-${randomUUID()}`;
      subscriptions.set(id, {pattern, handler, deadLetters: []});
      return {
        id,
        unsubscribe: async () => { subscriptions.delete(id); },
      };
    },

    async unsubscribe(id) {
      subscriptions.delete(id);
    },

    async *replay(fromSeq = 0, pattern = "*") {
      for (let i = Math.max(0, fromSeq); i < log.length; i += 1) {
        if (matches(pattern, topicOf(log[i]))) yield log[i];
      }
    },

    deadLetters(subscriptionId) {
      return subscriptions.get(subscriptionId)?.deadLetters ?? [];
    },

    async healthCheck() {
      return {healthy: true, events: log.length, subscriptions: subscriptions.size};
    },
  };
}
