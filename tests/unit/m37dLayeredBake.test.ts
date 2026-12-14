import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { bakeLayers } from '../../src/core/layeredBake'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { inspectLayeredProp, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { EffectLayer } from '../../src/shared/effects/types'
import { blankRgba, drawLayerAt, type Rgba, type SampleSources } from '../../src/shared/layered/sample'
import type { LayerBlob, LayeredDoc, LoopLayer, LoopLayerBody } from '../../src/shared/layered/types'
import { tempLibrary } from './helpers'

const colors = ['#112233', '#eeeeee']
const dark = [17, 34, 51, 255]
const light = [238, 238, 238, 255]
const clear = [0, 0, 0, 0]
const rgbaAt = ({ data, width }: Rgba | ReturnType<typeof decodePng>, x: number, y: number) => {
  const i = (y * width + x) * 4
  return [...data.subarray(i, i + 4)]
}

function fixtures() {
  const pictures = new Map<string, Rgba>()
  const sources: SampleSources = { base: null, picture: ({ hash }) => pictures.get(hash) ?? null, palettes: { game: colors } }
  function picture(width: number, height: number, pixels: number[][] = []) {
    const hash = (pictures.size + 1).toString(16).padStart(64, '0')
    const image = blankRgba(width, height)
    pixels.forEach((pixel, i) => image.data.set(pixel, 4 * i))
    pictures.set(hash, image)
    return { hash, ext: 'png' } satisfies LayerBlob
  }
  return { picture, sources }
}

const layer = (id: string, body: LoopLayerBody, settings: Partial<LoopLayer> = {}): LoopLayer => ({
  id, name: id, x: 0, y: 0, phaseMs: 0, speed: 1, blend: 'normal', prompt: '', body, ...settings
})
const doc = (...layers: LoopLayer[]): LayeredDoc => ({ version: 1, canvas: { width: 4, height: 4 }, layers })
const orb: EffectLayer = {
  id: 'glow', trigger: 'inherit', delayMs: 0, follow: 'world', order: 0, offsetX: 0, offsetY: 0, scale: 1, style: 'orb',
  params: { color: colors[0], core: colors[1], lifeMs: 100, radius: 3, pulse: 0, pulseMs: 100 },
  curves: { opacity: [{ t: 0, value: 0.5 }, { t: 0.5, value: 0.5 }, { t: 1, value: 0.5 }] },
  colorRamp: [{ t: 0, color: colors[0] }, { t: 1, color: colors[1] }]
}

async function confirmedProp(...layers: LoopLayer[]) {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({
    root: lib.root, name: '폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'empty' },
    settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1,
      shadow: false, view: 'side', light: null, exitFrame: false } }
  })
  const image = blankImage(4, 4)
  setPixel(image, 0, 3, colors[0])
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const base = layer('base', { kind: 'still', width: 4, height: 4, image: { hash: blob.hash, ext: 'png' } }, { base: true })
  const stage = new StageStore<PixelDocument>(asset, '05-prop')
  await stage.createDraft({
    ...pixelDocument(4, 4, colors, blob), layered: doc(...layers, base),
    finish: { kind: 'prop', anchor: { x: 0, y: 3 }, collision: { x: 0, y: 3, width: 1, height: 1 }, light: null }
  }, 'human', { inputs: [], startedFrom: null })
  await stage.commitVersion('human')
  return { lib, assetId: asset.meta.assetId }
}

describe('M37d 레이어 시트 굽기', () => {
  it('빈 층을 빼고 숨긴 층과 캔버스 밖 칸까지 굽고, 속도와 시작 위치를 시트에 반영합니다', () => {
    const { picture, sources } = fixtures()
    const base = layer('rock', { kind: 'still', width: 4, height: 4, image: picture(4, 4, [dark]) }, { base: true })
    const frames = layer('spray', {
      kind: 'frames', width: 2, height: 1, cuts: [
        { image: picture(2, 1, [light, clear]), durationMs: 60 },
        { image: picture(2, 1, [dark, light]), durationMs: 120 }
      ]
    }, { x: -1, y: 1, phaseMs: 60, speed: 2, hidden: true })
    const scroll = layer('stream', {
      kind: 'scroll', width: 2, height: 2, pattern: picture(1, 2, [dark, light]), patternWidth: 1, patternHeight: 2,
      mask: picture(2, 2, [light, clear, light, clear]), direction: 'down', pxPerSec: 24
    }, { x: 2, y: 1, phaseMs: 42 })
    const empty = layer('empty', { kind: 'still', width: 2, height: 2, image: null })
    const document = doc(empty, frames, scroll, base)
    const baked = bakeLayers(document, sources, colors)
    expect(baked.issues).toEqual([])
    expect(baked.manifest.layers.map(({ id, order, durations, x, y }) => ({ id, order, durations, x, y }))).toEqual([
      { id: 'rock', order: 0, durations: [1000], x: 0, y: 0 },
      { id: 'stream', order: 1, durations: [42, 41], x: 2, y: 1 },
      { id: 'spray', order: 2, durations: [60, 30], x: -1, y: 1 }
    ])
    expect(baked.rows[1]).toMatchObject({ edgeDifferences: 1 })
    expect(baked.rows[2]).toMatchObject({ hidden: true, outside: 1 })
    const scrollSheet = decodePng(baked.files[1].bytes)
    expect([rgbaAt(scrollSheet, 0, 0), rgbaAt(scrollSheet, 1, 0), rgbaAt(scrollSheet, 2, 0)]).toEqual([light, clear, dark])
    const frameSheet = decodePng(baked.files[2].bytes)
    expect([rgbaAt(frameSheet, 0, 0), rgbaAt(frameSheet, 1, 0), rgbaAt(frameSheet, 2, 0)]).toEqual([dark, light, light])
    const first = decodePng(baked.picture)
    expect([first.width, first.height]).toEqual([4, 4])
    expect([rgbaAt(first, 0, 1), rgbaAt(first, 2, 1), rgbaAt(first, 3, 1)]).toEqual([light, light, clear])
    expect(bakeLayers(document, sources, colors)).toEqual(baked)
  })

  it('값과 합친 첫 컷의 섞인 색을 팔레트로 옮기고 진하기를 보존합니다', () => {
    const { picture, sources } = fixtures()
    const base = layer('base', { kind: 'still', width: 4, height: 4, image: picture(4, 4, [dark]) }, { base: true })
    const glow = layer('mist', { kind: 'values', everyMs: 100, variants: 2, seed: 23, layers: [orb] }, { x: 1, y: 1, phaseMs: 50, blend: 'add' })
    const baked = bakeLayers(doc(glow, base), sources, colors, true)
    expect(baked.issues).toEqual([])
    expect(baked.adjusted.map(({ name }) => name)).toEqual(['mist', '합친 첫 컷'])
    expect(baked.adjusted.every(({ count, picture }) => count > 0 && picture?.startsWith('data:image/png;base64,'))).toBe(true)
    const entry = baked.manifest.layers[1]
    expect(entry).toMatchObject({ frameCount: 10, durations: Array(10).fill(20), columns: 4, blend: 'add' })
    expect(entry.x).toBeLessThan(0)
    expect(entry.y).toBeLessThan(0)
    const sheet = decodePng(baked.files[1].bytes)
    const first = drawLayerAt(glow, 0, sources)!
    for (let y = 0; y < first.image.height; y++) {
      for (let x = 0; x < first.image.width; x++) {
        const raw = rgbaAt(first.image, x, y)
        const pixel = rgbaAt(sheet, first.x + x - entry.x, first.y + y - entry.y)
        expect(pixel[3]).toBe(raw[3])
        if (pixel[3]) expect([dark.slice(0, 3), light.slice(0, 3)]).toContainEqual(pixel.slice(0, 3))
      }
    }
    expect(rgbaAt(sheet, sheet.width - 1, sheet.height - 1)).toEqual(clear)
  })

  it('보이지 않는 컷의 칠한 색과 값 레이어의 팔레트 밖 입력을 막습니다', () => {
    const { picture, sources } = fixtures()
    const spray = layer('spray', { kind: 'frames', width: 1, height: 1, cuts: [
      { image: picture(1, 1, [light]), durationMs: 100 },
      { image: picture(1, 1, [[170, 187, 204, 255]]), durationMs: 100 }
    ] }, { x: -20, hidden: true })
    const value = { ...orb, colorRamp: [{ t: 0, color: '#aabbcc' }] }
    const mist = layer('mist', { kind: 'values', everyMs: 100, variants: 1, seed: 23, layers: [value] })
    const baked = bakeLayers(doc(mist, spray), sources, colors)
    expect(baked.issues).toEqual(expect.arrayContaining([
      'spray 2번째 컷에 팔레트 밖 색 #aabbcc가 1칸 있습니다.',
      'mist에 팔레트 밖 입력 색 #aabbcc가 있습니다.'
    ]))
    expect(baked.files).toEqual([])
  })

  it('검사 기준 게임을 고르면 값 레이어의 색 번호를 그 게임 팔레트에서 읽고 보냅니다', async () => {
    const value: EffectLayer = {
      ...orb, params: { ...orb.params, core: colors[0] },
      colorRamp: [{ t: 0, color: { palette: 'game', index: 1 } }, { t: 1, color: { palette: 'game', index: 1 } }]
    }
    const glow = layer('glow', { kind: 'values', everyMs: 100, variants: 2, seed: 23, layers: [value] })
    const { lib, assetId } = await confirmedProp(glow)
    const gameId = 'check-game'
    const gamePalette = [colors[0], '#ff0000']
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), gameId + '.json'), {
      schemaVersion: 1, gameId, version: 1, view: 'side', camera: 'side', tileSize: { width: 32, height: 32 }, palette: gamePalette,
      style: null, referenceHeight: null, characters: [], items: []
    })
    const assetPreview = await inspectLayeredProp(lib, assetId, 1, null)
    const gamePreview = await inspectLayeredProp(lib, assetId, 1, gameId)
    expect(assetPreview).not.toHaveProperty('roomWarning')
    expect(gamePreview.roomWarning).toContain('한 칸 크기는 게임이 32px, 이 소품은 16px입니다.')
    expect(assetPreview.issues).toEqual([])
    expect(gamePreview.issues).toEqual([])
    expect(gamePreview.picture).not.toBe(assetPreview.picture)
    await expect(sendToGame(lib, assetId, 1, { exportGameId: gameId })).resolves.toMatchObject({ exportVersion: 1 })
    const dir = libraryPaths.export(lib.root, assetId)
    expect(JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))).toMatchObject({ palette: { colors: gamePalette } })
    expect(Buffer.from(gamePreview.picture.split(',')[1], 'base64')).toEqual(await readFile(join(dir, 'prop.png')))
  })

  it('보내기 검사에서 빠진 빈 프레임과 빈 값 레이어의 이름을 알려 줍니다', async () => {
    const foam = layer('foam', { kind: 'frames', width: 2, height: 1, cuts: [] }, { name: '아래 거품' })
    const mist = layer('mist', { kind: 'values', everyMs: 100, variants: 1, seed: 23, layers: [{ ...orb, hidden: true }] }, { name: '물안개' })
    const { lib, assetId } = await confirmedProp(foam, mist)
    const preview = await inspectLayeredProp(lib, assetId, 1, null)
    expect(preview).toMatchObject({
      issues: [], rows: [{ id: 'base' }], emptyLayers: [{ name: '물안개', kind: 'values' }, { name: '아래 거품', kind: 'frames' }]
    })
  })

  it('정사각에 가까운 배치가 넘치면 맞는 열 수를 쓰고 어떤 배치도 안 맞으면 막습니다', () => {
    const { picture, sources } = fixtures()
    const image = picture(600, 250)
    const cuts = Array.from({ length: 5 }, () => ({ image, durationMs: 100 }))
    const fit = layer('fits', { kind: 'frames', width: 600, height: 250, cuts: cuts.slice(0, 4) })
    const fits = bakeLayers(doc(fit), sources, colors)
    expect(fits.issues).toEqual([])
    expect(fits.manifest.layers[0]?.columns).toBe(1)
    const tooBig = layer('too-big', { kind: 'frames', width: 600, height: 250, cuts })
    expect(bakeLayers(doc(tooBig), sources, colors).issues).toContain('too-big · 레이어 시트의 가로 또는 세로가 1024px를 넘습니다.')
  })
})
