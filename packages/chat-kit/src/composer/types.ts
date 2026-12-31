// Generic composer capability contracts — no host store, transport or UI
// dependency. A host supplies data (command / mention sources), a file upload
// adapter and a voice recorder state; the kit owns the interaction rules so
// every chat surface gets the same `/`, `@`, attachment and voice behaviour.

export interface ComposerMenuItem {
  id: string;
  /** Trigger this item belongs to, e.g. "/" or "@". */
  trigger: string;
  /** Human-facing label rendered in the menu. */
  title: string;
  /** Text inserted for the trigger token. Defaults to `title`. */
  label?: string;
  description?: string;
  /** Group heading; items with the same section are rendered together. */
  section?: string;
  /** Extra case-insensitive search terms. */
  keywords?: string[];
  /** Optional input hint shown after the label (e.g. "<query>"). */
  hint?: string;
  meta?: Record<string, unknown>;
}

export interface ComposerMenuSection {
  label: string;
  items: ComposerMenuItem[];
}

export interface ComposerMenuQueryContext {
  text: string;
  caret: number;
  signal: AbortSignal;
}

export type ComposerMenuItems =
  | readonly ComposerMenuItem[]
  | ((query: string, context: ComposerMenuQueryContext) => readonly ComposerMenuItem[] | Promise<readonly ComposerMenuItem[]>);

export interface ComposerMenuSource {
  trigger: string;
  items: ComposerMenuItems;
  /** Cap items per section (default 8). */
  maxPerSection?: number;
  /** Custom matcher; default is case-insensitive contains on title/label/description/keywords. */
  filter?: (item: ComposerMenuItem, query: string) => boolean;
}

export interface ComposerTriggerToken {
  trigger: string;
  query: string;
  start: number;
  end: number;
}

export interface ComposerAttachmentItem {
  key: string;
  name: string;
  size?: number;
  mimeType?: string;
  status: "uploading" | "attached" | "error";
  progress?: number;
  error?: string;
  kind?: string;
  /** Local object URL for an image being uploaded (not persisted). */
  previewUrl?: string;
  meta?: Record<string, unknown>;
}

export interface ComposerAttachmentUploadResult {
  name?: string;
  size?: number;
  mimeType?: string;
  kind?: string;
  meta?: Record<string, unknown>;
}

export interface ComposerAttachmentUploadContext {
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface ComposerAttachmentAdapter {
  upload: (file: File, context: ComposerAttachmentUploadContext) => Promise<ComposerAttachmentUploadResult>;
}

export type ComposerVoicePhase = "idle" | "requesting" | "recording" | "transcribing" | "error";

export interface ComposerVoiceState {
  phase: ComposerVoicePhase;
  error?: string | null;
  /** When false the mic control is hidden. Defaults to true. */
  available?: boolean;
  /** False when the platform cannot record at all. Defaults to true. */
  supported?: boolean;
}

export interface ChatComposerLabels {
  send?: string;
  stop?: string;
  placeholder?: string;
  attach?: string;
  voiceRecord?: string;
  voiceStop?: string;
  voiceRequesting?: string;
  voiceTranscribing?: string;
  audioRecord?: string;
  audioStop?: string;
  audioRequesting?: string;
  audioUploading?: string;
  removeAttachment?: string;
  retryAttachment?: string;
  previewImage?: string;
  closePreview?: string;
  uploading?: string;
  uploadError?: string;
  menuEmpty?: string;
  menuLoading?: string;
  dropHint?: string;
  shortcutHint?: string;
}