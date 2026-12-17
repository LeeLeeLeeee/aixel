import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RigPanel } from '../../src/renderer/editor/RigPanel'
import { turnCrop } from '../../src/renderer/editor/TurnPreview'
import type { EditorRig } from '../../src/shared/editor'

/** A width×height picture, clear but for the given cells (rgba). */
function picture(width: number, height: number, cells: [number, number][] = []): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (const [x, y] of cells) data.set([255, 0, 0, 255], (y * width + x) * 4)
  return { width, height, data, colorSpace: 'srgb' }
}

describe('W70b 23번: 고른 부위 돌려 보기 shows the part the turn moves, enlarged', () => {
  it('crops round the cells that differ, with a margin, at the largest whole zoom', () => {
    const crop = turnCrop([picture(64, 64, [[30, 20]]), picture(64, 64), picture(64, 64, [[32, 21]])], 84, 72)
    expect(crop).toEqual({ x: 27, y: 17, w: 9, h: 8, zoom: 9 })
  })

  it('keeps the whole picture when the turn changes nothing', () => {
    expect(turnCrop([picture(8, 8), picture(8, 8)], 84, 72)).toBeNull()
  })
})

const rig = (frameId: string, rebuildCuts: string[]): Parameters<typeof RigPanel>[0] => ({
  rig: {
    layerId: 'rig', stage: 'motion', partRig: 'biped', parts: [], owners: [], joints: [], ramps: [], pose: { rot: {} },
    bones: [], needsRebuild: rebuildCuts.length ? `컷 ${rebuildCuts.map((id) => id.slice(1)).join(', ')}` : null, rebuildCuts,
    rebuildWhy: null, turnWhy: null, structureWhy: null
  } satisfies EditorRig,
  frameId, selected: null, onSelect: vi.fn(), onHoverPart: vi.fn(), onFocusPart: vi.fn(), rigActive: true, bone: null, onBone: vi.fn(),
  turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn(), onNote: vi.fn(),
    range: { mode: 'part', setMode: vi.fn(), strength: 50, setStrength: vi.fn() }, points: null
})

const button = (markup: string, name: string): string => markup.match(new RegExp(`<button[^>]*>${name}</button>`))?.[0] ?? ''

describe('W70b 31·35번: 이 컷의 자세 says when to rebuild, and rebuilds every marked cut at once', () => {
  it('turns off 이 자세로 다시 만들기 on a cut with nothing to rebuild, while 남은 컷 모두 다시 만들기 takes the rest', () => {
    const markup = renderToStaticMarkup(RigPanel(rig('f2', ['f1', 'f3'])))
    expect(button(markup, '이 자세로 다시 만들기')).toContain('disabled')
    expect(button(markup, '이 자세로 다시 만들기')).toContain('title="이 컷은 다시 만들 것 없음"')
    expect(button(markup, '남은 컷 모두 다시 만들기 · 2컷')).not.toContain('disabled')
    expect(markup).toContain('점 옮긴 뒤 · 손수정 모양은 그대로')
    expect(markup).toContain('다시 만들 컷: 컷 1, 3')
  })

  it('turns both off when no cut is marked', () => {
    const markup = renderToStaticMarkup(RigPanel(rig('f1', [])))
    expect(button(markup, '이 자세로 다시 만들기')).toContain('disabled')
    expect(button(markup, '남은 컷 모두 다시 만들기')).toContain('disabled')
    expect(markup).toContain('다시 만들 컷 없음')
  })
})
