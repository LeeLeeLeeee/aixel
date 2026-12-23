import { constants } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  changedSentences, LAB_EXAMPLES, labDifferences, type LabPair, type LabPicture, type LabPixels, type LabPixelSettings,
  type LabPixelView, type LabRequest, type LabRequestSettings, type LabRequestView
} from '../shared/optionLab'
import { runEffort, type RunChoice } from '../shared/runs'
import { DEFAULT_PIXELIZATION_TOOL, pixelizationChoice } from '../shared/styles'
import { exists, readJson, writeJsonAtomic } from '../core/fsx'
import { sha256 } from '../core/hash'
import { createLibrary, libraryPaths, withScratchLibrary } from '../core/library'
import { finishImage } from '../core/methods/pixel/finishImage'
import { ditherEdits, ditherPairEdges } from '../core/methods/pixel/tools/dither'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../core/png'
import { createCharacter, DESIGN } from '../core/stages/character'
import { readLibraryDesign } from '../core/stages/libraryDesigns'
import { gridPicture } from '../core/stages/gridPicture'
import { pngUrl } from '../core/stages/pictures'
import { prepareDesignRun, poseRunPrompt, prepareStageRun, type PrepareStageOptions } from '../core/stages/runs'
import { drawingStyle } from './picturePixels'

const GAME = 'option-lab'

export async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aixel-option-lab-')))
  try {
    return await work(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Copies what a request reads. The real library is only read. */
export async function copyInputs(from: string, to: string, styleIds: (string | undefined)[], assetIds: string[] = []): Promise<void> {
  const copy = async (source: string, target: string): Promise<void> => {
    if (!(await exists(source))) return
    await cp(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE })
  }
  const paths = [libraryPaths.profiles, libraryPaths.palettes, (root: string) => join(root, 'game-choices')]
  for (const styleId of new Set(styleIds)) {
    if (!styleId) continue
    if (/[/\\]|^\./.test(styleId)) throw new Error('화풍을 다시 골라 주세요.')
    await mkdir(libraryPaths.styles(to), { recursive: true })
    paths.push((root) => join(libraryPaths.styles(root), `${styleId}.json`), (root) => join(libraryPaths.styles(root), styleId))
  }
  for (const assetId of new Set(assetIds)) {
    if (!/^[\w-]+$/.test(assetId)) throw new Error('에셋을 다시 골라 주세요.')
    paths.push((root) => libraryPaths.asset(root, assetId))
  }
  for (const path of paths) await copy(path(from), path(to))
}

/** 시점 belongs to the game profile, so another one is a copy of that profile with its view changed. */
async function profileFor(root: string, { gameId, camera }: LabRequestSettings): Promise<string | null> {
  if (camera === 'profile') return gameId
  const base = gameId === null ? {
    schemaVersion: 1, version: 1, tileSize: null, palette: null, style: null, referenceHeight: null, characters: [], items: []
  } : await readJson(join(libraryPaths.profiles(root), `${gameId}.json`)) as object
  const id = `${GAME}-${gameId ?? 'none'}-${camera}`
  await writeJsonAtomic(join(libraryPaths.profiles(root), `${id}.json`), { ...base, gameId: id, view: camera === 'side' ? 'side' : 'top', camera })
  const choices = gameId === null ? null : libraryPaths.gameChoices(root, gameId)
  if (choices && await exists(choices)) await cp(choices, libraryPaths.gameChoices(root, id))
  return id
}

/** The request the app would send for a new character: the asset is really made, in a library thrown away afterwards. */
async function designRequest(root: string, dir: string, words: string, settings: LabRequestSettings, options: PrepareStageOptions): Promise<HashedRequest> {
  const { range, face, view, pose, mannequinReference, styleRef, palette, goal, count, tool } = settings
  const { asset } = await createCharacter(root, {
    name: '옵션 확인', request: words, gameId: await profileFor(root, settings), partRig: 'biped', goal, mannequin: goal === 'move',
    composition: { range, face, ...(range === 'full' ? {} : { view }) }, initialPose: pose, mannequinReference,
    styleRef, palette: palette === 'profile' ? undefined : palette
  })
  return firstRequest(root, asset.meta.assetId, dir, { count, tool }, options)
}

export type HashedRequest = LabRequest & { hashes: string }

/** `hashes` tells whether two requests send the same pictures. */
export function hashedRequest(choice: RunChoice, prompt: string, files: { name: string; bytes: Buffer }[], notice?: string): HashedRequest {
  return {
    tool: choice.tool, model: choice.model, effort: runEffort(choice), prompt, ...(notice && { notice }),
    images: files.map(({ name, bytes }) => ({ name, url: pngUrl(bytes) })), hashes: files.map(({ bytes }) => sha256(bytes)).join()
  }
}

export function labChoice(tool: RunChoice['tool'], options: PrepareStageOptions): RunChoice {
  return { tool, account: null, model: options.runDefaults?.[tool]?.model ?? null, effort: null }
}

/** The 시안 request of an asset just made. */
export async function firstRequest(root: string, assetId: string, dir: string, { count, tool }: { count: number; tool: RunChoice['tool'] }, options: PrepareStageOptions): Promise<HashedRequest> {
  const choice = labChoice(tool, options)
  const prepared = await prepareStageRun({
    target: { root, assetId, stageId: DESIGN }, worker: { type: 'cli', choice },
    task: { kind: 'stage', design: { count } }, seenDraftHash: null
  }, options)
  await mkdir(dir, { recursive: true })
  const { images, prompt, notice } = await prepareDesignRun(prepared, dir)
  const saved = await readJson(join(dir, 'design.json')) as { references: { name: string; file: string }[] }
  return hashedRequest(choice, prompt.replaceAll(dir, '<실행 폴더>'), await Promise.all(images.map(async (file) => ({
    name: saved.references.find((ref) => ref.file === file)?.name ?? '', bytes: await readFile(file)
  }))), notice)
}

export function remembered<S, R>(work: (settings: S) => Promise<R>): (settings: S) => Promise<R> {
  const known = new Map<string, Promise<R>>()
  return (settings) => {
    const key = JSON.stringify(settings)
    const found = known.get(key) ?? work(settings)
    known.set(key, found)
    return found
  }
}

export const plainRequest = ({ hashes: _, ...request }: HashedRequest): LabRequest => request

export async function labPoses(tool: RunChoice['tool'], words: LabPair<string>, options: PrepareStageOptions): Promise<LabPair<LabRequest>> {
  const ask = async (request: string): Promise<LabRequest> =>
    plainRequest(hashedRequest(labChoice(tool, options), await poseRunPrompt(options.resourceRoot ?? process.cwd(), request), []))
  return { now: await ask(words.now), compare: await ask(words.compare) }
}

export function labRequests(root: string, words: string, pair: LabPair<LabRequestSettings>, options: PrepareStageOptions): Promise<LabRequestView> {
  return inTemp(async (temp) => {
    const scratch = join(temp, 'library')
    await createLibrary(scratch, '옵션 확인')
    await copyInputs(root, scratch, [pair.now, pair.compare].map(({ styleRef }) => styleRef?.styleId))
    return withScratchLibrary(scratch, async () => {
      let runs = 0
      const ask = remembered((settings: LabRequestSettings) => designRequest(scratch, join(temp, `run-${++runs}`), words, settings, options))
      const now = await ask(pair.now)
      const compare = await ask(pair.compare)
      const effects: LabRequestView['effects'] = []
      for (const key of labDifferences(pair)) {
        // An option may only matter beside another one (보는 쪽 needs 상반신), so it is tried on both sides.
        const swaps = [[now, await ask({ ...pair.now, [key]: pair.compare[key] })], [compare, await ask({ ...pair.compare, [key]: pair.now[key] })]]
        effects.push({
          key, sentences: Math.max(...swaps.map(([a, b]) => changedSentences(a.prompt, b.prompt))),
          images: swaps.some(([a, b]) => a.hashes !== b.hashes),
          run: swaps.some(([a, b]) => a.tool !== b.tool || a.model !== b.model || a.effort !== b.effort)
        })
      }
      return { now: plainRequest(now), compare: plainRequest(compare), effects }
    })
  })
}

export async function labPicture(root: string, picture: LabPicture, resourceRoot: string): Promise<{ bytes: Uint8Array; name: string }> {
  if (picture.kind === 'design') {
    const { bytes, note } = await readLibraryDesign(root, picture.pick)
    return { bytes, name: note }
  }
  const example = LAB_EXAMPLES.find(({ id }) => id === picture.id)
  if (!example) throw new Error('예시 그림을 골라 주세요.')
  return { bytes: await readFile(join(resourceRoot, 'resources', 'examples', `${example.id}.png`)), name: example.name }
}

export function changedCells(before: Rgba, after: Rgba): { cells: number; marks: Rgba } | null {
  if (before.width !== after.width || before.height !== after.height) return null
  const marks = blankImage(before.width, before.height)
  let cells = 0
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      if (pixelAt(before, x, y) === pixelAt(after, x, y)) continue
      setPixel(marks, x, y, '#38bdf8')
      cells++
    }
  }
  return { cells, marks }
}

/** 두 색 섞기 over the whole picture, on the pair that touches most (the editor's first choice). */
function mixColors(image: Rgba, palette: string[], { mix, mixWidth }: LabPixelSettings): Rgba {
  if (mix === 'off') return image
  const { width, height } = image
  const grid = { width, height, cells: Array.from({ length: width * height }, (_, i) => pixelAt(image, i % width, Math.floor(i / width))) }
  const rect = { x: 0, y: 0, width, height }
  const [first] = ditherPairEdges(grid, rect, palette)
  if (!first) return image
  const mixed = { ...image, data: image.data.slice() }
  for (const { x, y, after } of ditherEdits(grid, rect, first.pair, mixWidth, mix)) if (after) setPixel(mixed, x, y, after)
  return mixed
}

/** W166: pictures are drawn at the game's size, so a bigger one is not looked at here. */
const GAME_PICTURE = 256

export async function labPixels(root: string, picture: LabPicture, pair: LabPair<LabPixelSettings>, options: PrepareStageOptions): Promise<LabPixelView> {
  const resourceRoot = options.resourceRoot ?? process.cwd()
  const source = await labPicture(root, picture, resourceRoot)
  const { width, height } = decodePng(Buffer.from(source.bytes))
  if (Math.max(width, height) > GAME_PICTURE) throw new Error(`${width}×${height}px 그림입니다. 게임 크기로 그린 그림을 골라 주세요.`)
  const { image, palette } = gridPicture(source.bytes, { canvas: { width, height }, palette: null, maxColors: 256, floor: null })
  const choice = pixelizationChoice(DEFAULT_PIXELIZATION_TOOL, options.runDefaults)
  const make = remembered(async (settings: LabPixelSettings) => {
    const { outline, dithering, edgeMidtones, finishOutline, shade, antialias } = settings
    const mixed = mixColors(image, palette, settings)
    const finished = finishImage(mixed, palette, { outline: finishOutline, shade, antialias })
    const result: Rgba = { width: finished.width, height: finished.height, data: new Uint8Array(finished.data) }
    const prompt = await drawingStyle(resourceRoot, { outline, dithering, edgeMidtones })
    const colors = new Set(Array.from({ length: result.width * result.height }, (_, i) => pixelAt(result, i % result.width, Math.floor(i / result.width))))
    colors.delete(null)
    const view: LabPixels = {
      url: pngUrl(encodePng(result)), width: result.width, height: result.height, colors: colors.size,
      mixed: changedCells(image, mixed)?.cells ?? 0, finished: changedCells(mixed, result)?.cells ?? 0,
      prompt, tool: choice.tool, model: choice.model, effort: choice.effort
    }
    return { image: result, view }
  })
  const alone = labDifferences(pair).map((key) => ({
    key, now: { ...pair.now, [key]: pair.compare[key] }, compare: { ...pair.compare, [key]: pair.now[key] }
  }))
  const now = await make(pair.now)
  const compare = await make(pair.compare)
  const effects: LabPixelView['effects'] = []
  for (const { key, ...sides } of alone) {
    const swaps = [[now, await make(sides.now)], [compare, await make(sides.compare)]]
    const cells = swaps.map(([a, b]) => changedCells(a.image, b.image)?.cells ?? null)
    effects.push({
      key, cells: cells.some((count) => count === null) ? null : cells[0] || cells[1],
      sentences: Math.max(...swaps.map(([a, b]) => changedSentences(a.view.prompt, b.view.prompt)))
    })
  }
  const changed = changedCells(now.image, compare.image)
  return {
    now: now.view, compare: compare.view, effects, source: pngUrl(source.bytes),
    changed: changed && { cells: changed.cells, url: pngUrl(encodePng(changed.marks)) }
  }
}
