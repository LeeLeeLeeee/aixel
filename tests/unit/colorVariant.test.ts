import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { colorVariant, colorVariantOutdated } from '../../src/core/colorVariant'
import { readColorVariant } from '../../src/core/colorVariantFiles'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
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
  const rebuilt = await colorVariant(lib.root, made, { kind: 'create', name: '다른 이름', snapshot: reopen.snapshot, colors, kept: {} })
  expect(rebuilt.assetId).toBe(made)
  expect((await openAsset(lib, made)).meta.name).toBe('둘째 창병')
  expect(await variant.readVersion(1)).toEqual(before)
  expect((await variant.latestVersion())!.document.frames[0].durationMs).toBe(125)
  const sent = await writeExportBundle(lib, made)
  expect(old.exportJson.exportVersion).toBe(1)
  expect(sent.exportJson).toMatchObject({ assetId: made, exportVersion: 2 })
})
