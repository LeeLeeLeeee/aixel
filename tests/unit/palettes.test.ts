import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { exists, readJson, writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, readProfile } from '../../src/core/library'
import { PIXEL_EXPORT_STAGE } from '../../src/core/methods/pixel'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import {
  assetPaletteState, createPalette, listPalettes, paletteUsage, previewPaletteSave,
  readAssetPalette, readPalette, readPaletteFile, removePalette, savePalette, usedPictureColors, writePaletteGpl
} from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { DARK, RED, tempLibrary, writeTestProfile } from './helpers'

describe('library palettes', () => {
  test('opens older libraries without palettes and makes the folder on first use', async () => {
    const lib = await tempLibrary()
    const dir = libraryPaths.palettes(lib.root)
    expect(await exists(dir)).toBe(true)
    await rm(dir, { recursive: true })
    expect(await listPalettes(lib)).toEqual({ palettes: [], unreadable: [] })

    const palette = await createPalette(lib, '밤 그림')
    expect(palette).toMatchObject({ paletteId: '밤-그림', version: 1, colors: ['#000000', '#ffffff'] })
    expect(await readJson(join(dir, '밤-그림.json'))).toEqual(palette)
    expect(await readJson(join(dir, '밤-그림', 'v1.json'))).toEqual(palette)
  })

  test('keeps the version on rename and keeps old colors when the order changes', async () => {
    const lib = await tempLibrary()
    const original = await createPalette(lib, '원본', [DARK, RED])
    const id = original.paletteId
    const rename = { name: '새 이름', colors: [DARK, RED] }
    expect(await previewPaletteSave(lib, id, rename)).toEqual({
      fromVersion: 1, toVersion: 1, changedColors: 0, assetCount: 0
    })
    const renamed = await savePalette(lib, id, rename)
    expect(renamed).toMatchObject({ paletteId: id, name: rename.name, version: 1 })
    expect(await readPalette(lib, id)).toEqual(renamed)
    expect(await readPalette(lib, id, 1)).toEqual(original)

    const reorder = { ...rename, colors: [RED, DARK, '#ffffff'] }
    expect(await previewPaletteSave(lib, id, reorder)).toEqual({
      fromVersion: 1, toVersion: 2, changedColors: 3, assetCount: 0
    })
    const updated = await savePalette(lib, id, reorder)
    expect(updated).toMatchObject({ version: 2, colors: reorder.colors })
    expect(await readPalette(lib, id, 1)).toEqual(original)
    expect(await readPalette(lib, id, 2)).toEqual(updated)
    expect(await readPalette(lib, id)).toEqual(updated)
  })

  test('keeps the previous current version if publishing stops after the archive write', async () => {
    const lib = await tempLibrary()
    const original = await createPalette(lib, '복구', [DARK, RED])
    const id = original.paletteId
    const dir = libraryPaths.palettes(lib.root)
    const colors = [DARK, '#ffff00']
    await expect(savePalette(lib, id, { name: original.name, colors }, {
      beforeRename: async (path) => {
        if (path !== join(dir, `${id}.json`)) return
        expect(await readJson(join(dir, id, 'v2.json'))).toMatchObject({ version: 2, colors })
        throw new Error('쓰기 중단')
      }
    })).rejects.toThrow('쓰기 중단')

    expect(await readPalette(lib, id)).toEqual(original)
    expect(await readPalette(lib, id, 1)).toEqual(original)
    await expect(readPalette(lib, id, 2)).rejects.toThrow('v2')

    const updated = await savePalette(lib, id, { name: original.name, colors: [DARK, '#00ffff'] })
    expect(await readPalette(lib, id, 1)).toEqual(original)
    expect(await readPalette(lib, id, 2)).toEqual(updated)
    expect(await readPalette(lib, id)).toEqual(updated)
  })

  test('reads asset snapshots and profile references and blocks deletion for each', async () => {
    const lib = await tempLibrary()
    const { paletteId, version, colors } = await createPalette(lib, '게임 색', [DARK, RED])
    const palette = { paletteId, version, colors }
    const character = await createAsset(lib, { kind: 'character', method: 'pixel', name: '검사 캐릭터' })
    const tile = await createAsset(lib, { kind: 'tileset', method: 'pixel', name: '검사 타일' })
    expect(await assetPaletteState(character)).toBeNull()
    const characterRequest = join(character.dir, 'character-request.json')
    const tileRequest = join(tile.dir, 'kind-request.json')
    await writeJsonAtomic(characterRequest, { palette })
    const savedTile = { palette, settings: { kind: 'tileset' } }
    await writeJsonAtomic(tileRequest, savedTile)

    await writeTestProfile(lib, 'test-game', 14)
    const profileFile = join(libraryPaths.profiles(lib.root), 'test-game.json')
    const profile = await readProfile(lib, 'test-game')
    expect(profile).not.toHaveProperty('paletteRef')
    await writeJsonAtomic(profileFile, { ...profile, paletteRef: null })
    expect((await readProfile(lib, 'test-game')).paletteRef).toBeNull()
    const paletteRef = { paletteId, version }
    await writeJsonAtomic(profileFile, { ...profile, paletteRef })
    const profileContents = await readFile(profileFile, 'utf8')
    expect((await readProfile(lib, 'test-game')).paletteRef).toEqual(paletteRef)

    const profiles = [{ gameId: 'test-game', version: 1 }]
    const assets = [character, tile].map(({ meta }) => ({ assetId: meta.assetId, name: meta.name, version, colors }))
    const usage = { assets: expect.arrayContaining(assets), profiles }
    expect((await listPalettes(lib)).palettes).toEqual([expect.objectContaining({ paletteId, assetCount: 2, profiles })])
    expect(await paletteUsage(lib, paletteId)).toEqual({ ...usage, colorAssetCounts: {} })
    expect(await removePalette(lib, paletteId)).toEqual({ deleted: false, ...usage })

    const rename = { name: '고친 이름', colors }
    await savePalette(lib, paletteId, rename)
    expect(await assetPaletteState(character)).toEqual({ state: 'same', palette, currentVersion: 1, changed: false })
    const reorder = { ...rename, colors: [RED, DARK] }
    expect(await previewPaletteSave(lib, paletteId, reorder)).toMatchObject({ toVersion: 2, changedColors: 2, assetCount: 0 })
    await savePalette(lib, paletteId, reorder)
    const append = { ...rename, colors: [RED, DARK, '#ffffff'] }
    expect(await previewPaletteSave(lib, paletteId, append)).toMatchObject({ toVersion: 3, changedColors: 1, assetCount: 0 })
    await savePalette(lib, paletteId, append)
    expect(await assetPaletteState(character)).toEqual({ state: 'same', palette, currentVersion: 3, changed: false })
    const edit = { ...rename, colors: [DARK, '#ffffff'] }
    expect(await previewPaletteSave(lib, paletteId, edit)).toMatchObject({ toVersion: 4, assetCount: 2 })
    await savePalette(lib, paletteId, edit)
    expect(await assetPaletteState(character)).toEqual({ state: 'changed', palette, currentVersion: 4, changed: true })
    expect(await assetPaletteState(tile)).toEqual({ state: 'changed', palette, currentVersion: 4, changed: true })
    expect(await readJson(characterRequest)).toEqual({ palette })
    expect(await readJson(tileRequest)).toEqual(savedTile)
    expect(await readFile(profileFile, 'utf8')).toBe(profileContents)

    await rm(profileFile)
    expect(await removePalette(lib, paletteId)).toEqual({ deleted: false, assets: expect.arrayContaining(assets), profiles: [] })
    await writeFile(profileFile, profileContents)
    await rm(characterRequest)
    await rm(tileRequest)
    expect(await removePalette(lib, paletteId)).toEqual({ deleted: false, assets: [], profiles })
    await rm(profileFile)
    expect(await removePalette(lib, paletteId)).toEqual({ deleted: true })
    expect((await listPalettes(lib)).palettes).toEqual([])
    expect(await exists(join(libraryPaths.palettes(lib.root), paletteId))).toBe(false)
  })

  test('keeps the saved colors when the library palette is missing or unreadable', async () => {
    const lib = await tempLibrary()
    const { paletteId, version, colors } = await createPalette(lib, '사본', [DARK, RED])
    const palette = { paletteId, version, colors }
    const asset = await createAsset(lib, { kind: 'effect', method: 'pixel', name: '불꽃' })
    const request = join(asset.dir, 'kind-request.json')
    await writeJsonAtomic(request, { palette })
    const path = join(libraryPaths.palettes(lib.root), `${paletteId}.json`)
    await writeFile(path, '{')
    expect(await assetPaletteState(asset)).toEqual({ state: 'unreadable', palette, currentVersion: null, changed: false })
    await rm(path)
    expect(await assetPaletteState(asset)).toEqual({ state: 'missing', palette, currentVersion: null, changed: false })
    expect(await readAssetPalette(asset)).toEqual(palette)

    const profile = { colors: [DARK] }
    await writeJsonAtomic(request, { palette: profile })
    expect(await readAssetPalette(asset)).toEqual(profile)
    expect(await assetPaletteState(asset)).toEqual({ state: 'profile', palette: profile, currentVersion: null, changed: false })
  })

  test('keeps palette order across cuts and skips transparent, translucent and unused colors', async () => {
    const asset = await createAsset(await tempLibrary(), { kind: 'effect', method: 'pixel', name: '불씨' })
    const first = blankImage(3, 1)
    setPixel(first, 0, 0, DARK)
    setPixel(first, 1, 0, '#ffffff')
    first.data[7] = 128
    const doc = pixelDocument(3, 1, [RED, '#ffff00', DARK, '#ffffff'], await asset.blobs.put(encodePng(first), 'png'))
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('pixel')
    setPixel(first, 2, 0, RED)
    doc.frames.push({ id: 'f2', durationMs: 100 })
    layer.cels.f2 = { image: await asset.blobs.put(encodePng(first), 'png'), x: 0, y: 0, z: 0 }
    expect(await usedPictureColors(asset, doc)).toEqual([RED, DARK])
  })

  test('counts opaque visible colors once per linked asset, preferring confirmed pictures', async () => {
    const lib = await tempLibrary()
    const white = '#ffffff'
    const yellow = '#ffff00'
    const directionColor = '#abcdef'
    const { paletteId, version, colors } = await createPalette(lib, '그림 색', [DARK, RED, white, yellow, directionColor])
    const palette = { paletteId, version, colors }
    const confirmed = await createAsset(lib, { kind: 'character', method: 'pixel', name: '확정 그림' })
    const draft = await createAsset(lib, { kind: 'character', method: 'pixel', name: '작업 그림' })
    for (const asset of [confirmed, draft]) await writeJsonAtomic(join(asset.dir, 'character-request.json'), { palette })

    const first = blankImage(3, 1)
    setPixel(first, 0, 0, DARK)
    setPixel(first, 1, 0, DARK)
    setPixel(first, 2, 0, RED)
    const reference = await confirmed.blobs.put(encodePng(first), 'png')
    const clean = new StageStore<PixelDocument>(confirmed, '03-clean')
    await clean.createDraft(pixelDocument(3, 1, colors, reference), 'human')
    await clean.commitVersion('human')
    await new StageStore<PixelDocument>(confirmed, PIXEL_EXPORT_STAGE).createDraft(pixelDocument(3, 1, colors), 'human')

    const turned = blankImage(3, 1)
    setPixel(turned, 0, 0, DARK)
    setPixel(turned, 1, 0, directionColor)
    const turnImage = await confirmed.blobs.put(encodePng(turned), 'png')
    const turnDoc = pixelDocument(3, 1, colors, turnImage)
    turnDoc.frames.push({ id: 'f2', durationMs: 100 })
    turnDoc.layers = [{ id: 'turn', name: '방향 그림', kind: 'pixel', visible: true, cels: {
      f1: { image: turnImage, x: 0, y: 0, z: 0 }, f2: { image: turnImage, x: 0, y: 0, z: 0 }
    } }]
    turnDoc.directions = { set: 'quarter', base: 'se', drawn: { ne: 'f1', nw: 'f2' }, flip: { sw: 'se' } }
    const directions = new StageStore<PixelDocument>(confirmed, DIRECTIONS_STAGE)
    await directions.createDraft(turnDoc, 'human')
    await directions.commitVersion('human')

    first.data[11] = 128
    const f1 = await draft.blobs.put(encodePng(first), 'png')
    setPixel(first, 2, 0, yellow)
    const f2 = await draft.blobs.put(encodePng(first), 'png')
    setPixel(first, 0, 0, white)
    const hidden = await draft.blobs.put(encodePng(first), 'png')
    const doc = pixelDocument(3, 1, colors)
    doc.frames.push({ id: 'f2', durationMs: 100 })
    doc.layers = [
      { id: 'body', name: '그림', visible: true, kind: 'pixel', cels: {
        f1: { image: f1, x: 0, y: 0, z: 0 }, f2: { image: f2, x: 0, y: 0, z: 0 }
      } },
      { id: 'hidden', name: '숨은 그림', visible: false, kind: 'pixel', cels: {
        f1: { image: hidden, x: 0, y: 0, z: 0 }
      } }
    ]
    await new StageStore<PixelDocument>(draft, PIXEL_EXPORT_STAGE).createDraft(doc, 'human')
    expect((await paletteUsage(lib, paletteId)).colorAssetCounts).toEqual({ [DARK]: 2, [RED]: 1, [yellow]: 1, [directionColor]: 1 })
    const edit = { name: '그림 색', colors: [DARK, RED, yellow] }
    expect(await previewPaletteSave(lib, paletteId, edit)).toMatchObject({ assetCount: 2 })
  })

  test('validates color boundaries and reference IDs', async () => {
    const lib = await tempLibrary()
    await expect(createPalette(lib, '한 색', [RED])).rejects.toThrow('2–256')
    await expect(createPalette(lib, '많은 색', Array(257).fill(RED))).rejects.toThrow('2–256')
    await expect(createPalette(lib, '겹치는 색', [RED, RED.toUpperCase()])).rejects.toThrow('같은 색')
    await expect(createPalette(lib, '잘못된 색', [RED, 'black'])).rejects.toThrow('#rrggbb')
    await expect(readPalette(lib, '../밖')).rejects.toThrow('팔레트 ID')
    const path = join(libraryPaths.profiles(lib.root), 'test-game.json')
    await writeTestProfile(lib, 'test-game')
    const profile = await readProfile(lib, 'test-game')
    await writeJsonAtomic(path, { ...profile, paletteRef: { paletteId: '안/밖', version: 1 } })
    await expect(readProfile(lib, 'test-game')).rejects.toThrow('팔레트 ID')

    const normalized = await createPalette(lib, '대문자', [RED.toUpperCase(), DARK])
    expect(normalized.colors).toEqual([RED, DARK])
    await writeJsonAtomic(join(libraryPaths.palettes(lib.root), 'Mixed.json'), { ...normalized, paletteId: 'Mixed' })
    await mkdir(join(libraryPaths.palettes(lib.root), 'MIXED-2'))
    expect((await createPalette(lib, 'mixed')).paletteId).toBe('mixed-3')
  })

  test('keeps color order when importing JSON and exporting GPL', async () => {
    const lib = await tempLibrary()
    const path = join(lib.root, '수입.json')
    await writeJsonAtomic(path, { palette: { colors: [RED.toUpperCase(), DARK, RED] } })
    const palette = await createPalette(lib, '팔레트', await readPaletteFile(path))
    const gpl = join(lib.root, '수출.gpl')
    await writePaletteGpl(gpl, palette)
    expect(await readFile(gpl, 'utf8')).toMatch(/^GIMP Palette\nName: 팔레트\n/)
    expect(await readPaletteFile(gpl)).toEqual([RED, DARK])
    await writeFile(gpl, [
      'GIMP Palette', '255 0 255 Transparent', '16 32 48', '256 0 128 Invalid', '-1 88 99', '12 34 56'
    ].join('\n'))
    expect(await readPaletteFile(gpl)).toEqual(['#102030', '#0c2238'])
  })
})
