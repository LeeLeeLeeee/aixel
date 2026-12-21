import { expect, it, vi } from 'vitest'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { registerMannequinLibraryIpc } from '../../src/main/mannequinLibrary'
import { motionFit, motionForBody } from '../../src/shared/bodyMotion'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { MANNEQUIN_LIBRARY_IPC, type PreviewModel, type SheetRequest, type SheetSaved } from '../../src/shared/mannequinLibrary'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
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

async function armsOutCharacter(root: string): Promise<string> {
  const { asset } = await createCharacter(root, { name: '라온', request: '여행자', gameId: null, partRig: 'biped', initialPose: 't', mannequin: true })
  const pic = blankImage(64, 64)
  for (let y = 8; y < 56; y++) for (let x = 28; x < 36; x++) setPixel(pic, x, y, '#112233')
  for (let x = 8; x < 56; x++) setPixel(pic, x, 20, '#112233')
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, ['#112233'], await asset.blobs.put(encodePng(pic), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  await confirmStage(target, documentHash((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()).document))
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
