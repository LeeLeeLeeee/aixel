import { copyFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { effectMethodFor, readEffectData } from '../../src/core/effectAssets'
import { previewPath, readPreview } from '../../src/core/effectPreview'
import { createEffectSet, effectSetView, setPhaseEffect } from '../../src/core/effectSets'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { kindExporter } from '../../src/core/kinds/export'
import { bakeLayeredEffect, layeredEffectProblems, valueLayerId } from '../../src/core/layeredBake'
import { libraryPaths, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng } from '../../src/core/png'
import { inspectEffects, sendEffectSet } from '../../src/core/sendEffects'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { exportStageOf } from '../../src/core/stages/kinds'
import { newEffectLayer } from '../../src/shared/effects/params'
import { drawEffectLayer, type Rgba } from '../../src/shared/layered/sample'
import { parseLayered } from '../../src/shared/layered/validate'
import { effectLayeredFromTemplate } from '../../src/shared/layered/templates'
import type { EffectSheetLayerJson, LayeredEffectJson, LoopLayer } from '../../src/shared/layered/types'
import { colors, explosion, layeredEffect, magicCircle, pictures, solid } from '../fixtures/layeredEffects'
import { tempLibrary } from './helpers'

const META = { id: 'effect-test', name: '시험' }
const GAME_ID = /^[a-z][a-z0-9-]{0,47}$/

const sheetOf = (effect: LayeredEffectJson, id: string) => effect.layers.find((layer): layer is EffectSheetLayerJson => layer.id === id && layer.style === 'sheet')

describe('M38 E3 레이어 이펙트 굽기', () => {
  it('폭발: 시트 층 1 + 값 층 3, 앞뒤 순서 3/2/1/−1, 더하기, 숨긴 안 층 뺌, 가로 한 줄 시트', () => {
    const { put, sources } = pictures()
    const baked = bakeLayeredEffect(explosion(put), sources, colors, META)
    expect(baked.issues).toEqual([])
    const { effect } = baked
    expect(effect.layers.map(({ id, style, order, blend, delayMs }) => ({ id, style, order, blend, delayMs }))).toEqual([
      { id: 'lines-burst', style: 'lines', order: 3, blend: 'add', delayMs: 0 },
      { id: 'sparks-burst', style: 'sparks', order: 2, blend: 'add', delayMs: 0 },
      { id: 'blast', style: 'sheet', order: 1, blend: undefined, delayMs: 0 },
      { id: 'smoke-puff', style: 'dust', order: -1, blend: undefined, delayMs: 120 }
    ])
    expect(effect.layers.every((layer) => GAME_ID.test(layer.id) && layer.trigger === 'inherit' && !('hidden' in layer))).toBe(true)
    expect(effect.layers.some((layer) => 'lasts' in layer && layer.style !== 'sheet')).toBe(false)
    expect(sheetOf(effect, 'blast')).toMatchObject({
      sheet: { file: 'layers/blast.png', frameWidth: 48, frameHeight: 48, frameCount: 6, durations: [70, 70, 70, 70, 70, 70], loop: false, anchor: { x: 24, y: 32 } },
      offsetX: 0, offsetY: 0, scale: 1, lasts: 'once', follow: 'world'
    })
    expect(baked.files.map(({ path }) => path)).toEqual(['layers/blast.png'])
    expect(decodePng(baked.files[0].bytes)).toMatchObject({ width: 288, height: 48 })
    expect(baked.valueLayers).toEqual(['충격선', '불똥', '연기'])
    expect(effect).not.toHaveProperty('seed')
  })

  it('보내기 검사에서 위상이 바뀐 컷의 시트 위치와 컷 안 문제 칸을 돌려준다', () => {
    const { put, sources } = pictures()
    const doc = explosion(put)
    const bad = solid(48, 48, colors[1])
    bad.data.set([0, 1, 2, 255], (4 * 48 + 3) * 4)
    const badImage = put(bad)
    const layers = doc.layers.map((layer): LoopLayer => {
      if (layer.id !== 'blast' || layer.body.kind !== 'frames') return layer
      const cuts = layer.body.cuts.map((cut, i) => i === 0 ? { ...cut, image: badImage } : cut)
      return { ...layer, phaseMs: 70, play: { ...layer.play!, lasts: 'cast' }, body: { ...layer.body, cuts } }
    })
    const baked = bakeLayeredEffect({ ...doc, layers }, sources, colors, META, false, { locate: true })
    expect(baked.failure).toMatchObject({
      target: { cutLabel: '1번째 컷' },
      location: {
        spot: { layerId: 'blast', cells: [{ x: 3, y: 4 }] },
        picture: { sheetBounds: { x: 240, y: 0, w: 48, h: 48 }, cellCount: 1 }
      }
    })
  })

  it('정지 레이어의 팔레트 문제에 첫 컷의 시트 영역을 돌려준다', () => {
    const { put, sources } = pictures()
    const doc = explosion(put)
    const bad = solid(48, 48, colors[1])
    bad.data.set([0, 1, 2, 255], (4 * 48 + 3) * 4)
    const image = put(bad)
    const layers = doc.layers.map((layer): LoopLayer => layer.id === 'blast'
      ? { ...layer, body: { kind: 'still', width: 48, height: 48, image } }
      : layer)
    const baked = bakeLayeredEffect({ ...doc, layers }, sources, colors, META, false, { locate: true })
    expect(baked.failure).toMatchObject({
      target: { cutLabel: '1번째 컷' },
      location: {
        spot: { layerId: 'blast', cells: [{ x: 3, y: 4 }] },
        picture: { sheetBounds: { x: 0, y: 0, w: 48, h: 48 }, cellCount: 1 }
      }
    })
  })

  it('레이어 상자가 기준점을 비켜 가면 sheet.anchor가 칸 밖으로 나가고, 값 층은 기준점까지의 거리만큼 옮겨 보냅니다', () => {
    const { put, sources } = pictures()
    const doc = explosion(put)
    const moved = { ...doc, layers: doc.layers.map((layer) => layer.id === 'blast' ? { ...layer, x: 40, y: -20 } : layer.id === 'lines' ? { ...layer, x: 30, y: 45 } : layer) }
    const { effect, issues } = bakeLayeredEffect(moved, sources, colors, META)
    expect(issues).toEqual([])
    expect(sheetOf(effect, 'blast')?.sheet.anchor).toEqual({ x: -8, y: 60 })
    expect(effect.layers.find(({ id }) => id === 'lines-burst')).toMatchObject({ offsetX: -2, offsetY: 5 })
  })

  it('마법진: 시트 3장, 모두 정한 시간 3000ms, 더하기 2개, 실제 시간 알림은 바퀴가 맞지 않는 것만', () => {
    const { put, sources } = pictures()
    const baked = bakeLayeredEffect(magicCircle(put), sources, colors, META)
    expect(baked.issues).toEqual([])
    const { effect } = baked
    expect(effect.layers.map(({ id, style, order, blend }) => ({ id, style, order, blend }))).toEqual([
      { id: 'rise', style: 'sheet', order: 1, blend: 'add' },
      { id: 'band', style: 'sheet', order: -1, blend: 'add' },
      { id: 'rune', style: 'sheet', order: -2, blend: undefined }
    ])
    expect(effect.layers.every((layer) => 'lasts' in layer && JSON.stringify(layer.lasts) === '{"ms":3000}')).toBe(true)
    expect(sheetOf(effect, 'rune')?.sheet).toMatchObject({ frameWidth: 80, frameHeight: 40, frameCount: 4, durations: [120, 120, 120, 120], loop: true, anchor: { x: 40, y: 20 } })
    expect(baked.notes).toEqual([
      '떠오르는 빛: 정한 시간 3000ms → 실제 3600ms 보임 (한 바퀴 1200ms)',
      '원 문양: 정한 시간 3000ms → 실제 3360ms 보임 (한 바퀴 480ms)'
    ])
    for (const { path, bytes } of baked.files) {
      const image = decodePng(bytes)
      const sheet = sheetOf(effect, path.slice('layers/'.length, -'.png'.length))!.sheet
      expect([image.width, image.height]).toEqual([sheet.frameWidth * sheet.frameCount, sheet.frameHeight])
    }
  })

  it('배율이 없는 문서를 100%로 읽고, 그림 배율은 원본 시트 크기와 컷 시간을 유지한 채 게임에 보냅니다', () => {
    const { put, sources } = pictures()
    const legacy = parseLayered(explosion(put))
    const picture = { ...legacy.layers.find(({ id }) => id === 'blast')!, x: 40, y: -20 }
    expect(picture.scale).toBeUndefined()
    expect(drawEffectLayer(picture, 0, 480, sources)?.image).toMatchObject({ width: 48, height: 48 })
    const layers = legacy.layers.map((layer) => layer.id === 'blast' ? { ...picture, scale: 1.5 }
      : layer.id === 'lines' ? { ...layer, scale: 1.5 } : layer)
    expect(drawEffectLayer(layers.find(({ id }) => id === 'blast')!, 0, 480, sources)).toMatchObject({
      x: 40, y: -20, image: { width: 72, height: 72 }
    })
    const original = bakeLayeredEffect(legacy, sources, colors, META)
    const baked = bakeLayeredEffect(parseLayered({ ...legacy, layers }), sources, colors, META)
    expect(baked.issues).toEqual([])
    expect(sheetOf(baked.effect, 'blast')).toMatchObject({
      scale: 1.5, offsetX: 8, offsetY: -60,
      sheet: { frameWidth: 48, frameHeight: 48, durations: [70, 70, 70, 70, 70, 70], anchor: { x: 0, y: 0 } }
    })
    const line = original.effect.layers.find(({ id }) => id === 'lines-burst')!
    expect(baked.effect.layers.find(({ id }) => id === line.id)?.scale).toBe(line.scale * 1.5)
    expect(baked.files).toEqual(original.files)
  })

  it('150%로 키운 고리의 소수 오프셋이 미리보기와 반복 시트에서 같은 픽셀을 그립니다', () => {
    const ring = newEffectLayer('ring', {
      style: 'ring', params: { color: '#ffffff', lifeMs: 160, startRadius: 1, endRadius: 2, thickness: 1, squash: 100 }
    })
    const once: LoopLayer = {
      id: 'pulse', name: '고리', x: 11, y: 6, scale: 1.5, blend: 'normal', phaseMs: 0, speed: 1, prompt: '',
      play: { lasts: 'once', delayMs: 0, follow: 'world', behind: false },
      body: { kind: 'values', everyMs: 160, variants: 1, seed: 1, layers: [
        { ...ring, offsetX: 1, offsetY: -1, curves: { opacity: [{ t: 0, value: 1 }, { t: 0.5, value: 1 }, { t: 1, value: 1 }] } }
      ] }
    }
    const repeat = { ...once, play: { ...once.play!, lasts: 'cast' as const } }
    const anchor = { x: 8, y: 10 }
    const doc = { ...effectLayeredFromTemplate('empty', { width: 24, height: 24 }), anchor }
    const { sources } = pictures()
    const value = bakeLayeredEffect({ ...doc, layers: [once] }, sources, [], META)
    expect(value.issues).toEqual([])
    expect(value.effect.layers[0]).toMatchObject({ style: 'ring', scale: 1.5, offsetX: 5, offsetY: -5 })
    const baked = bakeLayeredEffect({ ...doc, layers: [repeat] }, sources, [], META)
    expect(baked.issues).toEqual([])
    const layer = sheetOf(baked.effect, repeat.id)!
    const png = decodePng(baked.files[0].bytes)
    const pixels = (image: Pick<Rgba, 'width' | 'height'> & { data: ArrayLike<number> }, x: number, y: number, width = image.width) =>
      Array.from({ length: image.height * width }, (_, i) => {
        const column = i % width
        const row = Math.floor(i / width)
        const at = (row * image.width + column) * 4
        const rgba = Array.from({ length: 4 }, (_, channel) => image.data[at + channel])
        return rgba[3] ? [`${x + column},${y + row}`, rgba] : null
      }).filter((pixel) => pixel !== null).sort()
    // Coordinates relative to the game anchor, also asserted after Workbench bakes the native value layer.
    const expected = ['4,-4', '4,-5', '4,-6', '5,-3', '5,-6', '6,-4', '6,-6', '7,-5'].map((xy) => [xy, [255, 255, 255, 255]])
    for (const playback of [once, repeat]) {
      const preview = drawEffectLayer(playback, 0, 160, sources)!
      expect(pixels(preview.image, preview.x - anchor.x, preview.y - anchor.y)).toEqual(expected)
    }
    expect(pixels(png, layer.offsetX - layer.sheet.anchor.x, layer.offsetY - layer.sheet.anchor.y, layer.sheet.frameWidth)).toEqual(expected)
  })

  it('값 층 이름표: 규칙 밖 글자는 -로, 32자를 넘으면 자르고 겹치면 -2, -3', () => {
    const taken = new Set(['a'])
    expect(valueLayerId('a', 'Burst_1', taken)).toBe('a--urst-1')
    const long = 'x'.repeat(30)
    expect(valueLayerId(long, 'one', taken)).toBe(`${long}-o`)
    expect(valueLayerId(long, 'other', taken)).toBe(`${long}-2`)
    expect(valueLayerId(long, 'one', taken)).toBe(`${long}-3`)
    expect([...taken].every((id) => /^[a-z][a-z0-9-]{0,31}$/.test(id))).toBe(true)
  })

  it('게임 격자 4096px를 넘는 시트와 보낼 레이어가 없는 문서를 막습니다', () => {
    const { put, sources } = pictures()
    const doc = magicCircle(put)
    const big = { ...doc, layers: doc.layers.map((layer): LoopLayer => layer.body.kind === 'frames'
      ? { ...layer, body: { kind: 'frames', width: 900, height: 900, cuts: Array.from({ length: 24 }, () => ({ image: put(solid(900, 900, colors[5])), durationMs: 120 })) } }
      : layer) }
    expect(bakeLayeredEffect(big, sources, colors, META).issues).toContain('원 문양 레이어의 컷 수나 크기를 줄여 주세요. 칸 900×900px, 24컷은 게임이 굽는 4096×4096px나 칸 한 변 1024px, 컷 1–64를 넘습니다.')
    const empty = effectLayeredFromTemplate('empty', { width: 32, height: 32 })
    expect(bakeLayeredEffect(empty, sources, colors, META).issues).toEqual(['보낼 레이어가 없습니다. 레이어에 그림이나 값을 넣어 주세요.'])
  })

  it('다 만든 effect.json을 게임 규칙으로 다시 봅니다: 이름표, 겹침, 그림 크기', () => {
    const { put, sources } = pictures()
    const { effect, files } = bakeLayeredEffect(explosion(put), sources, colors, META)
    const sizes = new Map(files.map(({ path, bytes }) => [path, decodePng(bytes)] as const))
    expect(layeredEffectProblems(effect, sizes)).toEqual([])
    const broken: LayeredEffectJson = { ...effect, layers: [...effect.layers, { ...effect.layers[0], id: '1-rune' }, effect.layers[1]] }
    expect(layeredEffectProblems(broken, new Map([['layers/blast.png', { width: 48, height: 48 }]]))).toEqual([
      'layers/blast.png 그림 크기 48×48px가 가로 한 줄 288×48px와 다릅니다.',
      '층 이름표(id) 1-rune가 게임 규칙(영문 소문자로 시작, 48자까지)에 맞지 않습니다.',
      '층 이름표(id) sparks-burst가 두 번 쓰였습니다.'
    ])
  })
})

// ── 에셋, 보내기, 묶음 ─────────────────────────────────────────

async function gameProfile(lib: Library, palette: string[] | null): Promise<string> {
  const gameId = 'other-game'
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), gameId + '.json'), {
    schemaVersion: 1, gameId, version: 1, view: 'side', camera: 'side', tileSize: null, palette,
    style: null, referenceHeight: null, characters: [], items: []
  })
  return gameId
}

/** An effect made without a game goes to the receiving game's own folder. */
const exported = async (lib: Library, gameId: string, assetId: string, path: string) => readFile(join(gameExportDir(lib.root, assetId, gameId), path))

describe('M38 E3 레이어 이펙트 보내기', () => {
  it.each([['explosion', explosion], ['magic-circle', magicCircle]] as const)(
    '배율을 생략한 %s의 효과 정의와 모든 시트가 main의 묶음과 바이트까지 같습니다', async (name, make) => {
      // Captured through kindExporter and savePreview on main at b618dfe0, with a fixed export asset ID.
      const baseline = new URL('../fixtures/w82-legacy-effect/', import.meta.url)
      const lib = await tempLibrary()
      const id = await layeredEffect(lib, name, make)
      const asset = await openAsset(lib, id)
      const version = await new StageStore<PixelDocument>(asset, await exportStageOf(asset)).readVersion(1)
      expect(version.document.layered?.layers.every((layer) => !('scale' in layer))).toBe(true)
      expect((await readPreview(lib.root, id)).characterOpacity).toBe(1)
      await copyFile(new URL('preview.json', baseline), previewPath(asset))
      expect(await readPreview(lib.root, id)).toMatchObject({ speed: 0.5, characterOpacity: 1 })

      const stable = { ...asset, meta: { ...asset.meta, assetId: name } }
      const { files } = await kindExporter(stable)!(stable, version)
      const outputs = files.filter(({ path }) => path === 'effect.json' || path.endsWith('.png'))
      const sheetNames = await readdir(new URL(`${name}/layers/`, baseline))
      expect(outputs.map(({ path }) => path).sort()).toEqual(['effect.json', ...sheetNames.sort().map((file) => `layers/${file}`)])
      for (const { path, bytes } of outputs) {
        expect((await readFile(new URL(`${name}/${path}`, baseline))).equals(bytes), path).toBe(true)
      }
    }
  )

  it('보낼 게임의 팔레트로 굽고, 묶음에 asset.json, effect.json, layers/*.png만 적습니다', async () => {
    const lib = await tempLibrary()
    const assetId = await layeredEffect(lib, '불기둥 마법진', magicCircle)
    const asset: AssetHandle = await openAsset(lib, assetId)
    expect(await effectMethodFor(asset)).toBe('layers')
    const gamePalette = [...colors.slice(0, 5), '#5a3cff', '#00ff00']
    const gameId = await gameProfile(lib, gamePalette)

    const [row] = await inspectEffects(lib, [{ assetId, version: 1 }], gameId)
    expect(row.issues).toEqual([])
    expect(row.layered?.sheets.map(({ name, frameCount }) => `${name} ${frameCount}`)).toEqual(['떠오르는 빛 60', '빛 띠 16', '원 문양 4'])
    expect(row.layered?.checks.map(({ level }) => level)).toEqual(['pass', 'pass', 'pass', 'note', 'note'])
    expect(row.layered?.checks[1].text).toBe('레이어 이름표가 게임 규칙에 맞음 (영문 소문자로 시작)')

    await expect(sendToGame(lib, assetId, 1, { exportGameId: gameId })).resolves.toMatchObject({ exportVersion: 1 })
    expect(JSON.parse((await exported(lib, gameId, assetId, 'asset.json')).toString())).toEqual({ version: 1, kind: 'effect', palette: { file: null, colors: gamePalette } })
    const manifest = JSON.parse((await exported(lib, gameId, assetId, 'export.json')).toString()) as { kind: string; files: Record<string, string> }
    expect(manifest.kind).toBe('effect')
    expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'effect.json', 'layers/band.png', 'layers/rise.png', 'layers/rune.png'])
    const effect = JSON.parse((await exported(lib, gameId, assetId, 'effect.json')).toString()) as LayeredEffectJson
    expect(effect).toMatchObject({ version: 2, id: `effect-${assetId}`, name: '불기둥 마법진', description: '' })
  })

  // M45 리뷰: game-workbench는 받는 게임 팔레트로 풀 수 없는 게임 팔레트 번호의 층을 굽다가 뺍니다.
  it('팔레트 없는 게임에 보내면 값 레이어의 게임 팔레트 번호를 판 팔레트의 실제 색으로 바꿔 보내고 그렇다고 알립니다', async () => {
    const lib = await tempLibrary()
    const slot = { palette: 'game' as const, index: 1 }
    const assetId = await layeredEffect(lib, '폭발', (put) => {
      const doc = explosion(put)
      return { ...doc, layers: doc.layers.map((layer) => layer.body.kind !== 'values' ? layer : { ...layer, body: { ...layer.body,
        layers: layer.body.layers.map((value) => ({ ...value, colorRamp: [{ t: 0, color: slot }, { t: 1, color: slot }] })) } }) }
    })
    const gameId = await gameProfile(lib, null)
    const [row] = await inspectEffects(lib, [{ assetId, version: 1 }], gameId)
    expect(row.issues).toEqual([])
    expect(row.layered?.checks.map(({ text }) => text)).toContain('검사 기준 게임에 팔레트가 없어 게임 팔레트 색을 실제 색으로 바꿔 보냄 (2번 → #ff8a3d)')
    await expect(sendToGame(lib, assetId, 1, { exportGameId: gameId })).resolves.toMatchObject({ exportVersion: 1 })
    const effect = JSON.parse((await exported(lib, gameId, assetId, 'effect.json')).toString()) as LayeredEffectJson
    const ramps = effect.layers.flatMap((layer) => layer.style === 'sheet' ? [] : [(layer as { colorRamp?: unknown }).colorRamp])
    expect(ramps).toHaveLength(3)
    expect(ramps.every((ramp) => JSON.stringify(ramp) === JSON.stringify([{ t: 0, color: '#ff8a3d' }, { t: 1, color: '#ff8a3d' }]))).toBe(true)
  })

  it('묶음 화면 자료는 레이어 문서와 그림이고, 시전 칸 마법진과 맞음 칸 폭발을 layers/까지 넣어 보냅니다', async () => {
    const lib = await tempLibrary()
    const circle = await layeredEffect(lib, '불기둥 마법진', magicCircle)
    const blast = await layeredEffect(lib, '폭발', explosion)
    const data = await readEffectData(await openAsset(lib, circle), 1)
    expect(data).toMatchObject({ kind: 'layers', anchor: { x: 40, y: 20 } })
    if (data.kind !== 'layers') throw new Error('레이어 이펙트가 아닙니다')
    expect(Object.values(data.images).every((url) => url.startsWith('data:image/png;base64,'))).toBe(true)

    const setId = await createEffectSet(lib, { template: 'empty', name: '불기둥' })
    await setPhaseEffect(lib, setId, 'cast', circle)
    const view = await setPhaseEffect(lib, setId, 'hit', blast)
    expect(view.phases.map(({ method }) => method)).toEqual(['layers', null, 'layers', null])
    const entries = [{ assetId: circle, version: 1 }, { assetId: blast, version: 1 }]
    await expect(sendEffectSet(lib, setId, entries, null)).resolves.toMatchObject({ state: 'sent', exportVersion: 1 })
    const dir = libraryPaths.export(lib.root, setId)
    const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as { files: Record<string, string> }
    expect(Object.keys(manifest.files).filter((path) => path.includes('/layers/')).sort()).toEqual([
      `effects/${circle}/layers/band.png`, `effects/${circle}/layers/rise.png`, `effects/${circle}/layers/rune.png`, `effects/${blast}/layers/blast.png`
    ].sort())
    expect(decodePng(await readFile(join(dir, 'effects', blast, 'layers/blast.png')))).toMatchObject({ width: 288, height: 48 })
    expect((await effectSetView(lib, setId)).phases[0].effect?.kind).toBe('layers')
  })
})
