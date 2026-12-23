import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TilePaletteChoice } from '../../shared/runs'
import type { StageTarget, TilesetRebuild, TilesetRebuildPaletteChoice } from '../../shared/stages'
import { LEGACY_TILESET_REMAKE, TILESET_FINISH_STAGE } from '../../shared/tileKinds'
import { hashJson } from '../hash'
import { finishEdit } from '../kinds/finishChanges'
import { framePng } from '../kinds/run'
import { isAssetInputRef } from '../kinds/tileRegistry'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng } from '../png'
import { documentHash, StageStore, type InputRef, type VersionFile } from '../stage'
import { withStageLock } from '../stageLock'
import { pinnedAssetInputs, readAssetInputs, tilesetMaterialUpdates } from './assetInputs'
import { CLEAN, DESIGN, PIXEL, TOUCH, stageAsset, stageContext } from './character'
import { readTileRequest } from './kinds'
import { body, changedCells } from './pictures'
import { acceptPixelStage, prepareStageRun, previewTilePalette, runPixelStage, type PrepareStageOptions } from './runs'
import { chooseUpstream, confirmStage, newestInputs, openStage, readPinned, restartTilesetDesign, versionRef } from './state'

export const TILESET_REBUILD_STAGES = [DESIGN, PIXEL, CLEAN, TOUCH, TILESET_FINISH_STAGE] as const

export async function rebuildTileset(
  target: Omit<StageTarget, 'stageId'>, options: PrepareStageOptions, allowed: string[] = [], guard: () => void = () => {},
  reviewed?: TilesetRebuildPaletteChoice
): Promise<TilesetRebuild> {
  const asset = await stageAsset(target)
  if (asset.meta.kind !== 'tileset') throw new Error('재질을 바꿔 타일셋을 만들 때 쓰는 기능입니다.')
  if (!asset.meta.nativeTiles) throw new Error(LEGACY_TILESET_REMAKE)
  const tile = (await readTileRequest(asset))?.settings
  if (tile?.kind === 'tileset' && tile.tileset.lower.source === 'empty') throw new Error('이 타일셋은 AI 타일에서 다시 그려 주세요.')
  const at = (stageId: string) => ({ ...target, stageId })
  const stage = (stageId: string) => new StageStore<PixelDocument>(asset, stageId)
  const confirm = async (stageId: string, hash: string): Promise<VersionFile<PixelDocument>> => {
    guard()
    await confirmStage(at(stageId), hash)
    return (await stage(stageId).latestVersion())!
  }
  const hasInput = (record: { inputs: InputRef[] } | null | undefined, input: InputRef) =>
    record?.inputs.some((ref) => hashJson(ref) === hashJson(input)) === true
  const script = async (stageId: string, input?: InputRef, tilePalette?: TilePaletteChoice) => {
    guard()
    const view = await openStage(at(stageId))
    const prepared = await prepareStageRun({
      target: at(stageId), worker: { type: 'app', job: 'script', name: view.def.label },
      task: input ? { kind: 'redo', redo: { kind: 'restart', reason: null }, tilePalette } : { kind: 'check', question: '손질 그림을 검사해 주세요.' },
      seenDraftHash: view.draft?.documentHash ?? null, inputVersion: input?.version
    }, options)
    const dir = await mkdtemp(join(tmpdir(), 'aixel-tileset-'))
    try {
      const result = await runPixelStage(prepared, dir)
      if (input) await acceptPixelStage(prepared, result, randomUUID(), guard)
      return documentHash(result.document)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  return withStageLock(join(asset.dir, '.tileset-rebuild-lock'), async () => {
    guard()
    const old = await stage(TILESET_FINISH_STAGE).latestVersion()
    if (!old || !(await tilesetMaterialUpdates(asset)).length) throw new Error('타일셋에 적용할 새 재질 판이 없습니다.')
    const designCtx = await stageContext(at(DESIGN))
    const pins = (await newestInputs(designCtx)).filter(isAssetInputRef)
    if (pins.length !== (await readAssetInputs(asset)).length) throw new Error('연결한 재질의 확정 판을 모두 읽어 주세요.')

    // W60n (리뷰 2): a 마무리 작업본 with work not confirmed (a saved 변형 비율) is replaced only after asking, and the
    // ratio it saved goes over to the new 작업본.
    const finishes = stage(TILESET_FINISH_STAGE)
    const finishDraft = await finishes.readDraft()
    const finishToken = hashJson(finishDraft)
    const unconfirmed = documentHash(finishDraft.document) !== old.documentHash
    if (unconfirmed && !allowed.includes(finishToken)) return { kind: 'finish', finish: finishToken }
    const savedFinish = finishDraft.document.finish
    const oldFinish = old.document.finish
    const savedWeights = unconfirmed && savedFinish?.kind === 'tileset' && savedFinish.weights &&
      hashJson(savedFinish.weights) !== hashJson(oldFinish?.kind === 'tileset' ? oldFinish.weights : null) ? savedFinish.weights : null

    let design = await stage(DESIGN).latestVersion()
    if (hashJson(design?.inputs ?? []) !== hashJson(pins)) {
      let previous: Parameters<typeof restartTilesetDesign>[2]
      if (pins.length === 1 && old.document.finish?.kind === 'tileset') {
        const finish = old.document.finish
        const side = pins[0].slot === 'upper' ? 'lower' : 'upper'
        const frame = side === 'upper' ? finish.tiles.at(-1) : finish.lower ?? finish.tiles[0]
        if (frame) previous = { [side]: decodePng(await framePng(asset, old.document, frame)) }
      }
      const view = await restartTilesetDesign(at(DESIGN), pins, previous)
      design = await confirm(DESIGN, view.draft!.documentHash)
    }

    let input = versionRef(asset, design!)
    for (const id of [PIXEL, CLEAN]) {
      const current = await stage(id).latestVersion()
      if (current && hasInput(current, input)) {
        input = versionRef(asset, current)
        continue
      }
      let palette: TilePaletteChoice | undefined
      if (id === PIXEL) {
        if (reviewed?.version === input.version) {
          palette = reviewed.palette
        } else {
          const preview = await previewTilePalette(at(PIXEL), input.version, undefined, [], options)
          if (!('skipped' in preview)) {
            if (preview.changes.length) return { kind: 'palette', version: input.version, preview }
            palette = { base: preview.palette, additions: [] }
          }
        }
      }
      input = versionRef(asset, await confirm(id, await script(id, input, palette)))
    }

    const touches = stage(TOUCH)
    await openStage(at(TOUCH))
    const draft = await touches.readDraft()
    let touch = await touches.latestVersion()
    if (touch && hasInput(touch, input) && hasInput(draft.origin, input) &&
        changedCells(await body(asset, touch.document), await body(asset, draft.document)).length) {
      throw new Error('새 정리 그림의 손질본을 확인하고 확정한 뒤 다시 만들기를 눌러 주세요.')
    }
    if (!touch || !hasInput(touch, input)) {
      const used = draft.origin?.inputs.find(({ stageId }) => stageId === CLEAN)
      if (!used) throw new Error('손질본의 정리 판을 찾을 수 없습니다.')
      const cleaned = await readPinned(asset, used)
      const cells = changedCells(await body(asset, cleaned.document), await body(asset, draft.document)).length
      if (hasInput(draft.origin, input) && cells) throw new Error('새 정리 그림의 손질본을 확인하고 확정한 뒤 다시 만들기를 눌러 주세요.')
      if (!hasInput(draft.origin, input)) {
        const token = hashJson(draft)
        if (cells && !allowed.includes(token)) return { kind: 'touch', touch: token, cells }
        guard()
        await chooseUpstream(at(TOUCH), CLEAN, 'restart', undefined, token)
      }
      touch = await confirm(TOUCH, await script(TOUCH))
    }

    if (hashJson(await newestInputs(designCtx)) !== hashJson(pins) ||
        hashJson(await pinnedAssetInputs(asset, touch)) !== hashJson(pins)) {
      throw new Error('만드는 사이 재질의 확정 판이 바뀌었습니다. 다시 만들기를 눌러 주세요.')
    }
    await script(TILESET_FINISH_STAGE, versionRef(asset, touch))
    if (!savedWeights) return { kind: 'ready' }
    const made = await finishes.readDraft()
    const next = made.document.finish
    if (next?.kind !== 'tileset' || savedWeights.upper.length !== next.variants.upper.length + 1 ||
        savedWeights.lower.length !== next.variants.lower.length + 1) return { kind: 'ready', weights: 'lost' }
    guard()
    await finishes.saveEdit({ author: 'human', reason: '저장한 변형 비율 옮기기', baseHash: documentHash(made.document),
      changes: [finishEdit(made.document, { ...next, weights: savedWeights })] })
    return { kind: 'ready', weights: 'kept' }
  })
}
