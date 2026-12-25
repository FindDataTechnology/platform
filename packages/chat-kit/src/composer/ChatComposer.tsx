// Generic chat composer: textarea + `/`/`@` trigger menu + attachments +
// voice toggle + send/stop. Host-agnostic: no store, router or transport is
// imported; all data and side effects arrive through props/adapters.
//
// Interaction rules are inspired by the mature libraries evaluated for this
// work: assistant-ui's TriggerPopover/AttachmentDropzone, anycode-agent's
// IME-safe AcpInput, and Vercel AI Elements' PromptInput composition.

import { useEffect, useId, useRef, useState } from "react";
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  KeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { ComposerAttachmentTray } from "./ComposerAttachmentTray.js";
import { ComposerTriggerMenu } from "./ComposerTriggerMenu.js";
import { ComposerVoiceButton } from "./ComposerVoiceButton.js";
import { useComposerAttachments } from "./useComposerAttachments.js";
import { useComposerTriggers } from "./useComposerTriggers.js";
import type {
  ChatComposerLabels,
  ComposerAttachmentItem,
  ComposerMenuItem,
  ComposerMenuSource,
  ComposerTriggerToken,
  ComposerVoiceState,
} from "./types.js";

export interface ChatComposerAttachmentsProps {
  items: readonly ComposerAttachmentItem[];
  onAddFiles: (files: readonly File[]) => void;
  onRemove: (key: string) => void;
  onRetry?: (key: string) => void;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
}

export interface ChatComposerVoiceProps extends ComposerVoiceState {
  onToggle: () => void;
  onDismissError?: () => void;
}

export interface ChatComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop?: () => void;
  sending?: boolean;
  disabled?: boolean;
  placeholder?: string;
  triggerSources?: readonly ComposerMenuSource[];
  /** Return true if the host handled the pick (e.g. local command). */
  onPickItem?: (item: ComposerMenuItem, token: ComposerTriggerToken) => boolean | undefined;
  attachments?: ChatComposerAttachmentsProps;
  voice?: ChatComposerVoiceProps;
  /** Optional recorder that turns a take into a file attachment instead of text. */
  audioRecording?: ChatComposerVoiceProps;
  leading?: ReactNode;
  footer?: ReactNode;
  labels?: ChatComposerLabels;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  className?: string;
  autoFocus?: boolean;
  textareaTestId?: string;
}

const EMPTY_SOURCES: readonly ComposerMenuSource[] = [];

function PaperclipIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </svg>
  );
}

function SquareIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

export function ChatComposer(props: ChatComposerProps) {
  const {
    value,
    onChange,
    onSend,
    onStop,
    sending = false,
    disabled = false,
    placeholder,
    triggerSources = EMPTY_SOURCES,
    onPickItem,
    attachments,
    voice,
    audioRecording,
    leading,
    footer,
    labels,
    textareaRef,
    className,
    autoFocus,
    textareaTestId,
  } = props;

  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = textareaRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [dropActive, setDropActive] = useState(false);
  const menuId = useId();

  const trigger = useComposerTriggers({
    text: value,
    caret,
    sources: triggerSources,
    onPick: onPickItem,
    onTextChange: (next, nextCaret) => {
      pendingCaretRef.current = nextCaret;
      onChange(next);
    },
  });

  useEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null) return;
    pendingCaretRef.current = null;
    const el = ref.current;
    if (!el || el.value !== value) return;
    el.focus();
    const position = Math.min(Math.max(pending, 0), el.value.length);
    el.setSelectionRange(position, position);
    setCaret(position);
  }, [value, ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el || el.value !== value) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 220)}px`;
  }, [value, ref]);

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    onChange(next);
    setCaret(event.target.selectionStart ?? next.length);
  };

  const syncCaret = (event: { currentTarget: HTMLTextAreaElement }) => {
    setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
  };

  const uploading = attachments?.items.some((item) => item.status === "uploading") ?? false;
  const hasReadyAttachment = attachments?.items.some((item) => item.status === "attached") ?? false;
  const canSend = !disabled && !sending && !uploading && (value.trim().length > 0 || hasReadyAttachment);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger.handleKeyDown(event)) return;
    const native = event.nativeEvent as { isComposing?: boolean; keyCode?: number } | undefined;
    if (event.key === "Process" || native?.isComposing || native?.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!attachments) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    attachments.onAddFiles(files);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!attachments || attachments.disabled) return;
    if (!Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dropActive) setDropActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!attachments || attachments.disabled) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    setDropActive(false);
    attachments.onAddFiles(files);
  };

  const hasMenu = trigger.open && !disabled;
  const activeOptionId =
    hasMenu && trigger.flatItems.length > 0 ? `${menuId}-opt-${trigger.highlight}` : undefined;
  const voiceError =
    voice?.phase === "error" && voice.error
      ? { message: voice.error, dismiss: voice.onDismissError }
      : audioRecording?.phase === "error" && audioRecording.error
        ? { message: audioRecording.error, dismiss: audioRecording.onDismissError }
        : null;

  return (
    <div
      className={`fd-chat-composer${dropActive ? " is-dragging" : ""}${className ? ` ${className}` : ""}`}
      data-testid="chat-composer"
      data-dragging={dropActive ? "true" : undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {hasMenu ? (
        <ComposerTriggerMenu
          id={`${menuId}-menu`}
          open
          sections={trigger.sections}
          flatItems={trigger.flatItems}
          highlight={trigger.highlight}
          loading={trigger.loading}
          onHighlight={trigger.setHighlight}
          onPick={trigger.pick}
          optionIdPrefix={`${menuId}-opt`}
          emptyLabel={labels?.menuEmpty}
          loadingLabel={labels?.menuLoading}
          shortcutHint={labels?.shortcutHint}
        />
      ) : null}

      <div className="fd-chat-composer-shell">
        {attachments && attachments.items.length > 0 ? (
          <ComposerAttachmentTray
            items={attachments.items}
            onRemove={attachments.onRemove}
            onRetry={attachments.onRetry}
            labels={{
              uploading: labels?.uploading,
              uploadError: labels?.uploadError,
              removeAttachment: labels?.removeAttachment,
              retryAttachment: labels?.retryAttachment,
              previewImage: labels?.previewImage,
              closePreview: labels?.closePreview,
            }}
          />
        ) : null}

        <textarea
          ref={ref}
          className="fd-chat-composer-input"
          data-testid={textareaTestId ?? "chat-composer-input"}
          value={value}
          rows={1}
          placeholder={placeholder ?? labels?.placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          role="combobox"
          aria-expanded={hasMenu}
          aria-controls={hasMenu ? `${menuId}-menu` : undefined}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          aria-label={placeholder ?? labels?.placeholder ?? "消息"}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onClick={syncCaret}
          onSelect={syncCaret}
          onKeyUp={syncCaret}
        />

        <div className="fd-chat-composer-bar">
          <div className="fd-chat-composer-tools">
            {leading}
            {attachments ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="fd-chat-composer-file-input"
                  aria-label={labels?.attach ?? "添加附件"}
                  accept={attachments.accept}
                  multiple={attachments.multiple ?? true}
                  disabled={disabled || attachments.disabled}
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    event.target.value = "";
                    if (files.length > 0) attachments.onAddFiles(files);
                  }}
                />
                <button
                  type="button"
                  className="fd-chat-composer-icon-button"
                  aria-label={labels?.attach ?? "添加附件"}
                  title={labels?.attach ?? "添加附件"}
                  disabled={disabled || attachments.disabled}
                  data-testid="composer-attach-button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PaperclipIcon />
                </button>
              </>
            ) : null}
            {voice ? <ComposerVoiceButton voice={voice} labels={labels} /> : null}
            {audioRecording ? (
              <ComposerVoiceButton
                voice={audioRecording}
                testId="composer-record-button"
                icon="audio"
                labels={{
                  voiceRecord: labels?.audioRecord ?? "录音",
                  voiceStop: labels?.audioStop ?? "停止录音",
                  voiceRequesting: labels?.audioRequesting ?? "正在请求麦克风…",
                  voiceTranscribing: labels?.audioUploading ?? "正在上传录音…",
                }}
              />
            ) : null}
            {footer ? <div className="fd-chat-composer-footer">{footer}</div> : null}
          </div>

          <div className="fd-chat-composer-actions">
            {sending ? (
              <button
                type="button"
                className="fd-chat-composer-send is-stop"
                aria-label={labels?.stop ?? "停止"}
                title={labels?.stop ?? "停止"}
                disabled={!onStop}
                data-testid="composer-stop-button"
                onClick={onStop}
              >
                <SquareIcon />
              </button>
            ) : (
              <button
                type="button"
                className="fd-chat-composer-send"
                aria-label={labels?.send ?? "发送"}
                title={labels?.send ?? "发送"}
                disabled={!canSend}
                data-testid="composer-send-button"
                onClick={() => {
                  if (canSend) onSend();
                }}
              >
                <ArrowUpIcon />
              </button>
            )}
          </div>
        </div>
      </div>

      {voiceError ? (
        <div className="fd-chat-composer-voice-error" role="status" data-testid="composer-voice-error">
          <span>{voiceError.message}</span>
          {voiceError.dismiss ? (
            <button type="button" aria-label="关闭语音错误" onClick={voiceError.dismiss}>
              ×
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export { useComposerAttachments };