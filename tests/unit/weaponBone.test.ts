import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { decodePng, encodePng, type Rgba } from '../../src/core/png'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { addWeaponBone, findHeldItems, removeWeaponBone } from '../../src/core/methods/pixel/weaponBone'
import { setJoints } from '../../src/core/methods/pixel/rigChanges'
import type { PixelDocument, RigSkeleton } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { rigLayer } from '../../src/core/stages/rigStages'
import { autoWeapon, setRigWeapon, weaponCheck, type WeaponFacts } from '../../src/core/stages/rigWeapon'
import { jointLabel } from '../../src/shared/partNames'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { RunStartRequest } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

/** The guide's 모험가 (72×72, front view): 04 picture and confirmed 모형 of the W55 walk, a wooden sword in the right hand. */
const PICTURE = 'python/tests/fixtures/hero_sword/base.png'
const FIT = 'tests/fixtures/hero-sword/fit.json'
const TOUCH = PIXEL_CHARACTER_BASE[3]
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '관절' }

async function hero(): Promise<{ fit: MannequinFit; picture: Rgba; skeleton: RigSkeleton }> {
  const fit = JSON.parse(await readFile(FIT, 'utf8')) as MannequinFit
  const picture = decodePng(await readFile(PICTURE))
  return { fit, picture, skeleton: skeletonFromModel(fit, 'biped', picture) }
}

const SWORD = { arm: 'right', hand: 'hand_r', cells: 40, grip: { x: 18, y: 45 }, tip: { x: 15, y: 56 } } as const

const facts = (over: Partial<WeaponFacts>): WeaponFacts => ({ items: [SWORD], requested: '나무 검', requestedArm: 'right', heldArm: undefined, model: true, ...over })

describe('무기 뼈 (W56b)', () => {
  it('finds the sword the 모험가 holds in the right hand, and nothing else of the picture', async () => {
    const { fit, picture, skeleton } = await hero()
    expect(findHeldItems(fit, picture, skeleton)).toEqual([SWORD])
  })

  it('adds the weapon bone under the hand, drawn just behind it, and takes it away again', async () => {
    const { skeleton } = await hero()
    const armed = addWeaponBone(skeleton, SWORD)
    expect(armed.bones.find(({ id }) => id === 'weapon')).toEqual({ id: 'weapon', parent: 'hand_r', pivot: SWORD.grip, radius: 0, partId: 'weapon', side: 'centre' })
    expect(armed.tips.weapon).toEqual(SWORD.tip)
    expect(armed.tips).not.toHaveProperty('hand_r')
    const order = armed.slots!.map(({ id }) => id)
    expect(order.indexOf('weapon')).toBe(order.indexOf('hand_r') - 1)
    expect(armed.rest?.pivots.weapon).toEqual(SWORD.grip)
    expect(removeWeaponBone(armed)).toEqual(skeleton)
    expect(jointLabel('pivot', 'weapon')).toBe('무기 쥐는 곳')
    expect(jointLabel('tip', 'weapon')).toBe('무기 끝')
  })

  it('makes the bone by itself only with a held item in the request or one held arm chosen', () => {
    expect(autoWeapon(facts({}))).toEqual(SWORD)
    expect(autoWeapon(facts({ requested: null }))).toBeNull()
    expect(autoWeapon(facts({ requested: null, heldArm: 'right' }))).toEqual(SWORD)
    expect(autoWeapon(facts({ heldArm: 'left' }))).toBeNull()
    expect(autoWeapon(facts({ heldArm: 'none' }))).toBeNull()
    expect(autoWeapon(facts({ heldArm: 'both' }))).toBeNull()
  })

  it('says what it found in the 무기 row, and has no row for a character without a weapon', async () => {
    const { skeleton } = await hero()
    const armed = addWeaponBone(skeleton, SWORD)
    const adjust = '관절 편집기에서 「무기 쥐는 곳」과 「무기 끝」을 끌어 맞추기'
    expect(weaponCheck(facts({}), armed)).toMatchObject({ id: 'weapon', label: '무기', ok: true, level: 'notice',
      text: `오른손에 든 물건 40픽셀 · 무기 관절 있음 · ${adjust}` })
    expect(weaponCheck(facts({ items: [] }), armed)).toMatchObject({ ok: true, text: `오른손 · 무기 관절 있음 · ${adjust}` })
    expect(weaponCheck(facts({ heldArm: 'both' }), skeleton)).toMatchObject({ ok: false,
      text: '오른손에 붙은 그림 40픽셀 · 드는 팔 둘 다 · 무기 관절 없음' })
    expect(weaponCheck(facts({ items: [] }), skeleton)).toMatchObject({ ok: false,
      text: '요청 글에는 든 물건(나무 검)이 있지만 그림에서 찾지 못했습니다 · 무기 관절 없음' })
    expect(weaponCheck(facts({ items: [], requested: null }), skeleton)).toBeNull()
  })

  it('keeps the 무기 row and 「무기 더하기」 when one held arm is chosen but the picture shows no item (검토 막힘 2)', async () => {
    const { skeleton } = await hero()
    expect(weaponCheck(facts({ items: [], requested: null, heldArm: 'right' }), skeleton)).toMatchObject({ id: 'weapon', ok: false,
      text: '드는 팔 오른팔 · 오른손의 물건을 찾지 못함 · 무기 관절 없음' })
    expect(weaponCheck(facts({ items: [], requested: null, heldArm: 'left' }), skeleton)).toMatchObject({ ok: false, text: expect.stringContaining('왼손의 물건을 찾지 못함') })
    expect(weaponCheck(facts({ items: [], requested: null, heldArm: 'none' }), skeleton)).toBeNull()
  })

  /** The 모험가 with this request, its 04 picture and confirmed 모형 in place, ready for 05. */
  async function heroAt(request: string) {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '모험가', request, gameId: null, partRig: 'biped', mannequin: true })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const hash = (view: StageView): string => view.draft!.documentHash
    const { fit, picture } = await hero()
    const colors = new Set<string>()
    for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(72, 72, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await model.readDraft()
    const found = mannequinLayer(draft.document)!
    await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
    await confirmStage(target(MANNEQUIN_STAGE), hash(await openStage(target(MANNEQUIN_STAGE))))

    const run = async (stageId: string, task: RunStartRequest['task'] = { kind: 'stage' }, seen: string | null = null) => {
      const prepared = await prepareStageRun({ target: target(stageId), worker: script, task, seenDraftHash: seen }, { pythonPath })
      await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), `r-${stageId}-${task.kind}`)
    }
    const skeleton = async () => rigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
    return { asset, target, hash, run, skeleton }
  }

  it.skipIf(!pythonPath)('W58: 05 makes the weapon bone by itself for a request that ends on 「…든다」', async () => {
    const { run, skeleton } = await heroAt('작은 모험가. 나무 검을 오른손에 칼처럼 든다.')
    await run('05-joints')
    expect((await skeleton()).bones.find(({ id }) => id === 'weapon')).toMatchObject({ parent: 'hand_r', pivot: SWORD.grip, radius: 0 })
  }, 120_000)

  it.skipIf(!pythonPath)('05 makes the weapon bone from the 모형, 무기 빼기 and 무기 더하기 change it, and 06 cuts the sword apart', async () => {
    const { asset, target, hash, run, skeleton } = await heroAt('나무 검을 오른손에 든 작은 모험가')
    await run('05-joints')
    let view = await openStage(target('05-joints'))
    expect((await skeleton()).bones.find(({ id }) => id === 'weapon')).toMatchObject({ parent: 'hand_r', pivot: SWORD.grip, radius: 0 })
    expect((await skeleton()).tips.weapon).toEqual(SWORD.tip)
    expect(view.checks?.checks.find(({ id }) => id === 'weapon')).toMatchObject({ ok: true, amount: '40픽셀' })
    expect(view.checks?.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])

    // 검토 막힘 1: 「무기 쥐는 곳」을 옮긴 뒤 빼도 손 끝은 모형이 정한 원래 칸으로 돌아온다.
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    const before = (await joints.readDraft()).document
    await joints.saveEdit({ author: 'human', reason: '쥐는 곳', baseHash: documentHash(before),
      changes: setJoints(before, rigLayer(before)!.id, { pivots: { weapon: { before: SWORD.grip, after: { x: 22, y: 45 } } } }) })
    view = await openStage(target('05-joints'))
    const out = await setRigWeapon(target('05-joints'), { documentHash: hash(view), add: false })
    expect((await skeleton()).bones.some(({ id }) => id === 'weapon')).toBe(false)
    expect((await skeleton()).tips.hand_r).toEqual(SWORD.grip)
    expect(out.checks?.checks.find(({ id }) => id === 'weapon')).toMatchObject({ ok: false, amount: '40픽셀' })
    await setRigWeapon(target('05-joints'), { documentHash: hash(out), add: true })
    expect((await skeleton()).tips.weapon).toEqual(SWORD.tip)
    view = await openStage(target('05-joints'))
    await run('05-joints', { kind: 'check', question: '관절 검사' }, hash(view))
    view = await openStage(target('05-joints'))
    expect(view.checks?.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    await confirmStage(target('05-joints'), hash(view))

    await run('06-parts')
    const view06 = await openStage(target('06-parts'))
    expect(view06.checks?.checks.find(({ id }) => id === 'recompose')).toMatchObject({ ok: true, amount: '0픽셀' })
    const doc06 = (await new StageStore<PixelDocument>(asset, '06-parts').readDraft()).document
    const rig = rigLayer(doc06)!
    const cells = async (partId: string): Promise<number> => {
      const place = rig.frames[doc06.frames[0].id].find((p) => p.partId === partId)!
      const image = decodePng(await asset.blobs.get(rig.shapes.find(({ id }) => id === place.shapeId)!.image))
      let n = 0
      for (let i = 3; i < image.data.length; i += 4) if (image.data[i]) n++
      return n
    }
    expect(rig.parts.find(({ id }) => id === 'weapon')).toMatchObject({ role: 'equip', name: '무기' })
    expect(await cells('weapon')).toBeGreaterThanOrEqual(40)
    expect(await cells('hand_r')).toBeLessThan(60)
  }, 120_000)
})
