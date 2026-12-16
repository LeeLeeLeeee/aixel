import type { Page } from '@playwright/test'

/** Words cut short, controls outside the 1280×720 content, buttons under 36: none in the frame's zones. */
export async function frameFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const faults: string[] = []
    const name = (el: Element): string => `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')} 「${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 24)}」`
    for (const zone of Array.from(document.querySelectorAll('.ws-top, .ws-bar, .ws-tools, .ws-status, .ws-palette, [role="dialog"]'))) {
      for (const el of [zone, ...Array.from(zone.querySelectorAll('*'))]) {
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue
        if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
          && getComputedStyle(el).overflowX !== 'visible') faults.push(`잘림 ${name(el)} ${el.scrollWidth}>${el.clientWidth}`)
        if (el.matches('button, select, input')) {
          if (box.right > 1280.5 || box.bottom > 720.5 || box.left < -0.5 || box.top < -0.5) faults.push(`창 밖 ${name(el)}`)
          if (el.matches('button, select') && box.height < 35.5) faults.push(`36 미만 ${name(el)} ${box.height}`)
        }
      }
    }
    return faults
  })
}
