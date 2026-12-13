/** Read shortcut letters and numbers from the physical key, even when an IME supplies a different character. */
export function shortcutKey({ code, key, altKey }: { code?: string; key: string; altKey?: boolean }): string | null {
  if (altKey) return null
  if (code && /^(Key[A-Z]|Digit[0-9])$/.test(code)) return code.slice(-1).toLowerCase()
  if (code === 'Comma') return ','
  if (code === 'Period') return '.'
  if (code === 'Slash') return '/'
  return key.toLowerCase()
}
