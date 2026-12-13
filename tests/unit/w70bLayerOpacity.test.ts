import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultLayerOpacity, parseLayerOpacity, withLayerOpacity, type LayerOpacity } from '../../src/renderer/editor/layerOpacity'
import { colorSeenAt, colorShownAt, drawComposite } from '../../src/renderer/editor/paint'
import { checksStale } from '../../src/renderer/stage/useStageChecks'
import type { StageView } from '../../src/shared/stages'
import { LayersPanel } from '../../src/renderer/editor/Panels'
import type { EditorLayer, EditorView } from '../../src/shared/editor'

const layer = (id: string, kind: EditorLayer['kind'], extra: Partial<EditorLayer> = {}): EditorLayer => ({
  id, name: id, kind, kindLabel: kind === 'reference' ? '밑바탕' : '그림', visible: true, lockedWhy: null, referenceDeleteWhy: null, cells: [null], ...extra
})

const view = (layers: EditorLayer[]): EditorView => ({ width: 1, height: 1, layers, drawOrder: layers.map((l) => l.id) }) as unknown as EditorView // only the fields the drawing reads

/** The globalAlpha each layer is drawn with, in drawing order. */
function alphas(layers: EditorLayer[], opts: Partial<Parameters<typeof drawComposite>[3]> = {}): number[] {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
  const seen: number[] = []
  const ctx = { globalAlpha: 1, clearRect: vi.fn(), drawImage(this: { globalAlpha: number }) { seen.push(this.globalAlpha) } }
  drawComposite(ctx as unknown as CanvasRenderingContext2D, view(layers), new Map(layers.map((l) => [l.id, l])), { references: true, fadeAbove: null, underlayView: false, ...opts }) // a stand-in that records alpha
  return seen
}

afterEach(() => vi.unstubAllGlobals())

describe('W70b 레이어 투명도: each layer drawn at its own view opacity in the editor only', () => {
  const ref = layer('ref', 'reference')
  const body = layer('body', 'pixel')
  const top = layer('top', 'fx')

  it('draws the defaults as before: 밑바탕 45 %, the others whole', () => {
    expect(defaultLayerOpacity('reference')).toBe(45)
    expect(alphas([ref, body, top])).toEqual([0.45, 1, 1])
  })

  it('draws each layer at the value set for it', () => {
    const values: Record<string, number> = { ref: 80, body: 40 }
    expect(alphas([ref, body, top], { opacity: (l) => values[l.id] ?? defaultLayerOpacity(l.kind) })).toEqual([0.8, 0.4, 1])
  })

  it('가려진 곳 보기 fades the layers in front to a quarter of their own value, 밑바탕 aside', () => {
    const values: Record<string, number> = { top: 60 }
    const ref2 = layer('ref2', 'reference')
    expect(alphas([body, top, ref2], { fadeAbove: 'body', opacity: (l) => values[l.id] ?? defaultLayerOpacity(l.kind) })).toEqual([1, 0.15, 0.45])
  })

  it('keeps only values other than the default, and drops what it cannot read', () => {
    let values = withLayerOpacity({}, body, 30)
    values = withLayerOpacity(values, ref, 45)
    expect(values).toEqual({ body: 30 })
    expect(withLayerOpacity(values, body, 100)).toEqual({})
    expect(parseLayerOpacity('{"body":30,"x":"a","y":140}')).toEqual({ body: 30 })
    expect(parseLayerOpacity('not json')).toEqual({})
  })
})

describe('W70b 레이어 투명도: the layer list', () => {
  const opacity = (values: Record<string, number>): LayerOpacity => ({ of: (l) => values[l.id] ?? defaultLayerOpacity(l.kind), set: vi.fn() })
  const panel = (values: Record<string, number>, fadeAbove = false, wholeFade = false): string => {
    const layers = [layer('ref', 'reference'), layer('body', 'pixel')]
    return renderToStaticMarkup(createElement(LayersPanel, {
      view: view(layers), activeId: 'body', onActive: vi.fn(), onVisible: vi.fn(), onMove: vi.fn(), onRename: vi.fn(), onAdd: vi.fn(),
      onAddReference: vi.fn(), onDeleteReference: vi.fn(), opacity: opacity(values), fadeAbove, wholeFade
    }))
  }

  it('shows each faded layer\'s value and says only the view changes', () => {
    const markup = panel({ body: 40 })
    expect(markup).toContain('보임 45%')
    expect(markup).toContain('보임 40% · 고치는 중')
    expect(markup).toContain('aria-label="보기 불투명도"')
    expect(markup).toContain('보기만 옅게 · 결과 그림은 그대로 · 칠하는 동안은 칠하는 칸만 진하게')
  })

  it('says how 가려진 곳 보기 meets the values when it is on', () => {
    expect(panel({})).not.toContain('¼')
    expect(panel({}, true)).toContain('가려진 곳 보기는 고른 레이어 위를 각자 값의 ¼로')
  })

  it('says the layer values wait while 위 그림 옅게 fades the whole work', () => {
    const markup = panel({ body: 40 }, true, true)
    expect(markup).toContain('보기만 옅게 · 결과 그림은 그대로 · 「위 그림 옅게」를 켠 동안은 그 막대만 씀')
    expect(markup).not.toContain('¼')
    expect(markup).not.toContain('칠하는 동안')
  })
})

describe('W70b 리뷰 7: the eyedropper picks the colour seen', () => {
  const green = layer('green', 'pixel', { cells: ['#00ff00'] })
  const red = layer('red', 'pixel', { cells: ['#ff0000'] })
  const both = view([green, red])
  const map = new Map([green, red].map((l) => [l.id, l]))

  it('skips a layer at 0 % and takes the one under it', () => {
    expect(colorSeenAt(both, map, 0, 0, (l) => (l.id === 'red' ? 0 : 100))).toBe('#00ff00')
  })

  it('still takes a faint layer above 0 %, and the front layer without view opacities', () => {
    expect(colorSeenAt(both, map, 0, 0, (l) => (l.id === 'red' ? 10 : 100))).toBe('#ff0000')
    expect(colorSeenAt(both, map, 0, 0)).toBe('#ff0000')
  })
})

describe('W70b 리뷰 4: 다시 검사 in the editor has work on the same terms as on the stage screen', () => {
  // Only the fields checksStale reads.
  const stage = (extra: Record<string, unknown>): StageView => ({ checks: { checks: [{ amount: '3칸' }] }, kindPanel: null, ...extra }) as unknown as StageView

  it('is stale for a tileset judged before its 「이어 붙인 섬」 picture existed, though every row is current', () => {
    expect(checksStale(stage({ kindPanel: { finish: { kind: 'tileset' }, review: [{ label: '타일' }] } }))).toBe(true)
    expect(checksStale(stage({ kindPanel: { finish: { kind: 'tileset' }, review: [{ label: '이어 붙인 섬' }] } }))).toBe(false)
  })

  it('is stale when a row says 다시 검사 필요', () => {
    expect(checksStale(stage({}))).toBe(false)
    expect(checksStale(stage({ checks: { checks: [{ amount: '다시 검사 필요' }] } }))).toBe(true)
  })
})

describe('W70b 리뷰2 6·7: the eyedropper and the readout take what is drawn', () => {
  const blue = layer('blue', 'rig-part', { cells: ['#0000ff'] })
  const ref = layer('ref', 'reference', { cells: ['#00ff00'] })
  const v = view([ref, blue])
  const map = new Map([ref, blue].map((l) => [l.id, l]))

  it('takes the hidden red drawn out over the blue in front, as its own colour', () => {
    expect(colorShownAt(v, map, 0, 0, { pulled: { own: ['#ff0000'] }, focus: { cells: [null] } })).toBe('#ff0000')
  })

  it('takes nothing of the part drawn over while the rig layer is at 0 %', () => {
    const zero = (l: EditorLayer) => (l.kind === 'rig-part' ? 0 : 100)
    expect(colorShownAt(v, map, 0, 0, { pulled: { own: ['#ff0000'] }, focusOpacity: 0, opacity: zero })).toBe('#00ff00')
  })

  it('takes a 0 % reference under 밑바탕 보기, which draws it whole', () => {
    const v2 = view([ref])
    const only = new Map([[ref.id, ref]])
    expect(colorShownAt(v2, only, 0, 0, { opacity: () => 0 })).toBeNull()
    expect(colorShownAt(v2, only, 0, 0, {})).toBe('#00ff00')
  })
})
