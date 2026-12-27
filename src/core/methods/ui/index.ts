/** W209: UI pictures (창, 대화 상자, 막대, 단추) as one asset with one stage. The document and its rules are in `src/shared/ui.ts`. */
import { join } from 'node:path'
import { asRecord } from '../../../shared/json'
import type { AssetPaletteSnapshot } from '../../../shared/palettes'
import type { StageDef } from '../../../shared/stages'
import {
  basicUiParts, changedParts, parseUiChange, parseUiDocument, pictureOf, UI_METHOD, UI_PARTS, UI_PICTURE_KEYS, UI_STAGE, uiColors, uiPartsJson, uiProblems, unpackPicture,
  type UiAction, type UiDocument, type UiPart, type UiStageView
} from '../../../shared/ui'
import { createAsset, type AssetHandle, type AssetMeta } from '../../asset'
import { readJson, writeJsonAtomic } from '../../fsx'
import { canonicalJson } from '../../hash'
import type { Library } from '../../library'
import type { DrawingMethod } from '../../method'
import { readAssetPalette } from '../../palette'
import { encodePng } from '../../png'
import type { GameProfile } from '../../profile'
import { StageStore } from '../../stage'
import { cellsImage, uiPreview } from './picture'
import { uiRuns } from './runs'
import { partsBefore, uiEdit } from './change'

const stages: StageDef[] = [{
  id: UI_STAGE, label: 'UI 그림', runner: 'human', redoRunner: 'ai',
  inputs: [], candidates: false, editable: true, branch: 'base', autoNext: null
}]

const same = (a: unknown, b: unknown): boolean => canonicalJson(a ?? null) === canonicalJson(b ?? null)

export const uiMethod: DrawingMethod<UiDocument> = {
  id: UI_METHOD,
  label: 'UI 그림',
  exportStage: UI_STAGE,
  graph: () => ({ kind: 'ui', method: UI_METHOD, exportStage: UI_STAGE, stages }),
  kindSettingsProblem: (kind) => kind === 'ui' ? null : 'UI 그림 방식은 UI에서만 씁니다.',
  parseDocument: parseUiDocument,
  typedEdits: true,
  async applyChange(doc, change, _ctx, direction) {
    const raw = asRecord(change, 'UI 편집')
    if (raw.type !== 'ui-parts') throw new Error('알 수 없는 UI 편집입니다.')
    const [before, after] = [parseUiChange(raw.before), parseUiChange(raw.after)]
    const [from, to] = direction === 'forward' ? [before, after] : [after, before]
    for (const part of UI_PARTS) {
      if ((from[part] === undefined) !== (to[part] === undefined) || (from[part] !== undefined && !same(from[part], doc.parts[part]))) {
        throw new Error('편집을 시작한 뒤 작업본이 바뀌었습니다.')
      }
    }
    return { doc: { version: 1, parts: changedParts(doc.parts, to) }, recorded: { type: 'ui-parts', before, after } }
  },
  async commitBlockers(doc, { stage }) {
    return uiProblems(doc, stage ? (await readAssetPalette(stage.asset))?.colors ?? null : null)
  },
  async usedPaletteColors(doc) {
    return uiColors(doc.parts)
  },
  async stageView(doc, { asset, history }) {
    const ui: UiStageView = {
      document: doc, palette: (await readAssetPalette(asset))?.colors ?? null, request: await readUiRequest(asset),
      undoId: history?.done.at(-1) ?? null, redoId: history?.undone.at(-1) ?? null
    }
    return { ui }
  },
  runs: uiRuns,
  async renderPreview({ parts }) {
    const image = uiPreview(parts)
    return image && encodePng(image)
  },
  placeMarks: () => [],
  async exportFiles(doc, { stage }) {
    const palette = stage ? await readAssetPalette(stage.asset) : null
    const problem = uiProblems(doc, palette?.colors ?? null)[0]
    if (problem) throw new Error(problem)
    return {
      bundleVersion: 2,
      assetJson: { version: 1, kind: 'ui', ...(palette && palette.colors.length > 1 && { palette: { file: null, colors: palette.colors } }), parts: uiPartsJson(doc) },
      files: UI_PICTURE_KEYS.flatMap((key) => {
        const picture = pictureOf(doc.parts, key)
        return picture ? [{ path: `${key}.png`, bytes: encodePng(cellsImage(unpackPicture(picture))) }] : []
      }),
      rig: { body: null, weaponPart: false, hasPartRig: false },
      motions: []
    }
  }
}

const requestPath = (asset: AssetHandle): string => join(asset.dir, 'kind-request.json')

export async function readUiRequest(asset: AssetHandle): Promise<string> {
  const { request } = await readJson(requestPath(asset)) as { request: string }
  return request
}

/** A new UI asset starts with the built-in pictures of the parts asked for, in the asset's palette. */
export async function createUiAsset(lib: Library, { name, request, parts, profile, palette, plannedAs, scene }: {
  scene?: import('../../../shared/gameScene').SceneSnapshot
  name: string; request: string; parts: readonly UiPart[]; profile: GameProfile | null; palette: AssetPaletteSnapshot | null; plannedAs?: AssetMeta['plannedAs']
}): Promise<AssetHandle> {
  return createAsset(lib, {
    kind: 'ui', method: UI_METHOD, name, plannedAs, profile: profile && { gameId: profile.gameId, version: profile.version }
  }, async (staged) => {
    await writeJsonAtomic(requestPath(staged), { schemaVersion: 1, request, scene, settings: { kind: 'ui', ui: { parts } }, profile, ...(palette && { palette }) })
    const basic = basicUiParts(palette?.colors ?? null)
    const picked = Object.fromEntries(parts.map((part) => [part, basic[part]]))
    await new StageStore<UiDocument>(staged, UI_STAGE).createDraft({ version: 1, parts: changedParts({}, picked) }, 'human')
  })
}

/** The person's edit on the draft they saw, or one step back or forward. */
export async function editUi(asset: AssetHandle, action: UiAction): Promise<void> {
  if (asset.meta.method !== UI_METHOD) throw new Error('UI 에셋을 열어 주세요.')
  const stage = new StageStore<UiDocument>(asset, UI_STAGE)
  if (action.type !== 'edit') {
    const step = { id: action.id, baseHash: action.hash }
    if (action.type === 'redo') await stage.redo(step)
    else await stage.undoEdit({ ...step, author: (await stage.readEdit(action.id)).author })
    return
  }
  const after = parseUiChange(action.parts)
  await stage.saveEdit({
    author: 'human', reason: action.reason, baseHash: action.hash,
    async prepare({ document }) {
      return [uiEdit(partsBefore(document.parts, after), after)]
    }
  })
}
