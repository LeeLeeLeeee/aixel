/** Menus and dialogs keep their keys even when focus is still on the control that opened them. */
export function ownsEditingKeys(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest('input:not([type="checkbox"]), select, textarea, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="dialog"], [role="alertdialog"]')) return true
  const overlays = document.querySelectorAll('[data-ws-popup-open], [role="menu"], [role="dialog"], [role="alertdialog"], dialog[open]')
  return Array.from(overlays).some((overlay) => overlay.getClientRects().length > 0)
}
