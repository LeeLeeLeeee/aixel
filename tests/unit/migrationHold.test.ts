import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { exists } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths } from '../../src/core/library'
import { readHold, writeHold } from '../../src/core/migrationHold'
import { documentHash, StageStore } from '../../src/core/stage'
import { chooseUpstream, openStage } from '../../src/core/stages'
import { summarizeAssets } from '../../src/core/summary'
import type { MigrationHold } from '../../src/shared/migration'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const hold = (state: MigrationHold['state']): MigrationHold => ({
  planId: 'plan-1', entryId: 'entry-1', sourceRoot: '/copies/sprite-lab', state, heldAt: '2026-12-08T00:00:00.000Z', exportVersion: 1
})

async function heldAsset(state: MigrationHold['state']) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '생쥐', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  await new StageStore(asset, '04-touch').commitVersion('human')
  await writeHold(asset.dir, hold(state))
  return { lib, assetId, asset }
}

describe('M7a 이전 중 기록', () => {
  it('이전 중에는 편집, 확정, 내보내기를 까닭과 함께 거절하고 단계 화면도 단추를 끕니다', async () => {
    const { lib, assetId, asset } = await heldAsset('prepared')
    const touch = new StageStore(asset, '04-touch')
    const draft = await touch.readDraft()
    await expect(touch.saveEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [] })).rejects.toThrow('게임 사본 /copies/sprite-lab에서 이전 중입니다(계획 plan-1)')
    await expect(touch.commitVersion('human')).rejects.toThrow('고치거나 실행하거나 확정할 수 없습니다')
    await expect(writeExportBundle(lib, assetId)).rejects.toThrow('이전이 끝날 때까지 내보낼 수 없습니다')
    const view = await openStage({ root: lib.root, assetId, stageId: '04-touch' })
    expect(view.heldWhy).toContain('이전 중입니다')
    expect(view.confirmWhy).toBe(view.heldWhy)
    expect(view.redoWhy).toBe(view.heldWhy)
  })

  it('보류되면 고칠 수는 있지만 내보내기는 계속 막습니다', async () => {
    const { lib, assetId, asset } = await heldAsset('deferred')
    const touch = new StageStore(asset, '04-touch')
    const draft = await touch.readDraft()
    // Past the hold: the store's own check on an empty edit answers.
    await expect(touch.saveEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [] })).rejects.toThrow('바꿀 내용이 없습니다')
    await expect(writeExportBundle(lib, assetId)).rejects.toThrow('보류된 동안에는 내보낼 수 없습니다')
    expect((await openStage({ root: lib.root, assetId, stageId: '04-touch' })).heldWhy).toBeUndefined()
  })

  it('라이브러리는 이전 중과 보류를 보여 주고 기록이 풀리면 판 상태로 돌아갑니다', async () => {
    const { lib, asset, assetId } = await heldAsset('prepared')
    expect(await summarizeAssets(lib)).toMatchObject([
      { assetId, migrationState: 'prepared', stateText: '이전 중', exportText: '이전 중에는 보낼 수 없음' }
    ])
    await writeHold(asset.dir, hold('deferred'))
    expect(await summarizeAssets(lib)).toMatchObject([
      { assetId, migrationState: 'deferred', stateText: '이전 보류', exportText: '이전 보류 중에는 보낼 수 없음' }
    ])
    await writeHold(asset.dir, null)
    expect(await summarizeAssets(lib)).toMatchObject([
      { assetId, migrationState: null, stateText: 'v1 확정', exportText: '아직 안 보냄' }
    ])
  })

  it('먼저 열어 둔 핸들이 메타를 저장해도 기록은 디스크 그대로 남고, 지우면 내보낼 수 있습니다', async () => {
    const { lib, assetId } = await heldAsset('prepared')
    const stale = await openAsset(lib, assetId)
    delete stale.meta.migration
    stale.meta.name = '생쥐 2'
    await saveAssetMeta(stale)
    expect(await readHold(libraryPaths.asset(lib.root, assetId))).toEqual(hold('prepared'))
    expect((await openAsset(lib, assetId)).meta).toMatchObject({ name: '생쥐 2', migration: hold('prepared') })

    await writeHold(join(lib.root, 'assets', assetId), null)
    const { exportJson } = await writeExportBundle(lib, assetId)
    expect(exportJson.exportVersion).toBe(1)
    expect((await openAsset(lib, assetId)).meta.migration).toBeUndefined()
  })
})

it('이전 중에는 새 앞 판을 고를 수 없고 다음 입력 파일도 만들지 않습니다', async () => {
  const { lib, assetId, asset } = await heldAsset('prepared')
  const target = { root: lib.root, assetId, stageId: '04-touch' }
  const view = await openStage(target)
  await expect(chooseUpstream(target, '02-pixel', 'restart')).rejects.toThrow(view.heldWhy)
  expect(await exists(join(asset.dir, 'stages', '04-touch', 'next-input.json'))).toBe(false)
})
