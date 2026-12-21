import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { bundleHistory, writeExportBundle } from '../../src/core/exportBundle'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, setPixel } from '../../src/core/png'
import { exportedAs, readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages/character'
import { switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { seedTouch } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

registerBuiltinMethods()

describe.each(['top-down', 'side', 'quarter'] as const)('몸 설정과 받는 게임 (%s)', camera => {
  async function setup() {
    const lib = await tempLibrary()
    const profile = (gameId: string, version = 1) => writeJsonAtomic(join(lib.root, 'profiles', gameId + '.json'), {
      schemaVersion: 1, gameId, version, camera, view: camera === 'side' ? 'side' : 'top',
      referenceHeight: 16, palette: null, tileSize: null, style: null, characters: [], items: []
    })
    await profile('A')
    await profile('B')
    const { asset } = await createCharacter(lib.root, {
      gameId: 'A', name: '보내기', request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const assetId = asset.meta.assetId
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    await seedTouch(asset, image)
    const change = async () => {
      await switchRigConfiguration({ root: lib.root, assetId }, {
        expected: 1, body: { partRig: 'quadruped' }, initialPose: { description: '네 발로 서기' }, reuseBasis: false
      })
      const active = await openAsset(lib, assetId)
      await seedTouch(active, image)
      return active
    }
    return { lib, asset, assetId, profile, change }
  }

  it('서로 다른 설정의 1판을 구분하고 받는 게임 프로필이 바뀌면 다시 보낸다', async () => {
    const { lib, assetId, profile, change } = await setup()
    expect((await writeExportBundle(lib, assetId, { exportGameId: 'A' })).exportJson).toMatchObject({ targetCamera: camera })
    const active = await change()
    const stage = new StageStore(active, '04-touch')
    expect.soft(await exportedAs(stage, 1)).toBeNull()
    expect.soft((await readExportPreview(lib, assetId, 'A')).blockers).toEqual([])
    expect((await sendToGame(lib, assetId, 1)).exportVersion).toBe(2)
    expect(await exportedAs(stage, 1)).toBe(2)
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('이미')
    await profile('A', 2)
    expect((await sendToGame(lib, assetId, 1)).exportVersion).toBe(3)
    expect((await readExportPreview(lib, assetId, 'A')).history.map(h => h.rigConfiguration)).toEqual([2, 2, 1])
  })

  it('빠진 동작은 해당 게임의 최신 묶음과 지난 묶음에서만 찾는다', async () => {
    const { lib, asset, assetId, change } = await setup()
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const draft = (await touch.readDraft())!
    const frame = draft.document.frames[0].id
    const tags = ['기준그림', '걷기'].map(name => ({ name, from: frame, to: frame, direction: 'forward' as const, repeat: 0 }))
    await touch.replaceDraft({ ...draft.document, tags }, 'human', { inputs: [], startedFrom: null }, draft)
    await touch.commitVersion('human')
    await writeExportBundle(lib, assetId, { exportGameId: 'A' })
    await change()
    const preview = (id: string) => readExportPreview(lib, assetId, id)
    expect.soft((await preview('B')).omittedPriorMotions).toEqual([])
    const a = await preview('A')
    expect(a.omittedPriorMotions).toEqual(['걷기'])
    await writeExportBundle(lib, assetId, {
      exportGameId: 'A', expectedVersions: a.expectedVersions, allowOmittedPriorMotions: true
    })
    expect((await preview('A')).omittedPriorMotions).toEqual(['걷기'])
    expect((await preview('B')).omittedPriorMotions).toEqual([])
    expect((await writeExportBundle(lib, assetId, { exportGameId: 'B' })).exportJson.exportVersion).toBe(3)
  })

  it('발행 뒤 종료하고 설정을 바꿔도 이전 B 묶음과 발행 기록을 B 쪽에만 남긴다', async () => {
    const { lib, asset, assetId, change } = await setup()
    const a = await writeExportBundle(lib, assetId, { exportGameId: 'A' })
    await expect(writeExportBundle(lib, assetId, { exportGameId: 'B', afterPublish: () => { throw Error('quit') } })).rejects.toThrow('quit')
    const b = join(lib.root, 'exports-by-game', 'B', assetId, 'export.json')
    const original = await readFile(b)
    const active = await change()
    const history = (id: string) => readExportPreview(lib, assetId, id).then(view => view.history)
    expect.soft(await history('B')).toMatchObject([{ exportVersion: 2, rigConfiguration: 1 }])
    expect((await sendToGame(lib, assetId, 1, { exportGameId: 'B' })).exportVersion).toBe(3)
    expect.soft(await history('B')).toMatchObject([{ exportVersion: 3, rigConfiguration: 2 }, { exportVersion: 2, rigConfiguration: 1 }])
    expect.soft(await history('A')).toMatchObject([{ exportVersion: 1, rigConfiguration: 1 }])
    expect.soft(await exists(join(new StageStore(asset, '04-touch').dir, 'exported', 'pending.json'))).toBe(false)
    expect.soft(await bundleHistory(active, null)).toEqual([])
    expect.soft(await exists(join(asset.dir, 'sent-bundles', '1'))).toBe(false)
    expect(JSON.parse(await readFile(join(a.dir, 'export.json'), 'utf8'))).toEqual(a.exportJson)
    expect(await readFile(join(asset.dir, 'sent-bundles', '2', 'bundle', 'export.json'))).toEqual(original)
  })
})
