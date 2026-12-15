import { join } from 'node:path'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../../shared/effects/editor'
import { newEffectLayer, TEMPLATES, type StartShape } from '../../../shared/effects/params'
import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import { effectPaletteProblems, resolveEffectColor } from '../../../shared/effects/validate'
import type { AssetPaletteSnapshot } from '../../../shared/palettes'
import type { StageDef } from '../../../shared/stages'
import { createAsset, type AssetHandle, type AssetMeta } from '../../asset'
import type { BlobStore } from '../../blobs'
import { writeJsonAtomic } from '../../fsx'
import { asRecord } from '../../json'
import type { Library } from '../../library'
import type { DrawingMethod } from '../../method'
import { readAssetPalette } from '../../palette'
import type { GameProfile } from '../../profile'
import { documentHash, StageStore } from '../../stage'
import { exportEffectValues } from './export'
import { effectPreviewPng } from './preview'
import { parseValueEffectDocument as parseDocument } from './touchDocument'

const stages: StageDef[] = [{
  id: EFFECT_VALUES_STAGE, label: '값 맞추기', runner: 'human',
  inputs: [], candidates: false, editable: true, branch: 'base', autoNext: null
}]

export interface CreateEffectValuesInput {
  name: string
  description?: string
  profile?: GameProfile | null
  palette?: AssetPaletteSnapshot | null
  startShape?: StartShape
  document?: Pick<EffectFile, 'layers'> & Partial<Omit<EffectFile, 'layers'>>
  variantOf?: AssetMeta['variantOf']
  touchReferenceBlobs?: BlobStore
}

export async function createEffectValues(lib: Library, input: CreateEffectValuesInput): Promise<AssetHandle> {
  const { profile = null, palette = null } = input
  const name = input.name.trim()
  return createAsset(lib, {
    kind: 'effect', method: EFFECT_VALUES_METHOD, name, variantOf: input.variantOf,
    profile: profile && { gameId: profile.gameId, version: profile.version }
  }, async (staged) => {
    const description = input.description ?? input.document?.description ?? ''
    await writeJsonAtomic(join(staged.dir, 'kind-request.json'), { schemaVersion: 1, request: description, profile, palette })
    const layers = input.document?.layers ?? (input.startShape ? [newEffectLayer('layer-1', TEMPLATES[input.startShape])] : [])
    const document: EffectFile = { ...input.document, version: 2, id: `effect-${staged.meta.assetId}`, name, description, layers }
    for (const { reference } of document.touches ?? []) {
      if (!input.touchReferenceBlobs) throw new Error('손질 기준 그림을 찾을 수 없습니다.')
      await staged.blobs.put(await input.touchReferenceBlobs.get(reference), reference.ext)
    }
    await new StageStore<EffectFile>(staged, EFFECT_VALUES_STAGE).createDraft(document, 'human')
  })
}

export async function effectPalettesFor(asset: AssetHandle): Promise<EffectPalettes> {
  const palette = await readAssetPalette(asset)
  return palette ? { game: palette.colors } : {}
}

export const effectValuesMethod: DrawingMethod<EffectFile> = {
  id: EFFECT_VALUES_METHOD,
  label: '값으로 만들기',
  exportStage: EFFECT_VALUES_STAGE,
  graph: () => ({ kind: 'effect', method: EFFECT_VALUES_METHOD, exportStage: EFFECT_VALUES_STAGE, stages }),
  kindSettingsProblem: (kind) => kind === 'effect' ? null : '값으로 만드는 방식은 이펙트에서 쓸 수 있습니다.',
  parseDocument,
  versionDocument: (doc) => doc,
  typedEdits: true,
  async applyChange(doc, change, _ctx, direction) {
    const changeRecord = asRecord(change, '이펙트 편집')
    if (changeRecord.type !== 'effect-values') throw new Error('알 수 없는 이펙트 편집입니다.')
    const before = parseDocument(changeRecord.before)
    const after = parseDocument(changeRecord.after)
    if (before.id !== after.id) throw new Error('이펙트 ID는 바꿀 수 없습니다.')
    const from = direction === 'forward' ? before : after
    if (documentHash(doc) !== documentHash(from)) throw new Error('편집을 시작한 뒤 작업본이 바뀌었습니다.')
    const recorded = { type: 'effect-values', before, after }
    return { doc: direction === 'forward' ? after : before, recorded }
  },
  async commitBlockers(doc, { stage }) {
    if (!doc.layers.some((layer) => !layer.hidden)) return ['보이는 층을 하나 이상 남겨 주세요.']
    return effectPaletteProblems(doc, stage ? await effectPalettesFor(stage.asset) : {})
  },
  async usedPaletteColors(doc, { stage }) {
    const palettes = stage ? await effectPalettesFor(stage.asset) : {}
    return doc.layers.flatMap((layer) => {
      if (layer.hidden || layer.style === 'trail') return []
      const ramp = layer.colorRamp?.map(({ color }) => resolveEffectColor(color, palettes)) ?? []
      const colors = ramp.filter((color): color is string => color !== null)
      if (!ramp.length || colors.length !== ramp.length) {
        colors.push(...(layer.style === 'sparks' ? layer.params.colors : [layer.params.color]))
      }
      if (layer.style === 'orb') colors.push(layer.params.core)
      return colors
    })
  },
  async renderPreview(doc, { stage }) {
    return effectPreviewPng(doc, stage ? await effectPalettesFor(stage.asset) : {})
  },
  placeMarks: () => [],
  exportFiles: exportEffectValues
}
