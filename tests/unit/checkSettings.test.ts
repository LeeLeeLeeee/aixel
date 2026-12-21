import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkSettingsPath, checkSettingsView, copyLibraryCheckDefaults, readCheckSettings, readLibraryCheckDefaults, writeCheckSettings, writeLibraryCheckDefaults
} from '../../src/core/checkSettings'
import { createPalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, appendDesignCandidates, assetCheckSettings, confirmStage, createCharacter, openStage, pickCandidate,
  prepareStageRun, runPixelStage, setAssetCheckSettings, setAssetFinish
} from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { CHECK_SETTINGS, checkIsOff, checkKeyOf, offForNewAsset, offSummary, rowOffKey, settingByKey, shownOff, skipPatterns, withShown } from '../../src/shared/checkSettings'
import { SCENE_STAGES } from '../../src/shared/scene'
import type { RunStartRequest } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const trial = process.env.AIXEL_CHECK_TRIAL

afterEach(() => {
  if (trial === undefined) delete process.env.AIXEL_CHECK_TRIAL
  else process.env.AIXEL_CHECK_TRIAL = trial
})

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('검토할 작업본이 없습니다')
  return view.draft.documentHash
}
const ids = (view: StageView): string[] => (view.checks?.checks ?? []).map(({ id }) => id)
const row = (view: StageView, id: string) => view.checks?.checks.find((check) => check.id === id)

describe('검사 목록표', () => {
  it('검사 ID를 단계마다 설정 키로 바꾸고, 막힘 줄은 시험 전에는 거르지 않는다', () => {
    expect(checkKeyOf(CLEAN, 'clusters')).toBe('clusters')
    expect(checkKeyOf('06-poses', 'sword.clusters')).toBe('clusters')
    expect(checkKeyOf('07-directions', 'n-palette')).toBe('direction-palette')
    expect(checkKeyOf('07-directions', 'palette')).toBe('locked.palette')
    expect(checkKeyOf('mannequin', 'mannequin-canvas')).toBe('locked.clipped')
    expect(checkKeyOf('04-fit', 'paint-edge')).toBe('paint-edge-fit')
    expect(checkKeyOf('03-remove-background', 'paint-edge')).toBe('paint-edge')
    expect(checkKeyOf('02-refine', 'paint-edge')).toBeNull()
    expect(checkKeyOf(CLEAN, 'future-check')).toBeNull()
    expect(checkIsOff('motion:walk', { id: 'plan.weight', level: 'notice' }, ['plan.weight'])).toBe(true)
    expect(checkIsOff('motion:walk', { id: 'plan.weight', level: 'block' }, ['plan.weight'])).toBe(false)
    expect(checkIsOff('motion:walk', { id: 'plan.weight', level: 'block' }, ['plan.weight'], true)).toBe(true)
    expect(skipPatterns('motion-walk', ['plan.weight'])).toEqual(['plan.weight'])
    expect(checkIsOff(CLEAN, { id: 'palette', level: 'block' }, ['locked.palette'], true)).toBe(false)
    expect(rowOffKey(CLEAN, { id: 'clusters', level: 'notice' })).toBe('clusters')
    expect(rowOffKey(CLEAN, { id: 'padding', level: 'block' })).toBe('padding')
    expect(rowOffKey(CLEAN, { id: 'floor', level: 'block' })).toBeNull()
    expect(rowOffKey('04-fit', { id: 'paint-edge', level: 'block' })).toBeNull()
    expect(skipPatterns(CLEAN, ['clusters', 'strayPixels', 'floor', 'locked.palette'])).toEqual(['clusters', '*.clusters', 'strayPixels'])
    expect(skipPatterns(CLEAN, ['stray'])).toEqual(['stray'])
    expect(skipPatterns('04-fit', ['paint-edge-fit'], true)).toEqual(['paint-edge'])
  })
})

describe('검사 설정 파일', () => {
  it('끌 수 없는 키는 무시하고, 이 앱이 모르는 키는 저장해도 남긴다', async () => {
    const dir = await tempDir()
    await writeFile(checkSettingsPath(dir), JSON.stringify({ schemaVersion: 1, off: ['palette', 'locked.palette', 'future-x', 'clusters', 'paint-edge-fit'] }))
    expect(await readCheckSettings({ dir })).toEqual(['clusters'])
    process.env.AIXEL_CHECK_TRIAL = '1'
    expect(await readCheckSettings({ dir })).toEqual(['clusters', 'paint-edge-fit'])
    delete process.env.AIXEL_CHECK_TRIAL
    expect(await writeCheckSettings({ dir }, ['density', 'locked.palette', 'paint-edge-fit'])).toEqual(['density'])
    expect(JSON.parse(await readFile(checkSettingsPath(dir), 'utf8'))).toEqual({ schemaVersion: 1, off: ['palette', 'future-x', 'density'] })
  })

  it('바닥 닿음은 시험 중에도 끌 수 없다 (M19d)', async () => {
    expect(settingByKey('floor')?.offable).toBe('never')
    const dir = await tempDir()
    await writeFile(checkSettingsPath(dir), JSON.stringify({ schemaVersion: 1, off: ['floor', 'clusters'] }))
    process.env.AIXEL_CHECK_TRIAL = '1'
    expect(await readCheckSettings({ dir })).toEqual(['clusters'])
    delete process.env.AIXEL_CHECK_TRIAL
    expect(rowOffKey(CLEAN, { id: 'floor', level: 'block' }, true)).toBeNull()
    expect(checkIsOff(CLEAN, { id: 'floor', level: 'block' }, ['floor'], true)).toBe(false)
  })

  it('설정 창은 그 에셋 종류에 나오는 검사만 보이고, 확정 판에는 그 단계에서 실제로 건너뛴 키만 적는다', async () => {
    process.env.AIXEL_CHECK_TRIAL = '1'
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '바람 정령', request: '빨간 정령', gameId: null })
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const view = await setAssetCheckSettings(assetTarget, ['stray', 'paint-edge', 'padding'])
    const shown = [...view.groups.flatMap(({ rows }) => rows), ...view.locked].map(({ key }) => key)
    expect(shown).not.toContain('wallWidth')
    expect(shown).not.toContain('paint-edge')
    expect(shown).not.toContain('material-unlit')
    expect(settingByKey('look')?.note).toBe('끄면 「부위 검토 요청」을 막습니다')

    // M19d: 투명 여백을 끈 채 「보낼 때 외곽선」을 켜면, 그 줄에 외곽선이 빠지는 쪽을 알린다.
    const paddingRow = (v: typeof view) => v.groups.flatMap(({ rows }) => rows).find(({ key }) => key === 'padding')
    expect(paddingRow(view)?.note).toBeUndefined()
    await setAssetFinish(assetTarget, { outline: { neighbors: 4, color: 'auto' }, shade: false, antialias: false })
    expect(paddingRow(await assetCheckSettings(assetTarget))?.note).toBe('캔버스 끝에 붙은 쪽은 보낼 때 외곽선이 빠집니다')
    expect(paddingRow(await setAssetCheckSettings(assetTarget, ['stray']))?.note).toBeUndefined()
    await setAssetCheckSettings(assetTarget, ['stray', 'paint-edge', 'padding'])

    // M19a 리뷰 중간 1: 시안에는 검사가 없으니 아무것도 적지 않는다. 손질 작업본은 외톨이 점만 건너뛰었다.
    const design: StageTarget = { ...assetTarget, stageId: DESIGN }
    const [candidate] = await appendDesignCandidates(design, [{ bytes: figure(), runId: 'design-run', tool: 'codex' }])
    const picked = await pickCandidate(design, candidate.id)
    expect(picked.checksOff).toEqual([])
    const confirmed = await confirmStage(design, hash(picked))
    expect(confirmed.versions[0].checksOff).toBeUndefined()
    expect((await new StageStore(asset, DESIGN).readVersion(1)).checksOff).toBeUndefined()
    const touch = new StageStore(asset, TOUCH)
    const image = blankImage(8, 8)
    setPixel(image, 1, 1, RED)
    await touch.createDraft(pixelDocument(8, 8, [RED, DARK], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
    expect((await openStage({ ...assetTarget, stageId: TOUCH })).checksOff?.map(({ key }) => key)).toEqual(['stray'])
  })

  it('M20 10·11: 캐릭터에 타일 검사가 없고, 다른 종류의 꺼 둔 검사는 세지 않고 저장에 남긴다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '불 정령', request: '붉은 정령', gameId: null })
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const view = await assetCheckSettings(assetTarget)
    const locked = view.locked.map(({ key }) => key)
    expect(locked).not.toContain('seams')
    expect(locked).not.toContain('tile-variants')
    expect(checkSettingsView([], [PIXEL], null, false, 'tileset').locked.map(({ key }) => key)).toContain('seams')
    expect(CHECK_SETTINGS.filter(({ why }) => why?.includes('시험을 마친 뒤'))).toEqual([])
    expect(view.locked.find(({ key }) => key === 'drawn')?.why).toBe('끄면 컷마다 키나 자리가 흔들리는 동작이 게임에 그대로 갑니다.')

    // A 3D asset that started from a pixel default: 색 덩어리 is not its check, so it is not counted, but stays saved.
    const sceneIds = [...Object.values(SCENE_STAGES), 'motion:*']
    const scene = checkSettingsView(['clusters', 'stray'], sceneIds, ['clusters'], false, 'character')
    expect(scene.off).toEqual(['clusters', 'stray'])
    expect(shownOff(scene)).toEqual(['stray'])
    expect(shownOff(scene, ['clusters'])).toEqual([])
    expect(offSummary(['clusters'])).toBe('색 덩어리 꺼 둠')
    expect(offSummary(['clusters', 'stray'])).toBe('색 덩어리, 떨어진 점 꺼 둠')
    expect(offSummary(['clusters', 'stray', 'density'])).toBe('색 덩어리 외 2개 꺼 둠')
    expect(offForNewAsset(['clusters', 'stray', 'material-unlit'], 'character', true)).toEqual(['stray', 'material-unlit'])
    expect(offForNewAsset(['clusters', 'stray', 'material-unlit', 'wallWidth'], 'character', false)).toEqual(['clusters', 'stray'])

    // Review M20 V4 중간 1: between an asset and the default only the shown keys move; hidden ones keep where they go.
    const older = checkSettingsView([], sceneIds, ['clusters'], false, 'character')
    expect(withShown(older, older.off, ['clusters'])).toEqual(['clusters'])
    expect(withShown(scene, scene.off, [])).toEqual(['stray'])
    expect(withShown(scene, ['material-unlit'], scene.off)).toEqual(['clusters', 'material-unlit'])
  })

  it('라이브러리 기본을 새 에셋에 복사하고, 지우면 새 에셋은 모두 켜진 채 시작한다', async () => {
    const lib = await tempLibrary()
    expect(await readLibraryCheckDefaults(lib.root)).toBeNull()
    await writeLibraryCheckDefaults(lib.root, ['clusters', 'locked.size'])
    expect(await readLibraryCheckDefaults(lib.root)).toEqual(['clusters'])
    const { asset } = await createCharacter(lib.root, { name: '기본 시험', request: '정령', gameId: null })
    expect(await readCheckSettings(asset)).toEqual(['clusters'])
    const view = await assetCheckSettings({ root: lib.root, assetId: asset.meta.assetId })
    expect(view).toMatchObject({ off: ['clusters'], defaultsOff: ['clusters'] })
    expect(view.groups.map(({ id }) => id)).toContain('picture')
    expect(view.groups.flatMap(({ rows }) => rows.map(({ key }) => key))).not.toContain('floor')
    expect(view.locked.map(({ key }) => key)).toEqual(expect.arrayContaining(['floor', 'locked.palette']))
    await writeLibraryCheckDefaults(lib.root, null)
    const dir = await tempDir()
    await copyLibraryCheckDefaults(lib.root, dir)
    expect(await readCheckSettings({ dir })).toEqual([])
  })

  it('외곽선 정리는 라이브러리 기본을 새 픽셀 에셋에 복사하고 에셋에서 다시 켤 수 있다', async () => {
    const lib = await tempLibrary()
    await writeLibraryCheckDefaults(lib.root, ['outlineCleanup'])
    expect(await readLibraryCheckDefaults(lib.root)).toEqual(['outlineCleanup'])
    const { asset } = await createCharacter(lib.root, { name: '외곽선 시험', request: '정령', gameId: null })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const view = await assetCheckSettings(target)
    expect(view.off).toEqual(['outlineCleanup'])
    expect(view.groups.flatMap(({ rows }) => rows)).toContainEqual(expect.objectContaining({
      key: 'outlineCleanup', label: '외곽선 정리', note: '끄면 정리 단계의 자동 고침도 꺼집니다'
    }))
    expect(skipPatterns(CLEAN, view.off)).toEqual(['outlineCleanup'])
    expect(skipPatterns(TOUCH, view.off)).toEqual([])
    expect((await setAssetCheckSettings(target, [])).off).toEqual([])
    expect(await readLibraryCheckDefaults(lib.root)).toEqual(['outlineCleanup'])
  })
})

function figure(): Buffer {
  const image = blankImage(80, 96)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || y === 84 || x === 54 ? DARK : RED)
  }
  return encodePng(image)
}

describe('끈 검사는 돌리지 않는다', () => {
  it.skipIf(!pythonPath)('재질의 팔레트 맞춤 검사를 끄고 다시 켜도 검사 설정 형식이 같다', async () => {
    const lib = await tempLibrary()
    const { paletteId, version } = await createPalette(lib, '재질 팔레트', [DARK, RED])
    const { asset } = await createKindAsset({
      root: lib.root, name: '붉은 재질', request: '붉은 무늬', gameId: null, palette: { paletteId, version },
      settings: { kind: 'material', material: { tileSize: 8, view: 'side', repeat: 'both', variants: 1 } }
    })
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const design = { ...assetTarget, stageId: DESIGN }
    const pixel = { ...assetTarget, stageId: PIXEL }
    const source = blankImage(32, 32)
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) setPixel(source, x, y, '#c1602e')
    }
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(source), runId: 'design-run', tool: 'codex' }])
    await confirmStage(design, hash(await pickCandidate(design, candidate.id)))

    const run = async (runId: string) => {
      const prepared = await prepareStageRun({
        target: pixel, worker: script, task: { kind: 'stage', logicalSize: { width: 16, height: 16 } },
        seenDraftHash: (await openStage(pixel)).draft?.documentHash ?? null
      }, { pythonPath })
      const result = await runPixelStage(prepared, await tempDir())
      await acceptPixelStage(prepared, result, runId)
      return result
    }
    const id = 'paletteMatch-c1602e-c0602e'
    const skippedId = 'paletteMatch-all'
    await run('palette-on')
    expect(row(await openStage(pixel), id)).toMatchObject({ amount: '64칸', cellCount: 64 })
    expect(rowOffKey(PIXEL, { id, level: 'notice' })).toBe('paletteMatch')

    const path = checkSettingsPath(asset.dir)
    await setAssetCheckSettings(assetTarget, ['paletteMatch'])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ schemaVersion: 1, off: ['paletteMatch'] })
    expect(row(await openStage(pixel), id)).toBeUndefined()
    const off = await run('palette-off')
    expect(off.checks.some(({ id }) => id.startsWith('paletteMatch-'))).toBe(false)
    expect(off.skipped).toEqual([{ id: skippedId, label: '팔레트 맞춤', level: 'notice' }])
    const disabled = await openStage(pixel)
    expect(row(disabled, skippedId)).toBeUndefined()
    expect(disabled.checksOff?.map(({ key }) => key)).toContain('paletteMatch')

    await setAssetCheckSettings(assetTarget, [])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ schemaVersion: 1, off: [] })
    const waiting = await openStage(pixel)
    expect(row(waiting, id)).toBeUndefined()
    expect(row(waiting, skippedId)).toMatchObject({ label: '팔레트 맞춤', amount: '다음 실행 때 검사', ok: false })
    await run('palette-on-again')
    const rerun = await openStage(pixel)
    expect(row(rerun, id)).toMatchObject({ amount: '64칸', cellCount: 64 })
    expect(row(rerun, skippedId)).toBeUndefined()
  }, 30_000)

  it.skipIf(!pythonPath)('정리 단계에서 건너뛴 검사는 손질 단계에서 다시 켜면 다시 검사로 채우고, 확정 판에 꺼 둔 키를 적는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '바람 정령', request: '빨간 정령', gameId: null })
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const target = (stageId: string): StageTarget => ({ ...assetTarget, stageId })
    const run = async (stageId: string) => {
      const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
      await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), `${stageId}-1`)
      return confirmStage(target(stageId), hash(await openStage(target(stageId))))
    }
    const [candidate] = await appendDesignCandidates(target(DESIGN), [{ bytes: figure(), runId: 'design-run', tool: 'codex' }])
    await confirmStage(target(DESIGN), hash(await pickCandidate(target(DESIGN), candidate.id)))
    await run(PIXEL)

    // 1. 끈 채 정리 단계를 돌리면 그 줄과 정리 제안이 없고, 건너뛴 기록이 남는다.
    await setAssetCheckSettings(assetTarget, ['clusters', 'strayPixels'])
    const clean = await run(CLEAN)
    expect(ids(clean)).not.toContain('clusters')
    expect(ids(clean)).not.toContain('strayPixels')
    expect(clean.proposals.map(({ id }) => id)).not.toContain('clean-strays')
    expect(clean.checksOff?.map(({ key }) => key)).toEqual(['clusters', 'strayPixels'])
    expect(clean.versions[0].checksOff?.map(({ key }) => key)).toEqual(['clusters', 'strayPixels'])
    const store = new StageStore(asset, CLEAN)
    const [saved] = await Promise.all([store.readVersion(1)])
    expect(saved.checksOff).toEqual(['clusters', 'strayPixels'])
    const touch = await openStage(target(TOUCH))
    expect(ids(touch)).not.toContain('clusters')
    expect(ids(touch)).not.toContain('strayPixels')

    // 2. 다시 켜면 정리 단계는 다음 실행을, 손질 단계는 다시 검사를 기다린다. 다시 검사하면 진짜 결과가 된다.
    await setAssetCheckSettings(assetTarget, ['strayPixels'])
    expect(row(await openStage(target(CLEAN)), 'clusters')).toMatchObject({ ok: false, amount: '다음 실행 때 검사' })
    const waiting = await openStage(target(TOUCH))
    expect(row(waiting, 'clusters')).toMatchObject({ ok: false, level: 'notice', amount: '다시 검사 필요' })
    const recheck = await prepareStageRun({ target: target(TOUCH), worker: script, task: { kind: 'check', question: '다시 검사' }, seenDraftHash: hash(waiting) }, { pythonPath })
    await runPixelStage(recheck, await tempDir())
    const rechecked = await openStage(target(TOUCH))
    expect(row(rechecked, 'clusters')?.amount).not.toBe('다시 검사 필요')
    expect(ids(rechecked)).not.toContain('strayPixels')

    // 3. 손으로 적은 팔레트와 모르는 키: 팔레트는 그대로 검사하고, 모르는 키는 설정을 바꿔도 남는다.
    const path = checkSettingsPath(asset.dir)
    await writeFile(path, JSON.stringify({ schemaVersion: 1, off: ['strayPixels', 'palette', 'locked.palette', 'future-x'] }))
    expect(row(await openStage(target(TOUCH)), 'palette')).toMatchObject({ level: 'block' })
    await setAssetCheckSettings(assetTarget, ['strayPixels', 'density'])
    expect(JSON.parse(await readFile(path, 'utf8')).off).toEqual(['palette', 'future-x', 'strayPixels', 'density'])
    const confirmed = await confirmStage(target(TOUCH), hash(rechecked))
    // density는 꺼 두었지만 손질 단계에는 그 줄이 없어 건너뛴 것이 아니다(M19a 리뷰 중간 1).
    expect(confirmed.versions[0].checksOff?.map(({ key }) => key)).toEqual(['strayPixels'])
    expect((await new StageStore(asset, PIXEL).readVersion(1)).checksOff).toBeUndefined()
  }, 30_000)
})
