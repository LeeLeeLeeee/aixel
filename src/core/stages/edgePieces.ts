/**
 * W83 E2: the 16조각 request of a tileset joined from two materials by its 경계 모양.
 *
 * - `askEdge`: 요청 준비 → the app's island by the shape (a 시안, tool `compose`) that the AI redraws inside the 허용 띠
 *   (경계 다듬기 with `design.edge`; the renderer starts that run).
 * - `checkEdgeResult`: the 검사 before 받기: 02's fit of the result without a run (띠 밖은 모양대로 되돌림), then what is
 *   left per piece (`tileEdgeCheck.ts`).
 * - `fixEdgeResult`: 「어긋난 N픽셀을 모양대로 채우기」 and 「픽셀로 고치기」: a new 시안 from the checked result.
 * - `acceptEdgeResult`: 받기 = 디자인 확정 → 픽셀 → 정리, each run and confirmed as 「타일셋 다시 만들기」 does; a step that
 *   fails is kept (`accepted.stopped`) and 「이어서 하기」 starts there.
 */
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RunStartRequest } from '../../shared/runs'
import type { StageTarget } from '../../shared/stages'
import {
  EDGE_MANY_CHANGED, type EdgeAcceptStep, type EdgeFix, type EdgeCheckReport, type TileEdgeAskFile, type TileEdgeAskView, type TileEdgeRun
} from '../../shared/tileEdgeAsk'
import { proposedEdge } from '../../shared/tileEdgeShape'
import { hasTestMap, testMapInUse, testMapUses } from '../../shared/tileTestMap'
import type { TilesetSettings } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import { CodedError } from '../errorCauses'
import { writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type InputRef } from '../stage'
import { withStageLock } from '../stageLock'
import { composedIsland } from '../kinds/tileCompose'
import { edgeCheckCounts } from '../kinds/tileEdgeCheck'
import { changeEdgeAsk, edgeAskTileset, edgeAskView, edgePrepProblem, edgeResult, liveEdge, readEdgeAskFile, whileAccepting } from '../kinds/tileEdgeAsk'
import { readEdgeShape, saveEdgeShape } from '../kinds/tileEdgeShape'
import { tileFacePixel, tilesetIslandPieces } from '../kinds/tileReferences'
import { tileStageSpec } from '../kinds/tileRun'
import { readTestMapFile } from '../kinds/tileTestMap'
import { CLEAN, DESIGN, PIXEL, readCharacterSpec, stageAsset, stageContext } from './character'
import { readTileRequest } from './kinds'
import { body, pngUrl } from './pictures'
import { acceptPixelStage, checkPython, edgeIslandColors, edgePaletteProblem, prepareStageRun, previewTilePalette, runPixelStage, tileMaterialPictures, writeTileFitInputs, type PrepareStageOptions } from './runs'
import { appendCandidates, confirmStage, graphLock, newestInputs, openStage, pickCandidate, readCandidates, versionRef } from './state'

const runProcess = promisify(execFile)

async function tilesetFor(target: Pick<StageTarget, 'root' | 'assetId'>): Promise<{ asset: AssetHandle; tileset: TilesetSettings }> {
  const asset = await stageAsset(target)
  const tileset = await edgeAskTileset(asset)
  if (!tileset) throw new Error('경계 모양으로 16조각을 요청하는 타일셋은 위 재질이 재질 에셋이고 아래가 재질 에셋이나 빈 곳인 16조각 타일셋입니다.')
  return { asset, tileset }
}

export async function readEdgeAsk(target: Pick<StageTarget, 'root' | 'assetId'>): Promise<TileEdgeAskView | null> {
  const asset = await stageAsset(target)
  const tileset = await edgeAskTileset(asset)
  return tileset ? edgeAskView(asset, tileset, await readCandidates(asset)) : null
}

/** 허용 띠 and 요청 글 as chosen on 요청 준비 (kept for the next request). */
export async function saveEdgePrep(target: Pick<StageTarget, 'root' | 'assetId'>, band: number, text: string): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  const problem = edgePrepProblem(tileset, band, text)
  if (problem && !problem.startsWith('요청 글을')) throw new Error(problem)
  await changeEdgeAsk(asset, tileset, (file) => ({ ...file, band, text }))
  return edgeAskView(asset, tileset, await readCandidates(asset))
}

/**
 * 「AI에게 맡기기」 before its run: keeps the shape (a 경계 모양 never saved is saved as the 앱 제시 모양, so the map, the
 * request and the runs after it see the same shape), adds the app's island as a 시안 and picks it. Returns that 시안
 * (the run's `fromCandidate`) and the 디자인 draft the run starts on.
 */
export async function askEdge(target: Pick<StageTarget, 'root' | 'assetId'>, band: number, text: string): Promise<{ base: string; draftHash: string }> {
  const { asset, tileset } = await tilesetFor(target)
  const problem = edgePrepProblem(tileset, band, text)
  if (problem) throw new Error(problem)
  const shape = await readEdgeShape(target.root, target.assetId)
  if (shape && !shape.file) await saveEdgeShape(target.root, target.assetId, { schemaVersion: 1, revision: 0, values: proposedEdge(tileset.tileSize), brush: {} })
  const edge = await liveEdge(asset, tileset, band)
  const design = { ...target, stageId: DESIGN }
  const ctx = await stageContext(design)
  const base = await appShape(ctx, tileset, edge)
  await changeEdgeAsk(asset, tileset, (file) => ({
    ...replacePixelFailure(file), band, text: text.trim(), asked: { edge, base, text: text.trim(), result: null, dropped: [] }
  }))
  const view = await pickCandidate(design, base)
  return { base, draftHash: view.draft?.documentHash ?? '' }
}

async function appShape(ctx: Awaited<ReturnType<typeof stageContext>>, tileset: TilesetSettings, edge: TileEdgeRun): Promise<string> {
  return graphLock(ctx.asset, async () => {
    const inputs = await newestInputs(ctx)
    const { defaults: { palette } } = await readCharacterSpec(ctx.asset)
    const island = await composedIsland(ctx.asset.lib.root, tileset, inputs, undefined, edge, palette)
    if (!island) throw new Error('두 재질의 확정 그림을 읽지 못했습니다.')
    // Before the request: a palette 02 would refuse (after the 장식 gave way) is said with what to change.
    const problem = edgePaletteProblem(palette, [...island.materialColors, ...edgeIslandColors(island.image)])
    if (problem) throw new Error(problem)
    const [added] = await appendCandidates(ctx, [{
      bytes: encodePng(island.image), tool: 'compose', tileJoinCorrections: island.corrections, tileJoinBefore: encodePng(island.original),
      note: `${island.names.upper}와 ${island.names.lower}를 경계 모양대로 합쳤습니다`, inputs
    }])
    return added.id
  })
}

/**
 * The received 16 pieces as 정리 confirmed them (each piece where it first sits on the island), or null before 받기
 * ends. The 받은 화면 shows these, not the app's island.
 */
export async function readEdgeReceived(target: Pick<StageTarget, 'root' | 'assetId'>): Promise<string[] | null> {
  const { asset, tileset } = await tilesetFor(target)
  const file = await readEdgeAskFile(asset, tileset)
  if (!file?.accepted || file.accepted.stopped) return null
  const latest = await new StageStore<PixelDocument>(asset, CLEAN).latestVersion()
  if (!latest) return null
  const { document } = await new StageStore<PixelDocument>(asset, CLEAN).readVersion(latest.version)
  const island = await body(asset, document)
  const { width: w, height: h } = { width: tileset.tileSize, height: tileset.view === 'quarter' ? Math.ceil(tileset.tileSize / 2) : tileset.tileSize }
  const places = tilesetIslandPieces(tileset)
  return Array.from({ length: 16 }, (_, piece) => {
    const at = places.find(({ mask }) => mask === piece)
    const out = blankImage(w, h)
    // A quarter piece is its diamond, as 05 cuts it (마름모 밖은 투명), not the neighbours' corners in its rectangle.
    if (at) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!tileFacePixel(tileset, x, y)) continue
      const from = ((at.y + y) * island.width + at.x + x) * 4
      if (at.x + x < island.width && at.y + y < island.height) out.data.set(island.data.subarray(from, from + 4), (y * w + x) * 4)
    }
    return pngUrl(encodePng(out))
  })
}

/** 「앱이 만든 모양으로 계속」: the app's island of the last request is the result (같은 검사를 거쳐 받기). */
export async function takeAppShape(target: Pick<StageTarget, 'root' | 'assetId'>): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  await changeEdgeAsk(asset, tileset, (file) => {
    if (!file.asked) throw new Error('먼저 16조각을 요청해 주세요.')
    return { ...replacePixelFailure(file), asked: { ...file.asked, result: file.asked.base } }
  })
  return edgeAskView(asset, tileset, await readCandidates(asset))
}

function replacePixelFailure(file: TileEdgeAskFile): TileEdgeAskFile {
  const accepted = file.accepted
  if (accepted?.stopped?.step !== 'pixel' || !accepted.stopped.reason) return file
  // The failed candidate's confirmed design still uses its own shape until its replacement is confirmed.
  return { ...file, accepted: null, received: { ...file.received, [accepted.candidateId]: accepted.edge } }
}

/** 「결과 버리기」: the result is put away; the request stays (다시 요청 · 앱이 만든 모양으로 계속). */
export async function dropEdgeResult(target: Pick<StageTarget, 'root' | 'assetId'>, candidateId: string): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  await changeEdgeAsk(asset, tileset, (file) => {
    if (!file.asked) throw new Error('버릴 결과가 없습니다.')
    return { ...file, asked: { ...file.asked, result: null, dropped: [...new Set([...file.asked.dropped, candidateId])] } }
  })
  return edgeAskView(asset, tileset, await readCandidates(asset))
}

/**
 * W83 W2: 되돌리기 after 「막힌 조각 모두 모양대로 채우기」 (or one 채우기 · 픽셀로 고치기): the result goes back to `back`
 * and the 시안 the fixes made (`made`) are put away, as 결과 버리기 does. The app's own island is taken again as
 * 「앱이 만든 모양으로 계속」 does; an AI result comes back as a new 시안 of its picture, so a later result still follows it.
 */
export async function restoreEdgeResult(target: Pick<StageTarget, 'root' | 'assetId'>, back: string, made: readonly string[]): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  const file = await readEdgeAskFile(asset, tileset)
  const asked = file?.asked
  if (!file || !asked) throw new Error('되돌릴 결과가 없습니다.')
  const candidates = await readCandidates(asset)
  if (!made.length || edgeResult(file, candidates)?.candidateId !== made.at(-1)) throw new Error('결과가 그사이 바뀌어 되돌리지 않았습니다.')
  const before = candidates.find(({ id }) => id === back)
  if (!before || asked.dropped.includes(back)) throw new Error('되돌아갈 결과를 찾을 수 없습니다.')
  if (back !== asked.base) {
    const ctx = await stageContext({ ...target, stageId: DESIGN })
    const bytes = await asset.blobs.get({ hash: before.blob, ext: 'png' })
    await graphLock(asset, () => appendCandidates(ctx, [{ bytes, tool: 'human', fromCandidate: back, band: true, note: '고치기 전 결과로 되돌렸습니다', inputs: before.inputs ?? [] }]))
  }
  await changeEdgeAsk(asset, tileset, (now) => {
    if (!now.asked || now.asked.base !== asked.base) throw new Error('결과가 그사이 바뀌어 되돌리지 않았습니다.')
    return { ...now, asked: { ...now.asked, result: back === asked.base ? back : null, dropped: [...new Set([...now.asked.dropped, ...made])] } }
  })
  return edgeAskView(asset, tileset, await readCandidates(asset))
}

interface Fitted {
  file: TileEdgeAskFile
  shape: Rgba
  band: Uint8Array
  placed: Rgba
  restored: Uint8Array | null
  holes: Uint8Array | null
  allowed: Set<string>
  uses: number[] | null
  failed: string[]
  cleared: number
  from: 'ai' | 'app'
  inputs: InputRef[]
}

/** 02's fit of a result, as python `--edge-check` does it, with the request's shape. */
async function fitted(asset: AssetHandle, tileset: TilesetSettings, candidateId: string, options: PrepareStageOptions): Promise<Fitted> {
  const file = await readEdgeAskFile(asset, tileset)
  if (!file?.asked) throw new Error('먼저 16조각을 요청해 주세요.')
  const candidates = await readCandidates(asset)
  const candidate = candidates.find(({ id }) => id === candidateId)
  if (!candidate) throw new Error('검사할 결과를 찾을 수 없습니다.')
  const result = edgeResult(file, candidates)
  if (result?.candidateId !== candidateId) throw new Error('검사할 결과가 지금 결과와 다릅니다. 다시 열어 주세요.')
  const tile = await readTileRequest(asset)
  if (tile?.settings.kind !== 'tileset') throw new Error('타일셋이 아닙니다.')
  const inputs = candidate.inputs ?? []
  const edge = file.asked.edge
  const { defaults: { palette, maxColors } } = await readCharacterSpec(asset)
  const island = await composedIsland(asset.lib.root, tileset, inputs, undefined, edge, palette)
  if (!island) throw new Error('두 재질의 확정 그림을 읽지 못했습니다.')
  const python = options.pythonPath ?? 'python3'
  const probe = await checkPython(python)
  if (!probe.ok) throw new CodedError(probe.error, probe.code)
  const dir = await mkdtemp(join(tmpdir(), 'aixel-edge-check-'))
  try {
    // The same materials, island, band and palette as the pixel run after 받기 (runs.writeTileFitInputs), so the two agree.
    const { requiredColors, fixedPalette } = await writeTileFitInputs(dir, tileset, await tileMaterialPictures({ asset, inputs }), island, true, palette)
    await writeFile(join(dir, 'input.png'), await asset.blobs.get({ hash: candidate.blob, ext: 'png' }))
    await writeJsonAtomic(join(dir, 'input.json'), {
      palette: fixedPalette, requiredColors, maxColors, fit: tile.fit, kindSpec: tileStageSpec(tile.settings, edge), paletteAdditions: []
    })
    const { stdout } = await runProcess(python, ['-B', join(options.resourceRoot ?? process.cwd(), 'python', 'stage.py'), '--edge-check', dir], { timeout: 60_000 })
    const report = JSON.parse(stdout) as { ok: true; colors: string[]; cleared: number; checks: { id: string; ok: boolean; detail: string }[] } | { ok: false; message: string }
    if (!report.ok) throw new Error(report.message)
    const placed = decodePng(await readFile(join(dir, 'placed.png')))
    if (placed.width !== island.image.width || placed.height !== island.image.height) throw new Error('결과를 섬 크기로 맞추지 못했습니다.')
    const readMask = async (name: string): Promise<Uint8Array | null> => {
      const png = await readFile(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!png) return null
      const mask = decodePng(png)
      return Uint8Array.from({ length: placed.width * placed.height }, (_, i) => mask.data[i * 4] > 127 ? 1 : 0)
    }
    const [restored, holes] = await Promise.all([readMask('restored.png'), readMask('band-holes.png')])
    // 02's own palette: a colour it would refuse is 팔레트 밖 here too.
    const allowed = new Set(report.colors.map((c) => c.toLowerCase()))
    const testMap = hasTestMap(tileset) ? await readTestMapFile(asset) : null
    const uses = testMap && testMapInUse(testMap, tileset.view === 'quarter') ? testMapUses(testMap) : null
    // 빈 칸 and 팔레트 are counted per piece; a failing fit check of another kind (크기, 칸 맞춤 …) blocks as said.
    const failed = report.checks.filter(({ ok, id }) => !ok && id !== 'alpha' && id !== 'palette').map(({ detail }) => detail)
    return { file, shape: island.image, band: island.band, placed, restored, holes, allowed, uses, failed, cleared: report.cleared, from: result.from, inputs }
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
    throw detail ? new Error(detail, { cause: error }) : error
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function checkEdgeResult(target: Pick<StageTarget, 'root' | 'assetId'>, candidateId: string, options: PrepareStageOptions): Promise<EdgeCheckReport> {
  const { asset, tileset } = await tilesetFor(target)
  const fit = await fitted(asset, tileset, candidateId, options)
  const counts = edgeCheckCounts({ tileset, shape: fit.shape, band: fit.band, placed: fit.placed, restored: fit.restored, holes: fit.holes, allowed: fit.allowed, uses: fit.uses })
  const sum = (key: 'restored' | 'changed' | 'band') => counts.pieces.reduce((total, piece) => total + piece[key], 0)
  const changed = sum('changed'), band = sum('band')
  return {
    candidateId, from: fit.from,
    result: pngUrl(encodePng(fit.placed)), shape: pngUrl(encodePng(fit.shape)), width: fit.placed.width, height: fit.placed.height,
    pieces: counts.pieces.map(({ picture, sent, ...piece }) => ({ ...piece, picture: pngUrl(encodePng(picture)), sent: pngUrl(encodePng(sent)) })),
    pairs: counts.pairs, seamPixels: counts.seamPixels, restored: sum('restored'), cleared: fit.cleared, changed, band,
    manyChanged: band > 0 && changed / band > EDGE_MANY_CHANGED, fitProblems: fit.failed, palette: [...fit.allowed].sort(),
    places: tilesetIslandPieces(tileset).map(({ x, y, mask }) => ({ x, y, piece: mask ?? 0 }))
  }
}

/** A moved contour can enclose a hole where the app's shape was clear. Use the nearest painted shape pixel there. */
function holeFillPixel(shape: Rgba, pixel: number): number {
  const { width, height, data } = shape
  const x = pixel % width, y = Math.floor(pixel / width)
  for (let distance = 1; distance < width + height; distance++) {
    for (let row = Math.max(0, y - distance); row <= Math.min(height - 1, y + distance); row++) {
      const dx = distance - Math.abs(row - y)
      for (const col of [x - dx, x + dx]) {
        if (col < 0 || col >= width) continue
        const at = row * width + col
        if (data[at * 4 + 3] === 255) return at
      }
    }
  }
  return pixel
}


/**
 * 「어긋난 N픽셀을 모양대로 채우기」 (the piece's blocked pixels take the shape's) or 「픽셀로 고치기」 (pixels painted on
 * the piece, at every place it has on the island): a new 시안 from the checked result, which becomes the result.
 */
export async function fixEdgeResult(target: Pick<StageTarget, 'root' | 'assetId'>, candidateId: string, fix: EdgeFix, options: PrepareStageOptions): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  if (!Number.isInteger(fix.piece) || fix.piece < 0 || fix.piece > 15) throw new Error('고칠 조각을 다시 골라 주세요.')
  const fit = await fitted(asset, tileset, candidateId, options)
  const picture = { ...fit.placed, data: fit.placed.data.slice() }
  const width = picture.width
  let note: string
  if (fix.kind === 'fill') {
    const counts = edgeCheckCounts({ tileset, shape: fit.shape, band: fit.band, placed: fit.placed, restored: fit.restored, holes: fit.holes, allowed: fit.allowed, uses: fit.uses })
    const pixels = [...new Set(counts.fill.get(fix.piece) ?? [])]
    if (!pixels.length) throw new Error('이 조각에는 채울 픽셀이 없습니다.')
    for (const i of pixels) {
      const from = fit.holes?.[i] && fit.shape.data[i * 4 + 3] === 0 ? holeFillPixel(fit.shape, i) : i
      picture.data.set(fit.shape.data.subarray(from * 4, from * 4 + 4), i * 4)
    }
    note = `어긋난 ${pixels.length}픽셀을 모양대로 채웠습니다`
  } else {
    const size = tileset.tileSize
    const height = tileset.view === 'quarter' ? Math.ceil(size / 2) : size
    if (!fix.pixels.length || fix.pixels.some(({ x, y, color }) => !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= height ||
      !/^#[\da-f]{6}$/i.test(color) || !fit.allowed.has(color.toLowerCase()))) throw new Error('칠한 픽셀을 다시 확인해 주세요.')
    for (const { x: tx, y: ty, mask } of tilesetIslandPieces(tileset)) {
      if (mask !== fix.piece) continue
      for (const { x, y, color } of fix.pixels) {
        const rgb = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))
        picture.data.set([...rgb, 255], ((ty + y) * width + tx + x) * 4)
      }
    }
    note = `픽셀 ${fix.pixels.length}개를 고쳤습니다`
  }
  const ctx = await stageContext({ ...target, stageId: DESIGN })
  await graphLock(asset, () => appendCandidates(ctx, [{ bytes: encodePng(picture), tool: 'human', fromCandidate: candidateId, band: true, note, inputs: fit.inputs }]))
  await changeEdgeAsk(asset, tileset, (file) => file.asked ? { ...file, asked: { ...file.asked, result: null } } : file)
  return edgeAskView(asset, tileset, await readCandidates(asset))
}

const ACCEPT_STEPS: readonly EdgeAcceptStep[] = ['design', 'pixel', 'clean']

/**
 * 받기: 디자인 확정 → 픽셀 → 정리. The shape is kept as `accepted` before the first step so 02 follows it; a step that
 * fails is written to `accepted.stopped` and thrown, and the same call later goes on from that step (이어서 하기).
 */
export async function acceptEdgeResult(target: Pick<StageTarget, 'root' | 'assetId'>, candidateId: string, options: PrepareStageOptions,
  guard: () => void = () => {}, runStage?: EdgeStageRun): Promise<TileEdgeAskView> {
  const { asset, tileset } = await tilesetFor(target)
  const at = (stageId: string) => ({ ...target, stageId })
  return whileAccepting(asset, () => withStageLock(join(asset.dir, '.tileset-rebuild-lock'), async () => {
    guard()
    const file = await readEdgeAskFile(asset, tileset)
    const resuming = file?.accepted?.stopped && file.accepted.candidateId === candidateId ? file.accepted : null
    if (!resuming) {
      const result = file ? edgeResult(file, await readCandidates(asset)) : null
      if (!file?.asked || result?.candidateId !== candidateId) throw new Error('받을 결과가 지금 결과와 다릅니다. 다시 열어 주세요.')
    }
    const edge = resuming?.edge ?? file!.asked!.edge
    const first = resuming ? ACCEPT_STEPS.indexOf(resuming.stopped!.step) : 0
    const mark = (step: EdgeAcceptStep, reason: string) => changeEdgeAsk(asset, tileset, (now) => ({
      ...now, accepted: { edge, candidateId, stopped: { step, reason } }, received: { ...now.received, [candidateId]: edge }
    }))
    await mark(ACCEPT_STEPS[first], '')
    let step: EdgeAcceptStep = ACCEPT_STEPS[first]
    try {
      for (step of ACCEPT_STEPS.slice(first)) {
        guard()
        await mark(step, '')
        if (step === 'design') await confirmDesign(at(DESIGN), asset, candidateId)
        else await scriptStage(at(step === 'pixel' ? PIXEL : CLEAN), step === 'pixel' ? DESIGN : PIXEL, asset, options, guard, runStage)
      }
    } catch (error) {
      await mark(step, error instanceof Error ? error.message : String(error))
      throw error
    }
    await changeEdgeAsk(asset, tileset, (now) => ({ ...now, asked: null, accepted: { edge, candidateId, stopped: null } }))
  })).then(async () => edgeAskView(asset, tileset, await readCandidates(asset)))
}

/**
 * The app's runner for a 받기 step: starts the stage run, waits for it and takes its result, as a run started on the
 * stage screen (실행 기록, result.json). Throws the run's reason when it fails.
 */
export type EdgeStageRun = (request: RunStartRequest) => Promise<void>

async function confirmDesign(target: StageTarget, asset: AssetHandle, candidateId: string): Promise<void> {
  const design = new StageStore<PixelDocument>(asset, DESIGN)
  if ((await design.latestVersion())?.candidateId === candidateId) return
  await pickCandidate(target, candidateId)
  const draft = await design.readDraft()
  await confirmStage(target, documentHash(draft.document))
}

/**
 * 02 or 03 from the newest confirmed version of the stage before, run and accepted and confirmed (skipped when done).
 * In the app the runner runs it (`runStage`); without one (tests) it runs here in a folder it removes.
 */
async function scriptStage(target: StageTarget, from: string, asset: AssetHandle, options: PrepareStageOptions, guard: () => void,
  runStage?: EdgeStageRun): Promise<void> {
  const input = versionRef(asset, (await new StageStore<PixelDocument>(asset, from).latestVersion())!)
  const current = await new StageStore<PixelDocument>(asset, target.stageId).latestVersion()
  if (current?.inputs.some((ref) => hashJson(ref) === hashJson(input))) return
  let tilePalette: { base: string[]; additions: string[] } | undefined
  if (target.stageId === PIXEL) {
    const preview = await previewTilePalette(target, input.version, undefined, [], options)
    if (!('skipped' in preview)) tilePalette = { base: preview.palette, additions: [] }
  }
  const view = await openStage(target)
  const request: RunStartRequest = {
    target, worker: { type: 'app', job: 'script', name: view.def.label },
    task: { kind: 'redo', redo: { kind: 'restart', reason: null }, tilePalette },
    seenDraftHash: view.draft?.documentHash ?? null, inputVersion: input.version
  }
  if (runStage) {
    await runStage(request)
    guard()
    const { document } = await new StageStore<PixelDocument>(asset, target.stageId).readDraft()
    await confirmStage(target, documentHash(document))
    return
  }
  const prepared = await prepareStageRun(request, options)
  const dir = await mkdtemp(join(tmpdir(), 'aixel-edge-accept-'))
  try {
    const result = await runPixelStage(prepared, dir)
    await acceptPixelStage(prepared, result, randomUUID(), guard)
    guard()
    await confirmStage(target, documentHash(result.document))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
