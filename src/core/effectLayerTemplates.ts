/** M38 이펙트 템플릿 (`src/shared/effectLayerTemplates.ts`): 기본 마법진, 폭발과 「내가 만듦」. */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { PROP_LAYERS_STAGE } from '../shared/kinds'
import type { EffectTemplate } from '../shared/effectLayerTemplates'
import {
  EFFECT_TEMPLATE_CANVAS, EFFECT_TEMPLATE_LABELS, EFFECT_TEMPLATE_REQUESTS, effectLayeredFromTemplate, emptiedLayers
} from '../shared/layered/templates'
import type { LoopLayer } from '../shared/layered/types'
import { layeredProblems, parseLayered } from '../shared/layered/validate'
import { openAsset } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { asRecord, asString } from '../shared/json'
import type { Library } from './library'
import type { PixelDocument } from './methods/pixel/document'
import { effectLayered } from './kinds/layeredStages'
import { StageStore } from './stage'
import { withStageLock } from './stageLock'
import { readKindRequest } from './stages/kinds'

const BUILTIN = 'builtin-'
const OWN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
const BUILTINS = ['magic-circle', 'explosion'] as const

const dir = (lib: Library): string => join(lib.root, 'effect-templates')
const orderPath = (lib: Library): string => join(dir(lib), 'order.json')
const ownPath = (lib: Library, id: string): string => {
  if (id.startsWith(BUILTIN) || !OWN_ID.test(id)) throw new Error('템플릿 id가 올바르지 않습니다.')
  return join(dir(lib), `${id}.json`)
}

function builtins(): EffectTemplate[] {
  return BUILTINS.map((template) => {
    const { canvas, anchor } = EFFECT_TEMPLATE_CANVAS[template]
    const { layers } = effectLayeredFromTemplate(template, canvas)
    return {
      id: `${BUILTIN}${template}`, name: EFFECT_TEMPLATE_LABELS[template], builtin: true, template, canvas: { ...canvas }, anchor: { ...anchor },
      layers, request: EFFECT_TEMPLATE_REQUESTS[template]
    }
  })
}

/** Read with the effect document's own checks, so a hand-edited file cannot slip a bad value into a new effect. */
function parseOwn(value: unknown, id: string): EffectTemplate {
  const raw = asRecord(value, '템플릿')
  const doc = parseLayered({ version: 1, canvas: raw.canvas, anchor: raw.anchor, layers: raw.layers })
  const problems = layeredProblems(doc, { kind: 'effect' })
  if (problems.length) throw new Error(problems[0])
  const shape: EffectTemplate = {
    id, name: asString(raw.name, '템플릿 이름'), builtin: false, template: 'empty', canvas: doc.canvas, anchor: doc.anchor ?? { x: 0, y: 0 },
    layers: emptiedLayers(doc.layers), request: typeof raw.request === 'string' ? raw.request : ''
  }
  if (raw.from !== undefined) {
    const from = asRecord(raw.from, '템플릿 from')
    shape.from = { assetId: asString(from.assetId, 'from.assetId'), name: asString(from.name, 'from.name'), version: typeof from.version === 'number' ? from.version : null }
  }
  return shape
}

async function ownIds(lib: Library): Promise<string[]> {
  if (!(await exists(dir(lib)))) return []
  const files = (await readdir(dir(lib))).filter((f) => f.endsWith('.json') && f !== 'order.json').map((f) => f.slice(0, -5)).filter((id) => OWN_ID.test(id))
  const saved = (await exists(orderPath(lib))) ? asRecord(await readJson(orderPath(lib)), '템플릿 순서').order : []
  const order = (Array.isArray(saved) ? saved : []).filter((id): id is string => typeof id === 'string' && files.includes(id))
  return [...new Set([...order, ...files.sort()])]
}

export async function listEffectTemplates(lib: Library): Promise<EffectTemplate[]> {
  const out = builtins()
  for (const id of await ownIds(lib)) {
    const shape = await readJson(ownPath(lib, id)).then((value) => parseOwn(value, id)).catch(() => null)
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

/** 레이어 편집 「템플릿으로 저장」: the effect's 레이어 편집 working copy (or newest version) without pictures, at the end. */
export async function saveEffectTemplateFrom(lib: Library, input: { assetId: string; name: string }): Promise<EffectTemplate> {
  const name = cleanName(input.name)
  const asset = await openAsset(lib, input.assetId)
  const request = await readKindRequest(asset)
  if (!request || !effectLayered(request)) throw new Error('레이어로 만든 이펙트에서 저장해 주세요.')
  const store = new StageStore<PixelDocument>(asset, PROP_LAYERS_STAGE)
  const latest = await store.latestVersion()
  const doc = (await store.hasDraft() ? (await store.readDraft()).document : latest?.document)?.layered
  if (!doc?.anchor) throw new Error('레이어 편집을 먼저 열어 주세요.')
  const layers: LoopLayer[] = emptiedLayers(doc.layers)
  return withTemplatesLock(lib, async () => {
    const base = `effect-${hashJson(layers).slice(0, 8)}`
    let id = base
    for (let n = 2; await exists(ownPath(lib, id)); n++) id = `${base}-${n}`
    const shape: EffectTemplate = {
      id, name, builtin: false, template: 'empty', canvas: { ...doc.canvas }, anchor: { ...doc.anchor! }, layers, request: request.request,
      from: { assetId: input.assetId, version: latest?.version ?? null, name: asset.meta.name }
    }
    const { id: _id, builtin: _builtin, template: _template, ...stored } = shape
    await writeJsonAtomic(ownPath(lib, id), stored)
    await writeJsonAtomic(orderPath(lib), { order: [...(await ownIds(lib)).filter((other) => other !== id), id] })
    return shape
  })
}

/** M45: my own template's name; a built-in one keeps the app's name. */
export async function renameEffectTemplate(lib: Library, id: string, name: string): Promise<EffectTemplate[]> {
  if (id.startsWith(BUILTIN)) throw new Error('기본 템플릿은 이름을 바꾸지 못합니다.')
  const clean = cleanName(name)
  await withTemplatesLock(lib, async () => {
    const path = ownPath(lib, id)
    if (!(await exists(path))) throw new Error('템플릿을 찾지 못했습니다.')
    await writeJsonAtomic(path, { ...asRecord(await readJson(path), '템플릿'), name: clean })
  })
  return listEffectTemplates(lib)
}

/** M45: one place up or down among my own templates; the built-in ones stay first. */
export async function moveEffectTemplate(lib: Library, id: string, by: -1 | 1): Promise<EffectTemplate[]> {
  if (id.startsWith(BUILTIN)) throw new Error('기본 템플릿은 순서를 바꾸지 못합니다.')
  await withTemplatesLock(lib, async () => {
    const order = await ownIds(lib)
    const from = order.indexOf(id)
    if (from < 0) throw new Error('템플릿을 찾지 못했습니다.')
    const to = from + by
    if (to < 0 || to >= order.length) return
    ;[order[from], order[to]] = [order[to], order[from]]
    await writeJsonAtomic(orderPath(lib), { order })
  })
  return listEffectTemplates(lib)
}

export async function removeEffectTemplate(lib: Library, id: string): Promise<EffectTemplate[]> {
  if (id.startsWith(BUILTIN)) throw new Error('기본 템플릿은 지우지 못합니다.')
  await withTemplatesLock(lib, async () => {
    await rm(ownPath(lib, id), { force: true })
    await writeJsonAtomic(orderPath(lib), { order: (await ownIds(lib)).filter((other) => other !== id) })
  })
  return listEffectTemplates(lib)
}
