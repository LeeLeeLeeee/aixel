import { mkdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { changedSentences, type LabKind, type LabKindEffect, type LabKindSettings, type LabKindView, type LabPair, type LabPicture, type LabSwap } from '../shared/optionLab'
import { EFFECT_FRAMES_STAGE, ITEM_FINISH_STAGE, KIND_BUNDLE_FILES, PROP_FINISH_STAGE } from '../shared/kinds'
import { isBoxWall, tilesetDrawsPack } from '../shared/tileKinds'
import type { AssetHandle } from '../core/asset'
import { prepareEffectWorkspace } from '../core/effectFrames'
import { prepareKindStageCli } from '../core/kinds/draw'
import { kindExporter } from '../core/kinds/export'
import { framePng } from '../core/kinds/run'
import { createLibrary, withScratchLibrary } from '../core/library'
import type { PixelDocument } from '../core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../core/png'
import { StageStore, type VersionFile } from '../core/stage'
import { DESIGN, PIXEL, stageContext, TOUCH } from '../core/stages/character'
import { readKindPixelization } from '../core/stages/kindPixelization'
import { createKindAsset, stageGraph } from '../core/stages/kinds'
import { pixelDocument, pngUrl } from '../core/stages/pictures'
import { gridFloor, gridPicture, gridPictureWhy } from '../core/stages/gridPicture'
import { prepareStageRun, runPixelStage, type PrepareStageOptions } from '../core/stages/runs'
import { ensureDesign, openStage, readCandidates } from '../core/stages/state'
import { wallRoomPreview } from '../core/stages/wallRoom'
import { changedCells, copyInputs, firstRequest, hashedRequest, inTemp, labChoice, labPicture, plainRequest, remembered, type HashedRequest } from './optionLab'

interface Work { root: string; dir: string; source: Uint8Array; options: PrepareStageOptions; signal: AbortSignal }
interface Made extends Omit<LabKind, 'request' | 'later'> { request: HashedRequest | null; later: (HashedRequest & { stage: string }) | null }

const APP_WORKER = { type: 'app', job: 'script', name: '옵션 확인' } as const

const pythonOf = ({ options }: Work): string => options.pythonPath ?? 'python3'
const resourcesOf = ({ options }: Work): string => options.resourceRoot ?? process.cwd()

function picture(name: string, bytes: Uint8Array): LabKind['pictures'][number] {
  const { width, height } = decodePng(Buffer.from(bytes))
  return { name, url: pngUrl(Buffer.from(bytes)), width, height }
}

/** Confirms a document in the throwaway library, so the app's next stage can start from it. */
async function confirmed(asset: AssetHandle, stageId: string, document: PixelDocument): Promise<VersionFile<PixelDocument>> {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  await stage.replaceDraft(document, 'human', draft?.origin ?? { inputs: [], startedFrom: null }, draft)
  return stage.commitVersion('human')
}

/** A block over the middle half of the canvas. */
function standIn({ width, height }: { width: number; height: number }, color = '#888888'): Buffer {
  const image = blankImage(width, height)
  for (let y = height >> 2; y < height - (height >> 2); y++) for (let x = width >> 2; x < width - (width >> 2); x++) setPixel(image, x, y, color)
  return encodePng(image)
}

/** What the app itself does after the 시안 of an item, a prop or an effect, on the example picture. */
async function afterDesign(work: Work, asset: AssetHandle, { settings, tool }: LabKindSettings): Promise<Pick<Made, 'later' | 'pictures' | 'values'>> {
  const { root, dir, source, options, signal } = work
  const kind = await readKindPixelization(asset)
  if (!kind) return { later: null, pictures: [], values: null }
  const { assetId } = asset.meta
  const target = (stageId: string) => ({ root, assetId, stageId })
  // The example goes on as it is when it is at the game's size; a plain block stands in for a bigger one.
  const { canvas, palette: fixed, maxColors } = kind.defaults
  const place = { canvas, palette: fixed, maxColors, floor: gridFloor(asset.meta, canvas) }
  const fits = !gridPictureWhy(source, place)
  const { bytes, image: { width, height }, palette } = gridPicture(fits ? source : standIn(canvas, fixed?.[0]), place)
  const pictures = fits ? [picture('예시 그림', bytes)] : []
  const document = pixelDocument(width, height, palette, await asset.blobs.put(bytes, 'png'))
  await confirmed(asset, settings.kind === 'effect' ? PIXEL : TOUCH, document)
  if (settings.kind === 'prop') {
    const prepared = await prepareStageRun({ target: target(PROP_FINISH_STAGE), worker: APP_WORKER, task: { kind: 'stage' }, seenDraftHash: null }, options)
    const { document: finished, kind: artifacts } = await runPixelStage(prepared, join(dir, 'finish'), { pythonPath: pythonOf(work), signal })
    const review = artifacts?.review.find(({ label }) => label.startsWith('4배'))
    if (review) pictures.push(picture('마무리 · 기준점과 영역', await asset.blobs.get(review.blob)))
    const files = (await kindExporter(asset, options)?.(asset, await confirmed(asset, PROP_FINISH_STAGE, finished)))?.files
    const json = files?.find(({ path }) => path === KIND_BUNDLE_FILES.prop.json)
    return { later: null, pictures, values: json ? Buffer.from(json.bytes).toString('utf8') : null }
  }
  const stageId = settings.kind === 'effect' ? EFFECT_FRAMES_STAGE : ITEM_FINISH_STAGE
  const drawsLater = settings.kind === 'effect' ? settings.effect.frameCount > 1 : settings.kind === 'item' && settings.item.held
  if (!drawsLater) return { later: null, pictures, values: null }
  const choice = labChoice(tool, options)
  const open = settings.kind === 'effect' ? prepareEffectWorkspace : openStage
  const { draft: started } = await open(target(stageId))
  const prepared = await prepareStageRun({
    target: target(stageId), worker: { type: 'cli', choice }, task: { kind: 'stage' }, seenDraftHash: started?.documentHash ?? null
  }, options)
  const folder = join(dir, 'later')
  await mkdir(folder, { recursive: true })
  const asked = await prepareKindStageCli(prepared, folder)
  const images = asked && 'images' in asked ? asked.images ?? [] : []
  const prompt = (asked?.prompt ?? prepared.prompt).replaceAll(folder, '<실행 폴더>').replaceAll(root, '<라이브러리>').replaceAll(assetId, '<에셋>')
  const request = hashedRequest(choice, prompt, await Promise.all(images.map(async (file) => ({ name: basename(file), bytes: await readFile(file) }))))
  return { later: { ...request, stage: prepared.ctx.def.label }, pictures, values: null }
}

/** The first 시안 the app makes from confirmed assets, and for a 「상자 안」 wall the pieces composed from it. */
async function appPictures(work: Work, asset: AssetHandle, { settings }: LabKindSettings): Promise<LabKind['pictures']> {
  const { root, dir, options, signal } = work
  const { assetId } = asset.meta
  await ensureDesign(await stageContext({ root, assetId, stageId: DESIGN }))
  const [first] = await readCandidates(asset)
  if (!first) return []
  const start = picture('앱이 만든 첫 시안', await asset.blobs.get({ hash: first.blob, ext: 'png' }))
  if (settings.kind !== 'wall' || !isBoxWall(settings.wall)) return [start]
  await new StageStore<PixelDocument>(asset, DESIGN).commitVersion('human')
  const prepared = await prepareStageRun({ target: { root, assetId, stageId: PIXEL }, worker: APP_WORKER, task: { kind: 'stage' }, seenDraftHash: null }, options)
  const { document } = await runPixelStage(prepared, join(dir, 'pixel'), { pythonPath: pythonOf(work), signal })
  const room = await wallRoomPreview(asset, settings, document, { resourceRoot: resourcesOf(work), pythonPath: pythonOf(work), signal })
  return [
    picture('벽 조각', await framePng(asset, document)),
    ...(room ? [picture('견본 방', Buffer.from(room.slice(room.indexOf(',') + 1), 'base64'))] : [])
  ]
}

async function makeKind(work: Work, wanted: LabKindSettings): Promise<Made> {
  const { root, dir, options } = work
  const { request, gameId, styleRef, palette, settings, assetInputs, appStart, nativeTiles } = wanted
  const { asset, defaults } = await createKindAsset({
    root, name: '옵션 확인', request, gameId, settings, assetInputs, nativeTiles, styleRef, palette: palette === 'profile' ? undefined : palette
  })
  const stages = (await stageGraph(asset)).stages.map(({ label }) => label)
  const { canvas } = defaults
  if (appStart) {
    const aiTile = nativeTiles && settings.kind === 'tileset' && tilesetDrawsPack(settings.tileset)
    return { request: null, later: null, stages, canvas, pictures: aiTile ? [] : await appPictures(work, asset, wanted), values: null }
  }
  return { request: await firstRequest(root, asset.meta.assetId, join(dir, 'design'), wanted, options), stages, canvas, ...await afterDesign(work, asset, wanted) }
}

const cellsBetween = (a: Made, b: Made): { cells: number; url: string } | null => {
  const [before, after] = [a, b].map(({ pictures: [first] }) => first && decodePng(Buffer.from(first.url.slice(first.url.indexOf(',') + 1), 'base64')))
  const changed = before && after ? changedCells(before, after) : null
  return changed && { cells: changed.cells, url: pngUrl(encodePng(changed.marks)) }
}

function effectOf(key: string, swaps: [Made, Made][]): LabKindEffect {
  const some = (differs: (a: Made, b: Made) => boolean): boolean => swaps.some(([a, b]) => differs(a, b))
  const most = (count: (a: Made, b: Made) => number): number => Math.max(0, ...swaps.map(([a, b]) => count(a, b)))
  const asked = swaps.filter(([a, b]) => a.request && b.request)
  const later = swaps.flatMap((pair) => pair).find((made) => made.later)?.later
  const sentences = most((a, b) => changedSentences(a.later?.prompt ?? '', b.later?.prompt ?? ''))
  const images = some((a, b) => a.later?.hashes !== b.later?.hashes)
  return {
    key, alone: swaps.length > 0,
    sentences: Math.max(0, ...asked.map(([a, b]) => changedSentences(a.request!.prompt, b.request!.prompt))),
    images: asked.some(([a, b]) => a.request!.hashes !== b.request!.hashes),
    run: asked.some(([a, b]) => a.request!.tool !== b.request!.tool || a.request!.model !== b.request!.model),
    start: some((a, b) => !a.request !== !b.request),
    stages: some((a, b) => a.stages.join() !== b.stages.join()),
    canvas: some((a, b) => a.canvas.width !== b.canvas.width || a.canvas.height !== b.canvas.height),
    cells: most((a, b) => cellsBetween(a, b)?.cells ?? 0),
    pictures: some((a, b) => a.pictures.map(({ url }) => url).join() !== b.pictures.map(({ url }) => url).join()),
    later: later && (sentences || images) ? { stage: later.stage, sentences, images } : null,
    values: some((a, b) => a.values !== b.values)
  }
}

const plain = ({ request, later, ...made }: Made): LabKind => ({
  ...made, request: request && plainRequest(request), later: later && { ...plainRequest(later), stage: later.stage }
})

/** Assets a request reads besides its own: materials, the 들 캐릭터, a sample room's character and floor. */
function usedAssets({ settings, assetInputs }: LabKindSettings): string[] {
  const wall = settings.kind === 'wall' ? settings.wall : null
  const named = [settings.kind === 'item' ? settings.item.madeFor : null, wall?.actor, wall && isBoxWall(wall) ? wall.floor : null]
  return [...assetInputs.map(({ assetId }) => assetId), ...named.filter((id) => !!id)] as string[]
}

export async function labKinds(root: string, from: LabPicture, pair: LabPair<LabKindSettings>, swaps: LabSwap[], options: PrepareStageOptions, signal: AbortSignal): Promise<LabKindView> {
  const source = await labPicture(root, from, options.resourceRoot ?? process.cwd())
  return inTemp(async (temp) => {
    const scratch = join(temp, 'library')
    await createLibrary(scratch, '옵션 확인')
    const all = [pair.now, pair.compare, ...swaps.flatMap(({ now, compare }) => [now, compare])].filter((settings) => settings !== null)
    await copyInputs(root, scratch, all.map(({ styleRef }) => styleRef?.styleId), all.flatMap(usedAssets))
    return withScratchLibrary(scratch, async () => {
      let runs = 0
      const make = remembered((settings: LabKindSettings) =>
        makeKind({ root: scratch, dir: join(temp, `run-${++runs}`), source: source.bytes, options, signal }, settings))
      const [now, compare] = await Promise.all([make(pair.now), make(pair.compare)])
      const effects: LabKindEffect[] = []
      for (const swap of swaps) {
        signal.throwIfAborted()
        // A value may not be possible beside the other side's options; that side is then left out.
        const made = await Promise.all(([[now, swap.now], [compare, swap.compare]] as const).map(async ([side, settings]): Promise<[Made, Made][]> =>
          settings ? make(settings).then((other) => [[side, other]], () => []) : []))
        effects.push(effectOf(swap.key, made.flat()))
      }
      const drawn = [now, compare].some(({ request }) => request) && now.pictures.length > 0
      return { now: plain(now), compare: plain(compare), effects, source: drawn ? pngUrl(Buffer.from(source.bytes)) : null, changed: cellsBetween(now, compare) }
    })
  })
}
