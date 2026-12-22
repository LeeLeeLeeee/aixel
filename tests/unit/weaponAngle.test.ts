/**
 * W56b B2 무기 각도: the weapon part (a bone of no flesh under the hand) turns from the hand by each cut's 무기 각도,
 * after the held arm is fixed; it never stands on the floor. The rig is the adventurer with the sword cut into its own
 * part (W56b prototype, `fixtures/heroSword`), the 모형 is the adventurer's from the 길잡이 replay.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { importPicture } from '../../src/core/importPicture'
import type { AssetHandle } from '../../src/core/asset'
import { openAsset } from '../../src/core/asset'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import { modelPlan, weaponBoneOf, weaponTipsOff } from '../../src/core/methods/pixel/modelPose'
import { readRigFolder, type RigFolderFiles } from '../../src/core/methods/pixel/rigFolderIo'
import { diffMotion, planFromModel } from '../../src/core/stages/modelMotion'
import { holdsArmIn } from '../../src/shared/heldArm'
import type { MannequinFit } from '../../src/shared/mannequin'
import { libraryDocProblem, type MotionDoc } from '../../src/shared/mannequinMotion'
import { parseMotionDraft } from '../../src/shared/motionDraft'
import { basisOf, defaultValues, followsValues, remadeMotion, templateById, templateMotion, templateValues, valueLine } from '../../src/shared/motionTemplates'
import { tempDir, tempLibrary, writeSamplePng } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const FIXTURE = resolve(__dirname, '../fixtures/heroSword')
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const ARM_R = ['arm_r_up', 'arm_r_lo', 'hand_r']

let asset: AssetHandle
let fit: MannequinFit

async function files(): Promise<RigFolderFiles> {
  const rig = JSON.parse(await readFile(join(FIXTURE, 'rig.json'), 'utf8')) as RigFolderFiles['rig']
  const names = (await readdir(join(FIXTURE, 'parts'))).filter((name) => name.endsWith('.json'))
  const parts = Object.fromEntries(await Promise.all(names.map(async (name) => [name.slice(0, -5), JSON.parse(await readFile(join(FIXTURE, 'parts', name), 'utf8'))])))
  return { rig, parts }
}

/** The adventurer's 06 as a document; `blade` rows more of blade hang the sword down past the feet. */
async function setup(blade = 0): Promise<{ doc: PixelDocument; layer: RigPartLayer; bladeEnd: number }> {
  const folder = await files()
  if (blade) {
    const weapon = folder.parts.weapon
    folder.parts.weapon = { ...weapon, rows: [...weapon.rows.slice(0, -1), ...Array.from({ length: blade }, () => '2tq2.....'), weapon.rows.at(-1)!] }
  }
  const { layer, colors } = await readRigFolder(folder, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 72, height: 72, palette: colors, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const { at, rows } = folder.parts.weapon
  return { doc, layer, bladeEnd: at[1] + rows.length - 1 }
}

const template = (id: string, values: Record<string, number> = {}): MotionDoc => {
  const t = templateById(id)!
  return templateMotion(t, { ...defaultValues(t), ...values }, basisOf(fit))
}

beforeAll(async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '모험가' })
  asset = await openAsset(lib, assetId)
  fit = JSON.parse(await readFile(join(FIXTURE, 'fit.json'), 'utf8')) as MannequinFit
})

describe('무기 각도 값과 문서', () => {
  it('공격 틀의 「무기 휘두름」이 들어 올릴 때 뒤로, 벨 때 앞으로 무기를 돌린다', () => {
    const attack = template('humanoid-attack', { weapon: 30 })
    expect(attack.cuts.map((cut) => cut.weaponAngle ?? 0)).toEqual([0, 30, -30, -30, 0])
    expect(followsValues(attack)).toBe(true)
    expect(libraryDocProblem(attack)).toBeNull()
  })

  it('무기 각도가 생기기 전에 만든 공격은 그대로 값을 따른다', () => {
    const now = template('humanoid-attack')
    const { weapon: _, ...values } = now.from!.values
    const old: MotionDoc = { ...now, cuts: now.cuts.map(({ weaponAngle: _w, ...cut }) => cut), from: { ...now.from!, values } }
    expect(followsValues(old)).toBe(true)
    expect(remadeMotion(old)!.cuts.every((cut) => cut.weaponAngle === undefined)).toBe(true)
  })

  it('무기 각도만 손으로 고친 동작은 값을 따르지 않지만, 걷기의 든 팔은 그대로 고정한다', () => {
    const walk = template('humanoid-walk')
    const edited: MotionDoc = { ...walk, cuts: walk.cuts.map((cut, i) => (i === 1 ? { ...cut, weaponAngle: 25 } : cut)) }
    expect(followsValues(edited)).toBe(false)
    expect(holdsArmIn(edited)).toBe(true)
    const keyed: MotionDoc = { ...walk, keys: { ...walk.keys, c1: { ...walk.keys.c1, pose: { ...walk.keys.c1.pose, 'torso.bend': 9 } } } }
    expect(holdsArmIn(keyed)).toBe(false)
  })

  it('무기 각도만 바뀐 컷을 새 판에서 다시 짓는다', () => {
    const attack = template('humanoid-attack', { weapon: 0 })
    const turned: MotionDoc = { ...attack, cuts: attack.cuts.map((cut) => (cut.id === 'c2' ? { ...cut, weaponAngle: 40 } : cut)) }
    expect(diffMotion(attack, turned).posed).toEqual(['c2'])
  })

  it('범위 밖 무기 각도는 저장하지 않고, AI 초안의 무기 각도는 컷에 남긴다', () => {
    const attack = template('humanoid-attack')
    expect(libraryDocProblem({ ...attack, cuts: attack.cuts.map((cut) => ({ ...cut, weaponAngle: 200 })) })).toContain('무기 각도')
    const answer = JSON.stringify({ cuts: [{ label: '듦', ms: 120, pose: { 'arm_r_up.raise': 120 }, weapon: 30 }, { label: '벰', ms: 80, pose: { 'arm_r_up.raise': 20 }, weapon: -400 }], hit: null })
    const { doc, notices } = parseMotionDraft(answer, fit, { name: '내려 베기', request: '검을 내려 벤다', cuts: 2, loop: false })
    expect(doc.cuts.map((cut) => cut.weaponAngle)).toEqual([30, -180])
    expect(notices.join(' ')).toContain('무기 각도')
  })

  it('몸은 그대로 두고 무기만 흔드는 AI 초안도 움직임으로 쳐서 저장한다', () => {
    const answer = JSON.stringify({ cuts: [{ label: '뒤로', ms: 120, pose: {}, weapon: 40 }, { label: '앞으로', ms: 120, pose: {}, weapon: -40 }], hit: null })
    const { doc } = parseMotionDraft(answer, fit, { name: '검 흔들기', request: '가만히 서서 검만 흔든다', cuts: 2, loop: false })
    expect(doc.cuts.map((cut) => cut.weaponAngle)).toEqual([40, -40])
    const still = JSON.stringify({ cuts: [{ label: '뒤로', ms: 120, pose: {}, weapon: 3 }, { label: '앞으로', ms: 120, pose: {}, weapon: -3 }], hit: null })
    expect(() => parseMotionDraft(still, fit, { name: '검 흔들기', request: '가만히 서서 검만 흔든다', cuts: 2, loop: false })).toThrow('거의 움직이지 않습니다')
  })

  it('무기 부위가 없는 캐릭터의 공격 틀에는 「무기 휘두름」 값도, 컷의 무기 각도도 없다', () => {
    const t = templateById('humanoid-attack')!
    expect(templateValues(t, false).map((v) => v.id)).not.toContain('weapon')
    expect(templateValues(t, true).map((v) => v.id)).toContain('weapon')
    const plain = templateMotion(t, defaultValues(t, false), basisOf(fit))
    expect(plain.cuts.every((cut) => cut.weaponAngle === undefined)).toBe(true)
    expect(Object.keys(plain.from!.values)).not.toContain('weapon')
    expect(followsValues(plain)).toBe(true)
  })

  it('틀 설명은 동작을 만들 때 쓰지 않은 무기 값을 기본값으로 보이지 않는다', () => {
    const t = templateById('humanoid-attack')!
    const now = template('humanoid-attack')
    const { weapon: _, ...older } = now.from!.values
    expect(valueLine(t, now.from!.values)).toContain('무기 휘두름 15')
    expect(valueLine(t, older)).not.toContain('무기 휘두름')
    expect(valueLine(t, older)).toContain('들어 올림 150')
  })
})

describe('무기 부위가 있는 리그', () => {
  it('무기 뼈는 「모형에 없는 뼈」 알림에 들지 않는다', async () => {
    const { layer } = await setup()
    expect(weaponBoneOf(layer.skeleton!, layer.parts)).toBe('weapon')
    const plan = modelPlan(fit, template('humanoid-attack'), { skeleton: layer.skeleton!, parts: layer.parts, canvas: { width: 72, height: 72 } })
    expect(plan.notes.join(' ')).not.toContain('모형에 없는 뼈')
  })

  it('공격: 팔은 키대로 움직이고, 검은 그 위에 무기 각도만큼 더 돈다', async () => {
    const { doc } = await setup()
    const still = await planFromModel(asset, doc, fit, template('humanoid-attack', { weapon: 0 }), options)
    const swung = await planFromModel(asset, doc, fit, template('humanoid-attack', { weapon: 30 }), options)
    const rot = (built: typeof still, bone: string) => built.plan.rig.poses.map((pose) => pose.rot[bone] ?? 0)
    expect(rot(swung, 'weapon')).toEqual([0, 30, -30, -30, 0])
    expect(rot(still, 'weapon')).toEqual([0, 0, 0, 0, 0])
    for (const bone of ARM_R) expect(rot(swung, bone)).toEqual(rot(still, bone))
    expect(rot(still, 'arm_r_up').some((n) => n !== 0)).toBe(true)
  }, 120_000)

  it('무기 각도만 고친 걷기: 든 팔은 그린 자세 그대로이고 검만 돈다', async () => {
    const { doc } = await setup()
    const walk = template('humanoid-walk')
    const edited: MotionDoc = { ...walk, cuts: walk.cuts.map((cut) => ({ ...cut, weaponAngle: 25 })) }
    const built = await planFromModel(asset, doc, fit, edited, options)
    for (const pose of built.plan.rig.poses) {
      expect(ARM_R.map((bone) => pose.rot[bone] ?? 0)).toEqual([0, 0, 0])
      expect(pose.ik.arm_r).toBeUndefined()
      expect(pose.rot.weapon).toBe(25)
    }
    expect(built.notes.join(' ')).toContain('오른팔은 기본 걷기, 뛰기, 대기에서 그린 자세 그대로')
  }, 120_000)

  it('검 끝이 발보다 낮아도 발 맞추기는 검을 세지 않는다', async () => {
    const idle = template('humanoid-idle')
    const short = await planFromModel(asset, (await setup()).doc, fit, idle, options)
    const long = await setup(15)
    // The blade hangs one row past the floor row (70) in the rest pose.
    expect(long.bladeEnd).toBeGreaterThan(long.layer.skeleton!.groundY)
    const built = await planFromModel(asset, long.doc, fit, idle, options)
    expect(built.plan.rig.poses.map((pose) => [pose.move, pose.ik])).toEqual(short.plan.rig.poses.map((pose) => [pose.move, pose.ik]))
    expect(built.blocks).toEqual(short.blocks)
  }, 120_000)

  it('검 끝이 그림 밖으로 나가는 컷을 알린다', async () => {
    const { doc, layer } = await setup()
    // 2판 공격은 팔을 높이 들어 검 끝이 나간다.
    const old = templateById('humanoid-attack', 2)!
    const built = await planFromModel(asset, doc, fit, templateMotion(old, { ...defaultValues(old), weapon: 45 }, basisOf(fit)), options)
    const off = weaponTipsOff(layer.skeleton!, 'weapon', built.plan.rig.poses, doc)
    expect(off.length).toBeGreaterThan(0)
    expect(built.notes).toContain(`무기 끝이 그림 밖으로 나갑니다: ${off.map((n) => `컷 ${n}`).join(', ')}`)
  }, 120_000)
})
