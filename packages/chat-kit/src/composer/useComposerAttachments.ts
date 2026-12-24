// Attachment lifecycle for the generic composer: stage → upload → attached /
// error, with abort-on-remove and retry. Hosts inject only the transport.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerAttachmentAdapter, ComposerAttachmentItem } from "./types.js";

export interface UseComposerAttachmentsOptions {
  upload: ComposerAttachmentAdapter["upload"];
  maxFiles?: number;
}

export interface UseComposerAttachmentsResult {
  items: ComposerAttachmentItem[];
  addFiles: (files: readonly File[]) => void;
  remove: (key: string) => void;
  retry: (key: string) => void;
  clear: () => void;
  restore: (items: readonly ComposerAttachmentItem[]) => void;
  uploading: boolean;
  attached: ComposerAttachmentItem[];
}

function revokePreview(item: ComposerAttachmentItem | undefined): void {
  if (item?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(item.previewUrl);
}

function uploadErrorText(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return "上传失败";
}

export function useComposerAttachments(options: UseComposerAttachmentsOptions): UseComposerAttachmentsResult {
  const { upload, maxFiles = 8 } = options;
  const [items, setItems] = useState<ComposerAttachmentItem[]>([]);
  const itemsRef = useRef<ComposerAttachmentItem[]>([]);
  itemsRef.current = items;
  const seqRef = useRef(0);
  const controllersRef = useRef(new Map<string, AbortController>());
  const filesRef = useRef(new Map<string, File>());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const controller of controllersRef.current.values()) controller.abort();
      controllersRef.current.clear();
      for (const item of itemsRef.current) revokePreview(item);
      itemsRef.current = [];
    };
  }, []);

  const patchItem = useCallback((key: string, patch: Partial<ComposerAttachmentItem>) => {
    if (!mountedRef.current) return;
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }, []);

  const startUpload = useCallback(
    (key: string, file: File) => {
      const controller = new AbortController();
      controllersRef.current.set(key, controller);
      const onProgress = (fraction: number) => {
        const progress = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
        patchItem(key, { progress });
      };
      upload(file, { signal: controller.signal, onProgress })
        .then((result) => {
          if (controller.signal.aborted || !mountedRef.current) return;
          patchItem(key, {
            name: result.name ?? file.name,
            size: result.size ?? file.size,
            mimeType: result.mimeType ?? file.type,
            kind: result.kind,
            meta: result.meta,
            status: "attached",
            progress: 1,
            error: undefined,
          });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || !mountedRef.current) return;
          const aborted = error && typeof error === "object" && "name" in error && (error as { name?: string }).name === "AbortError";
          if (aborted) return;
          patchItem(key, { status: "error", error: uploadErrorText(error) });
        })
        .finally(() => {
          if (controllersRef.current.get(key) === controller) controllersRef.current.delete(key);
        });
    },
    [upload, patchItem],
  );

  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      const room = Math.max(0, maxFiles - itemsRef.current.length);
      const accepted = files.slice(0, room);
      if (accepted.length === 0) return;
      const staged = accepted.map((file) => {
        seqRef.current += 1;
        const key = `att-${Date.now().toString(36)}-${seqRef.current}`;
        filesRef.current.set(key, file);
        return {
          key,
          file,
          item: {
            key,
            name: file.name || "file",
            size: file.size,
            mimeType: file.type,
            status: "uploading" as const,
            progress: 0,
            ...(file.type.startsWith("image/") ? { previewUrl: URL.createObjectURL(file) } : {}),
          },
        };
      });
      setItems((prev) => [...prev, ...staged.map((entry) => entry.item)]);
      for (const entry of staged) startUpload(entry.key, entry.file);
    },
    [maxFiles, startUpload],
  );

  const remove = useCallback((key: string) => {
    controllersRef.current.get(key)?.abort();
    controllersRef.current.delete(key);
    filesRef.current.delete(key);
    const existing = itemsRef.current.find((item) => item.key === key);
    revokePreview(existing);
    setItems((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const retry = useCallback(
    (key: string) => {
      const file = filesRef.current.get(key);
      if (!file) return;
      patchItem(key, { status: "uploading", error: undefined, progress: 0 });
      startUpload(key, file);
    },
    [patchItem, startUpload],
  );

  const clear = useCallback(() => {
    for (const controller of controllersRef.current.values()) controller.abort();
    controllersRef.current.clear();
    filesRef.current.clear();
    for (const item of itemsRef.current) revokePreview(item);
    setItems([]);
  }, []);

  // Restore already-uploaded attachments when a host swaps between per-session
  // drafts. Anything still uploading or failed is dropped (the caller's
  // snapshot only persists attached items); in-flight uploads are aborted.
  const restore = useCallback((next: readonly ComposerAttachmentItem[]) => {
    for (const controller of controllersRef.current.values()) controller.abort();
    controllersRef.current.clear();
    filesRef.current.clear();
    for (const item of itemsRef.current) revokePreview(item);
    const attachedOnly = next
      .filter((item) => item.status === "attached")
      .map((item) => ({
        ...item,
        previewUrl: typeof item.meta?.url === "string" ? item.meta.url : item.previewUrl,
        status: "attached" as const,
        progress: 1,
        error: undefined,
      }));
    itemsRef.current = attachedOnly;
    setItems(attachedOnly);
  }, []);

  const uploading = items.some((item) => item.status === "uploading");
  const attached = items.filter((item) => item.status === "attached");

  return { items, addFiles, remove, retry, clear, restore, uploading, attached };
}