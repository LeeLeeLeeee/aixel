import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BASE_MAP_FILE, fitBaseMap, importBaseDeco, readBaseMap, saveBaseMap } from '../../src/core/kinds/tileBaseMap'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import {
  baseChanged, baseCounts, baseMapFileProblem, baseRedo, baseResize, baseUndo, baseVariant, baseWeightsProblem, decoFixed, emptyBaseMap,
  type BaseDeco, type BaseMapFile, type BaseMapState
} from '../../src/shared/tileBaseMap'
import type { TerrainPictureRule } from '../../src/shared/terrainDetail'

const HASH = 'a'.repeat(64)
const deco = (id: string, patch: Partial<BaseDeco> = {}): BaseDeco => ({ id, name: id, picture: { hash: HASH, ext: 'png' }, passage: 'open', collision: 'none', reaction: 'none', actionKey: '', ...patch })
const baseStateOfFour = (): BaseMapState => ({ cols: 16, rows: 10, weights: [70, 15, 10, 5], seed: 11, pins: { 4: 3 }, decos: [], deco: {} })
const drawn = (map: BaseMapState) => Array.from({ length: map.cols * map.rows }, (_, i) => baseVariant(map, i % map.cols, Math.floor(i / map.cols))).join('')

describe('W82 T3 바탕 · 비율과 다시 섞기', () => {
  it('같은 시드는 같은 바탕, 40×40에서 뽑힌 수는 비율 가까이', () => {
    const map = { ...emptyBaseMap(4), cols: 40, rows: 40 }
    expect(map.weights).toEqual([70, 15, 10, 5])
    expect(drawn(map)).toBe(drawn({ ...map }))
    const counts = baseCounts(map)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1600)
    map.weights.forEach((weight, i) => expect(Math.abs(counts[i] / 1600 * 100 - weight)).toBeLessThan(4))
  })

  it('다시 섞기(시드+1)는 고정 칸과 장식을 그대로 두고 나머지를 다시 뽑음', () => {
    const start = emptyBaseMap(4)
    const before = baseChanged(start, { pins: { 0: 2, 17: 3 }, decos: [deco('gravel')], deco: { 5: 'gravel', 40: 'gravel' } })
    const after = baseChanged(before, { seed: before.seed + 1 })
    expect(baseVariant(after, 0, 0)).toBe(2)
    expect(baseVariant(after, 1, 1)).toBe(3)
    expect(after.deco).toEqual({ 5: 'gravel', 40: 'gravel' })
    expect(drawn(after)).not.toBe(drawn(before))
    // One undo goes back to the seed before; the pins came with it.
    expect(baseUndo(after)!.seed).toBe(before.seed)
    expect(baseRedo(baseUndo(after)!)!.seed).toBe(after.seed)
  })

  it('비율은 변형마다 0~100이고 합이 100', () => {
    expect(baseWeightsProblem([70, 15, 10, 5], 4)).toBeNull()
    expect(baseWeightsProblem([70, 15, 10], 4)).toMatch('변형마다')
    expect(baseWeightsProblem([70, 20, 10, 5], 4)).toMatch('100%')
    // A 0% variant is never drawn but can still be stamped.
    const none = { ...emptyBaseMap(2), weights: [100, 0], pins: { 3: 1 } }
    expect(baseCounts(none)).toEqual([159, 1])
  })

  it('크기를 바꾸면 고정 칸과 장식이 같은 자리에 남고, 밖으로 나간 것만 빠짐', () => {
    const map = { ...emptyBaseMap(4), pins: { 0: 1, 15: 2 }, decos: [deco('g')], deco: { 159: 'g' } }
    const right = baseResize(map, 20, 12, 'right-down')
    expect(right.pins).toEqual({ 0: 1, 15: 2 })
    expect(right.deco).toEqual({ [9 * 20 + 15]: 'g' })
    const left = baseResize(map, 18, 10, 'left-down')
    expect(left.pins).toEqual({ 2: 1, 17: 2 })
    // Cells that were there keep their drawn variant, whichever side the map grows on.
    for (const grow of ['left-down', 'right-up', 'left-up'] as const) {
      const grown = { ...map, ...baseResize(map, 19, 12, grow) }
      const ox = grow.startsWith('left') ? 3 : 0, oy = grow.endsWith('up') ? 2 : 0
      for (let y = 0; y < 10; y++) for (let x = 0; x < 16; x++) expect(baseVariant(grown, x + ox, y + oy)).toBe(baseVariant(map, x, y))
      const back = { ...grown, ...baseResize(grown, 16, 10, grow === 'left-down' ? 'left-down' : grow) }
      expect(drawn(back)).toBe(drawn(map))
    }
    // W82 Tfix2: undoing a grow to the left or up puts the pattern back where it was (a state from before had no origin).
    const fresh = emptyBaseMap(4)
    const grownUp = baseChanged(fresh, baseResize(fresh, 17, 11, 'left-up'))
    const undone = baseUndo(grownUp)!
    expect(undone.origin).toBeUndefined()
    expect(drawn(undone)).toBe(drawn(fresh))
    expect(drawn(baseRedo(undone)!)).toBe(drawn(grownUp))
    const smaller = baseResize(map, 8, 10, 'right-down')
    expect(smaller.pins).toEqual({ 0: 1 })
    expect(smaller.deco).toEqual({})
  })
})

describe('W82 T3 장식 · 처음 도입 규칙과 파일 확인', () => {
  it('막힘이면 한 칸 충돌, 막힌 칸은 밟기 못 함', () => {
    expect(decoFixed(deco('s', { passage: 'blocked', reaction: 'step' }))).toMatchObject({ collision: 'cell', reaction: 'none' })
    expect(decoFixed(deco('s', { passage: 'blocked', reaction: 'inspect' }))).toMatchObject({ collision: 'cell', reaction: 'inspect' })
    expect(decoFixed(deco('s', { reaction: 'step', actionKey: 'gravel_step' }))).toMatchObject({ collision: 'none', reaction: 'step' })
  })

  it('맞지 않는 파일은 읽지 않음', () => {
    const ok = { ...emptyBaseMap(4), decos: [deco('g')], deco: { 3: 'g' } }
    expect(baseMapFileProblem(ok, 4)).toBeNull()
    expect(baseMapFileProblem(ok, 3)).toMatch('변형 수')
    expect(baseMapFileProblem({ ...ok, pins: { 160: 0 } }, 4)).toMatch('고정 칸')
    expect(baseMapFileProblem({ ...ok, pins: { 1: 5 } }, 4)).toMatch('고정 칸')
    // A pin to a variant the material lost since, and history from another variant count, are kept.
    expect(baseMapFileProblem({ ...emptyBaseMap(2), pins: { 1: 3 }, undo: [baseStateOfFour()] }, 2)).toBeNull()
    expect(baseMapFileProblem({ ...ok, deco: { 1: 'nope' } }, 4)).toMatch('장식 칸')
    expect(baseMapFileProblem({ ...ok, decos: [deco('g'), deco('g')] }, 4)).toMatch('겹칩니다')
    expect(baseMapFileProblem({ ...ok, decos: [deco('g', { reaction: 'dance' as never })] }, 4)).toMatch('장식 정의')
  })

  it('W82 Tfix2: 재질의 변형 수가 바뀌어도 고정 칸 · 장식 · 이력이 남고, 변형이 돌아오면 고정 칸과 비율도 돌아옴', () => {
    let file: BaseMapFile = { ...emptyBaseMap(4), pins: { 0: 3, 1: 1 }, decos: [deco('g')], deco: { 2: 'g' } }
    file = baseChanged(file, { weights: [55, 25, 15, 5] })
    const confirmed = { ...file, confirmed: { at: 'x', revision: 3 } }
    const two = fitBaseMap(confirmed, 2)
    expect(two.weights).toEqual([80, 20])
    expect(two.pins).toEqual({ 0: 3, 1: 1 })
    expect(two.deco).toEqual({ 2: 'g' })
    expect(two.undo).toHaveLength(1)
    expect(two.confirmed).toBeNull()
    // The pin to 변형 4 is drawn by the ratio while there are two variants, and not counted.
    expect(baseVariant(two, 0, 0)).toBeLessThan(2)
    expect(baseVariant(two, 1, 0)).toBe(1)
    expect(baseMapFileProblem(two, 2)).toBeNull()
    // Undo to a state saved with four variants keeps the two-variant ratio.
    const back = baseUndo(two)!
    expect(back.weights).toEqual([80, 20])
    expect(baseMapFileProblem(back, 2)).toBeNull()
    // Four variants again: the pin and the ratio it had are back.
    const four = fitBaseMap(two, 4)
    expect(four.weights).toEqual([55, 25, 15, 5])
    expect(baseVariant(four, 0, 0)).toBe(3)
    expect(fitBaseMap(file, 4)).toBe(file)
  })
})

describe('W82 T3 저장 · 재질 폴더', () => {
  it.each([4, 5])('변형 %i장을 읽고, basemap.json에 저장하고, 옛 판에서 온 저장과 없는 장식 그림은 거절', async (variants) => {
    registerBuiltinMethods()
    const dir = await mkdtemp(join(tmpdir(), 'aixel-basemap-'))
    try {
      const lib = await createLibrary(join(dir, 'lib'), '시험')
      const { asset } = await createKindAsset({ root: lib.root, name: '풀밭', request: '풀밭', gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants } } })
      // Before 마무리 has variants: a map with one variant, nothing to draw yet.
      const empty = (await readBaseMap(lib.root, asset.meta.assetId))!
      expect(empty.variants).toEqual([])
      expect(empty.map.weights).toEqual([100])

      const colors = ['#438575', '#5fa35a', '#e7d36b', '#7a5a3a', '#ea7257'].slice(0, variants)
      const sheet = pixelDocument(16, 16, colors)
      const layer = sheet.layers[0]
      if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
      for (const [n, color] of colors.entries()) {
        const image = blankImage(16, 16)
        for (let i = 0; i < 256; i++) setPixel(image, i % 16, Math.floor(i / 16), color)
        sheet.frames[n] = { id: `v${n}`, durationMs: 100 }
        layer.cels[`v${n}`] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
      }
      sheet.finish = { kind: 'material', route: 'drafts', swatch: null }
      await new StageStore<PixelDocument>(asset, '05-material').createDraft(sheet, 'human')

      const first = (await readBaseMap(lib.root, asset.meta.assetId))!
      expect(first.variants).toHaveLength(variants)
      expect(first.variantsFrom).toBe('마무리 작업본')
      expect(first.map).toMatchObject({ cols: 16, rows: 10, weights: variants === 5 ? [65, 15, 10, 5, 5] : [70, 15, 10, 5], revision: 0 })

      const png = join(dir, '자갈.png')
      const stone = blankImage(16, 16)
      setPixel(stone, 8, 8, '#a0a0a0')
      await writeFile(png, encodePng(stone))
      const { picture, paletteProblem } = await importBaseDeco(lib.root, asset.meta.assetId, png)
      expect(paletteProblem).toBe('게임 팔레트 밖 1픽셀 (#a0a0a0)')
      const next = baseChanged(first.map, { pins: { 4: variants - 1 }, decos: [deco('gravel', { picture })], deco: { 7: 'gravel' } })
      const saved = await saveBaseMap(lib.root, asset.meta.assetId, next, first.map)
      expect(saved.revision).toBe(1)
      expect(JSON.parse(await readFile(join(asset.dir, BASE_MAP_FILE), 'utf8'))).toMatchObject({ pins: { 4: variants - 1 }, deco: { 7: 'gravel' } })
      expect(Object.keys((await readBaseMap(lib.root, asset.meta.assetId))!.decoPictures)).toEqual(['gravel'])
      const reopening = (await readBaseMap(lib.root, asset.meta.assetId))!
      expect(reopening.map.pins[4]).toBe(variants - 1)
      expect(reopening.decoPaletteProblems[picture.hash]).toBe(paletteProblem)
      const rules: TerrainPictureRule[] = [
        { place: 'near', weight: 1 },
        { place: 'inside', cells: [2, 1], offset: [0, 0], chance: 100 },
        { place: 'top', cells: [1, 1], offset: [0, 0], chance: 100 }
      ]
      for (const terrain of rules) {
        const confirmed = { ...saved, decos: [deco('gravel', { picture, terrain })],
          confirmed: { at: new Date().toISOString(), revision: saved.revision } }
        await expect(saveBaseMap(lib.root, asset.meta.assetId, confirmed, saved)).rejects.toThrow('게임 팔레트 밖 1픽셀 (#a0a0a0)')
      }
      await expect(saveBaseMap(lib.root, asset.meta.assetId, next, first.map)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      // Two saves from the same revision at once: one is kept, the other is turned down (never both written).
      await expect(saveBaseMap(lib.root, asset.meta.assetId, saved, { ...saved, seed: saved.seed + 1 })).rejects.toThrow('다른 곳에서 바뀌었습니다')
      const twice = await Promise.allSettled([1, 2].map((n) => saveBaseMap(lib.root, asset.meta.assetId, baseChanged(saved, { seed: saved.seed + n }), saved)))
      expect(twice.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      const kept = twice.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ seed: number }>
      expect(JSON.parse(await readFile(join(asset.dir, BASE_MAP_FILE), 'utf8')).seed).toBe(kept.value.seed)
      await expect(saveBaseMap(lib.root, asset.meta.assetId, { ...saved, decos: [deco('gravel')] }, saved)).rejects.toThrow('장식 그림이 없습니다')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
