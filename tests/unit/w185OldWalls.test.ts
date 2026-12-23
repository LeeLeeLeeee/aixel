/**
 * W185: walls and doors confirmed before 「큰 그림 줄이기」 was removed keep every pixel. The library in the fixture was
 * made with aixel f1c60527 from designs larger than their grid; its confirmed versions and bundles are what that code gave.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { framePng } from '../../src/core/kinds/run'
import { openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { requirePrereqs } from '../testPrereqs'
import { tempDir } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON
const NAMES = ['상자 벽 탑다운', '상자 벽 쿼터뷰', '상자 벽 재질', '배율 없는 벽', '문 탑다운', '문 쿼터뷰', '앞면만', '기존 조각']

async function pictures(root: string): Promise<Record<string, string>> {
  const files = (await readdir(join(root, 'exports'), { recursive: true })).filter((file) => file.endsWith('.png') && !file.startsWith('.')).sort()
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, (await readFile(join(root, 'exports', file))).toString('base64')])))
}

describe.skipIf(!pythonPath)('큰 그림으로 확정한 옛 벽과 문', () => {
  // Side by side in one test: the shared cleanup of temporary folders runs after each test.
  it('열고, 02·03·05를 다시 돌리고, 보내도 바이트가 같다', async () => {
    const results = await Promise.allSettled(NAMES.map(unchanged))
    expect(results.flatMap((result, i) => result.status === 'rejected' ? [`${NAMES[i]}: ${result.reason}`] : [])).toEqual([])
  }, 120_000)
})

async function unchanged(name: string): Promise<void> {
  const dir = await tempDir()
  execFileSync('tar', ['xzf', join(process.cwd(), 'tests/fixtures/w185/old-walls.tgz'), '-C', dir])
  const root = join(dir, 'old-library')
  const lib = await openLibrary(root)
  const assetId = JSON.parse(await readFile(join(root, 'w185.json'), 'utf8'))[name] as string
  const asset = await openAsset(lib, assetId)
  const last = name.startsWith('문') ? '05-door' : '05-wall'
  expect((await openStage({ root, assetId, stageId: '01-design' })).gridRedraw).toBeUndefined()
  for (const stageId of ['02-pixel', '03-clean', last]) {
    const confirmed = (await new StageStore<PixelDocument>(asset, stageId).latestVersion())!.document
    const prepared = await prepareStageRun({ target: { root, assetId, stageId }, worker: { type: 'app', job: 'script', name: '픽셀 변환' },
      task: { kind: 'redo', redo: { kind: 'restart', reason: null } }, seenDraftHash: null }, { pythonPath })
    const again = await runPixelStage(prepared, await tempDir())
    if (again.methodScript) throw new Error('픽셀 결과가 아닙니다')
    expect((await framePng(asset, again.document)).equals(await framePng(asset, confirmed)), stageId).toBe(true)
    expect(again.document.palette, stageId).toEqual(confirmed.palette)
    expect(again.document.finish, stageId).toEqual(confirmed.finish)
  }
  const before = await pictures(root)
  await rm(join(root, 'exports'), { recursive: true })
  await mkdir(join(root, 'exports'))
  await rm(join(asset.dir, 'stages', last, 'exported'), { recursive: true })
  const version = (await new StageStore<PixelDocument>(asset, last).latestVersion())!.version
  await sendToGame(lib, assetId, version, { resourceRoot: process.cwd(), pythonPath })
  const again = await pictures(root)
  expect(Object.keys(again).length).toBeGreaterThan(0)
  expect(again).toEqual(Object.fromEntries(Object.keys(again).map((file) => [file, before[file]])))
}
