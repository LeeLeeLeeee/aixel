import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ShortcutDialog } from '../../src/renderer/editor/ShortcutDialog'
import { TOOL_KEYS } from '../../src/renderer/editor/editorKeys'

function render(multipleCuts = false, rigLayers = false, mac = true): string {
  return renderToStaticMarkup(createElement(ShortcutDialog, { multipleCuts, rigLayers, mac, onClose: () => {} }))
}

describe('pixel editor shortcut dialog', () => {
  it('renders every assigned key and its modifier variants under the five headings', () => {
    const html = render()
    const keys = Array.from(html.matchAll(/<kbd>(.*?)<\/kbd>/g), ([, key]) => key)
    expect(keys).toEqual([
      'U', 'P', 'T', ...Object.values(TOOL_KEYS).filter(Boolean).map((key) => key.toUpperCase()),
      '?', 'Space', 'Option',
      '⌘ + Z', '⌘ + Shift + Z', '⌘ + C', '⌘ + V', '⌘ + Shift + V', '⌘ + X',
      'Shift + H', 'Shift + V', 'Shift + F', 'Shift + D', '←', '→', '↑', '↓', 'Esc',
      'Delete', 'Shift + Delete', 'Backspace', 'Shift + Backspace',
      ',', '.', 'Esc'
    ])
    expect(Array.from(html.matchAll(/<h3>(.*?)<\/h3>/g), ([, group]) => group))
      .toEqual(['도구', '보기', '편집·선택', '컷·재생', '창 닫기'])
  })

  it('explains where cut and part shortcuts are available', () => {
    const singleCut = render()
    expect(singleCut.match(/ed-shortcuts-unavailable/g)).toHaveLength(3)
    expect(singleCut).toContain('부위·동작 단계에서 씁니다.')
    expect(singleCut).toContain('컷이 둘 이상인 단계에서 씁니다.')
    expect(render(true, false).match(/ed-shortcuts-unavailable/g)).toHaveLength(1)
    expect(render(false, true).match(/ed-shortcuts-unavailable/g)).toHaveLength(2)
    expect(render(true, true)).not.toContain('ed-shortcuts-unavailable')
  })

  it('shows Ctrl and Alt on other platforms', () => {
    const html = render(true, true, false)
    expect(html).toContain('<kbd>Ctrl + Z</kbd>')
    expect(html).toContain('<kbd>Alt</kbd>')
  })
})
