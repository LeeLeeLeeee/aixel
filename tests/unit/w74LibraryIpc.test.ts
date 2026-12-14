import { EventEmitter } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { registerPaletteIpc } from '../../src/main/palettes'
import { registerStageIpc } from '../../src/main/stages'
import type { PictureSetFile } from '../../src/shared/assetInputs'
import { CHARACTER_TASK_IPC, type CharacterTasksResult } from '../../src/shared/characterTasks'
import { PALETTE_IPC } from '../../src/shared/palettes'
import { tempDir, tempLibrary, writeSamplePng } from './helpers'

const { handlers, getPath } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getPath: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath }, dialog: {},
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler), on: vi.fn() }
}))

beforeAll(async () => {
  getPath.mockReturnValue(await tempDir())
  registerStageIpc()
  registerPaletteIpc()
})

function invoke(channel: string, ...args: unknown[]) {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`등록되지 않은 요청: ${channel}`)
  return handler(...args)
}

it.each(['', '망토를 두른 기사'])('그림 세트의 고른 컷이 일 화면의 시안으로 한 번만 들어간다 (요청 글 %j)', async (request) => {
  const lib = await tempLibrary()
  const folder = await tempDir()
  const first = blankImage(6, 4)
  setPixel(first, 1, 1, '#ffffff')
  await writeFile(join(folder, 'first.png'), encodePng(first))
  const picked = await writeSamplePng(folder, 'picked.png')
  const set: PictureSetFile = {
    schemaVersion: 1, view: 'side', baseDirection: 'single', anchor: null, loop: false,
    directions: [{ id: 'single', frames: [{ file: 'first.png', durationMs: 100 }, { file: 'picked.png', durationMs: 100 }] }]
  }
  await writeFile(join(folder, 'set.json'), JSON.stringify(set))
  const source = await importPictureSet(lib, folder, { kind: 'character', name: '기사 그림' })
  const sourceTarget = { root: lib.root, assetId: source.meta.assetId, stageId: '01-import' }
  const imported = await openStage(sourceTarget)
  const confirmed = await confirmStage(sourceTarget, imported.draft!.documentHash)
  const version = confirmed.versions[0]
  const { asset } = await createCharacter(lib.root, {
    name: '기사', request, gameId: null,
    assetInputs: [{
      slot: 'design', assetId: source.meta.assetId,
      version: { assetId: source.meta.assetId, stageId: sourceTarget.stageId, version: version.version, hash: version.documentHash },
      pick: { design: { direction: 'single', frame: 1 }, directions: [{ id: 'single', frames: [{ frame: 1, durationMs: 100 }] }], loop: false }
    }]
  })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  try {
    const read = (): Promise<CharacterTasksResult> =>
      invoke(CHARACTER_TASK_IPC.read, { sender }, { root: lib.root, assetId: asset.meta.assetId }) as Promise<CharacterTasksResult>
    const views = await Promise.all([read(), read()])
    for (const result of [...views, await read()]) {
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.error)
      const candidates = result.view.stages.find(({ def }) => def.id === '01-design')?.design?.candidates
      expect(candidates).toHaveLength(1)
      const candidate = candidates![0]
      expect(candidate.tool).toBe('asset')
      expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(await readFile(picked))
    }
  } finally {
    sender.emit('destroyed')
  }
})

it('팔레트를 만들 때 확정 그림이 없는 에셋의 이름과 이유를 돌려준다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '녹 병정', request: '창을 든 병정', gameId: null })
  await expect(invoke(PALETTE_IPC.create, {}, lib.root, '녹색', { assetId: asset.meta.assetId })).resolves.toEqual({
    ok: false, error: '「녹 병정」에 확정한 픽셀 그림이 없어 색을 읽지 못했습니다.'
  })
})
