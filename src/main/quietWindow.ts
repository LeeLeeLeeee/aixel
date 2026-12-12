import type { BrowserWindowConstructorOptions } from 'electron'

/**
 * W57a: `QUIET_WINDOW=1` (set by the window checks, and by a teammate who opens the app just to look) starts aixel
 * without taking the person's focus: no Dock icon, no coming to the front, windows shown without activating.
 * Without it the app behaves as before. game-workbench reads the same name.
 */
export interface QuietWindow {
  quiet: boolean
  /** macOS activation policy to set before the app is ready; null keeps the default. */
  activationPolicy: 'accessory' | null
  /** Merged into every main window's options: created hidden (shown with showInactive) and see-through. */
  windowOptions: BrowserWindowConstructorOptions
}

export function quietWindow(env: NodeJS.ProcessEnv): QuietWindow {
  if (env.QUIET_WINDOW !== '1') return { quiet: false, activationPolicy: null, windowOptions: {} }
  return { quiet: true, activationPolicy: 'accessory', windowOptions: { show: false, opacity: 0 } }
}
