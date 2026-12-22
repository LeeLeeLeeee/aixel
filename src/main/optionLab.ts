import { constants } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  changedSentences, LAB_EXAMPLES, labDifferences, type LabPair, type LabPicture, type LabPixels, type LabPixelSettings,
  type LabPixelView, type LabRequest, type LabRequestSettings, type LabRequestView
} from '../shared/optionLab'
import { runEffort, type RunChoice } from '../shared/runs'
import { NO_PROFILE_DEFAULTS } from '../shared/stages'
import { DEFAULT_PIXELIZATION_TOOL, pixelizationChoice } from '../shared/styles'
import { exists, readJson, writeJsonAtomic } from '../core/fsx'
import { sha256 } from '../core/hash'
import { createLibrary, libraryPaths, openLibrary, withScratchLibrary } from '../core/library'
import { finishImage } from '../core/methods/pixel/finishImage'
import { ditherEdits, ditherPairEdges } from '../core/methods/pixel/tools/dither'
import { readPalette } from '../core/palette'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../core/png'
import { createCharacter, DESIGN } from '../core/stages/character'
import { readLibraryDesign } from '../core/stages/libraryDesigns'
import { characterPictureInput, processPicture } from '../core/stages/picturePixels'
import { pngUrl } from '../core/stages/pictures'
import { parsePixelizationSize } from '../core/stages/pixelization'
import { prepareDesignRun, prepareStageRun, type PrepareStageOptions } from '../core/stages/runs'
import { pixelizationPrompt } from './picturePixels'

const GAME = 'option-lab'

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'aixel-option-lab-')))
  try {
    return await work(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Copies what a request reads. The real library is only read. */
async function copyInputs(from: string, to: string, { now, compare }: LabPair<LabRequestSettings>): Promise<void> {
  const copy = async (source: string, target: string): Promise<void> => {
    if (!(await exists(source))) return
    await cp(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE })
  }
  const paths = [libraryPaths.profiles, libraryPaths.palettes, (root: string) => join(root, 'game-choices')]
  for (const styleId of new Set([now, compare].map(({ styleRef }) => styleRef?.styleId))) {
    if (!styleId) continue
    if (/[/\\]|^\./.test(styleId)) throw new Error('화풍을 다시 골라 주세요.')
    await mkdir(libraryPaths.styles(to), { recursive: true })
    paths.push((root) => join(libraryPaths.styles(root), `${styleId}.json`), (root) => join(libraryPaths.styles(root), styleId))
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
async function designRequest(root: string, dir: string, words: string, settings: LabRequestSettings, options: PrepareStageOptions): Promise<LabRequest & { hashes: string }> {
  const { range, face, view, pose, mannequinReference, styleRef, palette, goal, count, tool } = settings
  const { asset } = await createCharacter(root, {
    name: '옵션 확인', request: words, gameId: await profileFor(root, settings), partRig: 'biped', goal, mannequin: goal === 'move',
    composition: { range, face, ...(range === 'full' ? {} : { view }) }, initialPose: pose, mannequinReference,
    styleRef, palette: palette === 'profile' ? undefined : palette
  })
  const defaults = options.runDefaults?.[tool]
  const choice: RunChoice = { tool, account: null, model: defaults?.model ?? null, effort: null }
  const prepared = await prepareStageRun({
    target: { root, assetId: asset.meta.assetId, stageId: DESIGN }, worker: { type: 'cli', choice },
    task: { kind: 'stage', design: { count } }, seenDraftHash: null
  }, options)
  await mkdir(dir, { recursive: true })
  const { images, prompt, notice } = await prepareDesignRun(prepared, dir)
  const saved = await readJson(join(dir, 'design.json')) as { references: { name: string; file: string }[] }
  const files = await Promise.all(images.map(async (file) => ({
    name: saved.references.find((ref) => ref.file === file)?.name ?? '', bytes: await readFile(file)
  })))
  return {
    tool, model: choice.model, effort: runEffort(choice), prompt: prompt.replaceAll(dir, '<실행 폴더>'), ...(notice && { notice }),
    images: files.map(({ name, bytes }) => ({ name, url: pngUrl(bytes) })), hashes: files.map(({ bytes }) => sha256(bytes)).join()
  }
}

function remembered<S, R>(work: (settings: S) => Promise<R>): (settings: S) => Promise<R> {
  const known = new Map<string, Promise<R>>()
  return (settings) => {
    const key = JSON.stringify(settings)
    const found = known.get(key) ?? work(settings)
    known.set(key, found)
    return found
  }
}

export function labRequests(root: string, words: string, pair: LabPair<LabRequestSettings>, options: PrepareStageOptions): Promise<LabRequestView> {
  return inTemp(async (temp) => {
    const scratch = join(temp, 'library')
    await createLibrary(scratch, '옵션 확인')
    await copyInputs(root, scratch, pair)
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
      const plain = ({ hashes: _, ...request }: typeof now): LabRequest => request
      return { now: plain(now), compare: plain(compare), effects }
    })
  })
}

async function labPicture(root: string, picture: LabPicture, resourceRoot: string): Promise<{ bytes: Uint8Array; name: string }> {
  if (picture.kind === 'design') {
    const { bytes, note } = await readLibraryDesign(root, picture.pick)
    return { bytes, name: note }
  }
  const example = LAB_EXAMPLES.find(({ id }) => id === picture.id)
  if (!example) throw new Error('예시 그림을 골라 주세요.')
  return { bytes: await readFile(join(resourceRoot, 'resources', 'examples', `${example.id}.png`)), name: example.name }
}

function changedCells(before: Rgba, after: Rgba): { cells: number; marks: Rgba } | null {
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

type DraftSettings = Pick<LabPixelSettings, 'size' | 'draftMethod' | 'palette'>
const draftSettings = ({ size, draftMethod, palette }: LabPixelSettings): DraftSettings => ({ size, draftMethod, palette })

/** A draft takes the app's script several seconds, so finished ones are kept while the app runs. */
const drafts = new Map<string, { image: Rgba; palette: string[] }>()
const DRAFTS_KEPT = 40
const DRAFTS_AT_ONCE = 4

export async function labPixels(root: string, picture: LabPicture, pair: LabPair<LabPixelSettings>, options: PrepareStageOptions, signal: AbortSignal): Promise<LabPixelView> {
  const lib = await openLibrary(root)
  const resourceRoot = options.resourceRoot ?? process.cwd()
  const source = await labPicture(root, picture, resourceRoot)
  return inTemp(async (temp) => {
    const path = join(temp, 'design.png')
    await writeFile(path, source.bytes)
    let runs = 0
    // 앱 초안: the part of 픽셀화 before the AI touches it up. `regions: []` asks no AI for the face and hands.
    const hash = sha256(source.bytes)
    const draft = remembered(async ({ size, draftMethod, palette }: DraftSettings) => {
      const key = JSON.stringify([root, hash, size, draftMethod, palette])
      const kept = drafts.get(key)
      if (kept) return kept
      const colors = palette && (await readPalette(lib, palette.paletteId, palette.version)).colors
      const input = characterPictureInput({
        size: parsePixelizationSize(size), source: { path, hash }, style: undefined, draftMethod, features: [],
        palette: colors ? { colors, revision: String(palette.version) } : { maxColors: NO_PROFILE_DEFAULTS.maxColors }
      })
      const output = await processPicture({ ...input, cuts: input.cuts.map((cut) => ({ ...cut, regions: [] })) }, {
        folder: join(temp, `run-${++runs}`), resourceRoot, pythonPath: options.pythonPath ?? 'python3', picture: async () => path
      }, signal, {
        locate: () => Promise.reject(new Error('옵션 확인에서는 AI를 부르지 않습니다.')),
        edit: () => Promise.reject(new Error('옵션 확인에서는 AI를 부르지 않습니다.'))
      })
      const [cut] = output.cuts
      if (!cut?.draft) throw new Error('픽셀화할 본체를 찾을 수 없습니다.')
      const made = { image: decodePng(await readFile(cut.draft)), palette: output.palette }
      drafts.set(key, made)
      const [oldest] = drafts.keys()
      if (drafts.size > DRAFTS_KEPT) drafts.delete(oldest)
      return made
    })
    const choice = pixelizationChoice(DEFAULT_PIXELIZATION_TOOL, options.runDefaults)
    const make = remembered(async (settings: LabPixelSettings) => {
      const { size, outline, dithering, edgeMidtones, finishOutline, shade, antialias } = settings
      const { image, palette } = await draft(draftSettings(settings))
      const mixed = mixColors(image, palette, settings)
      const finished = finishImage(mixed, palette, { outline: finishOutline, shade, antialias })
      const result: Rgba = { width: finished.width, height: finished.height, data: new Uint8Array(finished.data) }
      const { prompt } = await pixelizationPrompt(resourceRoot, size, palette, { outline, dithering, edgeMidtones }, [])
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
    const needed = [pair, ...alone].flatMap((sides) => [draftSettings(sides.now), draftSettings(sides.compare)])
    const distinct = [...new Map(needed.map((settings) => [JSON.stringify(settings), settings])).values()]
    for (let i = 0; i < distinct.length; i += DRAFTS_AT_ONCE) await Promise.all(distinct.slice(i, i + DRAFTS_AT_ONCE).map(draft))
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
  })
}
