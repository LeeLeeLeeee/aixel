import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createValueEffectV1 } from '../../src/core/effectAssets'
import { createEffectSet, setPhaseEffect } from '../../src/core/effectSets'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { hashJson, sha256 } from '../../src/core/hash'
import { libraryPaths } from '../../src/core/library'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { exportEffectValues, inspectEffectValues } from '../../src/core/methods/effectValues/export'
import { effectPreviewPng } from '../../src/core/methods/effectValues/preview'
import { editValueTouch, readValueTouchReference, readValueTouchSample } from '../../src/core/methods/effectValues/touchEdits'
import { valueTimeline, valueTouchStatuses } from '../../src/core/methods/effectValues/touches'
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

it('keeps legacy and current touches attached across layer ordering and visibility changes', async () => {
  const lib = await tempLibrary()
  const layer = newEffectLayer('ring', TEMPLATES.ring)
  const asset = await createEffectValues(lib, { name: '순서와 숨김', palette: { colors }, document: { layers: [layer] } })
  const { document } = await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readDraft()
  const configured = await editValueTouch(document, palettes, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling })
  const sample = readValueTouchSample(configured, palettes, key, colors)
  const edited = await editValueTouch(configured, palettes, asset.blobs, {
    type: 'write-touch', key, fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color: '#ffffff' }]
  })
  const cuts = valueTimeline(configured, layer).cuts
  const oldFingerprint = hashJson([hashJson({ layer, cuts, canvas: sampling.canvas, seed: 1 }),
    key.cutId, sha256(decodeUrl(sample.baseline).data)])
  const touch = edited.touches![0]
  const oldTouch = { ...touch, basis: { ...touch.basis, fingerprint: oldFingerprint } }
  const other = newEffectLayer('other', TEMPLATES.ring)
  expect(oldFingerprint).not.toBe(touch.basis.fingerprint)
  for (const entry of [touch, oldTouch]) {
    const reordered: EffectFile = { ...edited, touches: [entry], layers: [other, { ...layer, order: -1 }] }
    expect(valueTouchStatuses(reordered, palettes)).toEqual([{ ...key, state: 'attached' }])
    expect((await inspectEffectValues(reordered, asset)).sheets.has('ring')).toBe(true)
    const hidden: EffectFile = { ...reordered, layers: [other, { ...layer, order: -1, hidden: true }] }
    expect(valueTouchStatuses(hidden, palettes)).toEqual([{ ...key, state: 'attached' }])
    const inspection = await inspectEffectValues(hidden, asset)
    expect(inspection.sheets.has('ring')).toBe(false)
    expect(inspection.issues.filter(({ level }) => level === 'block')).toEqual([])
    expect(valueTouchStatuses(reordered, palettes)).toEqual([{ ...key, state: 'attached' }])
  }
})

it('checks only painted pixels against the palette and preserves calculated spark colors in the sheet', async () => {
  const lib = await tempLibrary()
  const layer = newEffectLayer('sparks', TEMPLATES.sparks)
  const sparkColors = ['#ffce73', '#ffffff']
  const sparkPalettes = { game: sparkColors }
  const asset = await createEffectValues(lib, { name: '반딧불', palette: { colors: sparkColors }, document: { layers: [layer] } })
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'sparks-game.json'), {
    schemaVersion: 1, gameId: 'sparks-game', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
    palette: sparkColors, style: null, referenceHeight: 44, characters: [], items: []
  })
  const { document } = await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readDraft()
  const sparkCut = { layerId: layer.id, cutId: 'sample-1' }
  const sample = readValueTouchSample(document, sparkPalettes, sparkCut, sparkColors)
  const baseline = decodeUrl(sample.baseline)
  const calculated = Array.from({ length: baseline.width * baseline.height }, (_, index) => {
    const x = index % baseline.width
    const y = Math.floor(index / baseline.width)
    return { x, y, color: pixelAt(baseline, x, y) }
  }).find(({ x, y, color }) => (x > 1 || y > 0) && color && !sparkColors.includes(color.slice(0, 7)))!
  expect(calculated.color).toBeTruthy()
  expect(sample.outside).toEqual([])
  const paint = (color: string) => editValueTouch(document, sparkPalettes, asset.blobs, {
    type: 'write-touch', key: sparkCut, fingerprint: sample.basis.fingerprint,
    pixels: [{ x: 0, y: 0, color }, { x: 1, y: 0, color: '#ff000000' }]
  })
  const allowed = await paint('#ffce73')
  const sent = await inspectEffectValues(allowed, asset, null, true)
  expect(sent.issues).toEqual([])
  expect(readValueTouchSample(allowed, sparkPalettes, sparkCut, sparkColors).outside).toEqual([])
  const sheet = decodePng(sent.sheets.get(layer.id)!.bytes!)
  expect(pixelAt(sheet, calculated.x, calculated.y)).toBe(calculated.color)
  expect(pixelAt(sheet, 0, 0)).toBe('#ffce73')
  const gameSent = await inspectEffectValues(allowed, asset, 'sparks-game', true)
  expect(gameSent.issues).toEqual((await inspectEffectValues(document, asset, 'sparks-game')).issues)
  expect(gameSent.issues).toEqual([{ level: 'warn', text: expect.stringContaining('#ffd27a → #ffce73') }])
  const gameSheet = decodePng(gameSent.sheets.get(layer.id)!.bytes!)
  expect(pixelAt(gameSheet, calculated.x, calculated.y)).toBe('#ffce73' + calculated.color!.slice(7))
  expect(pixelAt(gameSheet, 0, 0)).toBe('#ffce73')

  const wrongColor = calculated.color!.slice(0, 7)
  const painted = await paint(wrongColor + '80')
  const checked = readValueTouchSample(painted, sparkPalettes, sparkCut, sparkColors)
  expect(checked.outside).toEqual([{ color: wrongColor, count: 1, suggested: '#ffce73' }])
  expect((await inspectEffectValues(painted, asset, null)).issues).toEqual([expect.objectContaining({
    level: 'block', text: expect.stringContaining('팔레트 밖 색 1개, 1칸'), touch: { ...sparkCut, kind: 'palette' }
  })])
  const mapped = await editValueTouch(painted, sparkPalettes, asset.blobs, {
    type: 'map-touch-color', key: sparkCut, fingerprint: sample.basis.fingerprint, from: wrongColor, to: '#ffce73'
  })
  const fixed = readValueTouchSample(mapped, sparkPalettes, sparkCut, sparkColors)
  expect(fixed.outside).toEqual([])
  expect(pixelAt(decodeUrl(fixed.composite), calculated.x, calculated.y)).toBe(calculated.color)
  expect(pixelAt(decodeUrl(fixed.composite), 0, 0)).toBe('#ffce7380')
  expect((await inspectEffectValues(mapped, asset, null)).issues).toEqual([])
})

it('counts only visible sheet pixels and remaining value layers toward the generated palette', async () => {
  const lib = await tempLibrary()
  const ring = { ...newEffectLayer('ring', TEMPLATES.ring), curves: { opacity: [0, 0.5, 1].map((t) => ({ t, value: 0 })) } }
  const hidden = { ...newEffectLayer('hidden', TEMPLATES.ring), hidden: true as const }
  const asset = await createEffectValues(lib, { name: '팔레트 없는 손질', document: { layers: [ring, hidden] } })
  const { document } = await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).readDraft()
  const configured = await editValueTouch(document, {}, asset.blobs, { type: 'set-sampling', layerId: 'ring', sampling })
  const sample = readValueTouchSample(configured, {}, key, [])
  expect(decodeUrl(sample.baseline).data.every((byte) => byte === 0)).toBe(true)
  const painted = Array.from({ length: 256 }, (_, i) => '#' + i.toString(16).padStart(6, '0'))
  const touched = await editValueTouch(configured, {}, asset.blobs, {
    type: 'write-touch', key, fingerprint: sample.basis.fingerprint,
    pixels: painted.map((color, i) => ({ x: i % sampling.canvas.width, y: Math.floor(i / sampling.canvas.width), color }))
  })
  const inspection = await inspectEffectValues(touched, asset)
  expect(inspection.issues).toEqual([])
  expect(inspection.colors).toEqual(painted)
  const sent = await exportEffectValues(touched, { blobs: asset.blobs, stage: { asset, id: EFFECT_VALUES_STAGE } }, asset.meta)
  expect(sent.assetJson).toMatchObject({ palette: { colors: painted } })
  expect(sent.files.some(({ path }) => path === 'layers/ring.png')).toBe(true)

  const visible = { ...newEffectLayer('visible', TEMPLATES.ring), order: 2 }
  expect((await inspectEffectValues({ ...touched, layers: [...touched.layers, visible] }, asset)).issues)
    .toEqual([{ level: 'block', text: expect.stringContaining('256색까지') }])
  const opaque = { ...configured, layers: [newEffectLayer('ring', TEMPLATES.ring)] }
  const generated = await editValueTouch(opaque, {}, asset.blobs, {
    type: 'write-touch', key, fingerprint: readValueTouchSample(opaque, {}, key, []).basis.fingerprint,
    pixels: [{ x: 0, y: 0, color: '#ff0000' }]
  })
  expect((await inspectEffectValues(generated, asset)).colors).toEqual(expect.arrayContaining(['#ffffff', '#ff0000']))
})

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
    { ...newEffectLayer('lines', { ...TEMPLATES.lines, params: { ...TEMPLATES.lines.params, inner: 0 } }),
      offsetX: 3.5, offsetY: -2, delayMs: 110 }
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
    type: 'write-touch', key, fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color }, { x: 15, y: 7, color: '#000000' }]
  })
  const touched = await paint('#ffffff7f')
  await save(touched)
  const first = await readFile(effectPath)
  expect(JSON.parse(first.toString())).toMatchObject({ version: 2, layers: [
    { id: 'ring', style: 'sheet', follow: 'anchor', delayMs: 30, order: -2, scale: 1, offsetX: 3.5, offsetY: -2, lasts: 'once',
      sheet: { file: 'layers/ring.png', frameWidth: 24, frameHeight: 20, frameCount: 3, durations: [80, 110, 30],
        anchor: { x: 15, y: 7 }, loop: false } },
    { id: 'lines', style: 'lines', delayMs: 110 }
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
  expect(pixelAt(decodePng(effectPreviewPng(touched, palettes, 110)!), 52, 46)).toBe('#ffffff')
  const reversed = { ...touched, layers: [touched.layers[0], { ...touched.layers[1], order: -3 }] }
  expect(pixelAt(decodePng(effectPreviewPng(reversed, palettes, 110)!), 52, 46)).toBe('#000000')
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

it('checks the game sheet texture limit before sending', async () => {
  const lib = await tempLibrary()
  const ring = newEffectLayer('ring', { ...TEMPLATES.ring, params: { ...TEMPLATES.ring.params, lifeMs: 540 } })
  const asset = await createEffectValues(lib, { name: '큰 표본', document: { layers: [ring] } })
  const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
  const { document } = await stage.readDraft()
  const cuts = Array.from({ length: 27 }, (_, i) => ({ id: `cut-${i}`, timeMs: i * 20 }))
  const canvas = { width: 600, height: 1024, origin: { x: -10, y: -10 } }
  const configured = await editValueTouch(document, {}, asset.blobs, {
    type: 'set-sampling', layerId: 'ring', sampling: { cuts, canvas }
  })
  const key = { layerId: 'ring', cutId: 'cut-0' }
  const sample = readValueTouchSample(configured, {}, key, [])
  const touched = await editValueTouch(configured, {}, asset.blobs, { type: 'write-touch', key,
    fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color: '#ffffff' }] })
  await stage.applyEdit({ author: 'human', reason: '큰 표본 손질', baseHash: documentHash(document),
    changes: [effectValuesChange(document, touched)] })
  const { version } = await stage.commitVersion('human')
  const error = 'ring 층의 게임용 시트가 4096×4096px을 넘습니다.'
  expect((await inspectEffectValues(touched, asset)).issues).toEqual([{ level: 'block', text: expect.stringContaining(error) }])
  expect(await sendEffect(lib, { assetId: asset.meta.assetId, version }, null)).toMatchObject({ state: 'failed', error: expect.stringContaining(error) })
})

it('sends projectile cycles and preserves seed 1 pixels on untouched particle cuts', async () => {
  const lib = await tempLibrary()
  const fixture = process.env.W81_D0_BUNDLE_FIXTURE
  const groups = {
    projectile: [
      { ...newEffectLayer('orb', { ...TEMPLATES.orb, params: { ...TEMPLATES.orb.params, lifeMs: 800, pulseMs: 200 } }), offsetX: 10 },
      newEffectLayer('streak', { ...TEMPLATES.streak, params: { ...TEMPLATES.streak.params, lifeMs: 320 } })
    ],
    particles: [newEffectLayer('dust', TEMPLATES.dust), newEffectLayer('sparks', TEMPLATES.sparks), newEffectLayer('lines', TEMPLATES.lines)]
  }
  for (const [name, layers] of Object.entries(groups)) {
    const asset = await createEffectValues(lib, { name, document: { layers } })
    const assetId = asset.meta.assetId
    const bundle = libraryPaths.export(lib.root, assetId)
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    const { document } = await stage.readDraft()
    const { version } = await stage.commitVersion('human')
    expect(await sendEffect(lib, { assetId, version }, null)).toMatchObject({ state: 'sent' })
    if (fixture) await cp(bundle, join(fixture, name, 'original'), { recursive: true })

    let touched = document
    for (const layer of layers) {
      const key = { layerId: layer.id, cutId: 'sample-1' }
      const sample = readValueTouchSample(touched, {}, key, [])
      const { origin, width, height } = sample.basis
      const x = layer.style === 'orb' ? layer.offsetX - origin.x : 0
      const y = layer.style === 'orb' ? -origin.y : 0
      touched = await editValueTouch(touched, {}, asset.blobs, { type: 'write-touch', key,
        fingerprint: sample.basis.fingerprint, pixels: [{ x, y, color: '#ff00ff' }] })
      if (name === 'particles') {
        const nextCut = { ...key, cutId: 'sample-2' }
        const original = readValueTouchSample({ ...document, seed: 1 }, {}, nextCut, []).baseline
        const seedZero = readValueTouchSample({ ...document, seed: 0 }, {}, nextCut, []).baseline
        expect(original).not.toBe(seedZero)
        const { sheets } = await inspectEffectValues(touched, undefined, undefined, true)
        const png = decodePng(sheets.get(layer.id)!.bytes!)
        const frame = Buffer.concat(Array.from({ length: height }, (_, y) =>
          png.data.subarray((y * png.width + width) * 4, (y * png.width + 2 * width) * 4)))
        expect(frame).toEqual(Buffer.from(decodeUrl(original).data))
      }
    }
    if (name === 'projectile') {
      const [orb, streak] = (await inspectEffectValues(touched)).doc.layers
      expect(orb).toMatchObject({ style: 'sheet', offsetX: 10, lasts: 'cast', sheet: { loop: true, durations: [80, 80, 40] } })
      expect(streak).toMatchObject({ style: 'sheet', lasts: 'cast', sheet: { loop: true, durations: [80, 80, 80, 80] } })
      expect(pixelAt(decodePng(effectPreviewPng(touched, {}, 400)!), 58, 48)).toBe('#ff00ff')
    }
    await stage.applyEdit({ author: 'human', reason: '첫 컷 손질', baseHash: documentHash(document),
      changes: [effectValuesChange(document, touched)] })
    const saved = await stage.commitVersion('human')
    expect(await sendEffect(lib, { assetId, version: saved.version }, null)).toMatchObject({ state: 'sent' })
    if (fixture) await cp(bundle, join(fixture, name, 'touched'), { recursive: true })
  }
})
