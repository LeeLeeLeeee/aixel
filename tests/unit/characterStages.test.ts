import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { saveAssetMeta, type AssetHandle } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { blit } from '../../src/core/methods/paint/runPixels'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { addLayer, addPaletteColor, setLayerVisible } from '../../src/core/methods/pixel/docChanges'
import { type PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import {
  acceptFreshDocument, acceptPixelStage, addDirections, addMannequin, appendDesignCandidates, chooseUpstream, confirmStage, createCharacter, listStages,
  openStage, pickCandidate, prepareDesignRun, prepareStageRun, readDesignOutputs, restorePreparedRun, runPixelStage, serializePreparedRun
} from '../../src/core/stages'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { probePixelGrid } from '../../src/core/stages/runs'
import type { RunStartRequest } from '../../src/shared/runs'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../../src/shared/rig'
import { NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('검토할 작업본이 없습니다')
  return view.draft.documentHash
}

function figure(color = RED, alpha = 255): Buffer {
  const image = blankImage(80, 96)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) {
      setPixel(image, x, y, x === 25 || y === 84 || x === 54 ? DARK : color)
      image.data[(y * image.width + x) * 4 + 3] = alpha
    }
  }
  return encodePng(image)
}

async function newCharacter() {
  const lib = await tempLibrary()
  const { asset, defaults } = await createCharacter(lib.root, { name: '바람 정령', request: '오른쪽을 보는 빨간 정령', gameId: null })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { asset, defaults, lib, target }
}

/** An asset made before W112: neither its meta nor its request says which view it was made in. */
async function forgetViewpoint(asset: AssetHandle): Promise<void> {
  delete asset.meta.viewpoint
  await saveAssetMeta(asset)
  const { defaults: { camera: _camera, ...defaults }, ...spec } = await readCharacterSpec(asset)
  await writeCharacterSpec(asset, { ...spec, defaults })
}

/** A long low body (a lying dog): 220×75 drawn cells. */
function wideFigure(): Buffer {
  const image = blankImage(240, 96)
  for (let y = 10; y < 85; y++) {
    for (let x = 10; x < 230; x++) setPixel(image, x, y, x === 10 || x === 229 || y === 10 || y === 84 ? DARK : RED)
  }
  return encodePng(image)
}

async function makeDesign(target: StageTarget, color?: string, alpha?: number, bytes = figure(color, alpha)) {
  const [candidate] = await appendDesignCandidates(target, [{ bytes, runId: 'design-run', tool: 'codex' }])
  const picked = await pickCandidate(target, candidate.id)
  await confirmStage(target, hash(picked))
  return candidate
}

function setup(target: StageTarget, view: StageView | null, task: RunStartRequest['task'] = { kind: 'stage' }, worker = script): RunStartRequest {
  return { target, worker, task, seenDraftHash: view?.draft?.documentHash ?? null }
}

const restartTask = { kind: 'redo', redo: { kind: 'restart', reason: null } } satisfies RunStartRequest['task']

async function runAndConfirm(target: StageTarget, runId: string) {
  const prepared = await prepareStageRun(setup(target, null), { pythonPath })
  await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir()), runId)
  return confirmStage(target, hash(await openStage(target)))
}

async function editBody(store: StageStore<PixelDocument>, asset: Awaited<ReturnType<typeof newCharacter>>['asset'], baseHash: string) {
  const { document } = await store.readDraft()
  const layer = document.layers.find(({ id }) => id === 'body')
  if (layer?.kind !== 'pixel') throw new Error('정령을 그린 레이어가 없습니다')
  const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
  const y = Array.from({ length: image.height }, (_, y) => y).find((y) => pixelAt(image, 32, y) === RED)
  if (y === undefined) throw new Error('정령에서 빨간 칸을 찾지 못했습니다')
  const edit: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 32, y, before: RED, after: null }] }
  await store.saveEdit({ author: 'human', reason: '정령 눈', baseHash, changes: [edit] })
}

describe('픽셀 캐릭터 단계', () => {
  it('빈 글, 잘못된 장수, 후보가 생긴 뒤 도착한 첫 요청은 에셋의 글을 바꾸지 않는다', async () => {
    const { target } = await newCharacter()
    const design = target(DESIGN)
    const send = (request: string, count = 1) => prepareStageRun(setup(design, null, { kind: 'stage', design: { request, count } }, codex))
    await expect(send('  ')).rejects.toThrow('요청 글')
    await expect(send('새 정령', 10)).rejects.toThrow('9장')
    await appendDesignCandidates(design, [{ bytes: figure(), runId: 'first', tool: 'codex' }])
    await expect(send('새 정령')).rejects.toThrow('첫 시안을 받기 전에만')
    expect((await openStage(design)).designRequest).toBe('오른쪽을 보는 빨간 정령')
  })

  it('후보를 덧붙이고 다른 시안을 확정해도 이전 판을 보존한다', async () => {
    const { defaults, target } = await newCharacter()
    // W112: the view it is made in (side without a game) is written down, so a game picked later does not change it.
    expect(defaults).toEqual({ ...NO_PROFILE_DEFAULTS, camera: 'side' })
    const { graph, stages } = await listStages(target(DESIGN))
    expect(graph.stages.map(({ id }) => id)).toEqual([...PIXEL_CHARACTER_BASE])
    expect(stages.map(({ state }) => state)).toEqual(['empty', 'empty', 'empty', 'empty'])
    // No profile is a side view: no direction set now or later.
    expect([graph.directionSet, graph.directionSetsToAdd]).toEqual([null, []])
    expect(stages[0].confirmWhy).toBe('시안을 골라야 확정할 수 있습니다.')

    const first = await makeDesign(target(DESIGN))
    const [second] = await appendDesignCandidates(target(DESIGN), [{ bytes: figure('#226644'), fromCandidate: first.id }])
    const view = await openStage(target(DESIGN))
    expect(view.state).toBe('review')
    expect(view.design?.candidates.map(({ number }) => number)).toEqual([1, 2])
    expect(view.design?.pickedId).toBe(first.id)
    const picked = await pickCandidate(target(DESIGN), second.id)
    await expect(confirmStage(target(DESIGN), hash(view))).rejects.toThrow('작업본이 바뀌었습니다')
    const confirmed = await confirmStage(target(DESIGN), hash(picked))
    expect(confirmed.versions.map(({ candidateId }) => candidateId)).toEqual([first.id, second.id])
    expect(confirmed.state).toBe('confirmed')
  })

  it('부위 리그를 고른 캐릭터는 부위에서 끝나고, 06을 확정하기 전에는 04를 방향의 기준으로 삼는다', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
      schemaVersion: 1, gameId: 'top', version: 1, view: 'top', tileSize: { width: 16, height: 16 }, referenceHeight: 26, palette: ['#773300', '#ffffff'], style: '낮은 채도', characters: [], items: []
    })
    const [joints, parts] = RIG_STAGES
    const wolf = await createCharacter(lib.root, { name: '늑대', request: '네발 늑대', gameId: 'top', partRig: 'quadruped' })
    const plain = await listStages({ root: lib.root, assetId: wolf.asset.meta.assetId })
    expect(plain.graph.stages.slice(-2).map(({ id, inputs }) => ({ id, inputs }))).toEqual([{ id: joints, inputs: [TOUCH] }, { id: parts, inputs: [joints] }])
    // W112: made for a top-view game without a camera, it is top-down from then on, so only that set can be added later.
    expect(plain.graph.directionSetsToAdd).toEqual(['top-down'])
    await expect(createCharacter(lib.root, { name: '늑대 2', request: '네발 늑대', gameId: 'top', partRig: 'quadruped', directionSet: 'quarter' }))
      .rejects.toThrow('쿼터뷰의 부위 캐릭터는 모형 단계가 있어야 방향 세트를 붙일 수 있습니다')
    await expect(addDirections({ root: lib.root, assetId: wolf.asset.meta.assetId }, 'quarter')).rejects.toThrow('탑다운 캐릭터는 탑다운 4방향 세트만 씁니다')

    await addDirections({ root: lib.root, assetId: wolf.asset.meta.assetId }, 'top-down')
    const added = await listStages({ root: lib.root, assetId: wolf.asset.meta.assetId })
    // W126: drawn on 04 until the first 06 is confirmed.
    expect(added.graph.stages.at(-1)).toMatchObject({ id: DIRECTIONS_STAGE, inputs: [TOUCH] })
    expect([added.graph.directionSet, added.graph.directionSetsToAdd]).toEqual(['top-down', []])
    await expect(addDirections({ root: lib.root, assetId: wolf.asset.meta.assetId }, 'top-down')).rejects.toThrow('이미 방향 세트가 있습니다')

    const scout = await createCharacter(lib.root, { name: '정찰병', request: '쿼터뷰 정찰병', gameId: 'top', directionSet: 'quarter' })
    const quarter = await listStages({ root: lib.root, assetId: scout.asset.meta.assetId })
    expect(quarter.graph.stages.at(-1)).toMatchObject({ id: DIRECTIONS_STAGE, inputs: [TOUCH] })
    expect(quarter.graph.directionSet).toBe('quarter')
    await expect(createCharacter(lib.root, { name: '옆 정찰병', request: '정찰병', gameId: null, directionSet: 'top-down' }))
      .rejects.toThrow('옆모습 캐릭터는 방향 세트를 쓰지 않습니다')
  })

  it('게임 프로필의 세부 시점이 있으면 그 시점의 방향 세트 하나만 고르고, 못 고르는 세트는 까닭을 적는다', async () => {
    const lib = await tempLibrary()
    const profile = (gameId: string, camera?: 'top-down' | 'quarter') => writeJsonAtomic(join(lib.root, 'profiles', `${gameId}.json`), {
      schemaVersion: 1, gameId, version: 1, view: 'top', ...(camera ? { camera } : {}), tileSize: null, referenceHeight: null,
      palette: null, style: null, characters: [], items: []
    })
    await profile('top-down', 'top-down')
    await profile('quarter', 'quarter')
    const input = { name: '정찰병', request: '정찰병', gameId: 'top-down' }
    await expect(createCharacter(lib.root, { ...input, directionSet: 'quarter' })).rejects.toThrow('탑다운 캐릭터는 탑다운 4방향 세트만 씁니다')
    const top = await createCharacter(lib.root, input)
    const topTarget = { root: lib.root, assetId: top.asset.meta.assetId }
    expect(top.defaults.camera).toBe('top-down')
    expect((await listStages(topTarget)).graph).toMatchObject({
      directionSetsToAdd: ['top-down'], directionSetsBlocked: [{ set: 'quarter', why: '탑다운 캐릭터는 탑다운 4방향 세트만 씁니다' }]
    })
    await expect(addDirections(topTarget, 'quarter')).rejects.toThrow('탑다운 캐릭터는')

    await expect(createCharacter(lib.root, { ...input, gameId: 'quarter', directionSet: 'top-down' })).rejects.toThrow('쿼터뷰 캐릭터는 쿼터뷰 대각 4방향 세트만 씁니다')
    const quarter = await createCharacter(lib.root, { ...input, gameId: 'quarter' })
    const quarterTarget = { root: lib.root, assetId: quarter.asset.meta.assetId }
    expect((await listStages(quarterTarget)).graph.directionSetsToAdd).toEqual([])
    await expect(addDirections(quarterTarget, 'quarter')).rejects.toThrow('모형 단계')
    await addMannequin(quarterTarget, { id: 'humanoid', version: 1 })
    expect((await listStages(quarterTarget)).graph.directionSetsToAdd).toEqual(['quarter'])
    await addDirections(quarterTarget, 'quarter')
    expect((await listStages(quarterTarget)).graph).toMatchObject({ directionSet: 'quarter', directionSetsToAdd: [], directionSetsBlocked: [] })

    // A quarter view with parts takes no set: the button stays, off, with both reasons.
    const parts = await createCharacter(lib.root, { ...input, gameId: 'quarter', partRig: 'biped' })
    expect((await listStages({ root: lib.root, assetId: parts.asset.meta.assetId })).graph).toMatchObject({
      directionSetsToAdd: [],
      directionSetsBlocked: [
        { set: 'top-down', why: '쿼터뷰 캐릭터는 쿼터뷰 대각 4방향 세트만 씁니다' },
        { set: 'quarter', why: '쿼터뷰의 부위 캐릭터는 모형 단계가 있어야 방향 세트를 붙일 수 있습니다' }
      ]
    })
  })

  it('시점을 적지 않은 옛 에셋은 지금 게임 프로필의 세부 시점을 따른다', async () => {
    const lib = await tempLibrary()
    const write = (camera?: 'top-down' | 'quarter') => writeJsonAtomic(join(lib.root, 'profiles', 'old.json'), {
      schemaVersion: 1, gameId: 'old', version: 1, view: 'top', ...(camera ? { camera } : {}), tileSize: null, referenceHeight: null,
      palette: null, style: null, characters: [], items: []
    })
    await write()
    const made = await createCharacter(lib.root, { name: '정찰병', request: '정찰병', gameId: 'old' })
    const target = { root: lib.root, assetId: made.asset.meta.assetId }
    expect(made.defaults.camera).toBe('top-down')
    await forgetViewpoint(made.asset)
    expect((await listStages(target)).graph.directionSetsToAdd).toEqual(['top-down'])
    await write('quarter')
    expect((await listStages(target)).graph.directionSetsBlocked).toContainEqual({ set: 'top-down', why: '쿼터뷰 캐릭터는 쿼터뷰 대각 4방향 세트만 씁니다' })
    await write('top-down')
    expect((await listStages(target)).graph.directionSetsToAdd).toEqual(['top-down'])
    await expect(addDirections(target, 'quarter')).rejects.toThrow('탑다운 캐릭터는')
  })

  it('만들 때 적은 옆모습은 게임 시점이 바뀌어도 그대로이고, 시점을 적지 않은 옛 에셋은 지금 프로필을 따른다', async () => {
    const lib = await tempLibrary()
    const write = (camera?: 'top-down') => writeJsonAtomic(join(lib.root, 'profiles', 'side.json'), {
      schemaVersion: 1, gameId: 'side', version: 1, view: 'side', ...(camera ? { camera } : {}), tileSize: null, referenceHeight: null,
      palette: null, style: null, characters: [], items: []
    })
    await write()
    const made = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: 'side' })
    const target = { root: lib.root, assetId: made.asset.meta.assetId }
    const side = '옆모습 캐릭터는 방향 세트를 쓰지 않습니다'
    expect((await listStages(target)).graph).toMatchObject({
      directionSetsToAdd: [], directionSetsBlocked: [{ set: 'top-down', why: side }, { set: 'quarter', why: side }]
    })
    await write('top-down')
    // The reason names the character's own view: the game is top-down by now.
    expect((await listStages(target)).graph).toMatchObject({ directionSetsToAdd: [], directionSetsBlocked: [{ set: 'top-down', why: side }, { set: 'quarter', why: side }] })
    await forgetViewpoint(made.asset)
    // game-workbench writes the game's view and the making camera apart: the camera decides.
    expect((await listStages(target)).graph.directionSetsToAdd).toEqual(['top-down'])
    await addDirections(target, 'top-down')
    expect((await listStages(target)).graph.directionSet).toBe('top-down')
  })

  it('동시에 온 시안 중 첫 안을 확정하고 나중에 온 시안만 검토로 표시한다', async () => {
    const { target } = await newCharacter()
    const stage = target(DESIGN)
    const [first, second] = await appendDesignCandidates(stage, [{ bytes: figure() }, { bytes: figure('#226644') }])
    const confirmed = await confirmStage(stage, hash(await pickCandidate(stage, first.id)))
    expect(confirmed).toMatchObject({
      state: 'confirmed', design: { pickedId: first.id, candidates: [{ id: first.id }, { id: second.id }] }
    })
    await appendDesignCandidates(stage, [{ bytes: figure('#eeeeee') }])
    expect(await openStage(stage)).toMatchObject({ state: 'review', design: { pickedId: first.id } })
  })

  it('참조가 없는 새 01 요청의 Claude 프롬프트와 생성 프롬프트가 요청 글만 쓰도록 안내한다', async () => {
    const { target } = await newCharacter()
    const claude: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }
    const prepared = await prepareStageRun(setup(target(DESIGN), null, { kind: 'stage' }, claude))
    const dir = await tempDir()
    const run = await prepareDesignRun(prepared, dir)
    const drawingPrompt = await readFile(join(dir, 'prompt.txt'), 'utf8')
    expect(run.prompt).toContain('gen.sh')
    expect(run.prompt).toContain(drawingPrompt.trimEnd())
    expect(drawingPrompt).toContain('참조 없음: 요청 글만으로 그립니다.')
    expect(drawingPrompt).toContain('오른쪽을 보는 빨간 정령')
    expect(JSON.parse(await readFile(join(dir, 'design.json'), 'utf8')).references).toEqual([])
  })

  it('프로필의 보기·크기·팔레트와 참고 그림을 캐릭터에 고정한다', async () => {
    const lib = await tempLibrary()
    const profile = {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'top', tileSize: { width: 32, height: 32 },
      referenceHeight: 26, palette: ['#773300', '#FFFFFF'], style: '낮은 채도의 색',
      characters: [{ name: '비교 그림', file: 'ref.png' }], items: []
    }
    await writeFile(join(lib.root, 'profiles', 'ref.png'), figure())
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), profile)
    const { asset, defaults } = await createCharacter(lib.root, { name: '나그네', request: '짧은 망토', gameId: 'game-1' })
    expect(defaults).toMatchObject({ source: 'profile', gameId: 'game-1', view: 'top', canvas: { width: 64, height: 64 }, characterHeight: 26, palette: ['#773300', '#ffffff'] })
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), { ...profile, referenceHeight: 24, version: 2 })
    // The request screen still showed v1: nothing is made from v2 behind the person's back.
    await expect(createCharacter(lib.root, { name: '나그네 2', request: '짧은 망토', gameId: 'game-1', profileVersion: 1 }))
      .rejects.toThrow('게임 프로필 이름 없는 게임 · game-1이 화면에 보인 1판에서 2판으로 바뀌어 만들지 않았습니다')
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const prepared = await prepareStageRun(setup(target, null, { kind: 'stage', design: { count: 2 } }, codex))
    const dir = await tempDir()
    const run = await prepareDesignRun(prepared, dir)
    expect(run.count).toBe(2)
    expect(run.prompt).not.toMatch(/키 26px|기준 캔버스|#773300|#ffffff/i)
    // 흠 19: the cell size is the final size 02 shrinks to; Codex must not drop a large original for it.
    expect(run.prompt).toContain('원본 PNG 크기로 거르지 않습니다')
    expect(run.prompt).toContain('원본의 가로세로 비율만 1:1에 가깝게 맞춥니다')
    // W75real2-12: the AI echoed 「02에…」; the request names stages by what they do, not by number.
    for (const text of [run.prompt, await readFile(join(dir, 'prompt.txt'), 'utf8')]) expect(text).not.toMatch(/(?<![\w/-])0[1-9](?=[ ·가-힣])/)
    expect(run.prompt).toContain('아래에 파일 경로가 적힌 참조 PNG만 도구에 전달하세요.')
    expect(run.prompt).toContain(`"${join(dir, 'prompt.txt')}"의 전체 글`)
    expect(run.prompt).toContain('generated_images')
    expect(run.prompt).toContain(join(dir, 'out', 'candidate-1.png'))
    expect(await readDesignOutputs(prepared, dir)).toEqual([])
    expect(run.prompt).not.toContain('참조 없음')
    expect(run.prompt).toContain('비교 그림 — ')
    expect(run.images).toEqual([join(dir, 'reference-1.png')])
    expect(await readFile(join(dir, 'reference-1.png'))).toEqual(figure())
  })

  it.skipIf(!pythonPath).each([null, 48])('16칸 타일 프로필에서 키 %s인 넓은 몸의 02 캔버스를 넓힌다', async (referenceHeight) => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      referenceHeight, palette: [DARK, RED], style: null, characters: [], items: []
    })
    const { asset, defaults } = await createCharacter(lib.root, { name: '누운 개', request: '누운 개', gameId: 'game-1' })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    await makeDesign(target(DESIGN), undefined, undefined, wideFigure())
    const pixel = await prepareStageRun(setup(target(PIXEL), null), { pythonPath })
    const result = await runPixelStage(pixel, await tempDir())
    expect(defaults).toMatchObject({ canvas: { width: 64, height: 64 }, characterHeight: 48 })
    const { width, height } = result.document
    expect(height).toBe(64)
    expect(width).toBeGreaterThan(64)
    expect(width % 8).toBe(0)
    expect(result.checks.find(({ id }) => id === 'height')).toMatchObject({ ok: true, amount: '48칸' })
    await acceptPixelStage(pixel, result, 'pixel-1')
    const spec = JSON.parse(await readFile(join(asset.dir, 'character-request.json'), 'utf8'))
    expect(spec.defaults).toMatchObject({ canvas: { width, height }, widenedFrom: { width: 64, height: 64 } })
  }, 25_000)

  it('키와 투명 여백이 들어가도록 프로필의 기본 캔버스를 8칸 단위로 잡는다', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      referenceHeight: 65, palette: null, style: null, characters: [], items: []
    })
    const { defaults } = await createCharacter(lib.root, { name: '거인', request: '거인', gameId: 'game-1' })
    expect(defaults).toMatchObject({ canvas: { width: 72, height: 72 }, characterHeight: 65 })
  })

  it('01의 칠한 칸을 검사하고 원본에서 칠하지 않은 영역을 보존한다', async () => {
    const { target } = await newCharacter()
    const stage = target(DESIGN)
    const candidate = await makeDesign(stage)
    const current = await openStage(stage)
    const request = (cells: { x: number; y: number }[]) => setup(stage, current, {
      kind: 'redo', redo: { kind: 'painted', reason: '장갑을 바꿔 주세요', cells },
      design: { fromCandidate: candidate.id, count: 1 }
    }, codex)
    await expect(prepareStageRun(request([]))).rejects.toThrow('한 칸 이상')
    await expect(prepareStageRun(request([{ x: -1, y: 0 }]))).rejects.toThrow('그림 밖')
    await expect(prepareStageRun(setup(stage, current, { kind: 'redo', redo: { kind: 'cuts', reason: '컷 수정', frameIds: ['f1'] } }, codex))).rejects.toThrow('동작 단계')
    const prepared = await prepareStageRun(request([{ x: 30, y: 40 }]))
    const dir = await tempDir()
    await prepareDesignRun(prepared, dir)
    const out = join(dir, 'out')
    const resized = blankImage(40, 48)
    setPixel(resized, 15, 20, '#226644')
    const filePath = join(out, 'candidate-1.png')
    await writeFile(filePath, encodePng(blankImage(40, 47)))
    await expect(readDesignOutputs(prepared, dir)).rejects.toMatchObject({ errorCode: 'painted-size' })
    await writeFile(filePath, encodePng(resized))
    const [{ file, fromCandidate }] = await readDesignOutputs(prepared, dir)
    expect(fromCandidate).toBe(candidate.id)
    const resulting = decodePng(await readFile(file))
    expect(pixelAt(resulting, 30, 40)).toBe('#226644')
    expect(pixelAt(resulting, 31, 40)).toBe(RED)
    expect((await readdir(out)).sort()).toEqual(['candidate-1.json', 'candidate-1.png', 'candidate-1.prompt.txt'])
  })

  it('16조각 부분 재요청은 실제 AI 그림의 크기를 맞추고 칠한 칸에만 합친다', async () => {
    const { target } = await newCharacter()
    const stage = target(DESIGN)
    const original = blankImage(416, 416)
    setPixel(original, 300, 65, '#ffffff')
    setPixel(original, 301, 65, '#ffffff')
    const candidate = await makeDesign(stage, undefined, undefined, encodePng(original))
    const prepared = await prepareStageRun(setup(stage, await openStage(stage), {
      kind: 'redo', redo: { kind: 'painted', reason: '눈 덮개의 경계를 수정', cells: [{ x: 300, y: 65 }] },
      design: { fromCandidate: candidate.id, count: 1 }
    }, codex))
    const dir = await tempDir()
    await prepareDesignRun(prepared, dir)
    const file = join(dir, 'out', 'candidate-1.png')
    const edge = { ...prepared, design: { ...prepared.design!, edge: true } }
    await writeFile(file, encodePng(blankImage(416, 414)))
    await expect(readDesignOutputs(edge, dir)).rejects.toMatchObject({ errorCode: 'painted-size' })

    // 20261217035120-671b7048, source crop around the first marked cell.
    const crop = decodePng(await readFile(join('tests', 'fixtures', 'w83-ai-fit', 'w85-snow', 'retry-crop.png')))
    const raw = blankImage(1254, 1254)
    blit(crop, raw, { x: 895, y: 187 })
    await writeFile(file, encodePng(raw))
    expect(await readDesignOutputs(edge, dir)).toMatchObject([{ file, fromCandidate: candidate.id }])
    const merged = decodePng(await readFile(file))
    original.data.set([233, 228, 222, 250], (65 * original.width + 300) * 4)
    expect(merged).toEqual(original)
  })

  it.each([
    [800, 533, 1536, 1024],
    [416, 416, 416, 415]
  ])('부분 재요청은 %i×%i 시안에 %i×%i 결과를 칠한 칸에만 합친다', async (width, height, rawWidth, rawHeight) => {
    const { target } = await newCharacter()
    const stage = target(DESIGN)
    const original = blankImage(width, height)
    setPixel(original, 1, 0, RED)
    const candidate = await makeDesign(stage, undefined, undefined, encodePng(original))
    const prepared = await prepareStageRun(setup(stage, await openStage(stage), {
      kind: 'redo', redo: { kind: 'painted', reason: '색 변경', cells: [{ x: 0, y: 0 }] },
      design: { fromCandidate: candidate.id, count: 1 }
    }, codex))
    const dir = await tempDir()
    const request = await prepareDesignRun(prepared, dir)
    expect(request.prompt).toContain('표시 밖이 달라도 저장합니다.')
    expect(request.prompt).toContain('aixel이 흰 칸만 가져오고 나머지는 원본으로 되돌립니다.')
    expect(request.prompt).not.toContain('통과한 PNG만')
    const raw = blankImage(rawWidth, rawHeight)
    setPixel(raw, 0, 0, '#226644')
    setPixel(raw, rawWidth - 1, rawHeight - 1, '#226644')
    await writeFile(join(dir, 'out', 'candidate-1.png'), encodePng(raw))
    const [{ file }] = await readDesignOutputs(prepared, dir)
    setPixel(original, 0, 0, '#226644')
    const merged = decodePng(await readFile(file))
    expect([merged.width, merged.height]).toEqual([width, height])
    expect(Buffer.from(merged.data).equals(Buffer.from(original.data))).toBe(true)
  })

  it.skipIf(!pythonPath).each([
    ['팔레트', "palette = ['#00ff00']", '캔버스 또는 팔레트'],
    ['팔레트 밖 색', 'image.putpixel((1, 1), (0, 255, 0, 255))', '팔레트 밖 색'],
    ['캔버스', 'image = image.crop((0, 0, image.width - 1, image.height))', '캔버스 또는 팔레트'],
    ['칠한 영역 밖', 'image.putpixel((0, 0), (192, 96, 46, 255))', '칠한 영역 밖'],
    ['반투명 칸', 'image.putpixel((1, 1), (192, 96, 46, 127))', '반투명 칸']
  ])('Python 결과의 %s 오류를 거절한다', async (_label, change, message) => {
    const { target } = await newCharacter()
    await makeDesign(target(DESIGN))
    const stage = target(PIXEL)
    const before = await runAndConfirm(stage, 'pixel-1')
    const prepared = await prepareStageRun(setup(stage, before, {
      kind: 'redo', redo: { kind: 'painted', reason: '한 칸 변경', cells: [{ x: 1, y: 1 }] }
    }), { pythonPath })
    const resourceRoot = await tempDir()
    await mkdir(join(resourceRoot, 'python'))
    await writeFile(join(resourceRoot, 'python', 'stage.py'), `import json
from PIL import Image
image = Image.open('input.png').convert('RGBA')
with open('input.json') as source:
    palette = json.load(source)['palette']
${change}
image.save('result.png')
with open('checks.json', 'w') as report:
    json.dump({'palette': palette, 'checks': [], 'proposals': []}, report)
`)
    await expect(runPixelStage({ ...prepared, resourceRoot }, await tempDir())).rejects.toThrow(message)
    expect(hash(await openStage(stage))).toBe(hash(before))
  })

  it.skipIf(!pythonPath)('프로필 없는 넓은 몸은 키를 지키고 캔버스를 8칸 단위로 넓히며, 사람이 정한 크기는 넓히지 않는다', async () => {
    const { lib, asset, target } = await newCharacter()
    await makeDesign(target(DESIGN), undefined, undefined, wideFigure())
    const pixel = await prepareStageRun(setup(target(PIXEL), null), { pythonPath })
    const result = await runPixelStage(pixel, await tempDir())
    const { width, height } = result.document
    expect(height).toBe(64)
    expect(width).toBeGreaterThan(64)
    expect(width % 8).toBe(0)
    expect(result.checks.find(({ id }) => id === 'canvasWidened')).toMatchObject({ ok: true, amount: `64×64 → ${width}×64` })
    expect(result.checks.find(({ id }) => id === 'height')).toMatchObject({ ok: true, amount: '48칸' })
    await acceptPixelStage(pixel, result, 'pixel-1')
    const spec = JSON.parse(await readFile(join(asset.dir, 'character-request.json'), 'utf8')) as { defaults: Record<string, unknown> }
    expect(spec.defaults).toMatchObject({ canvas: { width, height: 64 }, widenedFrom: { width: 64, height: 64 } })

    const sized = await createCharacter(lib.root, { name: '누운 개', request: '누운 개', gameId: null, size: { width: 64, height: 64, characterHeight: 48 } })
    expect(sized.defaults).toMatchObject({ personSize: true, canvas: { width: 64, height: 64 } })
    const sizedTarget = (stageId: string): StageTarget => ({ root: lib.root, assetId: sized.asset.meta.assetId, stageId })
    await makeDesign(sizedTarget(DESIGN), undefined, undefined, wideFigure())
    const fixed = await prepareStageRun(setup(sizedTarget(PIXEL), null), { pythonPath })
    await expect(runPixelStage(fixed, await tempDir())).rejects.toThrow('원인 [size]')
    await expect(createCharacter(lib.root, { name: 'x', request: 'x', gameId: null, size: { width: 64, height: 40, characterHeight: 48 } })).rejects.toThrow('2px 이상')
  }, 25_000)

  it.skipIf(!pythonPath)('확정한 시안의 격자를 미리 검사하고 직접 정한 논리 크기로 줄인다', async () => {
    const { target } = await newCharacter()
    await makeDesign(target(DESIGN))
    const stage = target(PIXEL)
    const probe = await probePixelGrid(stage, 1, { pythonPath })
    expect(probe).toMatchObject({
      found: expect.any(Boolean), source: { width: 80, height: 96 }, logical: { width: expect.any(Number), height: expect.any(Number) }
    })
    await expect(probePixelGrid(stage, 2, { pythonPath })).rejects.toThrow('디자인 확정 판')
    expect(await probePixelGrid(stage, 1, { pythonPath }, true)).toBeNull()
    const direct = (width: number) => prepareStageRun(
      setup(stage, null, { kind: 'stage', logicalSize: { width, height: 48 } }), { pythonPath }
    )
    const result = await runPixelStage(await direct(40), await tempDir())
    expect(result.checks.find(({ id }) => id === 'height')?.amount).toBe('38칸')
    await expect(runPixelStage(await direct(81), await tempDir())).rejects.toThrow('원인 [size]')
    await expect(direct(0)).rejects.toThrow('논리')
  }, 25_000)

  it.skipIf(!pythonPath)('03은 둘레와 색이 다른 칸에 정리 제안을 내고 검사 줄이 그 제안을 가리킨다', async () => {
    const BLUE = '#3060c0'
    const image = blankImage(16, 16)
    for (let y = 2; y < 14; y++) {
      for (let x = 2; x < 14; x++) setPixel(image, x, y, x === 2 || x === 13 || y === 2 || y === 13 ? DARK : x < 8 ? RED : BLUE)
    }
    setPixel(image, 4, 7, BLUE)
    const dir = await tempDir()
    await writeFile(join(dir, 'input.png'), encodePng(image))
    await writeJsonAtomic(join(dir, 'input.json'), {
      stageId: CLEAN, width: 16, height: 16, characterHeight: 12, maxColors: 32, palette: [DARK, RED, BLUE], fromDesign: false, cells: null, reason: null, inputs: []
    })
    await promisify(execFile)(pythonPath!, ['-B', join(process.cwd(), 'python', 'stage.py'), dir], { cwd: dir })
    const report = JSON.parse(await readFile(join(dir, 'checks.json'), 'utf8')) as { checks: { id: string; proposalId: string | null }[]; proposals: unknown[] }
    expect(report.proposals).toContainEqual(expect.objectContaining({ id: 'clean-strays', cells: [{ x: 4, y: 7, before: BLUE, after: RED }] }))
    expect(report.checks.find(({ id }) => id === 'strayPixels')?.proposalId).toBe('clean-strays')
  })

  it.skipIf(!pythonPath)('02 실패·취소 뒤 작업본과 확정 판을 보존한다', async () => {
    const { asset, target } = await newCharacter()
    const stage = target(PIXEL)
    const store = new StageStore<PixelDocument>(asset, PIXEL)
    await makeDesign(target(DESIGN), RED, 127)
    const first = await prepareStageRun(setup(stage, null), { pythonPath })
    expect(first.draft).toBeNull()
    expect(await store.hasDraft()).toBe(false)
    const failedDir = await tempDir()
    await expect(runPixelStage(first, failedDir)).rejects.toThrow('원인 [design]')
    expect(JSON.parse(await readFile(join(failedDir, 'failure.json'), 'utf8'))).toMatchObject({
      cause: 'design', result: expect.any(String), reason: expect.any(String),
      judgment: expect.any(String), next: expect.any(String)
    })
    expect(await openStage(stage)).toMatchObject({ state: 'empty', draft: null, versions: [] })

    await makeDesign(target(DESIGN))
    const confirmed = await runAndConfirm(stage, 'pixel-1')
    const before = await store.readDraft()
    await makeDesign(target(DESIGN), '#226644', 127)
    const picked = await chooseUpstream(stage, DESIGN, 'restart')
    expect(picked).toMatchObject({ state: 'review', draft: confirmed.draft, versions: confirmed.versions, redoWhy: null })
    const again = await prepareStageRun(setup(stage, picked, restartTask), { pythonPath })
    await expect(runPixelStage(again, await tempDir())).rejects.toThrow('원인 [design]')
    const canceled = new AbortController()
    canceled.abort()
    await expect(runPixelStage(again, await tempDir(), { signal: canceled.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(await store.readDraft()).toEqual(before)
    expect(await openStage(stage)).toMatchObject({ state: picked.state, draft: picked.draft, versions: picked.versions, confirmWhy: picked.confirmWhy })
  }, 25_000)

  it.skipIf(!pythonPath)('새 02 확정 뒤 03을 유지하거나 새 입력과 이전 입력에서 다시 실행한다', async () => {
    const { asset, target } = await newCharacter()
    await makeDesign(target(DESIGN))
    await runAndConfirm(target(PIXEL), 'pixel-1')
    const stage = target(CLEAN)
    const clean = await runAndConfirm(stage, 'clean-1')
    const store = new StageStore<PixelDocument>(asset, CLEAN)
    await makeDesign(target(DESIGN), '#226644')
    await runAndConfirm(target(PIXEL), 'pixel-2')
    expect(await openStage(stage)).toMatchObject({
      state: 'upstream-changed', upstream: [{ stageId: PIXEL, used: { version: 1 }, latest: { version: 2 } }]
    })
    const kept = await chooseUpstream(stage, PIXEL, 'keep')
    expect(kept).toMatchObject({ state: 'confirmed', draft: clean.draft, versions: clean.versions })
    const keptDraft = await store.readDraft()

    const picked = await chooseUpstream(stage, PIXEL, 'restart')
    expect(picked).toMatchObject({ state: 'review', draft: clean.draft, versions: clean.versions, confirmWhy: '새 앞 판에서 실행하고 결과를 받아들인 뒤 확정해 주세요.' })
    expect(await store.readDraft()).toEqual(keptDraft)
    expect(await chooseUpstream(stage, PIXEL, 'keep')).toMatchObject({ state: 'confirmed' })
    await chooseUpstream(stage, PIXEL, 'restart')
    await expect(confirmStage(stage, hash(picked))).rejects.toThrow('새 앞 판에서 실행')
    const request = setup(stage, picked, restartTask)
    const latest = await prepareStageRun(request, { pythonPath })
    expect(latest.inputs).toMatchObject([{ stageId: PIXEL, version: 2 }])
    await expect(prepareStageRun({ ...request, inputVersion: 3 })).rejects.toThrow('확정 판을 찾을 수 없습니다')
    const historical = await prepareStageRun({ ...request, inputVersion: 1 }, { pythonPath })
    expect(historical.inputs).toMatchObject([{ stageId: PIXEL, version: 1 }])
    await acceptPixelStage(historical, await runPixelStage(historical, await tempDir()), 'clean-old')
    const fromOld = await openStage(stage)
    expect(fromOld).toMatchObject({
      state: 'confirmed', versions: clean.versions, draft: { startedFrom: { version: 1 } },
      confirmWhy: '같은 결과라 새 판을 만들지 않았습니다.'
    })
    await expect(confirmStage(stage, hash(fromOld))).rejects.toThrow('같은 결과라 새 판을 만들지 않았습니다.')
    const fresh = await prepareStageRun(setup(stage, fromOld, restartTask), { pythonPath })
    await acceptPixelStage(fresh, await runPixelStage(fresh, await tempDir()), 'clean-new')
    const fromNew = await confirmStage(stage, hash(await openStage(stage)))
    expect(fromNew.versions[1].inputs).toMatchObject([{ stageId: PIXEL, version: 2 }])
    expect((await openStage(target(PIXEL))).versions.map(({ version }) => version)).toEqual([1, 2])
  }, 25_000)

  it.skipIf(!pythonPath)('02·03·04 실행 중 직접 고친 칸을 보존하고 일괄 적용을 거절한다', async () => {
    const { asset, target } = await newCharacter()
    await makeDesign(target(DESIGN))
    for (const id of [PIXEL, CLEAN, TOUCH]) {
      const stage = target(id)
      const before = id === TOUCH ? await openStage(stage) : await runAndConfirm(stage, `${id}-1`)
      const request = setup(stage, before, restartTask, id === TOUCH ? codex : script)
      const prepared = await prepareStageRun(request, { pythonPath })
      const result = id === TOUCH ? null : await runPixelStage(prepared, await tempDir())
      const store = new StageStore<PixelDocument>(asset, id)
      await editBody(store, asset, hash(before))
      const edited = await store.readDraft()
      if (!prepared.baseDocument) throw new Error('실행에 사용할 기준 그림이 없습니다')
      const accept = result ? acceptPixelStage(prepared, result, 'late') : acceptFreshDocument(prepared, prepared.baseDocument, 'late')
      // W72: 03's run is a cleanup plan, which stops on its own words when the draft changed under it.
      await expect(accept).rejects.toThrow(id === CLEAN ? '정리 입력 판, 작업본 또는 검사 설정이 바뀌었습니다' : '현재 작업본을 확인하고 다시 실행해 주세요')
      expect(await store.readDraft()).toEqual(edited)
    }
  }, 25_000)

  it.skipIf(!pythonPath)('02를 변환하고 03을 골라 다시 실행한 뒤 04를 손질·확정·내보낸다', async () => {
    const { lib, asset, target } = await newCharacter()
    await makeDesign(target(DESIGN))
    const prepare = (id: string, current: StageView | null = null, task?: RunStartRequest['task']) =>
      prepareStageRun(setup(target(id), current, task), { pythonPath })
    const pixel = await prepare(PIXEL)
    const pixelResult = await runPixelStage(pixel, await tempDir())
    expect(pixelResult.document).toMatchObject({ width: 64, height: 64 })
    expect(pixelResult.document.palette.length).toBeLessThanOrEqual(32)
    expect(pixelResult.checks.filter(({ level, ok }) => level === 'block' && ok)).toHaveLength(5)
    await acceptPixelStage(pixel, pixelResult, 'pixel-1')
    const pixelView = await openStage(target(PIXEL))
    const pixelConfirmed = await confirmStage(target(PIXEL), hash(pixelView))
    expect(pixelConfirmed.versions[0]).toMatchObject({ runId: 'pixel-1', inputs: [{ stageId: DESIGN, version: 1 }] })
    expect(pixelConfirmed.def.autoNext).toBe(CLEAN)

    const clean = await prepare(CLEAN)
    const cleanResult = await runPixelStage(clean, await tempDir())
    const layer = cleanResult.document.layers.find(({ id }) => id === 'body')
    if (layer?.kind !== 'pixel') throw new Error('정령을 그린 레이어가 없습니다')
    const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
    const redCells = Array.from({ length: image.height }, (_, y) => ({ x: 32, y, before: RED, after: null }))
      .filter(({ x, y }) => pixelAt(image, x, y) === RED)
    cleanResult.proposals.push(
      { id: 'only-changed', label: '정리 제안', reason: '시험', layerId: 'body', frameId: 'f1', cells: redCells.slice(0, 1) },
      { id: 'partly-changed', label: '정리 제안', reason: '시험', layerId: 'body', frameId: 'f1', cells: redCells.slice(0, 2) }
    )
    await acceptPixelStage(clean, cleanResult, 'clean-1')
    const cleanConfirmed = await confirmStage(target(CLEAN), hash(await openStage(target(CLEAN))))
    expect(cleanConfirmed.versions[0].inputs).toEqual([{
      assetId: asset.meta.assetId, stageId: PIXEL, version: 1, hash: pixelConfirmed.versions[0].documentHash
    }])

    const stage = new StageStore<PixelDocument>(asset, TOUCH)
    const touch = await openStage(target(TOUCH))
    const draft = await stage.readDraft()
    await editBody(stage, asset, hash(touch))
    const edited = await openStage(target(TOUCH))
    expect(edited.draft?.changedCells).toBe(1)
    expect(edited.proposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'only-changed', cells: [], changedCellCount: 1 }),
      expect.objectContaining({ id: 'partly-changed', cells: [redCells[1]], changedCellCount: 1 })
    ]))
    const expected = { id: 'partly-changed', cells: [redCells[1]], changedCellCount: 1 }
    const reopenedProposal = async () => (await openStage(target(TOUCH))).proposals.find(({ id }) => id === expected.id)
    const { document: editedDoc } = await stage.readDraft()
    await stage.saveEdit({ author: 'human', reason: '몸 레이어 숨기기', baseHash: hash(edited), changes: setLayerVisible(editedDoc, 'body', false) })
    expect.soft(await reopenedProposal()).toMatchObject(expected)
    await stage.undo()
    const cover = addLayer(editedDoc, 'pixel', '덮는 레이어')
    await stage.saveEdit({ author: 'human', reason: '덮는 레이어 추가', baseHash: hash(edited), changes: [...cover.changes, ...addPaletteColor(editedDoc, DARK)] })
    const { document: coveredDoc } = await stage.readDraft()
    const { x, y } = redCells[1]
    const paintCover: CellsChange = { type: 'cells', layerId: cover.layerId, frameId: 'f1', cells: [{ x, y, before: null, after: DARK }] }
    await stage.saveEdit({ author: 'human', reason: '다른 레이어에서 덮기', baseHash: documentHash(coveredDoc), changes: [paintCover] })
    expect.soft(await reopenedProposal()).toMatchObject(expected)
    await stage.undo()
    await stage.undo()
    // An edit keeps every 03 check row: blocking ones checked again, the others marked to check again.
    const ids = (view: StageView) => (view.checks?.checks ?? []).map(({ id }) => id).sort()
    const blocks = (view: StageView) => (view.checks?.checks ?? []).filter(({ level }) => level === 'block').map(({ id }) => id).sort()
    expect(ids(edited)).toEqual(ids(touch))
    expect(blocks(edited)).toEqual(['alpha', 'body', 'canvas', 'padding', 'palette'])
    expect(edited.checks?.checks.find(({ id }) => id === 'clusters')).toMatchObject({ level: 'notice', amount: '다시 검사 필요' })
    expect(edited.blocked).toBe(0)
    // 다시 검사: the app's script judges this draft; the rows get values again, no version and no new draft.
    const recheck = await prepareStageRun({ target: target(TOUCH), worker: script, task: { kind: 'check', question: '다시 검사' }, seenDraftHash: hash(edited) }, { pythonPath })
    await runPixelStage(recheck, await tempDir())
    const rechecked = await openStage(target(TOUCH))
    expect(rechecked.draft?.documentHash).toBe(hash(edited))
    expect(rechecked.versions).toHaveLength(0)
    expect(ids(rechecked)).toEqual(ids(touch))
    expect(rechecked.checks?.checks.filter(({ amount }) => amount === '다시 검사 필요')).toEqual([])
    const touchConfirmed = await confirmStage(target(TOUCH), hash(edited))
    await writeExportBundle(lib, asset.meta.assetId)
    expect((await openStage(target(TOUCH))).versions[0].exported).toBe(true)

    const again = await prepare(CLEAN, cleanConfirmed, { kind: 'redo', redo: { kind: 'restart', reason: null } })
    await acceptPixelStage(again, await runPixelStage(again, await tempDir()), 'clean-2')
    const same = await openStage(target(CLEAN))
    expect(same.versions).toEqual(cleanConfirmed.versions)
    expect((await openStage(target(TOUCH))).state).toBe('confirmed')
    await editBody(new StageStore<PixelDocument>(asset, CLEAN), asset, hash(same))
    await confirmStage(target(CLEAN), hash(await openStage(target(CLEAN))))
    expect((await openStage(target(PIXEL))).versions).toHaveLength(1)

    const changed = await openStage(target(TOUCH))
    expect(changed.state).toBe('upstream-changed')
    expect(changed.upstream[0]).toMatchObject({ used: { version: 1 }, latest: { version: 2 } })
    expect(await chooseUpstream(target(TOUCH), CLEAN, 'keep')).toMatchObject({ state: 'confirmed' })
    const restart = await prepareStageRun({
      ...setup(target(TOUCH), await openStage(target(TOUCH)), restartTask, codex), inputVersion: 1
    })
    if (!restart.baseDocument) throw new Error('다시 시작할 그림이 없습니다')
    expect(restart.baseDocument).toEqual(draft.document)
    await acceptFreshDocument(restart, restart.baseDocument, 'touch-2')
    const restarted = await stage.readDraft()
    expect(restarted.document.layers[0]).toMatchObject({ name: '이전 손질본', kind: 'reference' })
    expect(restarted.origin?.inputs[0].version).toBe(1)
    expect(await readdir(join(stage.dir, 'attempts'))).toHaveLength(1)
    expect((await stage.readVersion(1)).documentHash).toBe(touchConfirmed.versions[0].documentHash)

    const fromLatest = await chooseUpstream(target(TOUCH), CLEAN, 'restart')
    expect(fromLatest.draft?.startedFrom?.version).toBe(2)

    const stale = await prepare(PIXEL, pixelConfirmed, { kind: 'redo', redo: { kind: 'restart', reason: null } })
    const staleResult = await runPixelStage(stale, await tempDir())
    await makeDesign(target(DESIGN), '#226644')
    const restored = await restorePreparedRun(JSON.parse(JSON.stringify(serializePreparedRun(stale))))
    expect(restored.latestAtStart).toEqual(stale.latestAtStart)
    await expect(acceptPixelStage(restored, staleResult, 'late')).rejects.toThrow('실행하는 사이 앞 판이 바뀌었습니다')
    expect(documentHash((await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).document)).toBe(hash(pixelConfirmed))
  }, 25_000)
})
