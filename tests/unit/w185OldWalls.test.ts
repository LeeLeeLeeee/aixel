/**
 * W185: sending walls and doors confirmed before 「큰 그림 줄이기」 was removed keeps every pixel. The library in the fixture was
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
import { decodePng } from '../../src/core/png'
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
  it('다시 합성하면 쿼터뷰의 낮춘 모서리만 바뀌고, 옛 확정판을 보내면 바이트가 같다', async () => {
    const results = await Promise.allSettled(NAMES.map(checkOldAsset))
    expect(results.flatMap((result, i) => result.status === 'rejected' ? [`${NAMES[i]}: ${result.reason}`] : [])).toEqual([])
  }, 120_000)
})

// W185 has two 16×32 variants per bank. Low outer turns now stand as tall as the high
// turns. Low inner turns cover the union of the two straight walls that meet there.
function checkQuarterCorners(before: Buffer, after: Buffer): void {
  const old = decodePng(before)
  const next = decodePng(after)
  expect([next.width, next.height]).toEqual([old.width, old.height])
  const size = old.width / 12
  const low = old.height / 2
  for (const col of [5, 6, 9, 10]) {
    for (let y = low; y < old.height; y++) {
      for (let x = 0; x < size; x++) {
        const at = (column: number, row = y) => 4 * (row * old.width + column * size + x)
        const alpha = (column: number, row = y) => old.data[at(column, row) + 3]
        const expected = col === 9 ? alpha(0) | alpha(3) : col === 10 ? alpha(2) | alpha(1) : alpha(col, y - low)
        const i = at(col)
        expect(next.data[i + 3], `${col}열 (${x}, ${y})`).toBe(expected)
        next.data.set(old.data.subarray(i, i + 4), i)
      }
    }
  }
  expect(Buffer.from(next.data).equals(old.data), '모서리 밖 RGBA').toBe(true)
}

async function checkOldAsset(name: string): Promise<void> {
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
    const before = await framePng(asset, confirmed)
    const after = await framePng(asset, again.document)
    if (name === '상자 벽 쿼터뷰' && stageId === '02-pixel') {
      checkQuarterCorners(before, after)
      // The changed area also changes the 32 colours sampled from this sheet.
      expect(again.document.palette).toEqual([
        '#171d24', '#182028', '#191f24', '#1c242b', '#222930', '#272f37', '#29333d', '#2a3036',
        '#2c3742', '#2d343a', '#30373d', '#303a45', '#313940', '#343b42', '#343d46', '#373f47',
        '#3a434b', '#3a4d60', '#3e4954', '#434f5a', '#45525f', '#49535d', '#495765', '#4d5963',
        '#4e5c6a', '#525d67', '#54606b', '#57636f', '#5b6875', '#647483', '#738493', '#7e97af'
      ])
    } else {
      expect(after.equals(before), stageId).toBe(true)
      expect(again.document.palette, stageId).toEqual(confirmed.palette)
    }
    expect(again.document.finish, stageId).toEqual(confirmed.finish)
  }
  const before = await pictures(root)
  await rm(join(root, 'exports'), { recursive: true })
  await mkdir(join(root, 'exports'))
  await rm(join(asset.dir, 'stages', last, 'exported'), { recursive: true })
  const version = (await new StageStore<PixelDocument>(asset, last).latestVersion())!.version
  await sendToGame(lib, assetId, version, { resourceRoot: process.cwd(), pythonPath })
  const again = await pictures(root)
  if (name === '상자 벽 쿼터뷰') expect(Object.keys(again)).toContain(join(assetId, 'walls.png'))
  expect(Object.keys(again).length).toBeGreaterThan(0)
  expect(again).toEqual(Object.fromEntries(Object.keys(again).map((file) => [file, before[file]])))
}
