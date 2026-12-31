import { useEffect, useRef } from "react";

/** The conversation's mouth: one input, one send/stop control. Hosts supply
 *  copy and callbacks; attachments/voice may sit in `leading`/`trailing`. */
export function ComposerShell({
  value,
  onChange,
  onSend,
  onStop,
  placeholder = "",
  sending = false,
  disabled = false,
  leading,
  trailing,
  className = "",
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onStop?: () => void;
  placeholder?: string;
  sending?: boolean;
  disabled?: boolean;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: value is the TRIGGER (the textarea re-measures after each change); the effect body only reads the DOM node
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);
  return (
    <div className={`fd-composer ${className}`.trim()}>
      {leading}
      <textarea
        ref={ref}
        className="fd-composer-input"
        value={value}
        rows={1}
        placeholder={placeholder}
        disabled={disabled || sending}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!sending && value.trim()) onSend();
        }}
      />
      {trailing}
      <button
        type="button"
        className="fd-composer-send"
        data-stop={sending ? "true" : "false"}
        disabled={!sending && (disabled || !value.trim())}
        aria-label={sending ? "stop" : "send"}
        onClick={() => (sending ? onStop?.() : onSend())}
      >
        {sending ? "■" : "↑"}
      </button>
    </div>
  );
}
