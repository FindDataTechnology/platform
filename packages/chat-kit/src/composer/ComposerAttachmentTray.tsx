// Attachment chips for the generic composer: upload progress, retry, remove.

import { useState } from "react";
import { ImageLightbox, type ImageLightboxImage } from "../ImageLightbox.js";
import type { ComposerAttachmentItem } from "./types.js";

export interface ComposerAttachmentTrayProps {
  items: readonly ComposerAttachmentItem[];
  onRemove: (key: string) => void;
  onRetry?: (key: string) => void;
  labels?: {
    uploading?: string;
    uploadError?: string;
    removeAttachment?: string;
    retryAttachment?: string;
    previewImage?: string;
    closePreview?: string;
  };
}

function formatBytes(size: number | undefined): string {
  if (size === undefined || !Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function ComposerAttachmentTray(props: ComposerAttachmentTrayProps) {
  const { items, onRemove, onRetry, labels } = props;
  const [preview, setPreview] = useState<ImageLightboxImage | null>(null);
  if (items.length === 0) return null;
  return (
    <div className="fd-chat-composer-attachments" data-testid="composer-attachments">
      {items.map((item) => {
        const uploading = item.status === "uploading";
        const error = item.status === "error";
        const metaUrl = typeof item.meta?.url === "string" ? item.meta.url : "";
        const previewSrc = item.previewUrl || metaUrl;
        const isImage = item.kind === "image" || String(item.mimeType ?? "").startsWith("image/");
        const meta = uploading
          ? `${labels?.uploading ?? "上传中"} ${Math.round((item.progress ?? 0) * 100)}%`
          : error
            ? item.error || labels?.uploadError || "上传失败"
            : formatBytes(item.size);
        return (
          <div
            key={item.key}
            className={`fd-chat-composer-attachment is-${item.status}${isImage ? " is-image" : ""}`}
            data-testid="composer-attachment"
            data-status={item.status}
            data-kind={isImage ? "image" : item.kind}
            title={item.name}
          >
            {isImage && previewSrc ? (
              <button
                type="button"
                className="fd-chat-composer-attachment-thumb"
                aria-label={`${labels?.previewImage ?? "查看大图"} ${item.name}`}
                onClick={() => setPreview({ src: previewSrc, alt: item.name })}
                data-testid="composer-attachment-preview"
              >
                <img src={previewSrc} alt={item.name} />
              </button>
            ) : null}
            <span className="fd-chat-composer-attachment-name">{item.name}</span>
            {meta ? <span className="fd-chat-composer-attachment-meta">{meta}</span> : null}
            {error && onRetry ? (
              <button
                type="button"
                className="fd-chat-composer-attachment-action"
                aria-label={`${labels?.retryAttachment ?? "重试"} ${item.name}`}
                onClick={() => onRetry(item.key)}
              >
                ↻
              </button>
            ) : null}
            <button
              type="button"
              className="fd-chat-composer-attachment-action"
              aria-label={`${labels?.removeAttachment ?? "移除"} ${item.name}`}
              onClick={() => onRemove(item.key)}
            >
              ×
            </button>
          </div>
        );
      })}
      <ImageLightbox image={preview} onClose={() => setPreview(null)} closeLabel={labels?.closePreview} />
    </div>
  );
}