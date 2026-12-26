/** W233 레이어: an AI takes the confirmed 손질 picture apart into layers that join to the very same picture. */
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isLayerLimbPart, layerNames, LAYERS_STAGE, MOST_LAYERS, REDRAW_COLORS, type LayerLimb, type LayerRedraw, type LayerSplitFailure } from '../../shared/characterLayers'
import { asArray, asRecord, asString } from '../../shared/json'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import type { EditChange } from '../edits'
import { drawOrder } from '../methods/pixel/grid'
import { layerListChanges } from '../methods/pixel/groupChanges'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import type { PixelDocument, PixelLayer } from '../methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { StageStore } from '../stage'
import { fill, lookCommand, readWords } from './drawCode'
import { body, changedCells, pixelDocument } from './pictures'
import { usedDesign } from './rigStageCli'
import { assertStageInputs, type PreparedStageRun } from './runs'
import { stillZoom, writeLook } from './stillDraw'

const FAILURE_FILE = 'split-failed.json'
/** Cells named one by one when asking for the repair. */
const TOLD_CELLS = 200

export interface SplitLayer { id: string; name: string; limb?: LayerLimb; image: Rgba; png: Buffer }
interface Measured { layers: SplitLayer[]; failure: Omit<LayerSplitFailure, 'runId'> | null; wrong: string[] }

function readLimb(value: unknown): LayerLimb | undefined {
  if (value == null) return undefined
  const { part, depth } = asRecord(value, 'limb')
  if (!isLayerLimbPart(part) || (depth !== 'near' && depth !== 'far')) throw new Error('limb의 part나 depth가 정한 값이 아닙니다')
  return { part, depth }
}

async function readLayers(folder: string, base: Rgba, names: string[] | null): Promise<SplitLayer[]> {
  const file = join(folder, 'out', 'layers.json')
  if (!await exists(file)) throw new Error('out/layers.json이 없습니다')
  const rows = asArray(await readJson(file), 'layers.json').map((value, i) => {
    const row = asRecord(value, `layers.json ${i + 1}번째`)
    const id = asString(row.id, 'id'), name = asString(row.name, 'name').trim()
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(id)) throw new Error(`id 「${id}」는 영어 소문자, 숫자, 밑줄로 지어야 합니다`)
    if (!name || name.length > 30) throw new Error(`${id}의 name은 1~30자여야 합니다`)
    return { id, name, limb: readLimb(row.limb) }
  })
  if (!rows.length || rows.length > MOST_LAYERS) throw new Error(`레이어는 1~${MOST_LAYERS}개여야 합니다`)
  if (new Set(rows.map(({ id }) => id)).size !== rows.length || new Set(rows.map(({ name }) => name)).size !== rows.length) throw new Error('layers.json에 같은 id나 name이 있습니다')
  if (names && (rows.length !== names.length || rows.some(({ name }) => !names.includes(name)))) throw new Error(`레이어 이름은 ${names.join(', ')}이어야 합니다`)
  return Promise.all(rows.map(async (row) => {
    const path = join(folder, 'out', `${row.id}.png`)
    if (!(await lstat(path).catch(() => null))?.isFile()) throw new Error(`out/${row.id}.png가 없습니다`)
    const image = decodePng(await readFile(path))
    if (image.width !== base.width || image.height !== base.height) throw new Error(`${row.name}의 크기가 ${image.width}×${image.height}입니다. ${base.width}×${base.height}이어야 합니다`)
    return { ...row, image, png: encodePng(image) }
  }))
}

/** What is wrong with the layers in `folder`, for the AI to mend and for the screen to mark. */
export async function measureLayers(folder: string, base: Rgba, names: string[] | null): Promise<Measured> {
  let layers: SplitLayer[]
  try {
    layers = await readLayers(folder, base, names)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { layers: [], failure: { cells: [], layers: [], newColors: 0, empty: [], reason }, wrong: [reason] }
  }
  const known = new Set<string>()
  for (let i = 0; i < base.width * base.height; i++) {
    const color = pixelAt(base, i % base.width, Math.floor(i / base.width))
    if (color) known.add(color)
  }
  const joined = blankImage(base.width, base.height)
  const owner = new Map<number, SplitLayer>()
  const strange = new Map<SplitLayer, Set<string>>()
  const empty: string[] = []
  for (const layer of layers) {
    let drawn = 0
    for (let i = 0; i < base.width * base.height; i++) {
      const color = pixelAt(layer.image, i % base.width, Math.floor(i / base.width))
      if (!color) continue
      drawn++
      if (!known.has(color)) strange.set(layer, (strange.get(layer) ?? new Set()).add(color))
      joined.data.set(layer.image.data.subarray(i * 4, i * 4 + 4), i * 4)
      owner.set(i, layer)
    }
    if (!drawn) empty.push(layer.name)
  }
  const cells = changedCells(base, joined).map(({ x, y }) => y * base.width + x)
  const newColors = new Set([...strange.values()].flatMap((colors) => [...colors])).size
  if (!cells.length && !newColors && !empty.length) return { layers, failure: null, wrong: [] }
  const told = cells.slice(0, TOLD_CELLS).map((i) => {
    const x = i % base.width, y = Math.floor(i / base.width)
    return `(${x},${y}) base ${pixelAt(base, x, y) ?? '빈칸'}, 지금 ${pixelAt(joined, x, y) ?? '빈칸'}${owner.has(i) ? ` · ${owner.get(i)!.name}` : ''}`
  })
  return {
    layers,
    failure: { cells, layers: [...new Set(cells.flatMap((i) => owner.get(i)?.name ?? []))], newColors, empty },
    wrong: [
      ...(cells.length ? [`합친 그림이 base.png와 다른 칸 ${cells.length}개${cells.length > TOLD_CELLS ? `(처음 ${TOLD_CELLS}개만 적음)` : ''}`, ...told] : []),
      ...[...strange].map(([{ name }, colors]) => `${name}에 base.png에 없는 색 ${[...colors].slice(0, 12).join(' ')}`),
      ...empty.map((name) => `${name} 레이어가 비어 있음`)
    ]
  }
}

const typedNames = ({ task }: PreparedStageRun): string[] | null => layerNames(task.kind === 'stage' ? task.layers?.names : undefined)

async function baseOf({ asset, baseDocument }: PreparedStageRun): Promise<{ document: PixelDocument; base: Rgba }> {
  if (!baseDocument) throw new Error('나눌 손질 그림이 없습니다')
  return { document: baseDocument, base: await body(asset, baseDocument) }
}

type Look = Pick<PreparedStageRun, 'resourceRoot' | 'worker'> & { pythonPath?: string }
interface SplitAsk {
  base: Rgba
  design?: Buffer | null
  /** The names the person typed: exactly these. */
  names: string[] | null
  /** Layers the same character already has elsewhere: the same part keeps its id and name. */
  known?: readonly { id: string; name: string }[]
}

const quoted = (command: string[]): string => command.map((word) => `"${word}"`).join(' ')
const codexSees = ({ worker }: Look, files: string[]): string[] | undefined => worker.type === 'cli' && worker.choice.tool === 'codex' ? files : undefined

/** The request that takes one picture apart: the 손질 picture, or one cut of a motion. */
export async function splitRequest(look: Look, folder: string, { base, design, names, known }: SplitAsk) {
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'base.png'), encodePng(base))
  const zoom = stillZoom(base)
  await writeLook(folder, 'base-big.png', base, zoom)
  if (design) await writeFile(join(folder, 'design.png'), design)
  const words = await readWords(look.resourceRoot, '05-layers.md')
  const command = lookCommand({ resourceRoot: look.resourceRoot, pythonPath: look.pythonPath ?? 'python3' }, folder, 'layer_look', look.worker)
  const prompt = fill(words['본문'], {
    width: String(base.width), height: String(base.height), zoom: String(zoom),
    design: design ? ' design.png는 이 캐릭터의 원래 시안입니다. 옷과 물건이 무엇인지 볼 때 씁니다.' : '',
    names: names ? fill(words['직접 적은 이름'], { list: names.map((name) => `- ${name}`).join('\n') })
      : known?.length ? fill(words['이미 쓰는 이름'], { list: known.map(({ id, name }) => `- ${id}: ${name}`).join('\n') }) : words['AI가 정함'],
    look: quoted(command)
  })
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true as const, write: true, command, images: codexSees(look, [join(folder, 'base-big.png')]),
    async followUp() {
      const { wrong } = await measureLayers(folder, base, names)
      return wrong.length ? fill(words['고쳐 나누기'], { wrong: wrong.map((line) => `- ${line}`).join('\n') }) : null
    }
  }
}

export async function prepareLayerSplit(prepared: PreparedStageRun, folder: string) {
  if (prepared.ctx.id !== LAYERS_STAGE) return null
  const redraw = redrawOf(prepared)
  if (redraw) return prepareLayerRedraw(prepared, folder, redraw)
  const { base } = await baseOf(prepared)
  return splitRequest(prepared, folder, { base, design: await usedDesign(prepared.asset, prepared.inputs[0]), names: typedNames(prepared) })
}

const redrawOf = ({ task }: PreparedStageRun): LayerRedraw | null => task.kind === 'stage' ? task.layerRedraw ?? null : null

export function redrawColors(image: Rgba, palette: readonly string[]): string[] {
  const added = new Set<string>()
  for (let i = 0; i < image.width * image.height; i++) {
    const color = pixelAt(image, i % image.width, Math.floor(i / image.width))
    if (color?.length === 7 && !palette.includes(color)) added.add(color)
  }
  return [...added]
}

/** One picture the AI drew for a layer, and what is wrong with it. */
export async function readRedrawn(path: string, label: string, { width, height }: { width: number; height: number }): Promise<{ image: Rgba | null; wrong: string[] }> {
  if (!(await lstat(path).catch(() => null))?.isFile()) return { image: null, wrong: [`${label}가 없음`] }
  const image = decodePng(await readFile(path))
  if (image.width !== width || image.height !== height) return { image: null, wrong: [`${label} 크기 ${image.width}×${image.height}(${width}×${height}이어야 함)`] }
  let drawn = 0, clear = 0
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i]) drawn++
    if (image.data[i] > 0 && image.data[i] < 255) clear++
  }
  return { image, wrong: [...(drawn ? [] : [`${label}가 비어 있음`]), ...(clear ? [`${label}에 반투명 칸 ${clear}개`] : [])] }
}

export const tooManyColors = (images: readonly Rgba[], palette: readonly string[]): string[] => {
  const added = new Set(images.flatMap((image) => redrawColors(image, palette))).size
  return added > REDRAW_COLORS ? [`더한 색 ${added}개(${REDRAW_COLORS}개까지)`] : []
}

/** The layers the AI was only shown: it joins its own on them, so a changed one means it looked at another picture. */
export async function changedLayerFiles(folder: string, layers: readonly { file: string; name: string; image: Rgba }[]): Promise<string[]> {
  const found = await Promise.all(layers.map(async ({ file, name, image }) => {
    const path = join(folder, 'layers', `${file}.png`)
    const now = (await lstat(path).catch(() => null))?.isFile() ? decodePng(await readFile(path)) : null
    const cells = now && now.width === image.width && now.height === image.height ? changedCells(image, now).length : null
    return cells === 0 ? [] : [`고치면 안 되는 「${name}」(layers/${file}.png)이 ${cells === null ? '없어지거나 크기가 바뀜' : `${cells}칸 바뀜`}`]
  }))
  return found.flat()
}

/** The document's layers as the files an AI redraws one of. A layer's own id may not be a file name: they are numbered. */
async function shownLayers(asset: AssetHandle, document: PixelDocument) {
  const frameId = document.frames[0].id
  return Promise.all(document.layers.filter((layer) => layer.kind === 'pixel' && layer.visible).map(async (layer, i) => ({
    id: layer.id, name: layer.name, locked: !!layer.locked, file: String(i + 1).padStart(2, '0'),
    image: await renderFrame({ ...document, layers: [layer], groups: undefined }, { blobs: asset.blobs }, frameId, BODY_KINDS)
  })))
}

async function measureRedraw(asset: AssetHandle, folder: string, document: PixelDocument, layerId: string): Promise<{ image: Rgba | null; wrong: string[] }> {
  const { image, wrong } = await readRedrawn(join(folder, 'out', 'layer.png'), 'out/layer.png', document)
  const others = (await shownLayers(asset, document)).filter(({ id }) => id !== layerId)
  return { image, wrong: [...wrong, ...(image ? tooManyColors([image], document.palette) : []), ...await changedLayerFiles(folder, others)] }
}

/** The document with one layer's picture in its first cut changed; every other layer is the very same. */
export function withLayerPicture(document: PixelDocument, layerId: string, image: BlobRef, colors: readonly string[]): PixelDocument {
  const frameId = document.frames[0].id
  return {
    ...document, palette: [...document.palette, ...colors.filter((color) => !document.palette.includes(color))],
    layers: document.layers.map((layer) => layer.id === layerId && layer.kind === 'pixel'
      ? { ...layer, cels: { ...layer.cels, [frameId]: { image, x: 0, y: 0, z: layer.cels[frameId]?.z ?? 0 } } } : layer)
  }
}

/** Takes the redrawn layer into the draft as it is now; refused when that layer itself was changed meanwhile. */
export function redrawnLayerChanges(now: PixelDocument, base: PixelDocument, ai: PixelDocument, layerId: string): EditChange[] {
  const frameId = base.frames[0].id
  const cel = (document: PixelDocument) => {
    const layer = document.layers.find(({ id }) => id === layerId)
    return layer?.kind === 'pixel' ? layer.cels[frameId] : undefined
  }
  const drawn = cel(ai)
  if (!drawn) throw new Error('다시 그린 레이어를 찾지 못했습니다.')
  if (JSON.stringify(cel(now)) !== JSON.stringify(cel(base))) throw new Error('요청한 뒤 이 레이어가 바뀌었습니다. 버리고 다시 요청해 주세요.')
  const next = withLayerPicture(now, layerId, drawn.image, ai.palette)
  return [...layerListChanges(now, next.layers), { type: 'value', path: ['palette'], before: [...now.palette], after: [...next.palette] }]
}

async function prepareLayerRedraw(prepared: PreparedStageRun, folder: string, { layerId, request }: LayerRedraw) {
  const { asset } = prepared
  const { document, base } = await baseOf(prepared)
  const shown = await shownLayers(asset, document)
  const picked = shown.find(({ id }) => id === layerId)
  if (!picked) throw new Error('다시 그릴 레이어가 없습니다.')
  if (picked.locked) throw new Error(`「${picked.name}」 레이어가 잠겨 있습니다.`)
  await mkdir(join(folder, 'layers'), { recursive: true })
  await writeFile(join(folder, 'base.png'), encodePng(base))
  await writeLook(folder, 'base-big.png', base, stillZoom(base))
  await writeJsonAtomic(join(folder, 'palette.json'), document.palette)
  for (const { file, image } of shown) await writeFile(join(folder, 'layers', `${file}.png`), encodePng(image))
  const rows = drawOrder(document, document.frames[0].id).flatMap((id) => shown.filter((layer) => layer.id === id))
    .map(({ id, file, name }) => ({ file, name, ...(id === layerId && { redraw: true }) }))
  await writeJsonAtomic(join(folder, 'layers', 'order.json'), [{ base: 'base.png', out: 'out/layer.png', rows }])
  const words = await readWords(prepared.resourceRoot, '05-layers.md')
  const command = lookCommand({ resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath ?? 'python3' }, folder, 'layer_swap_look', prepared.worker)
  const prompt = fill(words['한 장만'], {
    width: String(base.width), height: String(base.height), name: picked.name, file: picked.file, request: request.trim(),
    colors: String(REDRAW_COLORS), look: quoted(command)
  })
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true as const, write: true, command, images: codexSees(prepared, [join(folder, 'base-big.png')]),
    async followUp() {
      const { wrong } = await measureRedraw(asset, folder, document, layerId)
      return wrong.length ? fill(words['한 장 고치기'], { wrong: wrong.map((line) => `- ${line}`).join('\n') }) : null
    }
  }
}

const failurePath = (asset: AssetHandle): string => join(new StageStore(asset, LAYERS_STAGE).dir, FAILURE_FILE)

export async function readSplitFailure(asset: AssetHandle): Promise<LayerSplitFailure | null> {
  const path = failurePath(asset)
  return await exists(path) ? await readJson(path) as LayerSplitFailure : null
}

export function failureWords({ reason, cells, layers, newColors, empty }: Omit<LayerSplitFailure, 'runId'>): string {
  if (reason) return reason
  return [
    cells.length && `차이 ${cells.length}칸${layers.length ? ` · ${layers.join(', ')}` : ''}`,
    newColors && `새 색 ${newColors}개`, empty.length && `빈 레이어 ${empty.join(', ')}`
  ].filter(Boolean).join(' · ')
}

/** The layers as a new draft, or a refusal that leaves the draft as it was and keeps what was wrong. */
export async function completeLayerSplit(prepared: PreparedStageRun, folder: string, guard: () => void, runId = '', note?: (text: string) => void): Promise<PixelDocument | null> {
  if (prepared.ctx.id !== LAYERS_STAGE) return null
  guard()
  await assertStageInputs(prepared)
  const { asset } = prepared
  const { document, base } = await baseOf(prepared)
  const redraw = redrawOf(prepared)
  if (redraw) {
    const { image, wrong } = await measureRedraw(asset, folder, document, redraw.layerId)
    if (!image || wrong.length) throw new Error(`새로 그린 레이어를 받지 않았습니다. ${wrong.join(' · ')}`)
    guard()
    return withLayerPicture(document, redraw.layerId, await asset.blobs.put(encodePng(image), 'png'), redrawColors(image, document.palette))
  }
  const { layers, failure } = await measureLayers(folder, base, typedNames(prepared))
  guard()
  if (failure) {
    await mkdir(join(failurePath(asset), '..'), { recursive: true })
    await writeJsonAtomic(failurePath(asset), { runId, ...failure })
    throw new Error(`나눈 레이어를 받지 않았습니다. ${failureWords(failure)}`)
  }
  await rm(failurePath(asset), { force: true })
  const doc = pixelDocument(document.width, document.height, document.palette)
  const frameId = doc.frames[0].id
  doc.layers = await Promise.all(layers.map(async ({ id, name, limb, png }): Promise<PixelLayer> => ({
    id, name, visible: true, kind: 'pixel', ...(limb && { limb }), cels: { [frameId]: { image: await asset.blobs.put(png, 'png'), x: 0, y: 0, z: 0 } }
  })))
  note?.(`레이어 ${layers.length}장 검사 · 합친 그림과 손질 그림의 차이 0칸 · 새 색 0개 · 빈 레이어 0장`)
  return doc
}
