// Composer — the input driven by an injected ConversationController.
//
// Send and stop come from the controller, streaming state from its snapshot;
// nothing here knows about a host store. The host keeps the draft text so it
// survives shell swaps and prefill.
import type { ConversationController } from "./controller.js";
import { useConversationSnapshot } from "./controller.js";
import { ComposerShell } from "./ComposerShell.js";

export interface ComposerProps {
  controller: ConversationController;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function Composer({ controller, value, onChange, placeholder, disabled, className }: ComposerProps) {
  const { streaming } = useConversationSnapshot(controller);
  return (
    <ComposerShell
      value={value}
      onChange={onChange}
      sending={streaming}
      disabled={disabled}
      placeholder={placeholder}
      className={className}
      onSend={() => {
        const text = value.trim();
        if (text) controller.send(text);
      }}
      onStop={() => controller.stop()}
    />
  );
}
