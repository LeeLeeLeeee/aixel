import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { effectSheetSizeIssue } from '../../src/core/effectBakeSheet'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { inspectEffects, sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import type { EffectFile } from '../../src/shared/effects/types'

// Frame effects: inspectEffects puts this row on the sheet sent (sendEffects.ts inspectFrameEffect).
test('프레임 이펙트 시트가 검사 기준 캐릭터 키의 1/10 이하나 4배 이상이면 알린다', () => {
  expect(effectSheetSizeIssue({ frameWidth: 64, frameHeight: 32 }, 48)).toBeNull()
  expect(effectSheetSizeIssue({ frameWidth: 192, frameHeight: 32 }, 48))
    .toEqual({ level: 'warn', text: '이펙트 크기는 검사 기준 캐릭터 키의 4배입니다.' })
  expect(effectSheetSizeIssue({ frameWidth: 4, frameHeight: 4 }, 48)?.text).toContain('검사 기준 캐릭터 키의 0.083배')
  expect(effectSheetSizeIssue({ frameWidth: 192, frameHeight: 32 }, null)).toBeNull()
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
    expect(meta).toMatchObject({ version: 1, kind: 'effect' })
    const effect = JSON.parse(await readFile(join(dir, 'effect.json'), 'utf8'))
    expect(effect).toEqual((await stage.readVersion(1)).document)
    expect(row.sheet).toBeNull()
    await expect(readFile(join(dir, 'sheet.png'))).rejects.toMatchObject({ code: 'ENOENT' })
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
