import type { Locator } from '@playwright/test'

/** Set a drag field precisely while preserving its input and release events. */
export async function setDragField(locator: Locator, value: number): Promise<void> {
  await locator.evaluate((element, n) => {
    const browser = globalThis as unknown as { HTMLInputElement: { prototype: object }; KeyboardEvent: new (type: string, init: { bubbles: boolean; key: string }) => Event }
    const input = element as unknown as { dispatchEvent: (event: Event) => void }
    Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(input, String(n))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new browser.KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight' }))
  }, value)
}
