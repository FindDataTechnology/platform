// Attachment chips for the generic composer: upload progress, retry, remove.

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
  if (items.length === 0) return null;
  return (
    <div className="fd-chat-composer-attachments" data-testid="composer-attachments">
      {items.map((item) => {
        const uploading = item.status === "uploading";
        const error = item.status === "error";
        const meta = uploading
          ? `${labels?.uploading ?? "上传中"} ${Math.round((item.progress ?? 0) * 100)}%`
          : error
            ? item.error || labels?.uploadError || "上传失败"
            : formatBytes(item.size);
        return (
          <div
            key={item.key}
            className={`fd-chat-composer-attachment is-${item.status}`}
            data-testid="composer-attachment"
            data-status={item.status}
            title={item.name}
          >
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
    </div>
  );
}