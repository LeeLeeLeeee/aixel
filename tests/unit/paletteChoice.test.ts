import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { assetProfileState, libraryPaths, type Library } from '../../src/core/library'
import { createPalette, savePalette } from '../../src/core/palette'
import { assetGameState } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate, prepareDesignRun, prepareStageRun, runPixelStage
} from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { summarizeAssets } from '../../src/core/summary'
import { paletteOptions, pickedPalette, profilePaletteProblem } from '../../src/renderer/library/paletteField'
import type { PaletteListItem } from '../../src/shared/palettes'
import type { RunStartRequest } from '../../src/shared/runs'
import { NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE, type StageDefaults, type StageTarget, type StageView } from '../../src/shared/stages'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const WHITE = '#ffffff'
const BLUE = '#2a5a7a'
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('검토할 작업본이 없습니다')
  return view.draft.documentHash
}

function figure(): Buffer {
  const image = blankImage(80, 96)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || y === 84 || x === 54 ? DARK : RED)
  }
  return encodePng(image)
}

async function profile(lib: Library, extra: Record<string, unknown> = {}): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), {
    schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', camera: 'side', tileSize: null, palette: [DARK, BLUE],
    style: null, referenceHeight: null, characters: [], items: [], ...extra
  })
}

const request = async (dir: string) => JSON.parse(await readFile(join(dir, 'character-request.json'), 'utf8'))

async function confirmDesign(target: StageTarget, bytes = figure()): Promise<void> {
  const [candidate] = await appendDesignCandidates(target, [{ bytes, runId: 'design-run', tool: 'codex' }])
  await confirmStage(target, hash(await pickCandidate(target, candidate.id)))
}

describe('새 에셋의 팔레트 (M26 P3)', () => {
  it('고른 팔레트 판은 요청 파일에 복사하고 시안 요청 글에서 색 코드를 뺀다', async () => {
    const lib = await tempLibrary()
    await profile(lib)
    const made = await createPalette(lib, '던전', [DARK, RED, WHITE])
    const { asset, defaults } = await createCharacter(lib.root, {
      name: '기사', request: '망토 기사', gameId: 'game-1', palette: { paletteId: made.paletteId, version: made.version }
    })
    expect(defaults).toMatchObject({ palette: [DARK, RED, WHITE], maxColors: 3 })
    expect((await request(asset.dir)).palette).toEqual({ paletteId: made.paletteId, version: 1, colors: [DARK, RED, WHITE] })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const prepared = await prepareStageRun({ target, worker: codex, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
    const run = await prepareDesignRun(prepared, await tempDir())
    for (const color of [DARK, RED, WHITE, BLUE]) expect(run.prompt).not.toContain(color)
  })

  it('프로필 색은 id 없이 색만, 「고르지 않음」은 사본 없이 시안에서 제안으로 만든다', async () => {
    const lib = await tempLibrary()
    await profile(lib)
    const own = await createCharacter(lib.root, { name: '가', request: '가', gameId: 'game-1' })
    expect((await request(own.asset.dir)).palette).toEqual({ colors: [DARK, BLUE] })
    expect(own.defaults.palette).toEqual([DARK, BLUE])
    const none = await createCharacter(lib.root, { name: '나', request: '나', gameId: 'game-1', palette: null })
    expect((await request(none.asset.dir)).palette).toBeUndefined()
    expect(none.defaults).toMatchObject({ palette: null, maxColors: NO_PROFILE_DEFAULTS.maxColors })
  })

  it('아이템도 고른 팔레트를 kind-request.json에 복사한다 (D3)', async () => {
    const lib = await tempLibrary()
    const made = await createPalette(lib, '숲', [DARK, RED])
    const { asset, defaults } = await createKindAsset({
      root: lib.root, name: '칼', request: '짧은 칼', gameId: null, palette: { paletteId: made.paletteId, version: 1 },
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    expect(defaults.palette).toEqual([DARK, RED])
    const saved = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8'))
    expect(saved.palette).toEqual({ paletteId: made.paletteId, version: 1, colors: [DARK, RED] })
  })

  it('팔레트에서 색을 빼면 에셋 줄과 단계 화면에 경고하고, 확정한 그림은 그대로 둔다', async () => {
    const lib = await tempLibrary()
    const made = await createPalette(lib, '던전', [DARK, RED, WHITE])
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '망토 기사', gameId: null, palette: { paletteId: made.paletteId, version: 1 } })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    await confirmDesign(target)
    const store = new StageStore(asset, DESIGN)
    const before = await store.readVersion(1)
    expect((await summarizeAssets(lib))[0].paletteText).toBeNull()
    // Adding a colour does not touch the asset's colours (D7): no line.
    await savePalette(lib, made.paletteId, { name: '던전', colors: [DARK, RED, WHITE, BLUE] })
    expect((await summarizeAssets(lib))[0].paletteText).toBeNull()
    await savePalette(lib, made.paletteId, { name: '던전', colors: [DARK, BLUE] })
    const warning = `팔레트 ${made.paletteId}이 1판에서 3판으로 바뀜 · 이 에셋은 1판 기준`
    expect(made.paletteId).toBe('던전')
    expect((await summarizeAssets(lib))[0].paletteText).toBe(warning)
    expect((await assetGameState(lib, asset.meta.assetId)).palette).toBe(warning)
    const after = await store.readVersion(1)
    expect(after.documentHash).toBe(before.documentHash)
    expect((await request(asset.dir)).palette).toEqual({ paletteId: made.paletteId, version: 1, colors: [DARK, RED, WHITE] })
  })

  it('팔레트 파일이 없으면 사본 기준이라고 알린다 (D11)', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    const req = await request(asset.dir)
    await writeJsonAtomic(join(asset.dir, 'character-request.json'), { ...req, palette: { paletteId: 'gone', version: 3, colors: [DARK, RED] } })
    expect((await summarizeAssets(lib))[0].paletteText).toBe('팔레트 gone를 찾을 수 없음 · 이 에셋은 3판 사본 기준')
  })

  it('라이브러리 팔레트 사본이면 프로필 색 변경을 건너뛰고, 프로필 색 사본이면 알린다 (D2)', async () => {
    const lib = await tempLibrary()
    await profile(lib)
    const made = await createPalette(lib, '던전', [DARK, RED])
    const linked = await createCharacter(lib.root, { name: '가', request: '가', gameId: 'game-1', palette: { paletteId: made.paletteId, version: 1 } })
    const own = await createCharacter(lib.root, { name: '나', request: '나', gameId: 'game-1' })
    await profile(lib, { version: 2, palette: [DARK, WHITE] })
    expect((await assetProfileState(linked.asset)).state).toBe('same')
    expect(await assetProfileState(own.asset)).toMatchObject({ state: 'changed', from: 1, to: 2 })
  })

  it('옛 탑다운 재질은 게임이 쿼터뷰로 바뀌면 알린다', async () => {
    const lib = await tempLibrary()
    const rules = { view: 'top', tileSize: { width: 16, height: 16 } }
    await profile(lib, { ...rules, camera: undefined })
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌', request: '돌바닥', gameId: 'game-1',
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    })
    await profile(lib, { ...rules, version: 2, camera: 'top-down' })
    expect((await assetProfileState(asset)).state).toBe('same')
    await profile(lib, { ...rules, version: 3, camera: 'quarter' })
    expect(await assetProfileState(asset)).toMatchObject({ state: 'changed', from: 1, to: 3 })
  })

  it.skipIf(!pythonPath)('픽셀 단계는 고른 팔레트의 색만 쓴 그림을 그대로 받는다', async () => {
    const lib = await tempLibrary()
    const made = await createPalette(lib, '던전', [DARK, RED, WHITE])
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null, palette: { paletteId: made.paletteId, version: 1 } })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const art = blankImage(64, 64)
    for (let y = 15; y < 63; y++) for (let x = 20; x < 44; x++) setPixel(art, x, y, x === 20 || y === 62 ? DARK : RED)
    await confirmDesign(target(DESIGN), encodePng(art))
    const pixel = await prepareStageRun({ target: target(PIXEL), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await tempDir()
    const result = await runPixelStage(pixel, dir)
    expect(JSON.parse(await readFile(join(dir, 'input.json'), 'utf8')).palette).toEqual([DARK, RED, WHITE])
    expect(result.document.palette).toEqual([DARK, RED, WHITE])
    await acceptPixelStage(pixel, result, 'pixel-1')
    await confirmStage(target(PIXEL), hash(await openStage(target(PIXEL))))
    const confirmed = await new StageStore(asset, PIXEL).readVersion(1)
    await savePalette(lib, made.paletteId, { name: '던전', colors: [DARK, BLUE] })
    expect((await new StageStore(asset, PIXEL).readVersion(1)).documentHash).toBe(confirmed.documentHash)
  }, 25_000)
})

describe('새 에셋 만들기의 팔레트 칸 (D1)', () => {
  const base: StageDefaults = { ...NO_PROFILE_DEFAULTS, source: 'profile', gameId: 'game-1', palette: [DARK, BLUE] }
  const item = (paletteId: string, name: string, version: number, colors: string[]): PaletteListItem => ({
    schemaVersion: 1, paletteId, name, version, colors, updatedAt: '', assetCount: 0, profiles: [], gamesUsing: {}
  })
  const dungeon = item('dungeon', '던전', 4, [DARK, RED])
  const forest = item('forest', '숲', 1, [WHITE])

  it('프로필이 이은 팔레트의 지금 판을 기본으로 고르고, 게임이 옛 판이면 그 판을 알린다', () => {
    const options = paletteOptions({ ...base, paletteRef: { paletteId: 'dungeon', version: 3 } }, [forest, dungeon])
    expect(options.map((o) => o.label)).toEqual(['던전 4판 (프로필)', '숲 1판', '고르지 않음 (시안에서 제안)'])
    expect(pickedPalette(options, null)).toMatchObject({ ref: { paletteId: 'dungeon', version: 4 }, note: '게임은 3판을 쓰는 중', colors: [DARK, RED] })
  })

  // W99 B01·B02: 게임은 도토리-굴 3판을 쓰는데 이 라이브러리에는 그 팔레트가 없거나 2판까지만 있다. 2판 색으로 시작하지 않고
  // Workbench와 같은 이름과 판으로 막는다.
  it('게임 팔레트가 라이브러리에 없거나 게임 판보다 낮은 판만 있으면 그 이름과 판으로 막는다', () => {
    const ref = (version: number) => ({ ...base, paletteRef: { paletteId: 'dungeon', version } })
    expect(profilePaletteProblem(ref(3), [forest], [])).toBe('게임 팔레트 「dungeon」 3판 · 이 라이브러리에 없음 · Workbench에서 팔레트 다시 고르기')
    expect(profilePaletteProblem(ref(5), [forest, dungeon], [])).toBe('게임 5판 · 여기엔 4판까지 · Workbench에서 팔레트 다시 고르기')
    expect(profilePaletteProblem(ref(3), [forest], ['dungeon'])).toBe('게임 팔레트 읽기 실패')
    expect(profilePaletteProblem(ref(3), [forest, dungeon], [])).toBeNull()
    expect(profilePaletteProblem(ref(4), [forest, dungeon], [])).toBeNull()
    expect(profilePaletteProblem(base, [forest], [])).toBeNull()
    expect(profilePaletteProblem(null, [forest], [])).toBeNull()
  })

  it('이은 팔레트가 없으면 프로필 색, 프로필 색도 없으면 「고르지 않음」이 기본이다', () => {
    const own = paletteOptions(base, [forest])
    expect(pickedPalette(own, null)).toMatchObject({ label: '프로필 색 (2색)', ref: undefined, colors: [DARK, BLUE] })
    const none = paletteOptions(null, [forest])
    expect(pickedPalette(none, null)).toMatchObject({ label: '고르지 않음 (시안에서 제안)', ref: null })
    expect(pickedPalette(none, 'lib:forest').ref).toEqual({ paletteId: 'forest', version: 1 })
  })
})
