import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { colorVariant, colorVariantOutdated } from '../../src/core/colorVariant'
import { readColorVariant } from '../../src/core/colorVariantFiles'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { createPalette, listPalettes, paletteUsage, previewPaletteSave, removePalette, savePalette } from '../../src/core/palette'
import { decodePng, pixelAt } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { renderFrame, BODY_KINDS } from '../../src/core/methods/pixel/render'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { rgbaColor } from '../../src/shared/colorVariant'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

it('creates independent confirmed art with the original layout and keeps selected pixels', async () => {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '창병', palette: [DARK, RED] })
  const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
  await stage.commitVersion('human')
  const original = await writeExportBundle(lib, assetId)
  const path = '기준그림.png'
  const initial = await readFile(join(original.dir, path))
  const source = decodePng(initial)
  const kept = source.data.findIndex((_, i) => i % 4 === 0 && source.data[i + 3] > 0 && rgbaColor(source.data, i) === DARK) / 4
  expect(kept).toBeGreaterThanOrEqual(0)

  const opened = await colorVariant(lib.root, assetId, { kind: 'open' })
  if (!opened.view) throw new Error('색 변형 읽기 실패')
  const created = await colorVariant(lib.root, assetId, {
    kind: 'create', name: '창병 2', snapshot: opened.view.snapshot, colors: { [RED]: DARK, [DARK]: RED }, kept: { [path]: [kept] }
  })
  if (!created.assetId) throw new Error('색 변형 만들기 실패')
  const variant = await openAsset(lib, created.assetId)
  const record = await readColorVariant(variant)
  expect(variant.meta.variantOf).toEqual({ assetId, version: 1 })
  expect(record).toMatchObject({ colors: { [RED]: DARK, [DARK]: RED }, kept: { [path]: [kept] } })
  expect(await colorVariantOutdated(variant, record!)).toBe(false)
  const variantStage = new StageStore<PixelDocument>(variant, '04-touch')
  const confirmed = (await variantStage.latestVersion())!
  const copy = await renderFrame(confirmed.document, { blobs: variant.blobs }, confirmed.document.frames[0].id, BODY_KINDS)
  expect(pixelAt(copy, kept % copy.width, Math.floor(kept / copy.width))).toBe(DARK)
  expect(copy.data).not.toEqual(source.data)
  const sent = await writeExportBundle(lib, created.assetId)
  const rendered = decodePng(await readFile(join(sent.dir, path)))
  const originalLayout = JSON.parse(await readFile(join(original.dir, 'asset.json'), 'utf8'))
  const variantLayout = JSON.parse(await readFile(join(sent.dir, 'asset.json'), 'utf8'))
  expect(variantLayout.motions).toEqual(originalLayout.motions)
  expect(await readFile(join(original.dir, path))).toEqual(initial)
  expect(original.exportJson).not.toHaveProperty('variantOf')
  expect(rendered.data).not.toEqual(source.data)
  for (let i = 0; i < source.data.length; i += 4) {
    expect(rendered.data[i + 3]).toBe(source.data[i + 3])
    const before = rgbaColor(source.data, i)
    expect(rgbaColor(rendered.data, i)).toBe(source.data[i + 3] && i / 4 !== kept ? ({ [RED]: DARK, [DARK]: RED })[before] ?? before : before)
  }
})

it('starts a sibling from saved colors and kept pixels, even after a palette update', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '등불', palette: [DARK, RED] })
  const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
  await stage.commitVersion('human')
  const blue = '#0066aa', gold = '#eebb44'
  const palette = await createPalette(lib, '밤', [blue, gold])
  const opened = (await colorVariant(lib.root, assetId, { kind: 'open' })).view!
  const kept = { '기준그림.png': [7] }
  const create = { kind: 'create' as const, name: '푸른 등불', snapshot: opened.snapshot,
    colors: { [DARK]: blue }, kept, palette: { paletteId: palette.paletteId, version: 1 } }
  await expect(colorVariant(lib.root, assetId, { ...create, colors: { [RED]: DARK } })).rejects.toThrow('팔레트')
  const first = (await colorVariant(lib.root, assetId, create)).assetId!
  const variant = await openAsset(lib, first)
  const record = await readColorVariant(variant)
  const edit = { name: palette.name, colors: [DARK, RED] }
  expect((await listPalettes(lib)).palettes[0]).toMatchObject({ assetCount: 0, variantCount: 1 })
  expect(await previewPaletteSave(lib, palette.paletteId, edit)).toMatchObject({ assetCount: 0 })
  await savePalette(lib, palette.paletteId, edit)
  const reopen = (await colorVariant(lib.root, first, { kind: 'open' })).view!
  expect(reopen).toMatchObject({ startName: create.name, savedPalette: { ...create.palette, colors: [blue, gold] },
    edits: { colors: create.colors, kept } })
  expect(reopen.remakeName).toBeUndefined()
  const next = (await colorVariant(lib.root, first, { ...create, asNew: true, name: '밤 등불',
    colors: { ...reopen.edits!.colors, [RED]: gold }, kept: reopen.edits!.kept })).assetId!
  expect(next).not.toBe(first)
  const sibling = await openAsset(lib, next)
  expect(sibling.meta.variantOf?.assetId).toBe(assetId)
  expect(await readColorVariant(sibling)).toMatchObject({ colors: { [DARK]: blue, [RED]: gold }, kept, palette: create.palette })
  expect(await readColorVariant(variant)).toEqual(record)
  const sent = await writeExportBundle(lib, next)
  const png = decodePng(await readFile(join(sent.dir, '기준그림.png')))
  expect([pixelAt(png, 1, 1), pixelAt(png, 2, 1), pixelAt(png, 4, 2)]).toEqual([DARK, blue, gold])
  expect(await paletteUsage(lib, palette.paletteId)).toEqual({
    assets: [], profiles: [], colorAssetCounts: {},
    variants: expect.arrayContaining([
      { assetId: first, name: create.name, version: 1, colors: [blue] },
      { assetId: next, name: '밤 등불', version: 1, colors: [blue, gold] }
    ])
  })
  expect(await removePalette(lib, palette.paletteId)).toEqual({ deleted: true })
})

it('counts a copied color once and skips a replacement that kept every original pixel', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '구슬', palette: [DARK, RED] })
  await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
  const blue = '#0066aa', gold = '#eebb44'
  const palette = await createPalette(lib, '파도', [blue, gold])
  const { view } = await colorVariant(lib.root, assetId, { kind: 'open' })
  const create = { kind: 'create' as const, snapshot: view!.snapshot, palette, name: '물결 구슬' }
  await colorVariant(lib.root, assetId, { ...create, colors: { [DARK]: blue, [RED]: gold }, kept: { '기준그림.png': [16] } })
  await colorVariant(lib.root, assetId, { ...create, name: '파란 구슬', colors: { [DARK]: blue, [RED]: blue }, kept: {} })
  const { variants } = await paletteUsage(lib, palette.paletteId)
  expect(variants?.map(v => v.colors)).toEqual([[blue], [blue]])
})

it('keeps profile colors locked even if a library palette is supplied directly', async () => {
  const lib = await tempLibrary('game')
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '등불', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  asset.meta.profile = { gameId: 'game', version: 1 }
  await saveAssetMeta(asset)
  await new StageStore(asset, '04-touch').commitVersion('human')
  const palette = await createPalette(lib, '밤')
  const view = (await colorVariant(lib.root, assetId, { kind: 'open' })).view!
  expect(view.canPickPalette).toBeFalsy()
  await expect(colorVariant(lib.root, assetId, { kind: 'create', name: '밤 등불', snapshot: view.snapshot,
    palette, colors: { [DARK]: '#000000' }, kept: {} })).rejects.toThrow('게임 프로필')
})

it('rebuilds the same variant, retaining the name, earlier confirmed art and publication history', async () => {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '창병', palette: [DARK, RED] })
  const original = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  await original.commitVersion('human')
  const opened = (await colorVariant(lib.root, assetId, { kind: 'open' })).view!
  const colors = { [RED]: DARK, [DARK]: RED }
  const made = (await colorVariant(lib.root, assetId, { kind: 'create', name: '둘째 창병', snapshot: opened.snapshot, colors, kept: {} })).assetId!
  const old = await writeExportBundle(lib, made)
  const variant = new StageStore<PixelDocument>(await openAsset(lib, made), '04-touch')
  const before = await variant.readVersion(1)
  const draft = await original.readDraft()
  await original.replaceDraft({ ...draft.document, frames: draft.document.frames.map(frame =>
    ({ ...frame, durationMs: 125 })) }, 'human', { inputs: [], startedFrom: null }, draft)
  await original.commitVersion('human')
  const reopen = (await colorVariant(lib.root, made, { kind: 'open' })).view!
  expect(reopen.remakeName).toBe('둘째 창병')
  await expect(colorVariant(lib.root, made, { kind: 'create', asNew: true, name: '다른 이름',
    snapshot: reopen.snapshot, colors, kept: {} })).rejects.toThrow('원본이 바뀌었습니다')
  const rebuilt = await colorVariant(lib.root, made, { kind: 'create', name: '다른 이름', snapshot: reopen.snapshot, colors, kept: {} })
  expect(rebuilt.assetId).toBe(made)
  expect((await openAsset(lib, made)).meta.name).toBe('둘째 창병')
  expect(await variant.readVersion(1)).toEqual(before)
  expect((await variant.latestVersion())!.document.frames[0].durationMs).toBe(125)
  const sent = await writeExportBundle(lib, made)
  expect(old.exportJson.exportVersion).toBe(1)
  expect(sent.exportJson).toMatchObject({ assetId: made, exportVersion: 2 })
})
