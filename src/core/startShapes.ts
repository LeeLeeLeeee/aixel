/**
 * M33c 시작 모양 관리(`src/shared/startShapes.ts`): 기본 7종과 「내가 만듦」을 한 목록 순서로 둡니다.
 *
 *   start-shapes/order.json   { order: string[] }
 *   start-shapes/<id>.json    내가 만든 시작 모양 하나
 */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { newEffectLayer, START_SHAPES, STYLE_LABEL, TEMPLATES } from '../shared/effects/params'
import type { EffectLayer } from '../shared/effects/types'
import { parseEffect } from '../shared/effects/validate'
import type { StartShape } from '../shared/startShapes'
import { openAsset } from './asset'
import { effectMethodOf, latestEffectVersion, readValueDraft } from './effectAssets'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asRecord, asString } from '../shared/json'
import type { Library } from './library'
import { documentHash } from './stage'
import { withStageLock } from './stageLock'

const BUILTIN = 'builtin-'
const OWN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/

const dir = (lib: Library): string => join(lib.root, 'start-shapes')
const orderPath = (lib: Library): string => join(dir(lib), 'order.json')
const shapePath = (lib: Library, id: string): string => {
  if (id.startsWith(BUILTIN) || !OWN_ID.test(id)) throw new Error('시작 모양 id가 올바르지 않습니다.')
  return join(dir(lib), `${id}.json`)
}

const builtinIds = (): string[] => START_SHAPES.map((style) => `${BUILTIN}${style}`)

function builtin(id: string): StartShape | null {
  const style = START_SHAPES.find((s) => `${BUILTIN}${s}` === id)
  if (!style) return null
  return { id, name: STYLE_LABEL[style], builtin: true, layers: [newEffectLayer('layer-1', TEMPLATES[style])] }
}

/** Layers are read with the effect file's own checks, so a hand-edited file cannot slip a bad value into a new effect. */
function parseLayers(value: unknown): EffectLayer[] {
  const parsed = parseEffect({ version: 2, id: 'start-shape', name: '시작 모양', description: '', layers: value })
  if (!parsed.ok) throw new Error(`시작 모양 층을 읽지 못했습니다: ${parsed.problems[0]}`)
  return parsed.value.layers
}

function parseOwn(value: unknown, id: string): StartShape {
  const raw = asRecord(value, '시작 모양')
  const shape: StartShape = { id, name: asString(raw.name, '시작 모양 이름'), builtin: false, layers: parseLayers(raw.layers) }
  if (raw.from !== undefined) {
    const from = asRecord(raw.from, '시작 모양 from')
    shape.from = { assetId: asString(from.assetId, 'from.assetId'), name: asString(from.name, 'from.name'), version: typeof from.version === 'number' ? from.version : null }
  }
  if (typeof raw.copiedFrom === 'string') shape.copiedFrom = raw.copiedFrom
  return shape
}

async function readOwn(lib: Library, id: string): Promise<StartShape | null> {
  const path = shapePath(lib, id)
  return (await exists(path)) ? parseOwn(await readJson(path), id) : null
}

export async function readStartShape(lib: Library, id: string): Promise<StartShape> {
  const shape = builtin(id) ?? await readOwn(lib, id)
  if (!shape) throw new Error('시작 모양을 찾지 못했습니다.')
  return shape
}

/** The saved order, with shapes it misses added at the end and ids whose file is gone dropped. */
async function readOrder(lib: Library): Promise<string[]> {
  const own = (await exists(dir(lib))) ? (await readdir(dir(lib))).filter((f) => f.endsWith('.json') && f !== 'order.json').map((f) => f.slice(0, -5)).filter((id) => OWN_ID.test(id)) : []
  const known = new Set([...builtinIds(), ...own])
  const saved = (await exists(orderPath(lib))) ? (asRecord(await readJson(orderPath(lib)), '시작 모양 순서').order as unknown[]) : []
  const order = (Array.isArray(saved) ? saved : []).filter((id): id is string => typeof id === 'string' && known.has(id))
  const seen = new Set(order)
  return [...new Set([...order, ...builtinIds().filter((id) => !seen.has(id)), ...own.sort().filter((id) => !seen.has(id))])]
}

export async function listStartShapes(lib: Library): Promise<StartShape[]> {
  const out: StartShape[] = []
  for (const id of await readOrder(lib)) {
    const shape = builtin(id) ?? await readOwn(lib, id).catch(() => null)
    if (shape) out.push(shape)
  }
  return out
}

function withShapesLock<T>(lib: Library, work: () => Promise<T>): Promise<T> {
  return mkdir(dir(lib), { recursive: true }).then(() => withStageLock(join(dir(lib), '.lock'), work))
}

function cleanName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('시작 모양 이름을 적어 주세요.')
  if ([...trimmed].length > 40) throw new Error('시작 모양 이름은 40자까지입니다.')
  return trimmed
}

async function newOwnId(lib: Library, layers: EffectLayer[]): Promise<string> {
  const base = `shape-${documentHash(layers).slice(0, 8)}`
  let id = base
  for (let n = 2; await exists(shapePath(lib, id)); n++) id = `${base}-${n}`
  return id
}

async function writeOwn(lib: Library, shape: StartShape): Promise<void> {
  const { id: _id, builtin: _builtin, ...stored } = shape
  await writeJsonAtomic(shapePath(lib, shape.id), stored)
}

/** Inserts `id` after `after` (or at the end) and saves the order. */
async function placeInOrder(lib: Library, id: string, after: string | null): Promise<void> {
  const order = (await readOrder(lib)).filter((other) => other !== id)
  const at = after === null ? order.length : order.indexOf(after) + 1
  order.splice(at, 0, id)
  await writeJsonAtomic(orderPath(lib), { order })
}

/** 값 편집기 「시작 모양으로 저장」: the effect's working copy without hidden layers, at the end of the list. */
export async function saveStartShapeFrom(lib: Library, input: { assetId: string; name: string }): Promise<StartShape> {
  const name = cleanName(input.name)
  const asset = await openAsset(lib, input.assetId)
  if (effectMethodOf(asset.meta) !== 'values') throw new Error('값으로 만든 이펙트에서 저장해 주세요.')
  const doc = await readValueDraft(asset)
  const layers = doc.layers.filter((layer) => !layer.hidden)
  if (!layers.length) throw new Error('보이는 층이 없어 시작 모양으로 저장할 수 없습니다.')
  const latest = await latestEffectVersion(asset)
  return withShapesLock(lib, async () => {
    const shape: StartShape = { id: await newOwnId(lib, layers), name, builtin: false, layers, from: { assetId: input.assetId, version: latest, name: asset.meta.name } }
    await writeOwn(lib, shape)
    await placeInOrder(lib, shape.id, null)
    return shape
  })
}

export async function renameStartShape(lib: Library, id: string, name: string): Promise<StartShape[]> {
  if (builtin(id)) throw new Error('기본 시작 모양은 이름을 바꾸지 못합니다. 복제해서 고쳐 주세요.')
  await withShapesLock(lib, async () => {
    const shape = await readOwn(lib, id)
    if (!shape) throw new Error('시작 모양을 찾지 못했습니다.')
    await writeOwn(lib, { ...shape, name: cleanName(name) })
  })
  return listStartShapes(lib)
}

export async function moveStartShape(lib: Library, id: string, by: -1 | 1): Promise<StartShape[]> {
  await withShapesLock(lib, async () => {
    const order = await readOrder(lib)
    const from = order.indexOf(id)
    if (from < 0) throw new Error('시작 모양을 찾지 못했습니다.')
    const to = from + by
    if (to < 0 || to >= order.length) return
    ;[order[from], order[to]] = [order[to], order[from]]
    await writeJsonAtomic(orderPath(lib), { order })
  })
  return listStartShapes(lib)
}

export async function duplicateStartShape(lib: Library, id: string): Promise<{ list: StartShape[]; id: string }> {
  const made = await withShapesLock(lib, async () => {
    const source = await readStartShape(lib, id)
    const copy: StartShape = {
      id: await newOwnId(lib, source.layers), name: `${source.name} 복제`, builtin: false, layers: structuredClone(source.layers),
      copiedFrom: source.name, ...(source.from ? { from: source.from } : {})
    }
    await writeOwn(lib, copy)
    await placeInOrder(lib, copy.id, id)
    return copy.id
  })
  return { list: await listStartShapes(lib), id: made }
}

export async function removeStartShape(lib: Library, id: string): Promise<StartShape[]> {
  if (builtin(id)) throw new Error('기본 시작 모양은 지우지 못합니다.')
  await withShapesLock(lib, async () => {
    await rm(shapePath(lib, id), { force: true })
    await writeJsonAtomic(orderPath(lib), { order: (await readOrder(lib)).filter((other) => other !== id) })
  })
  return listStartShapes(lib)
}
