import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { writeExportBundle } from '../../src/core/exportBundle'
import { openLibrary } from '../../src/core/library'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { encodePng } from '../../src/core/png'
import { poseSession } from '../../src/core/stages/motionPose'
import { changeTrail, openTrail } from '../../src/core/trail'
import { TRAIL_PARTS } from '../../src/shared/trail'
import { snakeCharacter, snakePicture } from '../fixtures/snake'
import { confirmSnakeParts } from '../fixtures/snakeParts'
import { topDownPerson } from '../fixtures/topDownPerson'
import { tempLibrary } from './helpers'

it('모형을 보낸 뒤 일반 묶음으로 다시 보내면 확정한 뱀 부위가 그대로 들어간다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await topDownPerson(lib)
  const target = { root: lib.root, assetId }
  const pose = await poseSession(target, { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, { resourceRoot: resolve('.') })
  const { id, hash } = pose.view!
  let view = await openTrail(target)
  for (const part of TRAIL_PARTS) {
    view = await changeTrail(target, { kind: 'picture', part, png: encodePng(snakePicture()), hash: view.hash })
  }
  const doc = { count: 9, joined: { head: true, tail: true }, points: {} }
  view = await changeTrail(target, { kind: 'edit', doc, hash: view.hash })
  await changeTrail(target, { kind: 'confirm', hash: view.hash })
  const first = await writeExportBundle(lib, assetId, { exportGameId: 't' })
  expect(first.exportJson.version).toBe(4)
  const head = await readFile(join(first.dir, 'trail-head.png'))
  const model = await writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash } })
  expect(model.exportJson.version).toBe(3)
  expect(Object.keys(model.exportJson.files)).not.toContain('trail-head.png')
  const again = await writeExportBundle(lib, assetId, { exportGameId: 't' })
  expect(again.exportJson.version).toBe(4)
  expect(await readFile(join(again.dir, 'trail-head.png'))).toEqual(head)
})

it('보내기 창을 연 뒤 원래 부위가 바뀌어도 이전 그림을 보내지 않는다', async () => {
  const lib = await tempLibrary()
  const asset = await snakeCharacter(lib)
  const { assetId } = asset.meta
  const target = { root: lib.root, assetId }
  await confirmSnakeParts(asset)
  const { hash } = await changeTrail(target, {
    kind: 'reuse', hash: (await openTrail(target)).hash, source: { stageId: '06-parts', turns: 3 },
    parts: { head: 'head.base', body: 'body_1.base', tail: 'tail_fin.base' }
  })
  await changeTrail(target, { kind: 'confirm', hash })
  const fresh = await openLibrary(lib.root)
  const { baseVersion, expectedVersions, blockers } = await readExportPreview(fresh, assetId)
  expect(blockers).toEqual([])
  await confirmSnakeParts(asset, { head: '#ff8800' })
  await expect(sendToGame(fresh, assetId, baseVersion!, { expectedVersions })).rejects.toThrow('원본이 바뀌었습니다')
  expect((await readExportPreview(fresh, assetId)).blockers).toEqual([expect.stringContaining('머리')])
  await changeTrail(target, { kind: 'basicOnly', on: true })
  expect((await readExportPreview(fresh, assetId)).blockers).toEqual([])
})
