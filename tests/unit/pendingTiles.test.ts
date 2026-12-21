import { randomUUID } from 'node:crypto'
import { cp, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { applyCleanup, previewCleanup } from '../../src/core/cleanup'
import { writeExportBundle } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { listAssetIds, openLibrary } from '../../src/core/library'
import { StageStore } from '../../src/core/stage'
import { readPendingTiles, savePendingTiles } from '../../src/core/stages/pendingTiles'
import { openStageReadOnly } from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'
import type { PendingTileEdits } from '../../src/shared/tileWorkspace'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

it('미해결 획은 자산과 함께 복사·이동되고 정리와 보내기에서는 제외된다', async () => {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '예시 그림', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  await new StageStore(asset, '04-touch').commitVersion('human')
  const before = await summarizeAssets(lib)
  const stage = { root: lib.root, assetId, stageId: '04-touch' }
  const checks = await openStageReadOnly(stage)
  const edits: PendingTileEdits = {
    schemaVersion: 1, id: randomUUID(), hash: sha256('기준'), layout: '조각',
    before: { '["p1",1,2]': DARK }, waiting: [{ kind: 'paint', cut: 'p1', cells: [{ x: 1, y: 2, color: RED }] }]
  }
  await expect(savePendingTiles(asset, null, { ...edits, id: '../other' })).rejects.toThrow('읽을 수 없습니다')
  await savePendingTiles(asset, null, edits)
  await expect(savePendingTiles(asset, null, edits)).rejects.toThrow('다른 창')
  const peer = `layer-${randomUUID()}.json`
  await writeFile(join(asset.dir, '.pending-edits', peer), '{}')
  expect(await listAssetIds(lib)).toEqual([assetId])
  expect(await summarizeAssets(lib)).toEqual(before)
  expect(await openStageReadOnly(stage)).toMatchObject({ checks: { ...checks.checks, checkedAt: expect.any(String) }, blocked: checks.blocked })
  const { dir } = await writeExportBundle(lib, assetId)
  const names = await readdir(dir, { recursive: true })
  expect(names.join('\n')).not.toMatch(/\.pending-edits|(?:tile|layer)-[0-9a-f-]{36}\.json/)
  const { preview } = await previewCleanup(lib.root, { olderThanDays: 0 })
  expect(JSON.stringify(preview.targets)).not.toContain('.pending-edits')
  await applyCleanup({ library: preview.library, previewId: preview.previewId })

  const copy = join(await tempDir(), 'copy')
  const moved = join(await tempDir(), 'moved')
  await cp(lib.root, copy, { recursive: true })
  await rename(copy, moved)
  const other = await openAsset(await openLibrary(moved), assetId)
  expect(await readPendingTiles(other)).toEqual(edits)
  await savePendingTiles(other, edits, null)
  expect(await readPendingTiles(other)).toBeNull()
  expect(await readFile(join(other.dir, '.pending-edits', peer), 'utf8')).toBe('{}')
  expect(await readPendingTiles(asset)).toEqual(edits)
})
