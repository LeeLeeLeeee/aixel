import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { bakeEffectSheet } from '../../src/core/effectBakeSheet'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { decodePng } from '../../src/core/png'
import { inspectEffects, sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile, EffectLayer } from '../../src/shared/effects/types'

const doc = (...layers: EffectLayer[]): EffectFile => ({ version: 2, id: 'effect-test', name: '시험', description: '', layers })
const white = '#ffffff'
const orange = '#f4b56c'

test('2초 효과는 32ms 간격으로 굽고 한 색이면 검사 기준 팔레트를 싣는다', () => {
  const ring = newEffectLayer('ring', { ...TEMPLATES.ring, params: { ...TEMPLATES.ring.params, lifeMs: 2000 } })
  const gamePalette = [white, orange]
  const baked = bakeEffectSheet(doc(ring), { gamePalette }, true)
  expect(baked.issues).toEqual([])
  expect(baked.palette).toEqual(gamePalette)
  const sheet = baked.spec!
  expect(sheet).toMatchObject({ file: 'sheet.png', frameCount: 63, durations: Array(63).fill(32), loop: false })
  expect(sheet.anchor.x).toBeGreaterThan(0)
  expect(sheet.anchor.y).toBeGreaterThan(0)
  expect(baked.image).toMatchObject({ width: sheet.frameWidth * 63, height: sheet.frameHeight })
  expect(bakeEffectSheet(doc(ring), { libraryPalette: gamePalette }).palette).toEqual(gamePalette)
  expect(bakeEffectSheet(doc(ring)).issues).toContainEqual({ level: 'block', text: expect.stringMatching(/한 색/) })
  expect(bakeEffectSheet(doc(ring), { gamePalette: [orange, '#000000'] }).issues)
    .toContainEqual({ level: 'block', text: expect.stringMatching(/팔레트 밖 색.*#ffffff/) })
})

test('1024px를 넘는 컷은 막고 앞뒤와 따라가기는 알린다', () => {
  const orb = newEffectLayer('orb', { ...TEMPLATES.orb, params: { ...TEMPLATES.orb.params, pulse: 0 } })
  expect(bakeEffectSheet(doc({ ...orb, offsetX: 1020 })).spec?.frameWidth).toBe(1024)
  expect(bakeEffectSheet(doc({ ...orb, offsetX: 1021 })).issues)
    .toContainEqual({ level: 'block', text: expect.stringContaining('1024px') })
  const streak = newEffectLayer('streak', TEMPLATES.streak)
  const baked = bakeEffectSheet(doc(orb, { ...streak, order: -1, follow: 'anchor' }))
  expect(baked.issues).toEqual([
    { level: 'warn', text: expect.stringContaining('캐릭터 뒤 층과 앞 층') },
    { level: 'warn', text: expect.stringContaining('붙은 곳을 따라가는 층') }
  ])
  const trail = newEffectLayer('trail', TEMPLATES.trail)
  expect(bakeEffectSheet(doc(orb, { ...streak, hidden: true }, trail)).spec).toEqual(bakeEffectSheet(doc(orb)).spec)
})

test('몸통은 같은 맥동 주기로 반복되고 마지막과 처음 컷 사이도 한 컷만큼 바뀐다', () => {
  const orb = newEffectLayer('orb', { ...TEMPLATES.orb, params: { ...TEMPLATES.orb.params, radius: 9, pulse: 100 } })
  const { spec, image } = bakeEffectSheet(doc(orb), {}, true)
  expect(spec).toMatchObject({ frameCount: 10, durations: Array(10).fill(20), loop: true })
  expect(bakeEffectSheet(doc(orb), { referenceHeight: 1 }).issues).toContainEqual({ level: 'warn', text: expect.stringContaining('검사 기준 캐릭터 키') })
  const { frameWidth, frameHeight, frameCount } = spec!
  const counts = Array<number>(frameCount).fill(0)
  for (let row = 0; row < frameHeight; row++) {
    for (let col = 0; col < image!.width; col++) {
      if (image!.data[(row * image!.width + col) * 4 + 3]) counts[Math.floor(col / frameWidth)]++
    }
  }
  expect(counts[1]).toBeGreaterThan(counts[0])
  expect(counts.at(-1)).toBeLessThan(counts[0])
  const steps = counts.slice(1).map((count, index) => Math.abs(count - counts[index]))
  expect(counts[0] - counts.at(-1)!).toBeLessThanOrEqual(Math.max(...steps))
})

test('고른 확정 판을 보내고, 동시에 눌러도 그 판은 한 번만 쓴다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await createEffectValues(lib, { name: '불씨', startShape: 'orb' })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const { document: before } = await stage.readDraft()
    const after = { ...before, layers: before.layers.map((layer) => ({ ...layer, offsetX: 32 })) }
    const change = { type: 'effect-values', before, after }
    await stage.applyEdit({ author: 'human', reason: '몸통 위치', baseHash: documentHash(before), changes: [change] })
    await stage.commitVersion('human')
    const pin = { assetId: asset.meta.assetId, version: 1 }
    const [row] = await inspectEffects(lib, [pin, pin], null)
    expect(row).toMatchObject({ version: 1, latestVersion: 2, alreadySent: false, issues: [] })
    const conflict = await inspectEffects(lib, [pin, { ...pin, version: 2 }], null)
    expect(conflict.every((entry) => entry.issues.some(({ level }) => level === 'block'))).toBe(true)
    const outcomes = await Promise.all([sendEffect(lib, pin, null), sendEffect(lib, pin, null)])
    expect(outcomes).toContainEqual({ state: 'sent', exportVersion: 1 })
    expect(outcomes).toContainEqual({ state: 'skipped' })
    const dir = libraryPaths.export(lib.root, pin.assetId)
    const meta = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))
    expect(meta).toMatchObject({ version: 1, kind: 'effect', palette: { file: null, colors: expect.arrayContaining([white, orange]) } })
    const effect = JSON.parse(await readFile(join(dir, 'effect.json'), 'utf8'))
    expect(effect).toEqual({ sheet: row.sheet })
    const image = decodePng(await readFile(join(dir, 'sheet.png')))
    expect(image).toMatchObject({ width: row.sheet!.frameWidth * row.sheet!.frameCount, height: row.sheet!.frameHeight })
    expect((await inspectEffects(lib, [pin], null))[0].alreadySent).toBe(true)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('2판 뒤에 1판을 게시하면 2판을 다시 보낼 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-order-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await createEffectValues(lib, { name: '불씨', startShape: 'orb' })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const { document: before } = await stage.readDraft()
    const after = { ...before, layers: before.layers.map((layer) => ({ ...layer, offsetX: 32 })) }
    const change = { type: 'effect-values', before, after }
    await stage.applyEdit({ author: 'human', reason: '몸통 위치', baseHash: documentHash(before), changes: [change] })
    await stage.commitVersion('human')
    const first = { assetId: asset.meta.assetId, version: 1 }
    const second = { ...first, version: 2 }
    const sheetPath = join(libraryPaths.export(lib.root, first.assetId), 'effect.json')
    expect(await sendEffect(lib, second, null)).toEqual({ state: 'sent', exportVersion: 1 })
    const secondSheet = await readFile(sheetPath, 'utf8')
    expect((await inspectEffects(lib, [first], null))[0]).toMatchObject({
      alreadySent: false, newerPublishedVersion: 2, issues: []
    })
    expect(await sendEffect(lib, first, null)).toEqual({ state: 'sent', exportVersion: 2 })
    expect(await readFile(sheetPath, 'utf8')).not.toBe(secondSheet)
    expect((await inspectEffects(lib, [first], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(false)
    expect(await sendEffect(lib, second, null)).toEqual({ state: 'sent', exportVersion: 3 })
    expect(await readFile(sheetPath, 'utf8')).toBe(secondSheet)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [first], null))[0]).toMatchObject({ alreadySent: false, newerPublishedVersion: 2 })
    const stop = { afterPublish: () => { throw new Error('앱이 꺼짐') } }
    expect(await sendEffect(lib, first, null, stop)).toEqual({ state: 'failed', error: '앱이 꺼짐' })
    expect((await inspectEffects(lib, [first], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(false)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
