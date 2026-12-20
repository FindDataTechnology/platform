import { http, type HttpResponse } from "./http";

// Client wrappers for the owner-scoped notification channel endpoints
// (notification-channel-binding): /api/channels CRUD. A channel is a named
// (botId, chatKey) the user owns; the platform owner-notify endpoint delivers
// to every channel the owner bound.

export interface NotificationChannel {
  name: string;
  botId: string;
  chatKey: string;
  ownerEmail: string | null;
  createdAt: string;
}

async function jsonOrThrow<T>(res: HttpResponse): Promise<T> {
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

const send = (url: string, method: string, body?: unknown) =>
  http(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export async function listChannels(): Promise<NotificationChannel[]> {
  const data = await jsonOrThrow<{ channels: NotificationChannel[] }>(await http("/api/channels"));
  return data.channels;
}

export async function bindChannel(input: {
  name: string;
  botId: string;
  chatKey: string;
}): Promise<NotificationChannel> {
  return jsonOrThrow<NotificationChannel>(await send("/api/channels", "POST", input));
}

export async function unbindChannel(name: string): Promise<void> {
  await jsonOrThrow(await send(`/api/channels/${encodeURIComponent(name)}`, "DELETE"));
}
