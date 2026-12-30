// Full-size image preview shared by the composer attachment tray and chat
// transcript thumbnails. Closes on backdrop click or Escape.

import { useEffect } from "react";

export interface ImageLightboxImage {
  src: string;
  alt?: string;
}

export interface ImageLightboxProps {
  image: ImageLightboxImage | null;
  onClose: () => void;
  closeLabel?: string;
}

export function ImageLightbox({ image, onClose, closeLabel = "关闭图片预览" }: ImageLightboxProps) {
  useEffect(() => {
    if (!image) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [image, onClose]);

  if (!image) return null;
  return (
    <div
      className="fd-chat-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={image.alt || closeLabel}
      data-testid="image-lightbox"
      onClick={onClose}
    >
      <button
        type="button"
        className="fd-chat-image-lightbox-close"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      >
        ×
      </button>
      <img
        className="fd-chat-image-lightbox-image"
        src={image.src}
        alt={image.alt ?? ""}
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  );
}
