import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { exists, readJson, writeJsonAtomic } from '../../src/core/fsx'
import {
  actLibraryDoc, copyMotion, listMannequinLibrary, openLibraryDoc, removeLibraryDoc,
  setMotionViewpoints, startBasicMotion, startMotion
} from '../../src/core/mannequinLibrary'
import { poseSession } from '../../src/core/stages/motionPose'
import { tempLibrary } from './helpers'
import { createCharacter } from '../../src/core/stages/character'
import { guideImage } from '../../src/core/methods/pixel/mannequin'
import { MANNEQUIN_STAGE, defaultView, type AssetViewpoint } from '../../src/shared/mannequin'
import { previewFit } from '../../src/shared/mannequinMotion'
import { openStage } from '../../src/core/stages'
import { StageStore } from '../../src/core/stage'
import { seedTouch } from '../fixtures/rigCharacter'

async function character(root: string, viewpoint: AssetViewpoint) {
  const { asset } = await createCharacter(root, { name: viewpoint, request: '사람', gameId: null, viewpoint, partRig: 'biped', mannequin: true })
  const fit = { ...previewFit({ template: 'humanoid', templateVersion: 2 }, defaultView(viewpoint, undefined)), ground: { x: 32, y: 58 } }
  await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
  await openStage({ root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  await new StageStore(asset, MANNEQUIN_STAGE).commitVersion('human')
  return asset
}

const human = { template: 'humanoid', templateVersion: 2 }
const dir = (root: string, id: string) => join(root, 'mannequin', 'motions', id)

it.each(['side', 'quarter', 'top-down'] as const)('걷기 사본에 캐릭터 시점 %s만 저장한다', async viewpoint => {
  const { root } = await tempLibrary()
  const asset = await character(root, viewpoint)
  const session = await poseSession({ root, assetId: asset.meta.assetId },
    { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, { resourceRoot: process.cwd() })
  expect(await readJson(join(dir(root, session.copies[0].id), 'info.json'))).toEqual({ schemaVersion: 1, viewpoints: [viewpoint] })
})

it('시점만 고치면 초안과 판은 그대로이고 복사본에도 고친 시점이 들어간다', async () => {
  const lib = await tempLibrary()
  const id = await startMotion(lib, 'humanoid-walk')
  const folder = dir(lib.root, id)
  const { hash } = await openLibraryDoc(lib, 'motion', id)
  await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash })
  const bytes = () => Promise.all(['draft.json', 'versions/v1.json'].map(file => readFile(join(folder, file))))
  const before = await bytes()
  await setMotionViewpoints(lib, id, ['top-down', 'side', 'side'])
  expect(await bytes()).toEqual(before)
  expect(await readdir(join(folder, 'versions'))).toEqual(['v1.json'])
  expect(await openLibraryDoc(lib, 'motion', id)).toMatchObject({ version: 1, hash })
  const copy = await copyMotion(lib, id)
  for (const key of [id, copy]) {
    expect(await readJson(join(dir(lib.root, key), 'info.json'))).toEqual({ schemaVersion: 1, viewpoints: ['side', 'top-down'] })
  }
  await removeLibraryDoc(lib, 'motion', copy)
  await expect(setMotionViewpoints(lib, copy, [])).rejects.toThrow('동작을 찾을 수 없습니다')
  expect(await exists(dir(lib.root, copy))).toBe(false)
})

it('시점이 없거나 깨져도 동작을 읽고 파일을 덮어쓰지 않는다', async () => {
  const lib = await tempLibrary()
  const id = await startMotion(lib, human)
  const path = join(dir(lib.root, id), 'info.json')
  const views = async () => (await listMannequinLibrary(lib)).find(item => item.id === id)?.viewpoints
  expect(await views()).toEqual([])
  await rm(path)
  expect(await views()).toEqual([])
  await openLibraryDoc(lib, 'motion', id)
  expect(await exists(path)).toBe(false)
  await writeFile(path, '{')
  expect(await views()).toEqual([])
  await openLibraryDoc(lib, 'motion', id)
  expect(await readFile(path, 'utf8')).toBe('{')
  await writeJsonAtomic(path, { schemaVersion: 1, viewpoints: ['future', 'quarter'] })
  expect(await views()).toEqual(['quarter'])
})

it('빈 동작은 선택한 시점, 기본 동작은 각 동작에 맞는 시점을 쓴다', async () => {
  const lib = await tempLibrary()
  const blank = await startMotion(lib, human, 'quarter')
  const fall = await startBasicMotion(lib, human, 'template:humanoid-fall')
  const wave = await startMotion(lib, 'humanoid-wave')
  const walk = await startMotion(lib, 'humanoid-walk')
  const items = await listMannequinLibrary(lib)
  const views = (id: string) => items.find(item => item.id === id)?.viewpoints
  expect(views(blank)).toEqual(['quarter'])
  expect(views(fall)).toEqual(['side', 'top-down'])
  expect(views(wave)).toEqual(['side', 'top-down'])
  expect(views(walk)).toEqual(['side', 'quarter', 'top-down'])
})
