import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RigPanel } from '../../src/renderer/editor/RigPanel'
import { Timeline } from '../../src/renderer/editor/Timeline'
import { turnCrop } from '../../src/renderer/editor/TurnPreview'
import type { EditorRig, EditorView } from '../../src/shared/editor'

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
  it('turns off 이 자세로 다시 짓기 on a cut with nothing to rebuild, while 남은 컷 모두 다시 짓기 takes the rest', () => {
    const markup = renderToStaticMarkup(RigPanel(rig('f2', ['f1', 'f3'])))
    expect(button(markup, '이 자세로 다시 짓기')).toContain('disabled')
    expect(button(markup, '이 자세로 다시 짓기')).toContain('title="이 컷은 다시 지을 것이 없습니다"')
    expect(button(markup, '남은 컷 모두 다시 짓기 · 2컷')).not.toContain('disabled')
    expect(markup).toContain('붙는 점이나 도는 점을 옮긴 뒤에 씁니다')
    expect(markup).toContain('다시 지을 컷: 컷 1, 3')
  })

  it('turns both off when no cut is marked', () => {
    const markup = renderToStaticMarkup(RigPanel(rig('f1', [])))
    expect(button(markup, '이 자세로 다시 짓기')).toContain('disabled')
    expect(button(markup, '남은 컷 모두 다시 짓기')).toContain('disabled')
    expect(markup).toContain('지금은 다시 지을 컷이 없습니다')
  })
})

function motionView(): EditorView {
  const frames = ['f1', 'f2', 'f3'].map((id) => ({ id, durationMs: 100, tags: [], cells: [null] }))
  const view: Partial<EditorView> = {
    width: 1, height: 1, frames, frameId: 'f2', tags: [], cutsWhy: null, firstCutWhy: null, tagsWhy: null,
    restoreWhy: '이 컷의 칸과 시간이 지은 그대로입니다',
    rig: { ...rig('f2', []).rig, structureWhy: '캐릭터 동작의 컷 수와 순서는 동작 화면의 컷 계획을 따릅니다' }
  }
  return view as EditorView
}

describe('W70b 28·29번: the cut strip', () => {
  const cutActions = ['복제', '삭제', '← 앞으로', '뒤로 →', '빈 컷 추가']
  const markup = renderToStaticMarkup(createElement(Timeline, {
    view: motionView(), checked: [], onChecked: vi.fn(), act: vi.fn(), onNote: vi.fn(), onRedoCuts: vi.fn(), aiCuts: null
  }))

  it('shows the fixed motion plan reason in place of the five cut buttons', () => {
    for (const name of cutActions) expect(button(markup, name)).toBe('')
    const whys = [...markup.matchAll(/class="dim-text ed-tl-why"[^>]*>([^<]*)</g)].map((m) => m[1])
    expect(whys).toEqual([
      '캐릭터 동작의 컷 수와 순서는 동작 화면의 컷 계획을 따릅니다',
      '이 컷의 칸과 시간이 지은 그대로입니다',
      '컷 오른쪽 위 네모로 고르세요'
    ])
    expect(button(markup, '이 컷 되돌리기')).toContain('disabled')
  })

  it('keeps the five cut buttons when the plan does not fix the motion cuts', () => {
    const editable = renderToStaticMarkup(createElement(Timeline, {
      view: { ...motionView(), rig: null }, checked: [], onChecked: vi.fn(), act: vi.fn(), onNote: vi.fn(), onRedoCuts: vi.fn(), aiCuts: null
    }))
    for (const name of cutActions) {
      expect(button(editable, name)).toContain(`>${name}</button>`)
      expect(button(editable, name)).not.toContain('disabled')
    }
  })

  it('names the small picture’s play 1배 재생, apart from the bottom bar’s 재생', () => {
    expect(markup).toContain('>1배 재생</button>')
  })
})
