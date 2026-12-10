/**
 * M37b 레이어 소품 템플릿 관리 (`src/shared/propTemplates.ts`): 기본 템플릿과 「내가 만듦」을 한 목록 순서로 둡니다.
 *
 *   prop-templates/order.json   { order: string[] }
 *   prop-templates/names.json   { [기본 id]: 이름 }
 *   prop-templates/<id>.json    내가 만든 템플릿 하나
 */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { PROP_LAYERS_STAGE, propCanvas, type PropSettings } from '../shared/kinds'
import { emptiedLayers, layeredFromTemplate, TEMPLATE_LABELS, TEMPLATE_PROP_SETTINGS } from '../shared/layered/templates'
import { LAYERED_TEMPLATES, type LayeredDoc, type LoopLayer } from '../shared/layered/types'
import { parseLayered } from '../shared/layered/validate'
import type { PropTemplate, PropTemplateSettings } from '../shared/propTemplates'
import { openAsset } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { asRecord, asString } from './json'
import type { Library } from './library'
import type { PixelDocument } from './methods/pixel/document'
import { StageStore } from './stage'
import { withStageLock } from './stageLock'
import { readKindRequest } from './stages/kinds'

const BUILTIN = 'builtin-'
const OWN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
const BUILTINS = LAYERED_TEMPLATES.filter((template) => template !== 'empty')
type Builtin = (typeof BUILTINS)[number]

const dir = (lib: Library): string => join(lib.root, 'prop-templates')
const orderPath = (lib: Library): string => join(dir(lib), 'order.json')
const namesPath = (lib: Library): string => join(dir(lib), 'names.json')
const ownPath = (lib: Library, id: string): string => {
  if (id.startsWith(BUILTIN) || !OWN_ID.test(id)) throw new Error('템플릿 id가 올바르지 않습니다.')
  return join(dir(lib), `${id}.json`)
}

const builtinIds = (): string[] => BUILTINS.map((t) => `${BUILTIN}${t}`)
const builtinOf = (id: string): Builtin | null => BUILTINS.find((t) => `${BUILTIN}${t}` === id) ?? null

/** A canvas to lay the template's layers out on for the list (16 px tiles, quarter view). */
function listCanvas(settings: PropTemplateSettings): { width: number; height: number } {
  const prop: PropSettings = {
    footprint: { cols: settings.cols, rows: settings.rows }, tileSize: 16, heightAllowance: settings.heightAllowance,
    shadow: false, view: 'quarter', light: settings.light, exitFrame: false
  }
  return propCanvas(prop)
}

const baseRequest = (layers: LoopLayer[]): string => layers.find((layer) => layer.base)?.prompt ?? ''

function builtin(id: string, names: Record<string, string>): PropTemplate | null {
  const template = builtinOf(id)
  if (!template) return null
  const settings = structuredClone(TEMPLATE_PROP_SETTINGS[template])
  const { layers } = layeredFromTemplate(template, listCanvas(settings))
  return { id, name: names[id] ?? TEMPLATE_LABELS[template], builtin: true, template, settings, layers, baseRequest: baseRequest(layers) }
}

function parseSettings(value: unknown): PropTemplateSettings {
  const raw = asRecord(value, '템플릿 설정')
  const whole = (n: unknown, what: string): number => {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 8) throw new Error(`템플릿 설정 ${what}이 올바르지 않습니다.`)
    return n
  }
  const light = raw.light === null || raw.light === undefined ? null : asRecord(raw.light, '템플릿 빛')
  return {
    cols: whole(raw.cols, 'cols'), rows: whole(raw.rows, 'rows'), heightAllowance: whole(raw.heightAllowance, 'heightAllowance'),
    light: light ? { color: light.color === 'white' ? 'white' : 'warm', range: light.range === 'small' || light.range === 'large' ? light.range : 'medium' } : null
  }
}

/** Layers are read with the layer document's own checks, so a hand-edited file cannot slip a bad value into a new prop. */
function parseLayers(value: unknown, settings: PropTemplateSettings): LoopLayer[] {
  const doc: LayeredDoc = parseLayered({ version: 1, canvas: listCanvas(settings), layers: value })
  return emptiedLayers(doc.layers)
}

function parseOwn(value: unknown, id: string): PropTemplate {
  const raw = asRecord(value, '템플릿')
  const settings = parseSettings(raw.settings)
  const layers = parseLayers(raw.layers, settings)
  const shape: PropTemplate = {
    id, name: asString(raw.name, '템플릿 이름'), builtin: false, template: 'empty', settings, layers,
    baseRequest: typeof raw.baseRequest === 'string' ? raw.baseRequest : baseRequest(layers)
  }
  if (raw.from !== undefined) {
    const from = asRecord(raw.from, '템플릿 from')
    shape.from = { assetId: asString(from.assetId, 'from.assetId'), name: asString(from.name, 'from.name'), version: typeof from.version === 'number' ? from.version : null }
  }
  return shape
}

async function readOwn(lib: Library, id: string): Promise<PropTemplate | null> {
  const path = ownPath(lib, id)
  return (await exists(path)) ? parseOwn(await readJson(path), id) : null
}

async function readNames(lib: Library): Promise<Record<string, string>> {
  if (!(await exists(namesPath(lib)))) return {}
  const raw = asRecord(await readJson(namesPath(lib)), '템플릿 이름')
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => builtinOf(entry[0]) !== null && typeof entry[1] === 'string'))
}

async function ownIds(lib: Library): Promise<string[]> {
  if (!(await exists(dir(lib)))) return []
  return (await readdir(dir(lib))).filter((f) => f.endsWith('.json') && f !== 'order.json' && f !== 'names.json')
    .map((f) => f.slice(0, -5)).filter((id) => OWN_ID.test(id))
}

/** The saved order, with templates it misses added at the end and ids whose file is gone dropped. */
async function readOrder(lib: Library): Promise<string[]> {
  const own = await ownIds(lib)
  const known = new Set([...builtinIds(), ...own])
  const saved = (await exists(orderPath(lib))) ? asRecord(await readJson(orderPath(lib)), '템플릿 순서').order : []
  const order = (Array.isArray(saved) ? saved : []).filter((id): id is string => typeof id === 'string' && known.has(id))
  const seen = new Set(order)
  return [...new Set([...order, ...builtinIds().filter((id) => !seen.has(id)), ...own.sort().filter((id) => !seen.has(id))])]
}

export async function listPropTemplates(lib: Library): Promise<PropTemplate[]> {
  const names = await readNames(lib)
  const out: PropTemplate[] = []
  for (const id of await readOrder(lib)) {
    const shape = builtin(id, names) ?? await readOwn(lib, id).catch(() => null)
    if (shape) out.push(shape)
  }
  return out
}

function withTemplatesLock<T>(lib: Library, work: () => Promise<T>): Promise<T> {
  return mkdir(dir(lib), { recursive: true }).then(() => withStageLock(join(dir(lib), '.lock'), work))
}

function cleanName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('템플릿 이름을 적어 주세요.')
  if ([...trimmed].length > 40) throw new Error('템플릿 이름은 40자까지입니다.')
  return trimmed
}

async function newOwnId(lib: Library, layers: LoopLayer[]): Promise<string> {
  const base = `prop-${hashJson(layers).slice(0, 8)}`
  let id = base
  for (let n = 2; await exists(ownPath(lib, id)); n++) id = `${base}-${n}`
  return id
}

async function writeOwn(lib: Library, shape: PropTemplate): Promise<void> {
  const { id: _id, builtin: _builtin, template: _template, ...stored } = shape
  await writeJsonAtomic(ownPath(lib, shape.id), stored)
}

/** 레이어 편집 「템플릿으로 저장」: the prop's 레이어 편집 working copy (or newest version) without pictures, at the end. */
export async function savePropTemplateFrom(lib: Library, input: { assetId: string; name: string }): Promise<PropTemplate> {
  const name = cleanName(input.name)
  const asset = await openAsset(lib, input.assetId)
  const request = await readKindRequest(asset)
  if (!request?.layered || request.settings.kind !== 'prop') throw new Error('레이어로 만든 소품에서 저장해 주세요.')
  const store = new StageStore<PixelDocument>(asset, PROP_LAYERS_STAGE)
  const latest = await store.latestVersion()
  const doc = (await store.hasDraft() ? (await store.readDraft()).document : latest?.document)?.layered
  if (!doc) throw new Error('레이어 편집을 먼저 열어 주세요.')
  const { prop } = request.settings
  const settings: PropTemplateSettings = { cols: prop.footprint.cols, rows: prop.footprint.rows, heightAllowance: prop.heightAllowance, light: prop.light }
  const layers = emptiedLayers(doc.layers)
  return withTemplatesLock(lib, async () => {
    const shape: PropTemplate = {
      id: await newOwnId(lib, layers), name, builtin: false, template: 'empty', settings, layers,
      baseRequest: baseRequest(layers) || request.request, from: { assetId: input.assetId, version: latest?.version ?? null, name: asset.meta.name }
    }
    await writeOwn(lib, shape)
    const order = (await readOrder(lib)).filter((id) => id !== shape.id)
    await writeJsonAtomic(orderPath(lib), { order: [...order, shape.id] })
    return shape
  })
}

export async function renamePropTemplate(lib: Library, id: string, name: string): Promise<PropTemplate[]> {
  const clean = cleanName(name)
  await withTemplatesLock(lib, async () => {
    if (builtinOf(id)) {
      await writeJsonAtomic(namesPath(lib), { ...await readNames(lib), [id]: clean })
      return
    }
    const shape = await readOwn(lib, id)
    if (!shape) throw new Error('템플릿을 찾지 못했습니다.')
    await writeOwn(lib, { ...shape, name: clean })
  })
  return listPropTemplates(lib)
}

export async function movePropTemplate(lib: Library, id: string, by: -1 | 1): Promise<PropTemplate[]> {
  await withTemplatesLock(lib, async () => {
    const order = await readOrder(lib)
    const from = order.indexOf(id)
    if (from < 0) throw new Error('템플릿을 찾지 못했습니다.')
    const to = from + by
    if (to < 0 || to >= order.length) return
    ;[order[from], order[to]] = [order[to], order[from]]
    await writeJsonAtomic(orderPath(lib), { order })
  })
  return listPropTemplates(lib)
}

export async function removePropTemplate(lib: Library, id: string): Promise<PropTemplate[]> {
  if (builtinOf(id)) throw new Error('기본 템플릿은 지우지 못합니다. 이름은 바꿀 수 있습니다.')
  await withTemplatesLock(lib, async () => {
    await rm(ownPath(lib, id), { force: true })
    await writeJsonAtomic(orderPath(lib), { order: (await readOrder(lib)).filter((other) => other !== id) })
  })
  return listPropTemplates(lib)
}

/** 「기본 템플릿 되살리기」: built-in names and their places back to the start; my own keep their order after them. */
export async function restorePropTemplateDefaults(lib: Library): Promise<PropTemplate[]> {
  await withTemplatesLock(lib, async () => {
    await rm(namesPath(lib), { force: true })
    const own = (await readOrder(lib)).filter((id) => !builtinOf(id))
    await writeJsonAtomic(orderPath(lib), { order: [...builtinIds(), ...own] })
  })
  return listPropTemplates(lib)
}
