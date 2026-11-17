// Room attachment transport — the app's only platform-shaped part of the
// attachment lane (openspec: zhiyu-room-attachments-and-voice).
//
// Why this is its own module: it is the ONE thing about attachments that
// differs per client, and it is the thing a test must be able to drive. Kept
// free of `@platform/core` and of React Native imports so `node --test` can
// import it directly (Node strips the types); the caller injects `http`, RN
// supplies the FormData.
//
// The shape it must get right: RN's FormData does NOT take a Blob. It takes a
// `{ uri, name, type }` descriptor. Passing anything else uploads the literal
// string "[object Object]" and the server stores garbage — a bug that typechecks
// and passes every lint rule.

export interface RoomAttachmentFile {
  uri: string;
  name: string;
  mimeType?: string;
}

/** The RN file descriptor FormData expects. */
export function attachmentFormEntry(file: RoomAttachmentFile) {
  return {
    uri: file.uri,
    name: file.name,
    type: file.mimeType || "application/octet-stream",
  };
}

/** The room's attachment route, with the id escaped exactly once. */
export function roomAttachmentPath(roomId: string) {
  return `/api/zhiyu/rooms/${encodeURIComponent(roomId)}/attachments`;
}

/** The server's answer → this client's attachment, or a throwable reason. */
export function readUploadResult(res: { ok: boolean; status: number; body: unknown }): { id: string; status?: string } {
  const body = res.body as { attachment?: { id: string; status?: string }; error?: string } | null;
  if (!res.ok || !body?.attachment) {
    throw new Error(String(body?.error || `HTTP ${res.status}`).slice(0, 120));
  }
  return body.attachment;
}
