import { useCallback, useRef } from "react";

export const composerInputId = "milo-chat-input";

// These panels can be opened by a button or a typed command, so they have
// no single Radix trigger. Return to the control that was actually in use.
export function useDialogFocus(command: string) {
  const opener = useRef<HTMLElement | null>(null);
  const onOpenAutoFocus = useCallback(() => {
    // A submitted command may already have blurred or disabled the send button.
    const element = command
      ? document.querySelector(`#${composerInputId}`)
      : document.activeElement;
    opener.current = element instanceof HTMLElement ? element : null;
  }, [command]);
  const onCloseAutoFocus = useCallback((event: Event) => {
    if (
      opener.current?.isConnected &&
      !document.activeElement?.closest('[role="dialog"]')
    ) {
      event.preventDefault();
      opener.current.focus({ preventScroll: true });
    }
  }, []);
  return { onOpenAutoFocus, onCloseAutoFocus };
}
