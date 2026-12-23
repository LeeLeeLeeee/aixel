import { expect, it, vi } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { actLibraryDoc, copyMotion, listMannequinLibrary, openLibraryDoc, removeLibraryDoc, startBasicMotion, startMotion } from '../../src/core/mannequinLibrary'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { poseContext, poseSession } from '../../src/core/stages/motionPose'
import { pixelDocument } from '../../src/core/stages/pictures'
import { registerMannequinLibraryIpc } from '../../src/main/mannequinLibrary'
import { openAsset } from '../../src/core/asset'
import { basicMotions } from '../../src/shared/basicMotions'
import { motionFit, motionForBody } from '../../src/shared/bodyMotion'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { MANNEQUIN_LIBRARY_IPC, type PreviewModel, type SheetRequest, type SheetSaved } from '../../src/shared/mannequinLibrary'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { cutRgba, mirrorSheetCut } from '../../src/shared/mannequinSheet'
import { poseDirectionFit } from '../../src/shared/motionPose'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { characterRows, rowCuts } from '../../src/shared/motionSheetRows'
import { tempDir, tempLibrary } from './helpers'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { getPath: () => '' }, dialog: {}, BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler), on: () => {} }
}))
registerMannequinLibraryIpc()

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const answer = await handlers.get(channel)!({}, ...args) as { ok: true; value: T } | { ok: false; error: string }
  if (!answer.ok) throw new Error(answer.error)
  return answer.value
}

async function armsOutCharacter(root: string, name = '라온', body: Record<string, number> = {}): Promise<string> {
  const { asset } = await createCharacter(root, { name, request: '여행자', gameId: null, partRig: 'biped', initialPose: 't', mannequin: true })
  const pic = blankImage(64, 64)
  for (let y = 8; y < 56; y++) for (let x = 28; x < 36; x++) setPixel(pic, x, y, '#112233')
  for (let x = 8; x < 56; x++) setPixel(pic, x, 20, '#112233')
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, ['#112233'], await asset.blobs.put(encodePng(pic), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  const store = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const { document } = await store.readDraft()
  const drawn = mannequinLayer(document)!.layer.mannequin
  const edits = Object.entries(body).map(([id, after]) => ({ path: ['body', id] as ['body', string], before: drawn.body[id] ?? null, after }))
  if (edits.length) await store.applyEdit({ author: 'human', reason: '체형', baseHash: documentHash(document), changes: mannequinChanges(document, edits) })
  await confirmStage(target, documentHash((await store.readDraft()).document))
  const fit = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion())!.document)!.layer.mannequin!
  expect(fit.rest['arm_l_up.spread']).toBe(90)
  return asset.meta.assetId
}

it('팔을 벌리고 그린 캐릭터의 모형 시트도 그 캐릭터의 동작처럼 팔을 내린다', async () => {
  const lib = await tempLibrary()
  const assetId = await armsOutCharacter(lib.root)
  const motion = (await openLibraryDoc(lib, 'motion', await startMotion(lib, 'humanoid-walk'))).document as MotionDoc
  const [model] = await call<PreviewModel[]>(MANNEQUIN_LIBRARY_IPC.previews, lib.root)
  expect(model.assetId).toBe(assetId)
  expect(motionForBody(motion, model.fit)).toEqual(motionForBody(motion, motionFit(model.fit, 't')))
})

it('왼쪽 시트는 오른쪽 그림을 뒤집어 저장하고, 뒤집을 수 없는 짝은 받지 않는다', async () => {
  const lib = await tempLibrary()
  const id = await startMotion(lib, 'humanoid-walk')
  const { hash, document } = await openLibraryDoc(lib, 'motion', id)
  const folder = join(await tempDir(), 'sheets')
  await mkdir(folder)
  const save = (request: Partial<SheetRequest>): Promise<SheetSaved> => call(MANNEQUIN_LIBRARY_IPC.saveSheet, lib.root, id, {
    hash, direction: 'e', elevation: 50, zoom: 1, joints: false, floor: true, preview: null, folder, ...request
  })
  const cut = async (dir: string) => {
    const { width, height, data } = decodePng(await readFile(join(folder, `${document.name}-${dir}`, '1.png')))
    return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => Buffer.from(data).readUInt32LE((y * width + x) * 4)))
  }
  await save({})
  await save({ direction: 'w', flipFrom: 'e' })
  expect(await cut('w')).toEqual((await cut('e')).map((row) => row.reverse()))
  await expect(save({ direction: 'n', flipFrom: 'e' })).rejects.toThrow('뒤집을 수 없는 방향')
})

it('동작을 복사하면 자세와 시간이 같은 새 동작이 생기고 원본은 그대로다', async () => {
  const lib = await tempLibrary()
  const id = await startMotion(lib, 'humanoid-walk')
  const before = await openLibraryDoc(lib, 'motion', id)
  const copy = await openLibraryDoc(lib, 'motion', await copyMotion(lib, id))
  expect(copy.id).not.toBe(id)
  expect(copy.document).toEqual({ ...before.document, name: `${before.document.name} 사본` })
  const second = await openLibraryDoc(lib, 'motion', await copyMotion(lib, id))
  expect(second.document.name).toBe(`${before.document.name} 사본 2`)
  expect(await openLibraryDoc(lib, 'motion', id)).toEqual(before)
})

it('목록은 캐릭터가 가진 동작과 거기서 시작한 원본을 구별하고, 원본을 지워도 캐릭터의 동작은 그대로다', async () => {
  const lib = await tempLibrary()
  const target = { root: lib.root, assetId: await armsOutCharacter(lib.root) }
  const source = await startMotion(lib, 'humanoid-walk')
  await actLibraryDoc(lib, 'motion', source, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', source)).hash })
  const session = await poseSession(target, { type: 'create', name: '산책', request: '', source: { id: source, version: 1 } }, { resourceRoot: 'resources' })
  const own = session.view!
  const items = await listMannequinLibrary(lib, true)
  const row = (id: string) => items.find((item) => item.kind === 'motion' && item.id === id)
  expect(row(own.id)).toMatchObject({ owner: { assetId: target.assetId, name: '라온' }, removeWhy: expect.stringContaining('라온') })
  expect(row(source)).toMatchObject({ removeWhy: null, startedBy: ['라온 · 산책'] })
  expect(row(source)?.owner).toBeUndefined()
  await removeLibraryDoc(lib, 'motion', source)
  expect(await openLibraryDoc(lib, 'motion', own.id)).toEqual(own)
})

it('기본 동작으로 새 동작을 만들고, 같은 이름이 있으면 번호를 붙인다', async () => {
  const lib = await tempLibrary()
  const ref = { template: 'humanoid', templateVersion: 1 }
  expect(basicMotions(ref).map(({ name }) => name)).toEqual(['걷기', '뛰기', '대기', '공격', '맞기', '쓰러지기', '점프', '구르기', '쏘기', '서 있기', '손 흔들어 인사'])
  const made = [await startBasicMotion(lib, ref, 'template:humanoid-run'), await startBasicMotion(lib, ref, 'template:humanoid-run')]
  const docs = await Promise.all(made.map(async (id) => (await openLibraryDoc(lib, 'motion', id)).document))
  expect(docs.map(({ name }) => name)).toEqual(['뛰기', '뛰기 2'])
})

it('캐릭터 모형의 시트는 그 캐릭터의 자세 화면과 같은 자세이고, 저장한 그림도 같다', async () => {
  const lib = await tempLibrary()
  const target = { root: lib.root, assetId: await armsOutCharacter(lib.root) }
  const session = await poseSession(target, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, { resourceRoot: 'resources' })
  const { id, hash } = session.view!
  const motion = session.view!.document as MotionDoc
  const context = await poseContext(await openAsset(lib, target.assetId))
  const rows = characterRows(context, motion, id)
  expect(rows.map(({ dir, flip }) => [dir, flip])).toEqual(session.directions.map(({ dir, flip }) => [dir, flip]))
  const folder = await tempDir()
  for (const row of rows) {
    const facing = poseDirectionFit(session, session.directions.find(({ dir }) => dir === (row.flip ?? row.dir))!)
    const { cuts, frame, ground } = rowCuts(motion, row)
    expect(cuts.map((c) => c.pose)).toEqual(projectMotion(facing, motion, 0).map((f) => f.pose))
    await call(MANNEQUIN_LIBRARY_IPC.saveSheet, lib.root, id, {
      hash, direction: row.dir, elevation: 0, zoom: 1, joints: false, floor: false, posed: true, preview: { assetId: target.assetId, version: 1 }, folder
    } satisfies SheetRequest)
    const drawn = cutRgba(frame.fit, cuts[1].pose, frame.width, frame.height, false, ground, cuts[1].model, false)
    expect(new Uint8Array(decodePng(await readFile(join(folder, `걷기-${row.dir}`, '2.png'))).data)).toEqual(row.flip ? mirrorSheetCut(drawn, frame.width, frame.height) : drawn)
  }
})

it('한 캐릭터에서 고친 자세를 내 동작으로 저장하면, 비율이 다른 캐릭터가 확정 없이 골라 자기 모형으로 그린다', async () => {
  const lib = await tempLibrary()
  const resources = { resourceRoot: 'resources' }
  const from = { root: lib.root, assetId: await armsOutCharacter(lib.root, '큰머리', { head: 0.2 }) }
  const to = { root: lib.root, assetId: await armsOutCharacter(lib.root, '작은머리', { head: 0.125 }) }
  const { view } = await poseSession(from, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, resources)
  const walk = view!.document as MotionDoc
  const keys = { ...walk.keys, c2: { ...walk.keys.c2, pose: { ...walk.keys.c2.pose, 'arm_l_up.raise': 71 } } }
  const cuts = walk.cuts.map((c, i) => i ? c : { ...c, held: 'person' as const })
  await actLibraryDoc(lib, 'motion', view!.id, { type: 'edit', hash: view!.hash, reason: '팔', document: { ...walk, cuts, keys } })

  const saved = await copyMotion(lib, view!.id, '걷기')
  const mine = await openLibraryDoc(lib, 'motion', saved)
  expect([(mine.document as MotionDoc).name, mine.version]).toEqual(['걷기', null])
  expect((await openLibraryDoc(lib, 'motion', await copyMotion(lib, view!.id, '걷기'))).document).toMatchObject({ name: '걷기 2' })

  const made = await poseSession(to, { type: 'create', name: '걷기', request: '', source: { id: saved, version: 0 } }, resources)
  const doc = made.view!.document as MotionDoc
  expect(doc.keys.c2.pose['arm_l_up.raise']).toBe(71)
  expect(doc.cuts.some((c) => c.held)).toBe(false)
  expect((await openLibraryDoc(lib, 'motion', saved)).version).toBeNull()
  // What the picker showed before the copy is what the 자세 screen has after it.
  const shown = characterRows(await poseContext(await openAsset(lib, to.assetId)), mine.document as MotionDoc)
  const first = characterRows(await poseContext(await openAsset(lib, from.assetId)), mine.document as MotionDoc)
  characterRows(made, doc, made.view!.id).forEach((row, i) => {
    const pictures = (motion: MotionDoc, r: typeof row) => {
      const { cuts, frame, ground } = rowCuts(motion, r)
      return cuts.map((c) => cutRgba(frame.fit, c.pose, frame.width, frame.height, false, ground, c.model, false))
    }
    expect(pictures(mine.document as MotionDoc, shown[i])).toEqual(pictures(doc, row))
    expect(pictures(mine.document as MotionDoc, first[i])).not.toEqual(pictures(doc, row))
  })
  expect((await listMannequinLibrary(lib, true)).find((m) => m.id === saved)?.startedBy).toEqual(['작은머리 · 걷기'])
})

it('사람형의 인사도 기본 동작에서 골라 사본을 만든다', async () => {
  const lib = await tempLibrary()
  const target = { root: lib.root, assetId: await armsOutCharacter(lib.root) }
  const wave = basicMotions({ template: 'humanoid', templateVersion: 1 }).find(({ name }) => name === '손 흔들어 인사')!
  const { view } = await poseSession(target, { type: 'create', name: '인사', request: '', preset: wave.id }, { resourceRoot: 'resources' })
  expect((view!.document as MotionDoc).cuts.map(({ ms }) => ms)).toEqual(wave.doc.cuts.map(({ ms }) => ms))
})

it('읽을 수 없는 캐릭터가 있어도 동작을 복사한다', async () => {
  const lib = await tempLibrary()
  const id = await startMotion(lib, 'humanoid-walk')
  const broken = await openAsset(lib, await armsOutCharacter(lib.root))
  await writeFile(join(broken.dir, 'meta.json'), '{')
  expect((await openLibraryDoc(lib, 'motion', await copyMotion(lib, id, '연습'))).document).toMatchObject({ name: '연습' })
})
