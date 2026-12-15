import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createValueEffectV1 } from '../../src/core/effectAssets'
import { createEffectSet, setPhaseEffect } from '../../src/core/effectSets'
import { openAsset } from '../../src/core/asset'
import { sha256 } from '../../src/core/hash'
import { libraryPaths } from '../../src/core/library'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { inspectEffectValues } from '../../src/core/methods/effectValues/export'
import { effectPreviewPng } from '../../src/core/methods/effectValues/preview'
import { editValueTouch, readValueTouchReference, readValueTouchSample } from '../../src/core/methods/effectValues/touchEdits'
import { valueTouchStatuses } from '../../src/core/methods/effectValues/touches'
import { decodePng, pixelAt } from '../../src/core/png'
import { sendEffectSet, sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'
import { tempLibrary } from './helpers'

const effectValuesChange = (before: EffectFile, after: EffectFile) => ({ type: 'effect-values', before, after })

const key = { layerId: 'ring', cutId: 'middle' }
const colors = ['#ffffff', '#000000']
const palettes = { game: colors }
const decodeUrl = (url: string) => decodePng(Buffer.from(url.split(',')[1], 'base64'))
const sampling = {
  cuts: [{ id: 'first', timeMs: 0 }, { id: 'middle', timeMs: 80 }, { id: 'last', timeMs: 190 }],
  canvas: { width: 24, height: 20, origin: { x: -11, y: -9 } }
}

it('keeps the old baseline on value, time and canvas changes, then reattaches or discards through stage history', async () => {
  const lib = await tempLibrary()
  const asset = await createEffectValues(lib, { name: '손질', palette: { colors }, document: { layers: [newEffectLayer('ring', TEMPLATES.ring)] } })
  const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
  const bytes = await readFile(join(stage.dir, 'draft.json'))
  const before = await stage.readDraft()
  expect(before.document.touches).toBeUndefined()
  expect(await readFile(join(stage.dir, 'draft.json'))).toEqual(bytes)
  const configured = await editValueTouch(before.document, palettes, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling })
  const sample = readValueTouchSample(configured, palettes, key, colors)
  expect(sample.cut).toEqual({ id: 'middle', timeMs: 80, durationMs: 110 })
  const pixels = [{ x: 0, y: 0, color: '#ff000080' }, { x: 1, y: 1, color: null }]
  const action = { type: 'write-touch', key, fingerprint: sample.basis.fingerprint, pixels } as const
  const touched = await editValueTouch(configured, palettes, asset.blobs, { ...action, pixels })
  expect(await readValueTouchReference(touched, asset.blobs, key)).toEqual(sample.baseline)
  expect(readValueTouchSample(touched, palettes, key, colors).outside).toEqual([{ color: '#ff0000', count: 1, suggested: '#000000' }])
  expect((await inspectEffectValues(touched, asset)).issues).toEqual([expect.objectContaining({ level: 'block', text: expect.stringContaining('팔레트 밖 색 1개, 1칸') })])
  const mapped = await editValueTouch(touched, palettes, asset.blobs, {
    type: 'map-touch-color', key, fingerprint: sample.basis.fingerprint, from: '#ff0000', to: '#000000'
  })
  expect(pixelAt(decodeUrl(readValueTouchSample(mapped, palettes, key, colors).composite), 0, 0)).toBe('#00000080')
  const current = await stage.saveEdit({ author: 'human', reason: '손질', baseHash: documentHash(before.document),
    changes: [effectValuesChange(before.document, mapped)] })
  const editId = current!.bundle.id
  await stage.undoEdit({ id: editId, baseHash: documentHash(mapped), author: 'human' })
  expect((await stage.readDraft()).document.touches).toBeUndefined()
  await stage.redo({ id: editId, baseHash: documentHash(before.document) })
  await stage.commitVersion('human')
  expect((await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readVersion(1)).document).toEqual(mapped)

  const variant = await createValueEffectV1(lib, { name: '복사', document: mapped, variantOf: { asset, version: 1 } })
  const copied = await openAsset(lib, variant.assetId)
  expect(await readValueTouchReference((await new StageStore<EffectFile>(copied, EFFECT_VALUES_STAGE).readVersion(1)).document,
    copied.blobs, key)).toEqual(sample.baseline)

  const retimed = await editValueTouch(mapped, palettes, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling: {
    ...sampling, cuts: sampling.cuts.map((cut) => cut.id === 'middle' ? { ...cut, timeMs: 100 } : cut)
  } })
  const resized = await editValueTouch(mapped, palettes, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling: {
    ...sampling, canvas: { ...sampling.canvas, width: 25 }
  } })
  for (const changed of [retimed, resized, { ...mapped, layers: [] }, { ...mapped, layers: [{ ...mapped.layers[0], scale: 2 }] }]) {
    expect(changed.touches).toEqual(mapped.touches)
    expect(valueTouchStatuses(changed, palettes)).toEqual([{ ...key, state: 'detached' }])
    expect(await readValueTouchReference(changed, asset.blobs, key)).toEqual(sample.baseline)
    expect((await inspectEffectValues(changed, asset)).issues.some(({ level }) => level === 'block')).toBe(true)
  }
  await stage.applyEdit({ author: 'human', reason: '표본 시각 바꾸기', baseHash: documentHash(mapped),
    changes: [effectValuesChange(mapped, retimed)] })
  const { version } = await stage.commitVersion('human')
  expect(await sendEffect(lib, { assetId: asset.meta.assetId, version }, null)).toMatchObject({
    state: 'failed', error: expect.stringContaining('손질이 끊겼습니다')
  })
  const newKey = { ...key, cutId: 'last' }
  const newSample = readValueTouchSample(retimed, palettes, newKey, colors)
  await expect(editValueTouch(retimed, palettes, asset.blobs, { type: 'reattach-touch', from: key, key: newKey,
    fingerprint: sample.basis.fingerprint, pixels })).rejects.toThrow('표본 그림이 바뀌었습니다')
  const attached = await editValueTouch(retimed, palettes, asset.blobs, { type: 'reattach-touch', from: key, key: newKey,
    fingerprint: newSample.basis.fingerprint, pixels })
  expect(valueTouchStatuses(attached, palettes)).toEqual([{ ...newKey, state: 'attached' }])
  expect(await readValueTouchReference(attached, asset.blobs, newKey)).toEqual(newSample.baseline)
  expect((await editValueTouch(attached, palettes, asset.blobs, { type: 'discard-touch', key: newKey })).touches).toBeUndefined()
})

it('exports a stable short sheet ID for a UUID layer added by the value editor', async () => {
  const lib = await tempLibrary()
  const id = 'layer-12345678-abcd-4321-abcd-123456789abc'
  const layer = newEffectLayer(id, TEMPLATES.ring)
  const asset = await createEffectValues(lib, { name: '긴 층 ID', palette: { colors }, document: { layers: [layer] } })
  const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
  const { document } = await stage.readDraft()
  const key = { layerId: id, cutId: 'sample-1' }
  const sample = readValueTouchSample(document, palettes, key, colors)
  const after = await editValueTouch(document, palettes, asset.blobs, { type: 'write-touch', key,
    fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color: '#ffffff' }] })
  await stage.applyEdit({ author: 'human', reason: '첫 컷 손질', baseHash: documentHash(document),
    changes: [effectValuesChange(document, after)] })
  const { version } = await stage.commitVersion('human')
  expect((await stage.readVersion(version)).document).toMatchObject({ layers: [{ id }], touches: [{ layerId: id }] })
  expect(await sendEffect(lib, { assetId: asset.meta.assetId, version }, null)).toMatchObject({ state: 'sent' })
  const bundle = libraryPaths.export(lib.root, asset.meta.assetId)
  const [sheet] = JSON.parse(await readFile(join(bundle, 'effect.json'), 'utf8')).layers
  expect(sheet.id).toMatch(/^value-[a-f0-9]{26}$/)
  expect(sheet.sheet.file).toBe(`layers/${sheet.id}.png`)
  expect((await readFile(join(bundle, sheet.sheet.file))).length).toBeGreaterThan(0)
})

it('sends only the touched layer as a sheet with the same RGBA, order, and timing as the editor, both alone and in an effect set', async () => {
  const lib = await tempLibrary()
  const layers = [
    { ...newEffectLayer('ring', TEMPLATES.ring), offsetX: 3.5, offsetY: -2, delayMs: 30, follow: 'anchor' as const, order: -2 },
    { ...newEffectLayer('lines', TEMPLATES.lines), delayMs: 600 }
  ]
  const asset = await createEffectValues(lib, { name: '고리와 잔선', palette: { colors }, document: { layers } })
  const assetId = asset.meta.assetId
  const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
  const bundle = libraryPaths.export(lib.root, assetId)
  const fixture = process.env.W81_D0_BUNDLE_FIXTURE
  if (fixture) await mkdir(fixture, { recursive: true })

  const save = async (doc?: EffectFile) => {
    if (doc) {
      const before = await stage.readDraft()
      await stage.applyEdit({ author: 'human', reason: '시험 손질', baseHash: documentHash(before.document),
        changes: [effectValuesChange(before.document, doc)] })
    }
    const { version } = await stage.commitVersion('human')
    expect(await sendEffect(lib, { assetId, version }, null)).toEqual({ state: 'sent', exportVersion: version })
    if (fixture) await cp(bundle, join(fixture, `v${version}`), { recursive: true })
    return version
  }
  await save()
  const effectPath = join(bundle, 'effect.json')
  const sheetPath = join(bundle, 'layers/ring.png')
  await expect(readFile(sheetPath)).rejects.toThrow('ENOENT')
  const initial = (await stage.readDraft()).document
  const configured = await editValueTouch(initial, palettes, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling })
  const sample = readValueTouchSample(configured, palettes, key, colors)
  const paint = (color: string) => editValueTouch(configured, palettes, asset.blobs, {
    type: 'write-touch', key, fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color }]
  })
  const touched = await paint('#ffffff7f')
  await save(touched)
  const first = await readFile(effectPath)
  expect(JSON.parse(first.toString())).toMatchObject({ version: 2, layers: [
    { id: 'ring', style: 'sheet', follow: 'anchor', delayMs: 30, order: -2, scale: 1, offsetX: 0, offsetY: 0, lasts: 'once',
      sheet: { file: 'layers/ring.png', frameWidth: 24, frameHeight: 20, frameCount: 3, durations: [80, 110, 30],
        anchor: { x: 11, y: 9 }, loop: false } },
    { id: 'lines', style: 'lines', delayMs: 600 }
  ] })
  expect(JSON.parse(first.toString())).not.toHaveProperty('touches')
  expect(JSON.parse(first.toString())).not.toHaveProperty('sampling')
  const strip = (bytes: Buffer, frame: number) => {
    const { width, data } = decodePng(bytes)
    return Buffer.concat(Array.from({ length: 20 }, (_, y) =>
      data.subarray((y * width + frame * 24) * 4, (y * width + (frame + 1) * 24) * 4)))
  }
  const path = 'layers/ring.png'
  const png = await readFile(sheetPath)
  expect(strip(png, 1)).toEqual(Buffer.from(decodeUrl(readValueTouchSample(touched, palettes, key, colors).composite).data))
  expect(pixelAt(decodePng(effectPreviewPng(touched, palettes, 110)!), 37, 39)).toBe('#ffffff7f')
  expect(pixelAt(decodePng(effectPreviewPng(touched, palettes, 109)!), 37, 39)).toBeNull()
  expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')).files[path]).toBe(sha256(png))
  const version = await save(await paint('#ffffffbf'))
  expect(await readFile(effectPath)).toEqual(first)
  const updatedPng = await readFile(sheetPath)
  expect(updatedPng).not.toEqual(png)
  expect(pixelAt(decodePng(updatedPng), 24, 0)).toBe('#ffffffbf')

  const setId = await createEffectSet(lib, { name: '섞인 세트', template: 'empty' })
  await setPhaseEffect(lib, setId, 'hit', assetId)
  expect(await sendEffectSet(lib, setId, [{ assetId, version }], null)).toEqual({ state: 'sent', exportVersion: 1 })
  const set = libraryPaths.export(lib.root, setId)
  const child = `effects/${assetId}/${path}`
  expect(await readFile(join(set, child))).toEqual(updatedPng)
  expect(JSON.parse(await readFile(join(set, 'export.json'), 'utf8')).files[child]).toBe(sha256(updatedPng))
  if (fixture) await cp(set, join(fixture, 'set'), { recursive: true })

  await save(await editValueTouch(touched, palettes, asset.blobs, { type: 'discard-touch', key }))
  await expect(readFile(sheetPath)).rejects.toThrow('ENOENT')
  expect(JSON.parse(await readFile(effectPath, 'utf8')).layers).toEqual(layers)
})
