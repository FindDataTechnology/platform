// Voice toggle for the generic composer. The host owns the recorder state
// machine and ASR transport; this only renders idle / requesting / recording /
// transcribing / error states and the accessible label.

import type { ComposerVoiceState } from "./types.js";

export interface ComposerVoiceButtonProps {
  voice: ComposerVoiceState & { onToggle: () => void };
  labels?: {
    voiceRecord?: string;
    voiceStop?: string;
    voiceRequesting?: string;
    voiceTranscribing?: string;
  };
}

function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <path d="M12 19v3" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

export function ComposerVoiceButton(props: ComposerVoiceButtonProps) {
  const { voice, labels } = props;
  if (voice.available === false || voice.supported === false) return null;
  const { phase } = voice;
  const busy = phase === "requesting" || phase === "transcribing";
  const recording = phase === "recording";
  const label = busy
    ? phase === "requesting"
      ? labels?.voiceRequesting ?? "正在请求麦克风…"
      : labels?.voiceTranscribing ?? "正在转写…"
    : recording
      ? labels?.voiceStop ?? "停止录音"
      : labels?.voiceRecord ?? "语音输入";
  return (
    <button
      type="button"
      className={`fd-chat-composer-icon-button fd-chat-composer-voice${recording ? " is-recording" : ""}`}
      aria-label={label}
      title={voice.error || label}
      aria-pressed={recording}
      disabled={busy}
      data-testid="composer-voice-button"
      data-phase={phase}
      onClick={voice.onToggle}
    >
      {busy ? <span className="fd-chat-composer-spinner" aria-hidden="true" /> : recording ? <StopIcon /> : <MicIcon />}
    </button>
  );
}