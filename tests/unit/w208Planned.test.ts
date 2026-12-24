import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openAsset, parseAssetMeta, saveAssetMeta, type AssetHandle } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { EFFECT_VALUES_METHOD } from '../../src/shared/effects/editor'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages/character'
import { createKindAsset } from '../../src/core/stages/kinds'
import { keepPick, losesText, plannedDrafts, withoutPlan, type PickDrafts } from '../../src/renderer/library/libraryModel'
import type { NewAssetRequest } from '../../src/shared/openRequest'

const plan = { id: 'plan-1', piece: 'enemy-1' }
const planned = (kind: NewAssetRequest['kind'], name = '등불지기', piece = plan.piece): NewAssetRequest =>
  ({ library: '/lib', screen: 'new-asset', kind, name, request: '등불을 든 사람', plan: { ...plan, piece } })

describe('W208 plannedAs in meta.json', () => {
  const temps: string[] = []
  afterEach(async () => { await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
  const library = async (): Promise<{ lib: Library; temp: string }> => {
    registerBuiltinMethods()
    const temp = await mkdtemp(join(tmpdir(), 'aixel-w208-'))
    temps.push(temp)
    return { lib: await createLibrary(join(temp, 'lib'), 'L'), temp }
  }
  const onDisk = async (asset: AssetHandle): Promise<unknown> => (JSON.parse(await readFile(join(asset.dir, 'meta.json'), 'utf8')) as { plannedAs?: unknown }).plannedAs

  it('is written with the asset, however it is made, and outlives a later save', async () => {
    const { lib, temp } = await library()
    const png = join(temp, 'a.png')
    const image = blankImage(8, 8)
    setPixel(image, 4, 4, '#c0602e')
    await writeFile(png, encodePng(image))
    const effect = { kind: 'effect' as const, effect: { frameWidth: 32, frameHeight: 32, frameCount: 4, durationMs: 100, loop: false } }
    const base = { root: lib.root, name: '등불', request: '등불', gameId: null, plannedAs: plan }
    const made = [
      (await createCharacter(lib.root, { ...base })).asset,
      (await createKindAsset({ ...base, settings: effect })).asset,
      (await createKindAsset({ ...base, settings: effect, method: EFFECT_VALUES_METHOD })).asset,
      await importPictureSet(lib, png, { name: '등불', kind: 'item', plannedAs: plan })
    ]
    for (const asset of made) {
      expect(await onDisk(asset)).toEqual(plan)
      const opened = await openAsset(lib, asset.meta.assetId)
      opened.meta.name = '새 이름'
      await saveAssetMeta(opened)
      expect(await onDisk(asset)).toEqual(plan)
    }
  })

  it('is absent without a plan, and an unreadable one does not stop the asset from opening', async () => {
    const { lib } = await library()
    const { asset } = await createCharacter(lib.root, { name: '등불', request: '등불', gameId: null })
    const raw = JSON.parse(await readFile(join(asset.dir, 'meta.json'), 'utf8')) as Record<string, unknown>
    expect(raw).not.toHaveProperty('plannedAs')
    expect(parseAssetMeta({ ...raw, plannedAs: 'x' })).not.toHaveProperty('plannedAs')
  })
})

describe('W208 the text a plan fills in', () => {
  it('stays with its kind: another kind gets neither the text nor the mark', () => {
    const drafts = plannedDrafts({}, planned('character'))
    const here = { kind: 'character' as const, effectMode: 'frames' as const, name: '등불지기', request: '등불을 든 사람', planned: planned('character') }
    const away = keepPick(here, { kind: 'item' }, drafts)
    expect(away.pick).toMatchObject({ name: '', request: '' })
    expect(away.pick.planned).toBeUndefined()
    expect(keepPick(away.pick, { kind: 'character' }, away.drafts).pick.planned).toEqual(planned('character'))
  })

  it('fills every way of making an effect but the picture set, and leaves them all once made', () => {
    const drafts = plannedDrafts({ prop: { name: '상자', request: '' } }, planned('effect'))
    expect(Object.keys(drafts).sort()).toEqual(['effect/frames', 'effect/layers', 'effect/values', 'prop'])
    expect(withoutPlan(drafts, plan)).toEqual({ prop: { name: '상자', request: '' } })
  })

  it('asks only when the person’s own text would go', () => {
    const typed = (name: string): PickDrafts => ({ character: { name, request: '' } })
    expect(losesText({}, planned('character'))).toBe(false)
    expect(losesText(typed('  '), planned('character'))).toBe(false)
    expect(losesText(typed('여우'), planned('character'))).toBe(true)
    expect(losesText(typed('여우'), planned('item'))).toBe(false)
    const untouched = plannedDrafts({}, planned('character'))
    expect(losesText(untouched, planned('character', '그림자', 'enemy-2'))).toBe(false)
    expect(losesText({ character: { ...untouched.character, request: '고친 글' } }, planned('character', '그림자', 'enemy-2'))).toBe(true)
  })
})
