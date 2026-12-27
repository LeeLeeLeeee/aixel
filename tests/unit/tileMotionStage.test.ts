/**
 * M41 T2: 06 움직임 as a stage (m41-tile-motion.md 1, 3, 5). A saved legacy 05 tileset turns motion on,
 * runs 06 with a drawn pattern and sends; the bundle keeps cut 0 in the usual files and adds `motion/`.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CheckSupersededError } from '../../src/core/draftErrors'
import { libraryPaths, openLibrary, type Library } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readSendParts } from '../../src/core/sendParts'
import { sendToGame } from '../../src/core/sendToGame'
import {
  acceptPixelStage, chooseUpstream, confirmStage, listStages, openStage, prepareStageRun, runPixelStage, setFinish, undoFinish
} from '../../src/core/stages'
import { stageGraph } from '../../src/core/stages/kinds'
import { documentHash, StageStore } from '../../src/core/stage'
import { framePng } from '../../src/core/kinds/run'
import { tileEditableMask } from '../../src/core/kinds/tileProtection'
import { applyCellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelDocument, pngUrl } from '../../src/core/stages/pictures'
import { putTileMotionPattern, setTileMotion, setTilesetMotion } from '../../src/core/stages/tileMotion'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { tilesetBoundaryBand, tilesetComposed } from '../../src/core/kinds/tileReferences'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget, StageView } from '../../src/shared/stages'
import { TILESET_MOTION_STAGE, tileMotionPatternSize, type TilesetSettings } from '../../src/shared/tileKinds'
import { draftHash as hash, tempDir, tempLibrary } from './helpers'
import { installLegacyTileset } from '../fixtures/legacyTileset'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }

function tilesetStages(lib: Library, asset: AssetHandle) {
  const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
  const target = (stageId: string): StageTarget => ({ ...assetTarget, stageId })
  const prepare = async (stageId: string, task: RunStartRequest['task'], inputVersion?: number) => {
    const seen = (await openStage(target(stageId))).draft?.documentHash ?? null
    return prepareStageRun({ target: target(stageId), worker: script, task, seenDraftHash: seen, inputVersion }, { pythonPath })
  }
  const run = async (stageId: string, inputVersion?: number): Promise<StageView> => {
    const prepared = await prepare(stageId, { kind: 'stage' }, inputVersion)
    await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), `${stageId}-run`)
    return openStage(target(stageId))
  }
  const recheck = async (stageId: string): Promise<StageView> => {
    await runPixelStage(await prepare(stageId, { kind: 'check', question: '다시 검사' }), await tempDir())
    return openStage(target(stageId))
  }
  const confirm = async (stageId: string, note?: { reason: string; checks: string[] }): Promise<StageView> =>
    confirmStage(target(stageId), hash(await openStage(target(stageId))), note)
  return { lib, asset, assetTarget, target, prepare, run, recheck, confirm }
}

async function bundleFiles(root: string, assetId: string): Promise<Record<string, Buffer>> {
  const dir = libraryPaths.export(root, assetId)
  const out: Record<string, Buffer> = {}
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    out[path.slice(dir.length + 1)] = await readFile(path)
  }
  return out
}

/** A full pattern (every cell opaque), so every variant of the moving side is covered and goes out of the bundle. */
function fullPattern(size: number): string {
  const image = blankImage(size, size)
  for (let i = 0; i < size * size; i++) image.data.set(i % 3 ? [40, 90, 200, 255] : [90, 150, 230, 255], i * 4)
  return pngUrl(encodePng(image))
}

const settings: TilesetSettings = {
  tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '물' }
}

describe.skipIf(!pythonPath)('움직임 단계', () => {
  const copyConfirmedTileset = async () => {
    const lib = await tempLibrary()
    return tilesetStages(lib, await openAsset(lib, await installLegacyTileset(lib.root, 'motion')))
  }

  it('첫 움직임 실행에서 직접 고른 마무리 1판을 사용함', async () => {
    const t = await copyConfirmedTileset()
    await setTilesetMotion(t.assetTarget, true)

    const first = await t.run(TILESET_MOTION_STAGE, 1)
    expect(first.draft?.startedFrom).toMatchObject({ stageId: '05-tileset', version: 1 })
    expect(first.kindPanel?.tileMotion?.exportNote).toContain('마무리 1판')
    expect(first.checks?.checks.find(({ id }) => id === 'motion-pattern')).toMatchObject({ level: 'block', ok: false })
    await expect(t.confirm(TILESET_MOTION_STAGE)).rejects.toThrow('확정을 막는 검사')
    await expect(t.prepare(TILESET_MOTION_STAGE, { kind: 'stage' }, 1)).resolves.toMatchObject({
      inputs: [expect.objectContaining({ stageId: '05-tileset', version: 1 })]
    })
    await expect(t.prepare(TILESET_MOTION_STAGE, { kind: 'stage' }, 2)).rejects.toThrow('고른 앞 단계의 확정 판을 찾을 수 없습니다')
  }, 180_000)

  it('움직임 재검사는 손질한 후보 픽셀을 검사하고 저장된 작업본을 보존함', async () => {
    const t = await copyConfirmedTileset()
    await setTilesetMotion(t.assetTarget, true)
    const saved = await t.run(TILESET_MOTION_STAGE, 1)
    const prepared = await t.prepare(TILESET_MOTION_STAGE, { kind: 'stage' }, 1)
    const initial = await runPixelStage(prepared, await tempDir())
    if (initial.methodScript) throw new Error('타일 결과가 필요합니다')
    const { document } = initial
    const frameIndex = document.frames.findIndex((_, index) => tilesetBoundaryBand(settings, index).includes(1))
    const frameId = document.frames[frameIndex].id
    const image = decodePng(await framePng(t.asset, document, frameId))
    const mask = tileEditableMask({ kind: 'tileset', tileset: settings }, image, frameIndex)
    const i = mask.findIndex(Boolean)
    expect(i).toBeGreaterThanOrEqual(0)
    const x = i % image.width
    const y = Math.floor(i / image.width)
    const before = pixelAt(image, x, y)
    const after = document.palette.find((color) => color !== before)!
    const layerId = document.layers.find(({ kind }) => kind === 'pixel')!.id
    const { doc } = await applyCellsChange(document, { type: 'cells', frameId, layerId,
      cells: [{ x, y, before, after }] }, { blobs: t.asset.blobs }, 'forward')

    const checked = await runPixelStage(prepared, await tempDir(), { tileRepair: doc })
    if (checked.methodScript) throw new Error('타일 검사 결과가 필요합니다')
    expect(pixelAt(decodePng(await framePng(t.asset, checked.document, frameId)), x, y)).toBe(after)
    expect(checked.document.layers).toEqual(doc.layers)
    expect(checked.kind?.tileMotion?.cuts[0].hash).toBeDefined()
    expect(checked.kind?.tileMotion?.cuts[0].hash).not.toBe(initial.kind?.tileMotion?.cuts[0].hash)
    expect(hash(await openStage(t.target(TILESET_MOTION_STAGE)))).toBe(hash(saved))
  }, 180_000)

  it('시트 생성 전 손질 후보에서 접합 검사를 다시 실행하고 조건이 맞으면 시트를 생성함', async () => {
    const t = await copyConfirmedTileset()
    const colors = ['#3c8c3c', '#3d8d3d']
    const plain = (color: string) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
      return image
    }
    const { image } = tilesetComposed(settings, plain(colors[0]), plain(colors[1]))
    const asDocument = async () => ({
      ...pixelDocument(image.width, image.height, colors, await t.asset.blobs.put(encodePng(image), 'png')),
      tileContactsPrepared: true as const
    })
    const fixed = await asDocument()
    // The right edge of the first complete upper tile (grid 2, 1).
    const x = 2 * 16 + 15
    const y = 16
    const old = pixelAt(image, x, y)
    setPixel(image, x, y, colors.find((color) => color !== old)!)
    const damaged = await asDocument()
    const touch = new StageStore<PixelDocument>(t.asset, '04-touch')
    const current = await touch.readDraft()
    await touch.replaceDraft(damaged, 'human', current.origin!, current)
    const version = await touch.commitVersion('human')
    const savedFinish = hash(await openStage(t.target('05-tileset')))
    const prepared = await t.prepare('05-tileset', { kind: 'redo', redo: { kind: 'restart', reason: null } }, version.version)
    const blocked = await runPixelStage(prepared, await tempDir())
    if (blocked.methodScript) throw new Error('타일 검사 결과가 필요합니다')
    expect(blocked.document.finish).toBeUndefined()
    expect(blocked.checks.some(({ id, ok }) => id === 'tileJoinDrift' && !ok)).toBe(true)
    setPixel(image, 40, 24, colors.find((color) => color !== pixelAt(image, 40, 24))!)
    const edited = await asDocument()
    const checked = await runPixelStage(prepared, await tempDir(), { tileRepair: edited })
    if (checked.methodScript) throw new Error('타일 검사 결과가 필요합니다')
    expect(documentHash(checked.document)).toBe(documentHash(edited))
    expect(checked.checks.some(({ id, ok }) => id === 'tileJoinDrift' && !ok)).toBe(true)

    const rerun = await runPixelStage(prepared, await tempDir(), { tileRepair: fixed })
    if (rerun.methodScript) throw new Error('타일 검사 결과가 필요합니다')
    expect(rerun.document.finish?.kind).toBe('tileset')
    expect(rerun.checks.some(({ id, ok }) => id === 'tileJoinDrift' && !ok)).toBe(false)
    expect(hash(await openStage(t.target('05-tileset')))).toBe(savedFinish)
  }, 180_000)

  it('마무리 2판이 생겨도 움직임 작업본은 1판으로 이어 실행하고, 2판을 고르면 그 판에서 시작함', async () => {
    const t = await copyConfirmedTileset()
    await setTilesetMotion(t.assetTarget, true)
    const motionTarget = t.target(TILESET_MOTION_STAGE)
    const first = await t.run(TILESET_MOTION_STAGE, 1)
    const drawn = await putTileMotionPattern(motionTarget, hash(first), fullPattern(tileMotionPatternSize(settings)), 'drawn')

    const finishStage = await openStage(t.target('05-tileset'))
    const finish = finishStage.kindPanel?.finish
    if (finish?.kind !== 'tileset') throw new Error('타일셋 마무리가 없습니다')
    const weights = { upper: [2], lower: [1] }
    await setFinish(t.target('05-tileset'), { ...finish, weights }, hash(finishStage))
    await t.recheck('05-tileset')
    const second = await t.confirm('05-tileset')
    expect(second.versions.map(({ version }) => version)).toEqual([1, 2])
    expect(second.versions[0].documentHash).not.toBe(second.versions[1].documentHash)

    await chooseUpstream(motionTarget, '05-tileset', 'keep')
    const continuing = await t.prepare(TILESET_MOTION_STAGE, { kind: 'redo', redo: { kind: 'restart', reason: null } })
    await acceptPixelStage(continuing, await runPixelStage(continuing, await tempDir()), 'motion-continued')
    const kept = await openStage(motionTarget)
    expect(kept.versions).toEqual([])
    expect(kept.draft?.startedFrom).toMatchObject({ stageId: '05-tileset', version: 1 })
    expect(kept.kindPanel?.tileMotion?.motion.pattern).toEqual(drawn.kindPanel?.tileMotion?.motion.pattern)
    expect(kept.kindPanel?.tileMotion?.result?.fresh).toBe(true)

    const restarted = await t.run(TILESET_MOTION_STAGE, 2)
    expect(restarted.draft?.startedFrom).toMatchObject({ stageId: '05-tileset', version: 2 })
    expect(restarted.kindPanel?.finish).toMatchObject({ kind: 'tileset', weights })
    expect(restarted.kindPanel?.tileMotion?.result?.fresh).toBe(true)
  }, 180_000)

  it('검사 실행을 준비한 뒤 Codex 무늬를 골라도 새 작업본을 검사함', async () => {
    const t = await copyConfirmedTileset()
    await setTilesetMotion(t.assetTarget, true)
    const first = await t.run(TILESET_MOTION_STAGE)
    const check = await t.prepare(TILESET_MOTION_STAGE, { kind: 'check', question: '다시 검사' })
    const chosen = await putTileMotionPattern(t.target(TILESET_MOTION_STAGE), hash(first), fullPattern(tileMotionPatternSize(settings)), 'codex')

    await runPixelStage(check, await tempDir())

    const checked = await openStage(t.target(TILESET_MOTION_STAGE))
    expect(hash(checked)).toBe(hash(chosen))
    expect(checked.kindPanel?.tileMotion?.motion.patternFrom).toBe('codex')
    expect(checked.kindPanel?.tileMotion?.result?.fresh).toBe(true)
    expect(checked.checks?.checks.find(({ id }) => id === 'motion-pattern')?.ok).toBe(true)
  }, 180_000)

  it('마무리 검사 중에 작업본을 고치면 실패가 아니라 낡은 검사로 끝난다', async () => {
    const t = await copyConfirmedTileset()
    const where = t.target('05-tileset')
    const { draft, kindPanel } = await openStage(where)
    const check = await t.prepare('05-tileset', { kind: 'check', question: '다시 검사' })
    if (kindPanel?.finish?.kind !== 'tileset') throw new Error('타일셋 마무리가 필요합니다.')
    await setFinish(where, { ...kindPanel.finish, weights: { upper: [2], lower: [1] } }, draft!.documentHash)

    await expect(runPixelStage(check, await tempDir())).rejects.toBeInstanceOf(CheckSupersededError)
  }, 180_000)

  it('켜고 끄기, 첫 확정 전 05 보내기, 06 확정 뒤 motion 묶음', async () => {
    const t = await copyConfirmedTileset()
    const ids = async () => (await listStages(t.assetTarget)).graph.stages.map(({ id }) => id)
    const before = await ids()
    expect(before).not.toContain(TILESET_MOTION_STAGE)
    const v05 = (await openStage(t.target('05-tileset'))).versions[0].version

    await setTilesetMotion(t.assetTarget, true)
    expect(await ids()).toEqual([...before, TILESET_MOTION_STAGE])
    // 06을 처음 확정하기 전에는 05를 그대로 보냅니다.
    expect((await stageGraph(await openAsset(await openLibrary(t.lib.root), t.asset.meta.assetId))).exportStage).toBe('05-tileset')
    await sendToGame(await openLibrary(t.lib.root), t.asset.meta.assetId, v05, { resourceRoot: process.cwd(), pythonPath })
    const still = await bundleFiles(t.lib.root, t.asset.meta.assetId)
    expect(Object.keys(still).filter((file) => file.startsWith('motion/'))).toEqual([])
    expect(JSON.parse(still['tileset.json'].toString()).motion).toBeUndefined()

    const first = await t.run(TILESET_MOTION_STAGE)
    const panel = first.kindPanel?.tileMotion
    expect(panel?.motion).toMatchObject({ side: 'lower', direction: 'down', cuts: 8, loopMs: 1600, pattern: null })
    expect(panel?.motion.mask).not.toBeNull()
    expect(panel?.exportNote).toContain(`마무리 ${v05}판`)
    expect(first.confirmWhy).not.toBeNull()

    const size = tileMotionPatternSize(settings)
    await putTileMotionPattern(t.target(TILESET_MOTION_STAGE), hash(first), fullPattern(size), 'drawn')
    const drawn = await t.recheck(TILESET_MOTION_STAGE)
    const result = drawn.kindPanel?.tileMotion?.result
    expect(result?.fresh).toBe(true)
    expect(drawn.kindPanel?.tileMotion?.island).toMatch(/^data:image\/png/)

    // 컷 수를 바꾸면 굽기가 지난 값이 되고 확정이 막힙니다.
    const four = await setTileMotion(t.target(TILESET_MOTION_STAGE), hash(drawn), { ...drawn.kindPanel!.tileMotion!.motion, cuts: 4, loopMs: 800 }, '컷 수 8 → 4')
    expect(four.kindPanel?.tileMotion?.result?.fresh ?? false).toBe(false)
    const rebaked = await t.recheck(TILESET_MOTION_STAGE)
    expect(rebaked.kindPanel?.tileMotion?.result?.fresh).toBe(true)
    const note = rebaked.confirmReason ? { reason: '경계 검사 확인함', checks: rebaked.confirmReason.checks } : undefined
    const confirmed = await t.confirm(TILESET_MOTION_STAGE, note)
    expect(confirmed.versions[0]).toBeDefined()
    expect((await stageGraph(await openAsset(await openLibrary(t.lib.root), t.asset.meta.assetId))).exportStage).toBe(TILESET_MOTION_STAGE)

    await sendToGame(await openLibrary(t.lib.root), t.asset.meta.assetId, confirmed.versions[0].version, { resourceRoot: process.cwd(), pythonPath })
    const moving = await bundleFiles(t.lib.root, t.asset.meta.assetId)
    expect(Object.keys(moving)).toEqual(expect.arrayContaining(['tiles.png', 'lower.png', 'tileset.json', 'motion/tiles.png', 'motion/lower.png']))
    const json = JSON.parse(moving['tileset.json'].toString())
    expect(json.motion).toMatchObject({ version: 1, side: 'lower', cuts: 4, durations: [200, 200, 200, 200], files: { tiles: 'motion/tiles.png', lower: 'motion/lower.png' } })
    const tiles = decodePng(moving['tiles.png'])
    const stacked = decodePng(moving['motion/tiles.png'])
    expect([stacked.width, stacked.height]).toEqual([tiles.width, tiles.height * 4])
    expect(Buffer.from(stacked.data.subarray(0, tiles.data.length)).equals(Buffer.from(tiles.data))).toBe(true)
    const lower = decodePng(moving['motion/lower.png'])
    expect([lower.width, lower.height]).toEqual([16, 64])
    // 꽉 찬 무늬라 아래 쪽 변형은 순수 조각과 같아져 빠지고, 비중은 순수 조각으로 갑니다.
    if (json.variants) expect(json.variants.lower).toBe(0)
    else expect(moving['motion/variants.png']).toBeUndefined()

    await setTilesetMotion(t.assetTarget, false)
    expect(await ids()).toEqual(before)
  }, 180_000)

  // codex-b 리뷰 막힘 1: 05 v1 보냄 → 06 v1 보냄 → 움직임 끔 → 05 v1을 다시 보낼 수 있어야 합니다(켜면 06 v1도).
  it('움직임을 끄면 이미 보낸 05 판을 다시 보내고, 다시 켜면 06 판도 다시 보냄', async () => {
    const t = await copyConfirmedTileset()
    const lib = await openLibrary(t.lib.root)
    const sendNow = (version: number) => sendToGame(lib, t.asset.meta.assetId, version, { resourceRoot: process.cwd(), pythonPath })
    const v05 = (await openStage(t.target('05-tileset'))).versions[0].version
    await sendNow(v05)
    await setTilesetMotion(t.assetTarget, true)
    const first = await t.run(TILESET_MOTION_STAGE)
    await putTileMotionPattern(t.target(TILESET_MOTION_STAGE), hash(first), fullPattern(tileMotionPatternSize(settings)), 'drawn')
    const baked = await t.recheck(TILESET_MOTION_STAGE)
    const note = baked.confirmReason ? { reason: '경계 검사 확인함', checks: baked.confirmReason.checks } : undefined
    const v06 = (await t.confirm(TILESET_MOTION_STAGE, note)).versions[0].version
    const preview = await readSendParts(lib, t.asset.meta.assetId, v06)
    expect(preview.parts).toContainEqual({ text: `타일셋 ${v05}판`, changed: false })
    expect(preview.parts).toContainEqual({ text: expect.stringContaining(`움직임 ${v06}판(`), changed: true })
    await sendNow(v06)
    expect(Object.keys(await bundleFiles(t.lib.root, t.asset.meta.assetId))).toContain('motion/tiles.png')

    await setTilesetMotion(t.assetTarget, false)
    expect((await openStage(t.target('05-tileset'))).versions[0].exportVersion ?? null).toBeNull()
    expect((await readSendParts(lib, t.asset.meta.assetId, v05)).parts).toContainEqual({ text: '움직임 제외', changed: true })
    await sendNow(v05)
    const still = await bundleFiles(t.lib.root, t.asset.meta.assetId)
    expect(Object.keys(still).filter((file) => file.startsWith('motion/'))).toEqual([])
    expect(JSON.parse(still['tileset.json'].toString()).motion).toBeUndefined()

    await setTilesetMotion(t.assetTarget, true)
    await sendNow(v06)
    expect(Object.keys(await bundleFiles(t.lib.root, t.asset.meta.assetId))).toContain('motion/tiles.png')
  }, 180_000)

  // codex-b 리뷰 막힘 2: 06에 넣은 무늬와 모양은 되돌리기 한 번으로 바로 전 그림으로 돌아갑니다.
  it('06 되돌리기: 넣은 무늬, 자동으로 다시 잡은 모양', async () => {
    const t = await copyConfirmedTileset()
    await setTilesetMotion(t.assetTarget, true)
    const first = await t.run(TILESET_MOTION_STAGE)
    const size = tileMotionPatternSize(settings)
    await putTileMotionPattern(t.target(TILESET_MOTION_STAGE), hash(first), fullPattern(size), 'drawn')
    const one = await t.recheck(TILESET_MOTION_STAGE)
    const pattern = one.kindPanel!.tileMotion!.motion.pattern
    expect(pattern).not.toBeNull()

    // 다른 무늬를 넣고 되돌리면 앞 무늬로 돌아갑니다.
    const other = blankImage(size, size)
    for (let i = 0; i < size * size; i++) other.data.set([200, 60, 40, 255], i * 4)
    await putTileMotionPattern(t.target(TILESET_MOTION_STAGE), hash(one), pngUrl(encodePng(other)), 'drawn')
    const two = await t.recheck(TILESET_MOTION_STAGE)
    expect(two.kindPanel!.tileMotion!.motion.pattern).not.toEqual(pattern)
    expect(two.kindPanel?.lastFinishEdit).toBe('무늬 직접 그리기')
    const back = await undoFinish(t.target(TILESET_MOTION_STAGE), hash(two))
    expect(back.kindPanel!.tileMotion!.motion.pattern).toEqual(pattern)

    // 「자동으로 다시 잡기」 뒤 다시 검사가 모양을 새로 잡아도, 되돌리기 한 번이면 앞 모양으로 돌아갑니다.
    const mask = back.kindPanel!.tileMotion!.motion.mask
    const motion = back.kindPanel!.tileMotion!.motion
    await setTileMotion(t.target(TILESET_MOTION_STAGE), hash(back), { ...motion, mask: null }, '움직이는 곳 자동으로 다시 잡기')
    const auto = await t.recheck(TILESET_MOTION_STAGE)
    expect(auto.kindPanel!.tileMotion!.motion.mask).not.toBeNull()
    expect(auto.kindPanel?.lastFinishEdit).toBe('움직이는 곳 자동으로 다시 잡기')
    const again = await undoFinish(t.target(TILESET_MOTION_STAGE), hash(auto))
    expect(again.kindPanel!.tileMotion!.motion.mask).toEqual(mask)
  }, 180_000)
})
