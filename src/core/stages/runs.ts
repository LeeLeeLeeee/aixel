import { scenePrompt } from '../../shared/gameScene'
import { configurationRoot } from '../asset'
import { compositionRule, DESIGN_VIEW_RULES, initialArmAngles, isArmPose, isPortrait, portraitView, poseGuide, preserveCharacterComposition } from '../../shared/initialPose'
import materialPattern from '../../../resources/rules/materialPattern.json'
import { minMaterialMotifPixels } from '../kinds/materialDensity'
import { CodedError, knownErrorCode, PAINTED_SIZE_ERROR } from '../errorCauses'
import { resize } from '../methods/paint/runPixels'
import { activePoseInputs, resolveStageSource, samePoseInput } from './taskInputs'
import { acceptTaskCleanupRun, pixelTaskRunHash } from './taskCleanup'
import { confirmedDrawnHeight, redrawRunning } from './designRedraw'
import { execFile } from 'node:child_process'
import { openBodyPlan, startBodyPlan } from '../bodyPlanLibrary'
import { characterView, partsSourceProblem, partsText, readPartsSource } from '../partsToBody'
import { drawPoseGuidePng, mannequinDesignRule, standardDesignPoseRule } from '../methods/pixel/mannequin'
import { readAssetStyleImage, readAssetStyleSnapshot, withStyleLock } from '../styles'
import { IMAGE_GEN_REFERENCE_LIMIT, STYLE_REFERENCE_RULE, styleDescription, styleReferenceSheet, type CandidateDesignStyle } from './stylePrompts'
import { assetBodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BOX_WALL_VARIANTS, DOOR_FINISH_STAGE, REPEAT_LABELS, isBoxWall, takenPastCheck, tilesetTileSize, wallSlots, tilesetJoinsMaterials, tilesetJoinsShape, type TilesetSettings } from '../../shared/tileKinds'
import { tileMortarCells } from '../kinds/tileProtection'
import { DIRECTIONS_STAGE, partsStageDirection } from '../../shared/rig'
import { layerNames, LAYERS_STAGE, REDRAW_LIMIT } from '../../shared/characterLayers'
import { characterViewpoint, MANNEQUIN_STAGE } from '../../shared/mannequin'
import { poseContext } from './motionPose'
import { motionDraftRunPrompt } from './motionDraft'
import { assertFaceJob } from './faceRun'
import { readSketch } from './motionSketch'
import { sketchAskProblem } from '../../shared/motionSketch'
import { openAsset, outlineRule, type AssetHandle } from '../asset'
import { candidateAlphaRule, isAssetInputRef, inputKey } from '../kinds/tileRegistry'
import { tileStageSpec } from '../kinds/tileRun'
import { isTileKind } from '../kinds/tileStages'
import { bandMaskImage, magnify, tilesetReferencePng, tilesetScale } from '../kinds/tileReferences'
import { composedIsland } from '../kinds/tileCompose'
import { drawnMaterialInput, drawnMaterialsPrompt, drawnSides, joinDrawnMaterials } from './drawnMaterials'
import { largeScale } from '../ai/view'
import { acceptedEdge, askedEdge } from '../kinds/tileEdgeAsk'
import { wordJosa } from '../../shared/korean'
import { agyDrawSteps } from './agyDraw'
import { doorLeafReport, doorWall } from './doorRoom'
import { readAssetOutput, pinnedAssetInputs } from './assetInputs'
import { EFFECT_FRAMES_STAGE, KIND_JUDGED_STAGES, type RunScope } from '../../shared/kinds'
import { calculatesItemPoses, cleanCellSpans, readCleanFields, type CleanupPlan, type CleanupReview, type RunCleanupPreviewRequest, type RunResult, type PixelLogicalSize, type RunStartRequest, type RunTask } from '../../shared/runs'
import type { CellPoint, Proposal, StageCheck, StageDefaults, StageTarget, TilePalettePreview, TilePaletteReview } from '../../shared/stages'
import { MEASURE_WORDS, timesText } from '../../shared/bodySize'
import { drawPose } from '../../shared/drawPose'
import { posedModel, screenBounds } from '../../shared/mannequinModel'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson, sha256 } from '../hash'
import { asArray, asRecord, asString } from '../../shared/json'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, currentCutCleanup, cutCleanupSource, PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import type { PixelizationSize } from '../../shared/styles'
import { blankImage, decodePng, encodePng, isHexColor, pixelAt, setPixel, type Rgba } from '../png'
import { StaleStageDraftError } from '../draftErrors'
import { documentHash, StageStore, type DraftOrigin, type InputRef, type PoseDraftInputs } from '../stage'
import { CLEAN, DESIGN, directionDefaults, directionsModelWhy, isDirectionParts, JOINTS, PARTS, PIXEL, TOUCH, readCharacterSpec, stageContext, writeCharacterSpec, type CharacterSpec, type StageContext } from './character'
import { directionInputChange, runDirectionParts } from './directionParts'
import { runTileFinishing } from './tileFinish'
import { runTileMotion } from './tileMotion'
import { gridFloor, gridPicture, usedColors } from './gridPicture'
import { drawnOutlineRule, readKindPixelization } from './kindPixelization'
import { validatePixelization } from './pixelization'
import { readKindRequest, readTileDrawingRequest, readTileRequest, type KindArtifacts } from './kinds'
import { effectOpening, effectPlacementPrompt } from '../kinds/firstDraw'
import { assertEffectBetween, betweenRedo, effectCutRedo, hasPixels, protectEffectCuts } from '../kinds/effectBetween'
import { posesForFrames, runKindFinishing } from '../kinds/run'
import { prepareKindDraft } from '../kinds/draw'
import { body, changedCells, pixelDocument, reference } from './pictures'
import { currentLookProblems, readRigLook } from './rigLook'
import { runDirectionCheck, writeDirectionCheckInputs } from './rigStageCli'
import { rigLayer, runRigStage } from './rigStages'
import { preparePieceWall, verifyPieceWall, verifyPieceWalls } from './pieceWallRun'
import { confirmedFrom, designCell, gridRedraw, pieceWallOf } from './wallGrid'
import { designRunInputs, ensureDesign, ensureTouch, graphLock, inputDraft, newestInputs, readCandidates, readDraft, readPinned, saveStageArtifacts, selectedRestartInput, store, versionRef, withOldTouch, type PixelDraft, type SkippedCheck } from './state'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { checkIsOff, skipPatterns } from '../../shared/checkSettings'
import { refuseHeld } from '../migrationHold'
import { RUN_DRAFT_CHANGED } from '../../shared/checkSuperseded'
import { drawsCuts, PAINTED_REFUSED, stageRunFamily, type StageRunFamily } from './stageRunRules'
import type { KindRequestFile, PictureFit } from '../kinds/registry'
import type { TileKindRequestFile } from '../kinds/tileRegistry'
import { checkPython } from '../pythonSetup'
import { assertCleanupPlan, cleanupReviewStart, judgeCleanup, parseCleanupGeometry, parseCleanupReview, withCleanupSelection, type CleanupJudge } from './cleanupReview'

import { drawsWithCode, lookCommand } from './drawCode'
import { CARRIED_REFERENCE_LAYERS, DIRECT_MATERIAL } from '../kinds/tileFolder'
import { commandText, prepareBoxSwatch, verifyBoxSwatches, verifyDirectMaterial } from './tilePackRun'
import { quarterParts } from '../kinds/quarterTiles'
import { TILE_PACK_ALL_PARTS } from '../../shared/tilePack'
import { LEGACY_TILESET_REMAKE, MATERIAL_FINISH_STAGE } from '../../shared/tileKinds'

export { checkPython } from '../pythonSetup'

type AiDraftSource = { from: 'draft' } | { from: 'document'; document: PixelDocument; inputs: InputRef[] } | null

export interface PreparedStageRun {
  poseRun?: import('../ai/motionPoseRun').PoseRun
  asset: StageContext['asset']
  target: StageTarget
  ctx: StageContext
  task: RunTask
  draft: PixelDraft | null
  baseDocument: PixelDocument | null
  tilePackReference?: PixelDocument
  tilePackQuarter?: TilesetSettings
  aiDraft: AiDraftSource
  inputs: InputRef[]
  latestAtStart: InputRef[]
  pixelSelectionHash?: string
  pose?: { source: PoseDraftInputs; latestTouch: InputRef }
  spec: CharacterSpec
  prompt: string
  resourceRoot: string
  design: ({ count: number; fromCandidate: string | null; band?: boolean; edge?: boolean } & Partial<CandidateDesignStyle>) | null
  worker: RunStartRequest['worker']
  pythonPath?: string
  scope?: RunScope
  editableCuts?: string[]
  workerOverride?: RunStartRequest['worker']
  /** M12d: the library 몸 틀 a `body` run edits. */
  bodyPlan?: string
}

type PreparedStageSnapshot = Omit<PreparedStageRun, 'asset' | 'ctx'>

export function serializePreparedRun({ asset: _asset, ctx: _ctx, ...snapshot }: PreparedStageRun): PreparedStageSnapshot & { schemaVersion: 1 } {
  return { ...snapshot, schemaVersion: 1 }
}

export async function restorePreparedRun(raw: unknown): Promise<PreparedStageRun> {
  const saved = asRecord(raw, '실행 시작 기록')
  if (saved.schemaVersion !== 1) throw new Error('실행 시작 기록의 형식을 읽을 수 없습니다')
  const target = asRecord(saved.target, '실행 대상')
  const ctx = await stageContext({
    root: asString(target.root, '라이브러리 경로'),
    assetId: asString(target.assetId, '에셋 ID'),
    stageId: asString(target.stageId, '단계 ID')
  })
  const { schemaVersion: _version, ...snapshot } = saved
  return {
    ...snapshot as PreparedStageSnapshot,
    inputs: asArray(saved.inputs, '실행에 사용한 앞 판') as InputRef[],
    latestAtStart: asArray(saved.latestAtStart, '실행을 시작할 때의 앞 판') as InputRef[],
    asset: ctx.asset,
    ctx
  }
}

export interface PrepareStageOptions {
  inputVersion?: number
  resourceRoot?: string
  pythonPath?: string
  agyDraw?: boolean
  runDefaults?: import('../../shared/stageSetup').StageSettings['runDefaults']
}

/** 32×32 → 「1:1」, 144×96 → 「3:2」. */
function aspect(width: number, height: number): string {
  const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b)
  const d = gcd(width, height) || 1
  return `${width / d}:${height / d}`
}

export function validatePainted(cells: CellPoint[], source: { width: number; height: number }): void {
  if (!cells.length) throw new Error('고칠 곳을 한 칸 이상 칠해 주세요')
  if (cells.some(({ x, y }) => !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= source.width || y >= source.height)) {
    throw new Error('칠한 곳이 그림 밖에 있습니다')
  }
}

/**
 * M10c: a fresh 05 run takes the newest confirmed 모형 fitted to the 04 version it starts from, not the newest 모형
 * (an older 04 picked after the model moved on to a newer one). Refused before the run when no 모형 fits that 04;
 * the run still checks the pair (rigStages.setupInputs). Inputs without a 모형 are returned as they are.
 */
export async function withFittedModel(ctx: StageContext, inputs: InputRef[]): Promise<InputRef[]> {
  const touch = inputs.find(({ stageId }) => stageId === TOUCH)
  if (!touch || !inputs.some(({ stageId }) => stageId === MANNEQUIN_STAGE)) return inputs
  const models = new StageStore<PixelDocument>(ctx.asset, MANNEQUIN_STAGE)
  for (const version of [...await models.listVersions()].sort((a, b) => b - a)) {
    const model = await models.readVersion(version)
    const fitted = model.inputs.find(({ stageId }) => stageId === TOUCH)
    if (fitted && fitted.version !== touch.version) continue
    return inputs.map((ref) => ref.stageId === MANNEQUIN_STAGE ? versionRef(ctx.asset, model) : ref)
  }
  throw new Error(`손질 ${touch.version}판에 맞춘 확정 모형이 없습니다. 모형 단계에서 손질 ${touch.version}판에 맞춰 확정한 뒤 실행해 주세요`)
}

// Called under graphLock after validating the run. Keep style edits and all kind-specific fields.
async function saveFirstDesignRequest(ctx: StageContext, text: string): Promise<string> {
  if (typeof text !== 'string' || !text.trim()) throw new Error('요청 글을 적어 주세요.')
  if (ctx.id !== DESIGN) throw new Error('디자인 단계에서만 요청 글을 고칠 수 있습니다.')
  const request = text.trim()
  const { asset } = ctx
  return withStyleLock(asset.lib, async () => {
    const file = join(configurationRoot(asset), asset.meta.kind === 'character' ? 'character-request.json' : 'kind-request.json')
    const saved = asRecord(await readJson(file), '에셋 요청')
    if (saved.request === request) return request
    if ((await readCandidates(asset)).length || await store(ctx).latestVersion()) {
      throw new Error('첫 시안을 받기 전에만 요청 글을 고칠 수 있습니다.')
    }
    await writeJsonAtomic(file, { ...saved, request })
    return request
  })
}

export async function prepareStageRun(request: RunStartRequest, options: PrepareStageOptions = {}): Promise<PreparedStageRun> {
  const { task } = request
  // Before the target is read: a request for a missing asset is refused with this, not a missing file.
  if (task.kind === 'method') throw new Error('이 방식의 실행은 아직 연결되지 않았습니다.')
  const ctx = await stageContext(request.target)
  refuseLogicalSize(task)
  await refuseHeld(ctx.asset.dir, 'edit')
  if (task.kind === 'body') return prepareBodyRun(request, ctx, options)
  if (task.kind === 'motionDraft') return prepareMotionDraftRun(request, ctx, options)
  if (task.kind === 'motionSketch') return prepareMotionSketchRun(request, ctx, options)
  if (task.kind === 'face') return prepareFaceRun(request, ctx, options)
  if (task.kind === 'stage' && task.tilePack) {
    const { part } = task.tilePack
    const tile = await readTileDrawingRequest(ctx.asset)
    if (ctx.id !== MATERIAL_FINISH_STAGE || tile?.settings.kind !== 'material') throw new Error('재질 작업에서 타일 한 벌을 그릴 수 있습니다.')
    if (!drawsWithCode(request.worker) || request.worker.type !== 'cli') throw new Error('타일 한 벌은 Codex 또는 Claude로 그려 주세요.')
    const requestSettings = ctx.def.kindPanel === 'tileset' ? (await readTileRequest(ctx.asset))?.settings : null
    const quarter = requestSettings?.kind === 'tileset' && requestSettings.tileset.view === 'quarter' ? requestSettings.tileset : undefined
    const partIds = quarter ? quarterParts(quarter) : TILE_PACK_ALL_PARTS.map(({ id }) => id)
    const parts = typeof part === 'string' ? [part] : part
    if (parts !== null && (!Array.isArray(parts) || !parts.length || new Set(parts).size !== parts.length ||
      parts.some(selected => !partIds.some(id => id === selected)))) {
      throw new Error('다시 그릴 타일 조각을 골라 주세요.')
    }
    const spec = await readCharacterSpec(ctx.asset)
    const palette = tile.defaults.palette?.map((color) => color.toLowerCase())
    if (!palette?.length) throw new Error('게임 팔레트가 있는 재질을 골라 주세요.')
    const pythonPath = options.pythonPath ?? 'python3'
    const python = await checkPython(pythonPath)
    if (!python.ok) throw new CodedError(python.error, python.code)
    const size = tile.settings.material.tileSize
    const height = quarter ? tilesetTileSize(quarter).height : size
    return graphLock(ctx.asset, async () => {
      const draft = await readDraft(ctx)
      const latest = await store(ctx).latestVersion()
      const current = draft?.document ?? latest?.document
      if (request.seenDraftHash !== null && (!draft || documentHash(draft.document) !== request.seenDraftHash)) {
        throw new Error('실행하려던 사이 작업본이 바뀌었습니다. 작업본을 다시 읽어 주세요.')
      }
      const existingPack = quarter ? current?.finish?.kind === 'tileset' :
        current?.finish?.kind === 'material' && !!current.finish.terrainPack
      if (part && (!current || !existingPack || current.width !== size || current.height !== height ||
          hashJson(current.palette) !== hashJson(palette))) throw new Error('바뀐 설정으로 먼저 한 벌을 그려 주세요.')
      if (parts?.some(id => /^(deep-[123]|(near|deep)-[bcd])$/.test(id) &&
        (current?.finish?.kind !== 'material' || !current.finish.terrainPack?.pictures.some(picture => picture.id === id)))) {
        throw new Error('지금 타일 한 벌에 있는 깊은 속 조각을 골라 주세요.')
      }
      const latestAtStart = await newestInputs(ctx)
      const inputs = latestAtStart
      const { choice } = request.worker as Extract<RunStartRequest['worker'], { type: 'cli' }>
      const baseDocument = part && current ? current : pixelDocument(size, height, palette)
      return {
        asset: ctx.asset, ctx, target: request.target, task, worker: { type: 'cli', choice }, draft,
        aiDraft: null, baseDocument, inputs, latestAtStart, spec, prompt: '', design: null,
        tilePackReference: latest?.document,
        tilePackQuarter: quarter,
        resourceRoot: options.resourceRoot ?? process.cwd(), pythonPath
      }
    })
  }
  const run = await refuseRequest(ctx, request, options)
  await ensureDesign(ctx)
  await ensureTouch(ctx)
  const modelWhy = task.kind === 'check' ? null : await directionsModelWhy(ctx)
  if (modelWhy) throw new Error(modelWhy)
  const resourceRoot = options.resourceRoot ?? process.cwd()
  const spec = await readCharacterSpec(ctx.asset)
  if (ctx.asset.meta.kind === 'character' && (ctx.id === DESIGN || ctx.id === DIRECTIONS_STAGE) && !spec.defaults.camera) {
    const { camera } = await directionDefaults(ctx.asset, spec)
    if (camera) spec.defaults = { ...spec.defaults, camera }
  }
  const { tile, kindRequest } = run
  const tileKind = tile?.settings.kind
  const tileGuide = tileKind === 'material' || tileKind === 'tileset' ? 'tiles' : tileKind
  let guideName: string = isDirectionParts(ctx.id) ? PARTS : ctx.id
  if (ctx.id === DESIGN && (kindRequest || tile)) guideName = `01-${(kindRequest ?? tile)!.settings.kind}`
  else if (ctx.id === PIXEL && tileGuide) guideName = `02-pixel-${tileGuide}`
  else if (ctx.id === PIXEL && isPortrait(ctx.asset.meta.composition)) guideName = '02-pixel-portrait'
  else if (ctx.id === TOUCH && (tileGuide === 'tiles' || tileGuide === 'wall')) guideName = `04-touch-${tileGuide}`
  else if (ctx.id === TOUCH && ctx.asset.meta.composition && ctx.asset.meta.composition.face !== 'visible') guideName = '04-touch-hidden-face'
  // W95: a box wall asks for its material only (a repeating swatch); its pieces are composed by the app.
  const wall = guideName === '01-wall' && tile?.settings.kind === 'wall' ? tile.settings.wall : null
  // W185: a wall drawn piece by piece gets its whole request from preparePieceWall.
  const guide = wall && !isBoxWall(wall) ? ''
    : await readFile(join(resourceRoot, 'resources', 'stages', `${wall ? '01-wall-box' : guideName}.md`), 'utf8')
  // Reading the draft and the inputs, and checking them, happen under the lock: another run cannot move them in between.
  return graphLock(ctx.asset, async () => {
    // W79 리뷰 7: the 시안 list stays as it is while a 다시 그리기 of one of them goes on.
    if (ctx.id === DESIGN && task.kind !== 'check' && await redrawRunning(ctx.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 시안을 요청해 주세요.')
    const draft = await readDraft(ctx)
    const redo = task.kind === 'redo' ? task.redo : null
    const pixelSelectionHash = redo?.kind === 'painted' && draft ? await pixelTaskRunHash(ctx, draft) : null
    const { inputs, latestAtStart, pose } = pixelSelectionHash
      ? { inputs: draft?.origin?.inputs ?? [], latestAtStart: await newestInputs(ctx), pose: undefined }
      : await pickInputs(ctx, request, options, draft, run)
    let reason = redo?.reason?.trim() ?? ''
    // W160: a state picture is drawn from its name alone.
    if (redo && redo.kind !== 'restart' && stageRunFamily(ctx.id) !== 'states' && !reason) throw new Error('다시 요청할 이유를 적어 주세요')
    if (request.seenDraftHash !== null && (!draft || documentHash(draft.document) !== request.seenDraftHash)) {
      throw new Error(RUN_DRAFT_CHANGED)
    }
    const rigScope = await rigJobScope(ctx, request, draft)
    const start = await startDocument(ctx, request, draft, inputs, latestAtStart, run)
    const wallTone = task.kind === 'stage' || task.kind === 'redo' ? task.wallTone : undefined
    if (wallTone !== undefined && (tile?.fit !== 'box-wall' || ctx.id !== PIXEL || start.aiDraft?.from !== 'document'
        || (wallTone !== 'auto' && wallTone !== 'preserve'))) {
      throw new Error('상자 벽을 시안에서 합성할 때 재질 밝기를 고를 수 있습니다.')
    }
    const tilePalette = task.kind === 'stage' || task.kind === 'redo' ? task.tilePalette : undefined
    if (tilePalette !== undefined) {
      if (!tile || ctx.id !== PIXEL || start.aiDraft?.from !== 'document') {
        throw new Error('타일의 픽셀 단계를 시안에서 시작할 때 팔레트를 고를 수 있습니다.')
      }
      if (!tilePalette || !validTileColors(tilePalette.base) || !tilePalette.base.length ||
          !validTileColors(tilePalette.additions) || new Set([...tilePalette.base, ...tilePalette.additions]).size > 64) {
        throw new Error('팔레트는 #으로 시작하는 여섯 자리 색으로, 64색까지 고를 수 있습니다.')
      }
    }
    const extension = effectCutRedo(redo)?.extendFrom
    if (extension !== undefined) {
      const doc = start.baseDocument
      if (!doc?.frames.some(({ id }) => id === extension) || !hasPixels(await renderFrame(doc, ctx.asset, extension, PREVIEW_KINDS, true))) {
        throw new Error('컷을 더하려면 먼저 참고할 그림을 한 컷 그려 주세요.')
      }
    }
    const between = betweenRedo(redo)
    if (between) {
      if (!start.baseDocument || request.seenDraftHash === null) throw new Error('프레임 작업본을 다시 읽어 주세요.')
      await assertEffectBetween(ctx.asset, start.baseDocument, between)
    }
    const { scope, editableCuts } = runScopeFor(ctx, task, start, run)
    const design = start.design && { ...start.design, ...await designStyle(ctx.asset, task) }
    if (task.kind === 'stage' && task.design?.request !== undefined && (task.design.request.trim() || !spec.references.length)) {
      spec.request = await saveFirstDesignRequest(ctx, task.design.request)
    }
    if (design && !tile && task.kind === 'redo' && task.redo.kind === 'restart' && !spec.request.trim()) {
      spec.request = reason
      reason = ''
    }
    if (design && !tile && !spec.request.trim() && !spec.references.length && !design.fromCandidate) {
      throw new Error('요청 글을 적거나 참고할 그림을 골라 주세요.')
    }
    const effect = kindRequest?.settings.kind === 'effect' ? kindRequest.settings.effect : null
    const opening = ctx.id === DESIGN && effect && !effect.loop && effect.frameCount > 1
    const placement = effectPlacementPrompt(effect?.placement, ctx.asset.meta.viewpoint)
    const promptSpec = opening || placement
      ? { ...spec, request: [opening ? effectOpening(spec.request) : spec.request, placement].filter(Boolean).join('\n\n') }
      : spec
    const item = ctx.id === '05-item' && kindRequest?.settings.kind === 'item' ? kindRequest.settings.item : null
    const itemGuide = item && [
      `손에 듦 · ${item.held ? '켜짐' : '꺼짐'}. 요청 글과 다르면 이 설정을 따르세요.`,
      task.kind === 'check' ? '읽기 전용 검사입니다. finish_read로 크기, 여백, 팔레트, 투명도와 외곽선을 확인하고 문제가 있는 위치와 까닭을 말하세요. 들 캐릭터가 있으면 키와 물건 길이, 자루 두께를 견주세요.'
        : item.held ? guide : '앱에서 잡는 점 없이 아이콘을 검사합니다.'
    ].join('\n')
    const directionEdit = run.family === 'directions' && redo?.kind === 'painted'
    const editGuide = directionEdit ? '방향 그림 한 컷의 선택한 칸만 aixel 도구로 고치세요. 현재 그림의 시점, 자세와 색을 유지하고 다른 방향은 그리지 마세요.' : null
    const prompt = stagePrompt(ctx, { guide: editGuide ?? itemGuide ?? guide, spec: promptSpec, tile, design, task, reason, rigScope })
    return {
      asset: ctx.asset, ctx, target: request.target, task, worker: run.worker, draft, baseDocument: start.baseDocument, aiDraft: start.aiDraft,
      inputs: start.inputs, latestAtStart, ...(pose && { pose }), ...(pixelSelectionHash && { pixelSelectionHash }), spec, prompt, resourceRoot, design, pythonPath: options.pythonPath, scope, editableCuts,
      workerOverride: run.workerOverride
    }
  })
}

async function designStyle(asset: AssetHandle, task: RunTask): Promise<Partial<CandidateDesignStyle>> {
  const style = asset.meta.method === 'pixel' ? await readAssetStyleSnapshot(asset) : null
  const snapshot = style ? { styleSnapshotId: style.snapshotId } : {}
  const pixelCharacter = asset.meta.kind === 'character' && asset.meta.method === 'pixel'
  if (!pixelCharacter) return snapshot
  if (task.kind === 'redo' && task.redo.kind === 'painted') return { ...snapshot, mannequinReference: false }
  let mannequinReference = task.kind === 'stage' || task.kind === 'redo' ? task.design?.mannequinReference : undefined
  if (mannequinReference === undefined) {
    const file = join(configurationRoot(asset), 'character-request.json')
    const request = await exists(file) ? asRecord(await readJson(file), '캐릭터 요청') : {}
    mannequinReference = request.mannequinReference === true
  }
  if (typeof mannequinReference !== 'boolean') throw new Error('마네킹 자세 참고를 켜거나 꺼 주세요.')
  if (!mannequinReference) return { ...snapshot, mannequinReference }
  const plan = assetBodyPlan(asset.meta)
  if (!plan) throw new Error('자세를 그릴 몸 틀이 없습니다. 몸 틀을 고르거나 마네킹 자세 참고를 꺼 주세요.')
  // Check before queuing so an unavailable pose has an actionable error.
  try {
    drawPoseGuidePng(bodyPlanFor(plan), await characterView(asset))
  } catch (error) {
    throw new Error('마네킹 자세 그림을 만들 수 없습니다. 몸 틀을 확인하거나 마네킹 자세 참고를 꺼 주세요.', { cause: error })
  }
  return { ...snapshot, mannequinReference }
}

/** Stale clients may still send a manual size from the retired swatch conversion. */
function refuseLogicalSize(task: RunTask): void {
  if ((task.kind !== 'stage' && task.kind !== 'redo') || task.logicalSize === undefined) return
  throw new Error('에셋을 만들 때 정한 재질 칸 크기를 사용합니다.')
}

const redrawsLayer = (task: RunTask): boolean => task.kind === 'stage' && !!task.layerRedraw

/** What refuseRequest found out about the request and the asset; the steps under the lock read it. */
interface RunPlan {
  family: StageRunFamily
  /** The worker that runs: the request's, or the app script that `workerOverride` names. */
  worker: RunStartRequest['worker']
  workerOverride: PreparedStageRun['workerOverride']
  tile: TileKindRequestFile | null
  /** This stage finishes the asset's tile kind (재질, 타일셋, 벽). */
  tileFinish: boolean
  kindRequest: KindRequestFile | null
}

/**
 * Refuses a request this stage does not take, before the lock. The checks run in this order, so a request wrong in
 * two ways shows the first one. A one-cut effect and a turned-off direction review go to an app script instead of the
 * AI; the checks after that look at the worker that runs.
 */
async function refuseRequest(ctx: StageContext, request: RunStartRequest, options: PrepareStageOptions): Promise<RunPlan> {
  const { task } = request
  const family = stageRunFamily(ctx.id)
  // M10c: the 모형 stage takes an AI request on its draft only, as 「이유만 적고 다시」; the AI uses the mannequin tools.
  if (family === 'mannequin' && (request.worker.type !== 'cli' || task.kind !== 'redo' || task.redo.kind !== 'reason')) {
    throw new Error('모형 단계의 AI 요청은 작업본에 이유를 적어 보냅니다')
  }
  if (family === 'layers') {
    if (task.kind !== 'stage') throw new Error('레이어는 손질 그림에서 새로 나눕니다')
    if (!drawsWithCode(request.worker)) throw new Error('레이어 나누기는 Claude나 Codex로 요청해 주세요.')
    layerNames(task.layers?.names)
    if (task.layerRedraw && (!task.layerRedraw.request.trim() || task.layerRedraw.request.length > REDRAW_LIMIT)) throw new Error(`무엇으로 바꿀지 ${REDRAW_LIMIT}자까지 적어 주세요.`)
  }
  const rigJob = task.kind === 'stage' ? task.rig : undefined
  if (rigJob && (ctx.id !== PARTS || request.worker.type !== 'cli')) throw new Error('부위 그리기와 지적 고치기는 부위 단계에서 AI로 실행합니다')
  const aiCheck = request.worker.type === 'cli' && task.kind === 'check'
  if (ctx.id === PARTS && (aiCheck || rigJob?.job === 'fix-look') &&
      checkIsOff(ctx.id, { id: 'look', level: 'notice' }, await readCheckSettings(ctx.asset), checkTrial())) {
    throw new Error('다른 모델의 검토 꺼 둠')
  }
  const paintedRefused = PAINTED_REFUSED[family]
  if (paintedRefused && task.kind === 'redo' && task.redo.kind === 'painted') throw new Error(paintedRefused)
  const tile = await readTileRequest(ctx.asset)
  if (tile?.settings.kind === 'tileset' && !ctx.asset.meta.nativeTiles && task.kind !== 'check' &&
      (ctx.id === PIXEL || ctx.id === DESIGN)) throw new Error(LEGACY_TILESET_REMAKE)
  const tileFinish = !!tile && ctx.def.kindPanel === tile.settings.kind
  const aiTileRedo = !!ctx.def.redoRunner && task.kind === 'redo' && (task.redo.kind === 'reason' || task.redo.kind === 'painted')
  if (task.kind === 'stage' && task.material && (!tileFinish || tile?.settings.kind !== 'material')) throw new Error('재질 마무리에서만 변형 수를 고를 수 있습니다.')
  const kindRequest = await readKindRequest(ctx.asset)
  if (task.kind === 'redo' && task.redo.kind === 'cuts' && !drawsCuts(family)) {
    throw new Error('정한 컷만 다시 요청하기는 동작 단계, 자세 단계, 프레임 단계에서 할 수 있습니다')
  }
  if (task.kind === 'redo' && effectCutRedo(task.redo) &&
      (family !== 'frames' || kindRequest?.settings.kind !== 'effect' || request.worker.type !== 'cli')) {
    throw new Error('추가 컷과 사이 컷은 그림 이펙트의 프레임 단계에서 AI에 요청합니다.')
  }
  if (family === 'states' && (task.kind === 'stage' || (task.kind === 'redo' && (task.redo.kind !== 'cuts' || task.redo.frameIds.length !== 1)))) {
    throw new Error('그릴 상태를 하나 골라 주세요.')
  }
  const judged = KIND_JUDGED_STAGES.includes(ctx.id)
  const singleEffect = family === 'frames' && kindRequest?.settings.kind === 'effect' && kindRequest.settings.effect.frameCount === 1
  const makeEffect = task.kind === 'stage' || (task.kind === 'redo' && task.redo.kind === 'restart')
  const nativeDirectionCheck = family === 'directions' && aiCheck &&
    checkIsOff(ctx.id, { id: 'directions', level: 'notice' }, await readCheckSettings(ctx.asset), checkTrial())
  const workerOverride: PreparedStageRun['workerOverride'] = family === 'poses' && calculatesItemPoses(task)
    ? { type: 'app', job: 'script', name: '아이템 자세 계산' }
    : family === 'grip' && task.kind !== 'check' && kindRequest?.settings.kind === 'item' && !kindRequest.settings.item.held
      ? { type: 'app', job: 'script', name: '아이템 검사' }
    : singleEffect && makeEffect ? { type: 'app', job: 'script', name: '확정 그림 가져오기' }
    : nativeDirectionCheck ? { type: 'app', job: 'script', name: '방향 그림 검사' } : undefined
  const worker = workerOverride ?? request.worker
  // The app's Python makes 02, 03 and a judged kind stage that has no AI redo; the AI only checks them.
  const pythonMakes = family === 'convert' || (judged && ctx.def.runner === 'script' && !aiTileRedo)
  // The app's script also runs the rig stages, and on 04 only the checks again (다시 검사: no new picture, no version).
  const scriptStage = family === 'rig' ||
    (task.kind === 'check' ? family === 'touch' || judged || family === 'directions' : pythonMakes || !!workerOverride)
  if (worker.type === 'app' && (worker.job !== 'script' || !scriptStage)) {
    throw new Error('이 단계에는 해당 앱 작업이 없습니다')
  }
  if (worker.type === 'cli' && ctx.id === '05-wall') throw new Error('벽 세트는 앱의 Python 작업으로 실행합니다.')
  if (worker.type === 'cli' && ctx.id === DOOR_FINISH_STAGE) throw new Error('문틀 벌은 앱의 Python 작업으로 실행합니다.')
  if (worker.type === 'cli' && task.kind !== 'check' && pythonMakes) {
    throw new Error('이 단계는 앱의 Python 작업으로 실행합니다')
  }
  if (worker.type === 'cli' && worker.choice.tool === 'agy' && !options.agyDraw) {
    throw new Error('설정에서 「그림 요청에 agy 쓰기」를 켠 뒤 다시 실행해 주세요')
  }
  if (family === 'design' && task.kind !== 'check' && isTileKind(ctx.asset.meta.kind) && !drawsWithCode(worker)) {
    throw new Error('타일 그림은 Codex 또는 Claude로 그려 주세요.')
  }
  return { family, worker, workerOverride, tile, tileFinish, kindRequest }
}

/**
 * The confirmed inputs the run starts from (`inputs`) and the newest ones (`latestAtStart`). A fresh start takes the
 * newest inputs or the version the person picked; a run that goes on with the draft keeps the draft's inputs and is
 * refused when one of them has moved on and the person has not chosen yet.
 */
async function pickInputs(ctx: StageContext, request: RunStartRequest, options: PrepareStageOptions, draft: PixelDraft | null, run: RunPlan) {
  const { task } = request
  const old = draft?.origin
  const latestAtStart = await newestInputs(ctx)
  const redo = task.kind === 'redo' ? task.redo : null
  const pose = old && activePoseInputs(ctx.id, old)
  if (old && pose) {
    if (redo?.kind === 'restart' || request.inputVersion !== undefined || options.inputVersion !== undefined) {
      throw new Error('자세 확인 일에서 쓸 손질 판을 골라 다시 계산해 주세요.')
    }
    await resolveStageSource(ctx.asset, ctx.id, pose)
    const latestTouch = await new StageStore<PixelDocument>(ctx.asset, TOUCH).latestVersion()
    if (!latestTouch) throw new Error('픽셀 손질을 먼저 확정해 주세요.')
    return { inputs: old.inputs, latestAtStart, pose: { source: pose, latestTouch: versionRef(ctx.asset, latestTouch) } }
  }
  const upstreamStage = ctx.def.inputs[0]
  const inputVersion = request.inputVersion ?? options.inputVersion
  const tileMotionRun = ctx.def.kindPanel === 'tile-motion' && (task.kind === 'stage' || redo?.kind === 'restart')
  const draftVersion = tileMotionRun ? old?.inputs.find(({ stageId }) => stageId === upstreamStage)?.version : undefined
  const startsFromNewest = run.family === 'convert' || (run.family === 'layers' && !redrawsLayer(task)) || (run.family === 'poses' && run.worker.type === 'app') || (run.tileFinish && !old) || ((run.family === 'rig' || run.family === 'directions') && !draft)
  const freshInput = tileMotionRun
    ? draftVersion === undefined || (inputVersion !== undefined && inputVersion !== draftVersion)
    : (startsFromNewest && task.kind === 'stage') || redo?.kind === 'restart'
  let inputs = freshInput ? latestAtStart : old?.inputs ?? latestAtStart
  if (inputVersion !== undefined) {
    if ((!freshInput && !tileMotionRun) || !upstreamStage || !Number.isSafeInteger(inputVersion) || inputVersion < 1) {
      throw new Error('새로 시작할 실행에서 앞 단계의 확정 판 번호를 골라 주세요')
    }
    if (freshInput) {
      const upstream = new StageStore<PixelDocument>(ctx.asset, upstreamStage)
      if (!(await upstream.listVersions()).includes(inputVersion)) throw new Error('고른 앞 단계의 확정 판을 찾을 수 없습니다')
      inputs = [versionRef(ctx.asset, await upstream.readVersion(inputVersion)), ...latestAtStart.filter(({ stageId }) => stageId === MANNEQUIN_STAGE)]
    }
  }
  if (ctx.id === JOINTS && freshInput) inputs = await withFittedModel(ctx, inputs)
  if (!freshInput && ctx.id !== DESIGN) {
    const restart = await selectedRestartInput(ctx, old, latestAtStart)
    if (restart && task.kind !== 'check') throw new Error('새 앞 판에서 다시 실행해 주세요')
    const direction = partsStageDirection(ctx.id)
    for (const input of restart ? [] : old?.inputs ?? []) {
      const latest = latestAtStart.find((latest) => inputKey(latest) === inputKey(input))
      if (!latest || latest.version <= input.version || old?.kept?.some((kept) => hashJson(kept) === hashJson(latest))) continue
      // M10f: a new 07 that left this 08's direction as it was does not hold the 08 up.
      if (direction && input.stageId === DIRECTIONS_STAGE && (await directionInputChange(ctx.asset, direction, input, latest)).same) continue
      throw new Error('바뀐 앞 판을 그대로 쓸지 새 앞 판에서 시작할지 먼저 골라 주세요')
    }
  }
  return { inputs, latestAtStart }
}

/** 06 부위 그림 요청: the parts the run may change, as a prompt section; empty for other runs. */
async function rigJobScope(ctx: StageContext, request: RunStartRequest, draft: PixelDraft | null): Promise<string> {
  const rigJob = request.task.kind === 'stage' ? request.task.rig : undefined
  if (!rigJob) return ''
  const layer = draft && !draft.origin?.pending && rigLayer(draft.document)
  if (!layer || request.seenDraftHash === null) throw new Error('부위 작업본을 먼저 열어 주세요')
  const { job, parts } = rigJob
  if (!Array.isArray(parts) || parts.length < 1 || new Set(parts).size !== parts.length ||
      parts.some((id) => !layer.parts.some((part) => part.id === id && part.role !== 'fx'))) {
    throw new Error('작업본에 있는 서로 다른 부위를 골라 주세요')
  }
  const scope = `고칠 부위 ID · ${parts.join(', ')}`
  if (job === 'redraw-part') {
    const frameId = draft?.document.frames[0]?.id
    const shapeId = frameId && layer.frames[frameId]?.find(({ partId }) => partId === parts[0])?.shapeId
    if (parts.length !== 1 || !layer.shapes.some(({ id, partId }) => id === shapeId && partId === parts[0])) {
      throw new Error('기준 자세에서 다시 그릴 부위 하나를 골라 주세요')
    }
    return scope
  }
  if (job === 'fix-look') {
    const look = await readRigLook(store(ctx).dir)
    const findings = look ? currentLookProblems(look, layer).filter(({ part }) => parts.includes(part)) : []
    if (!look || parts.some((id) => !findings.some(({ part }) => part === id))) {
      throw new Error('지금 작업본의 부위 검토에서 지적받은 부위를 골라 주세요')
    }
    return `${scope}\n지적\n${findings.map(({ part, pose, kind, note }) => `${part} · ${pose} · ${kind} · ${note}`).join('\n')}\n지적받은 부위만 손질하고, 기준 자세에서 합친 그림을 보존하세요. 고치기 전후를 확인하세요.`
  }
  if (job !== 'draw-hidden' || parts.length > 9) throw new Error('가려진 곳은 한 번에 부위 1개부터 9개까지 그릴 수 있습니다')
  return scope
}

/** The document the run starts from: new 시안 (`design`), the draft a check reads, the draft a redo goes on with, or a new document from the inputs. */
interface RunStart {
  /** The inputs after a 시안 run picked them again. */
  inputs: InputRef[]
  design: PreparedStageRun['design']
  baseDocument: PixelDocument | null
  aiDraft: AiDraftSource
}

async function startDocument(ctx: StageContext, request: RunStartRequest, draft: PixelDraft | null, picked: InputRef[], latestAtStart: InputRef[], run: RunPlan): Promise<RunStart> {
  const { task } = request
  const redo = task.kind === 'redo' ? task.redo : null
  const old = draft?.origin
  let inputs = picked
  let design: PreparedStageRun['design'] = null
  let baseDocument: PixelDocument | null = null
  let aiDraft: AiDraftSource = null
  if (run.family === 'design' && task.kind !== 'check') {
    // The legacy stage bridge receives only stage, redo and check tasks.
    const count = (task as Extract<RunTask, { kind: 'stage' | 'redo' }>).design?.count ?? 3
    const fromDraft = redo?.kind === 'reason' || redo?.kind === 'painted'
    const fromCandidate = task.kind === 'redo' ? task.design?.fromCandidate ?? (fromDraft ? old?.candidateId ?? null : null) : null
    if (!Number.isInteger(count) || count < 1 || count > 9) throw new Error('새 시안은 한 번에 1장부터 9장까지 요청할 수 있습니다')
    const candidate = fromCandidate ? (await readCandidates(ctx.asset)).find(({ id }) => id === fromCandidate) : null
    if (fromCandidate && !candidate) throw new Error('다시 그릴 시안을 찾을 수 없습니다')
    if (redo?.kind === 'painted') {
      if (!candidate) throw new Error('고칠 곳을 칠할 시안을 골라 주세요')
      validatePainted(redo.cells, candidate)
    }
    inputs = await designRunInputs(ctx, candidate?.inputs ?? old?.inputs, latestAtStart)
    const band = task.kind === 'redo' && task.design?.band === true
    const edge = band && task.kind === 'redo' && task.design?.edge === true
    const tile = await readTileRequest(ctx.asset)
    if (ctx.asset.meta.nativeTiles && tile?.settings.kind === 'tileset' && tilesetJoinsMaterials(tile.settings.tileset) && !band) {
      throw new Error('합친 시안의 경계 다듬기에서 한 칸 크기로 다시 그려 주세요.')
    }
    if (band) {
      const joins = tile?.settings.kind === 'tileset' && (edge ? tilesetJoinsShape(tile.settings.tileset) : tilesetJoinsMaterials(tile.settings.tileset))
      if (!joins || !(redo?.kind === 'reason' || (edge && redo?.kind === 'painted'))) {
        throw new Error('경계 다듬기는 위와 아래가 모두 재질 에셋인 타일셋에서 할 수 있습니다')
      }
      if (edge && !(await askedEdge(ctx.asset))) throw new Error('16조각 요청 준비를 먼저 마쳐 주세요.')
    }
    design = { count, fromCandidate, ...(band && { band: true }), ...(edge && { edge: true }) }
  } else if (task.kind === 'check') {
    if (!task.question.trim()) throw new Error('확인할 내용을 적어 주세요')
    if (!draft || draft.origin?.pending) throw new Error('확인할 작업본이나 시안을 골라 주세요')
    baseDocument = draft.document
  } else {
    const continuesDraft = run.family === 'touch' || (run.family === 'layers' && redrawsLayer(task)) || run.family === 'mannequin' || (!!draft &&
      (run.family === 'grip' || (run.family === 'poses' && run.worker.type === 'cli') || ((run.family === 'rig' || run.family === 'directions') && !draft.origin?.pending)))
    const usesDraft = !(run.tileFinish && run.worker.type === 'app') && (redo?.kind === 'reason' || redo?.kind === 'painted' || redo?.kind === 'cuts' ||
      (redo?.kind !== 'restart' && continuesDraft))
    if (usesDraft) {
      if (!draft || draft.origin?.pending) throw new Error('다시 요청할 작업본이 없습니다')
      if (request.seenDraftHash === null) throw new Error('다시 요청할 작업본을 먼저 열어 주세요')
      if (redo?.kind === 'painted') validatePainted(redo.cells, draft.document)
      baseDocument = draft.document
      const directionEdit = run.family === 'directions' && redo?.kind === 'painted'
      if (directionEdit && (!request.editorSelection || !Object.values(baseDocument.directions?.drawn ?? {}).includes(request.editorSelection.frameId))) {
        throw new Error('직접 그린 방향 한 컷에서 고칠 곳을 골라 주세요.')
      }
      aiDraft = run.family === 'directions' && !directionEdit ? { from: 'document', document: baseDocument, inputs } : { from: 'draft' }
    } else {
      baseDocument = await inputDraft(ctx, inputs)
      aiDraft = { from: 'document', document: baseDocument, inputs }
    }
  }
  await assertPinned(ctx.asset, inputs)
  // 06 자세 and 04 프레임 hand the AI a document laid out for drawing the cuts.
  if (drawsCuts(run.family) && task.kind !== 'check' && baseDocument && run.kindRequest) {
    const drawingBase = run.family === 'frames' ? await inputDraft(ctx, inputs) : baseDocument
    const old = run.family === 'poses' && run.worker.type === 'app' ? null : draft?.document ?? null
    const drawing = prepareKindDraft(ctx.id, run.kindRequest.settings, drawingBase, old, task)
    if (drawing) aiDraft = { from: 'document', document: drawing, inputs }
  }
  return { inputs, design, baseDocument, aiDraft }
}

/** What the run may change (`scope`) and the cuts it may draw, for the stages that limit them. */
function runScopeFor(ctx: StageContext, task: RunTask, start: RunStart, run: RunPlan): { scope?: RunScope; editableCuts?: string[] } {
  const { baseDocument, aiDraft } = start
  const redo = task.kind === 'redo' ? task.redo : null
  if (run.family === 'grip') return { scope: { cells: false, finish: { kind: 'grip' } } }
  if (run.family === 'poses') {
    if (!baseDocument) return {}
    const cuts = redo?.kind === 'cuts' ? redo.frameIds : undefined
    const scope = {
      cells: aiDraft?.from === 'document' || !!cuts,
      finish: aiDraft?.from === 'draft' || cuts ? { kind: 'poses' as const, poses: posesForFrames(baseDocument, cuts) } : null
    }
    return { scope, editableCuts: cuts }
  }
  if (run.family === 'states') return redo?.kind === 'cuts' ? { scope: { cells: true, finish: null }, editableCuts: redo.frameIds } : {}
  if (run.family === 'frames') {
    const scope = { cells: true, finish: null }
    const cutRedo = effectCutRedo(redo)
    if (cutRedo) return { scope, editableCuts: cutRedo.frameIds }
    if (aiDraft?.from !== 'draft' || !baseDocument) return { scope }
    const editableCuts = baseDocument.frames.slice(1).map(({ id }) => id)
    if (!editableCuts.length) throw new Error('첫 컷은 픽셀 단계에서 확정한 그림입니다. 두 번째 이후 컷을 만든 뒤 다시 요청해 주세요.')
    return { scope, editableCuts }
  }
  if (!run.tile || run.worker.type !== 'cli' || task.kind === 'check' || (run.family !== 'touch' && !run.tileFinish)) return {}
  if (redo?.kind !== 'painted' || !redo.cells.length) throw new Error('AI에게 맡길 칸을 먼저 칠해 주세요.')
  if (run.tileFinish && baseDocument?.finish?.kind !== ctx.def.kindPanel) throw new Error('마무리 단계를 먼저 실행하고 받아들여 주세요.')
  const scope = { cells: true, finish: null, durations: false, painted: redo.cells }
  if (run.family === 'touch') return { scope }
  if (ctx.id === '05-tileset') {
    if (task.kind !== 'redo' || !task.tileCut || !baseDocument?.frames.some(({ id }) => id === task.tileCut)) throw new Error('고칠 타일을 골라 주세요.')
    return { scope, editableCuts: [task.tileCut] }
  }
  if (task.kind === 'redo' && task.tileCut) throw new Error('재질 다시 요청은 모든 변형을 함께 고칩니다. 변형을 하나만 고르지 않습니다.')
  return { scope }
}

interface PromptParts {
  guide: string
  spec: CharacterSpec
  tile: TileKindRequestFile | null
  design: PreparedStageRun['design']
  task: RunTask
  /** The trimmed 「다시 요청한 이유」, or empty. */
  reason: string
  rigScope: string
}

/**
 * W66: the view a request names; a camera (쿼터뷰 included) wins over the older side/top view. A request saved before
 * its defaults carried the camera takes the camera of the profile it was made with.
 */
const DEFAULTS_VIEW = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' } as const

/**
 * W75 size: the side view of the character's plan in its 그리기 자세, as long ÷ tall (물개 about 2.8), for the design's
 * words; null without a plan.
 */
export function planSideAspect(meta: StageContext['asset']['meta']): number | null {
  const ref = assetBodyPlan(meta)
  if (!ref) return null
  const plan = bodyPlanFor(ref)
  const view = { azimuth: 270, elevation: 0 }
  const fit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view), view, scale: 40, ground: { x: 0, y: 0 } }
  const b = screenBounds(fit, posedModel(fit))
  const tall = b.bottom - b.top
  return tall > 0 ? (b.right - b.left) / tall : null
}

/**
 * The size words of a stage prompt: 「키 48px」, or for a body measured by its length 「몸길이 48px(사람 키 48px의 1배)」.
 * W75 size: a long body's design is not held to the square canvas; it is drawn in its plan's side proportions.
 */
export function promptSize(defaults: StageDefaults, design: boolean, sideAspect: number | null, side: boolean): { size: string; design: string } {
  const { width, height } = defaults.canvas
  const length = defaults.bodySize?.measure === 'length' ? defaults.bodySize : null
  const size = length ? `${MEASURE_WORDS.length} ${length.cells}px(사람 키 ${length.personHeight}px의 ${timesText(length.times)})` : `키 ${defaults.characterHeight}px`
  // 흠 19: a design draws a large original; the cell size is where 02 shrinks it, so it must not filter the original.
  const shrink = '시안 원본은 크게 그리고 원본 크기로 거르지 않습니다.'
  const shape = !length ? `원본의 가로세로 비율만 ${aspect(width, height)}에 가깝게 맞춥니다.`
    : `몸길이가 캔버스 가로를 넘어도 됩니다. 픽셀 단계가 몸길이에 맞춰 줄이고 캔버스를 넓힙니다.${side && sideAspect ? ` 몸 전체가 들어가게, 이 몸 틀을 옆에서 본 비율(가로:세로 약 ${Number(sideAspect.toFixed(1))}:1)대로 그립니다.` : ''}`
  return { size, design: design ? `\n${shrink} ${shape}` : '' }
}

function requestCamera(spec: CharacterSpec, meta: StageContext['asset']['meta']) {
  return characterViewpoint({ view: spec.defaults.view, camera: spec.defaults.camera ?? spec.profile?.camera }, meta).camera
}

export function stagePrompt(ctx: StageContext, { guide, spec, tile, design, task, reason, rigScope }: PromptParts): string {
  const work = task.kind === 'check' ? `읽기 전용 검사\n${task.question}` : reason ? `다시 요청한 이유\n${reason}` : ''
  const scope = task.kind === 'redo' && task.redo.kind === 'restart' ? '시작점은 앞 단계의 지정된 확정 판입니다.' : ''
  const { width, height } = spec.defaults.canvas
  const camera = requestCamera(spec, ctx.asset.meta)
  const { initialPose, partRig, composition } = ctx.asset.meta
  const portrait = isPortrait(composition)
  const sized = portrait ? null : promptSize(spec.defaults, !!design,
    spec.defaults.bodySize?.measure === 'length' ? planSideAspect(ctx.asset.meta) : null, camera === 'side')
  const portraitLabel = portraitView(composition)?.label
  const view = portraitLabel ?? (design && initialPose && !design.mannequinReference ? poseGuide(initialPose, camera, partRig, undefined, composition).view : DEFAULTS_VIEW[camera])
  const canvas = design
    ? tile ? '' : `시점 ${view}${sized?.design ?? ''}`
    : `기준 캔버스 ${width}×${height}${tile ? '' : ` · ${portraitLabel ?? DEFAULTS_VIEW[camera]}${sized ? ` · ${sized.size}` : ''}`}`
  const palette = design || (ctx.id === DESIGN && tile?.settings.kind === 'tileset') ? ''
    : spec.defaults.palette ? `팔레트 ${spec.defaults.palette.join(' ')}` : `최대 ${spec.defaults.maxColors}색`
  const settings = tile?.settings
  const motifTileSize = settings?.kind === 'material' && (design || task.kind === 'redo') ? settings.material.tileSize
    : design && settings?.kind === 'wall' && isBoxWall(settings.wall) && settings.wall.material.source === 'words' ? settings.wall.tileSize
      : null
  const motif = motifTileSize === null ? '' : materialPattern.request.replace('{pixels}', String(minMaterialMotifPixels(motifTileSize)))
  return [guide, `에셋 요청 글\n${spec.request}`, spec.profile?.style ? `게임 그림체\n${spec.profile.style}` : '',
    canvas, palette, scenePrompt(ctx.asset.meta.kind, spec.defaults), motif, !design && preserveCharacterComposition(composition), work, scope, rigScope].filter(Boolean).join('\n\n')
}

/**
 * M12d (design-m12d 3-3): 「부위로 몸 틀 초안 만들기」 starts (or goes on with) the character's own 몸 틀 from the rule
 * draft of its confirmed 06, and the run's AI edits that plan only. No AI draft of 06: the run ends without waiting.
 */
async function prepareBodyRun(request: RunStartRequest, ctx: StageContext, options: PrepareStageOptions): Promise<PreparedStageRun> {
  if (ctx.id !== PARTS || request.worker.type !== 'cli') throw new Error('부위로 몸 틀 초안 만들기는 부위 단계에서 AI로 실행합니다')
  const problem = await partsSourceProblem(ctx.asset)
  if (problem) throw new Error(problem)
  const bodyPlan = await startBodyPlan(ctx.asset.lib, { parts: ctx.asset.meta.assetId }, '')
  const view = await openBodyPlan(ctx.asset.lib, bodyPlan)
  const source = await readPartsSource(ctx.asset)
  const resourceRoot = options.resourceRoot ?? process.cwd()
  const guide = await readFile(join(resourceRoot, 'resources', 'stages', 'body-from-parts.md'), 'utf8')
  const prompt = [guide, `에셋 요청 글\n${(await readCharacterSpec(ctx.asset)).request}`, `body_read_parts가 줄 내용(그림은 도구로 봅니다)\n${partsText(view, source).join('\n')}`].join('\n\n')
  return {
    asset: ctx.asset, ctx, target: request.target, task: request.task, worker: request.worker, draft: await readDraft(ctx), baseDocument: null, aiDraft: null,
    inputs: [source.parts], latestAtStart: await newestInputs(ctx), spec: await readCharacterSpec(ctx.asset), prompt, resourceRoot, design: null,
    pythonPath: options.pythonPath, bodyPlan
  }
}

/** What 「자세 잡기」 tells the AI; the motion itself is read with a tool. */
export async function poseRunPrompt(resourceRoot: string, request: string): Promise<string> {
  return await readFile(join(resourceRoot, 'resources/stages/motion-pose.md'), 'utf8') + `\n요청 · ${request}`
}

/** W55b 「AI 초안 받기」: a words-only run beside the 모형; its answer goes to the library, not to this stage. */
async function prepareMotionDraftRun(request: RunStartRequest, ctx: StageContext, options: PrepareStageOptions): Promise<PreparedStageRun> {
  const { task } = request
  if (ctx.id !== MANNEQUIN_STAGE || task.kind !== 'motionDraft' || request.worker.type !== 'cli') throw new Error('AI 초안은 캐릭터 모형에서 AI로 받습니다')
  const resourceRoot = options.resourceRoot ?? process.cwd()
  const session = task.poseId ? await poseContext(ctx.asset, task.poseId) : undefined
  const base = session?.view
  const linked = session?.copies.find((copy) => copy.id === task.poseId)?.sketch
  // A sketch thrown away leaves an ordinary copy.
  const sketchId = linked && await readSketch(ctx.asset, linked) ? linked : undefined
  const poseRun = base ? { assetId: request.target.assetId, resourceRoot, pythonPath: options.pythonPath, base, edits: [], body: session!.fit, size: session!.size, feel: session!.copies.find((copy) => copy.id === task.poseId)?.feel,
    ...(sketchId && { sketch: sketchId }) } : undefined
  const prompt = poseRun ? await poseRunPrompt(resourceRoot, task.request)
    : await motionDraftRunPrompt(ctx.asset, task)
  return {
    asset: ctx.asset, ctx, target: request.target, task, worker: request.worker, draft: await readDraft(ctx), baseDocument: null, aiDraft: null,
    inputs: [], latestAtStart: await newestInputs(ctx), spec: await readCharacterSpec(ctx.asset), prompt, resourceRoot, poseRun,
    design: null, pythonPath: options.pythonPath
  }
}

/** W228 「8컷 시안 받기」: one picture from the character's 모형; only Codex draws it. */
async function prepareMotionSketchRun(request: RunStartRequest, ctx: StageContext, options: PrepareStageOptions): Promise<PreparedStageRun> {
  const { task, worker } = request
  if (ctx.id !== MANNEQUIN_STAGE || task.kind !== 'motionSketch' || worker.type !== 'cli' || worker.choice.tool !== 'codex') throw new Error('8컷 시안은 캐릭터 모형에서 Codex로 받습니다')
  const problem = sketchAskProblem(task)
  if (problem) throw new Error(problem)
  await poseContext(ctx.asset)
  return {
    asset: ctx.asset, ctx, target: request.target, task, worker, draft: await readDraft(ctx), baseDocument: null, aiDraft: null,
    inputs: [], latestAtStart: await newestInputs(ctx), spec: await readCharacterSpec(ctx.asset), prompt: task.request,
    resourceRoot: options.resourceRoot ?? process.cwd(), design: null, pythonPath: options.pythonPath
  }
}

/** W245 표정: one AI step beside the confirmed 손질; the 손질 draft is not touched. */
async function prepareFaceRun(request: RunStartRequest, ctx: StageContext, options: PrepareStageOptions): Promise<PreparedStageRun> {
  const { task, worker } = request
  if (ctx.id !== TOUCH) throw new Error('표정은 손질에서 만듭니다')
  await assertFaceJob({ asset: ctx.asset, worker, task })
  return {
    asset: ctx.asset, ctx, target: request.target, task, worker, draft: await readDraft(ctx), baseDocument: null, aiDraft: null,
    inputs: [], latestAtStart: await newestInputs(ctx), spec: await readCharacterSpec(ctx.asset), prompt: '',
    resourceRoot: options.resourceRoot ?? process.cwd(), design: null, pythonPath: options.pythonPath
  }
}

async function assertPinned(asset: PreparedStageRun['asset'], inputs: InputRef[]): Promise<void> {
  for (const input of inputs) {
    if (isAssetInputRef(input)) await readAssetOutput(asset.lib.root, input)
    else await readPinned(asset, input)
  }
}

export async function assertStageInputs(prepared: PreparedStageRun): Promise<void> {
  await assertPinned(prepared.asset, prepared.inputs)
  if (prepared.pose) {
    await resolveStageSource(prepared.asset, prepared.ctx.id, prepared.pose.source)
    const current = await new StageStore<PixelDocument>(prepared.asset, TOUCH).latestVersion()
    if (!current || !samePoseInput(versionRef(prepared.asset, current), prepared.pose.latestTouch)) {
      throw new Error('실행하는 사이 손질 판이 바뀌었습니다. 자세 확인에서 다시 계산해 주세요.')
    }
  }
  if (prepared.pixelSelectionHash) {
    const draft = await readDraft(prepared.ctx)
    if (!draft || await pixelTaskRunHash(prepared.ctx, draft) !== prepared.pixelSelectionHash) {
      throw new Error('실행하는 사이 픽셀 원본이나 정리 선택이 바뀌었습니다. 다시 실행해 주세요.')
    }
  }
  const newest = await newestInputs(prepared.ctx)
  if (hashJson(newest) !== hashJson(prepared.latestAtStart) ||
      (prepared.design && hashJson(await designRunInputs(prepared.ctx, prepared.inputs, newest)) !== hashJson(prepared.inputs))) {
    throw new Error('실행하는 사이 앞 판이 바뀌었습니다. 사용할 앞 판을 확인하고 다시 실행해 주세요')
  }
}

function acceptedOrigin(prepared: PreparedStageRun, runId: string): DraftOrigin {
  const kept = prepared.latestAtStart.filter((latest) => prepared.inputs.some((input) => inputKey(input) === inputKey(latest) && input.version < latest.version))
  return {
    inputs: prepared.inputs,
    startedFrom: prepared.aiDraft?.from === 'draft' ? prepared.draft?.origin?.startedFrom ?? null
      : prepared.task.kind === 'stage' && prepared.task.tilePack ? null : prepared.inputs[0] ?? null,
    runId,
    ...(prepared.pose && { pose: prepared.pose.source }),
    ...(kept.length ? { kept } : {})
  }
}

export async function withStageAcceptance<T>(prepared: PreparedStageRun, runId: string, accept: () => Promise<T>, guard?: () => void): Promise<T> {
  return graphLock(prepared.asset, async () => {
    guard?.()
    await assertStageInputs(prepared)
    const before = await readDraft(prepared.ctx)
    if (hashJson(before?.origin ?? null) !== hashJson(prepared.draft?.origin ?? null)) {
      throw new Error('작업본의 시작 판이 바뀌었습니다. 다시 실행해 주세요')
    }
    // The callback may take the draft lock, but must never take the graph lock again.
    const result = await accept()
    await store(prepared.ctx).updateOrigin(before?.origin, acceptedOrigin(prepared, runId))
    return result
  })
}

export interface PixelStageResult extends Pick<RunResult, 'cleaned' | 'cleanedCells' | 'cleanupReview'> {
  methodScript?: false
  keptDraft?: boolean
  document: PixelDocument
  checks: StageCheck[]
  proposals: Proposal[]
  kind?: KindArtifacts
  /** M19: checks the script skipped because the asset turned them off. */
  skipped?: SkippedCheck[]
}

export function parseScriptResult(raw: unknown): PixelStageResult {
  const data = asRecord(raw, '픽셀 실행 결과')
  return {
    document: parsePixelDocument(data.document),
    checks: asArray(data.checks, '저장한 픽셀 실행의 검사') as StageCheck[],
    proposals: asArray(data.proposals, '저장한 픽셀 실행의 제안') as Proposal[],
    ...(data.kind ? { kind: data.kind as KindArtifacts } : {}),
    ...(Array.isArray(data.skipped) ? { skipped: data.skipped as SkippedCheck[] } : {}),
    ...(data.cleanupReview === undefined ? {} : { cleanupReview: parseCleanupReview(data.cleanupReview) }),
    ...readCleanFields(data.cleaned, data.cleanedCells)
  }
}

function checkedEffectDrawing(prepared: PreparedStageRun, candidate: PixelDocument): PixelDocument {
  const { ctx, task, draft } = prepared
  if (ctx.id !== EFFECT_FRAMES_STAGE || prepared.asset.meta.kind !== 'effect' ||
      (task.kind !== 'stage' && task.kind !== 'redo')) return candidate
  const { document, blockedWhy } = protectEffectCuts(draft?.document, candidate)
  if (blockedWhy) throw new Error(blockedWhy)
  return document
}

async function replaceRunDraft(prepared: PreparedStageRun, document: PixelDocument, runId: string, guard?: () => void): Promise<void> {
  try {
    await store(prepared.ctx).replaceDraft(document, `run:${runId}`, acceptedOrigin(prepared, runId), prepared.draft, guard)
  } catch (error) {
    if (!(error instanceof StaleStageDraftError)) throw error
    throw new Error('실행 중 작업본이 바뀌어 결과를 작업본에 넣지 않았습니다. 현재 작업본을 확인하고 다시 실행해 주세요.', { cause: error })
  }
}

export async function saveTilePack(prepared: PreparedStageRun, result: Pick<PixelStageResult, 'document' | 'checks'>, runId: string, guard: () => void) {
  await graphLock(prepared.asset, async () => {
    guard()
    await assertStageInputs(prepared)
    const tile = await readTileDrawingRequest(prepared.asset)
    const { document } = result
    if (tile?.settings.kind !== 'material' || tile.request !== prepared.spec.request ||
        tile.settings.material.tileSize !== document.width ||
        (prepared.ctx.def.kindPanel === 'tileset' && (tile.settings.material.view === 'quarter') !== !!prepared.tilePackQuarter) ||
        document.height !== (prepared.tilePackQuarter ? tilesetTileSize(prepared.tilePackQuarter).height : document.width) ||
        hashJson(tile.defaults.palette?.map((color) => color.toLowerCase()) ?? []) !== hashJson(document.palette)) {
      throw new Error('실행 중 재질 요청, 칸 크기 또는 팔레트가 바뀌었습니다. 바뀐 설정으로 다시 그려 주세요.')
    }
    await saveStageArtifacts(prepared.ctx, result.document, { checks: result.checks, proposals: [] })
    await replaceRunDraft(prepared, result.document, runId, guard)
  })
}

export async function acceptFreshDocument(prepared: PreparedStageRun, document: PixelDocument, runId: string, guard?: () => void): Promise<void> {
  if (![TOUCH, DIRECTIONS_STAGE, LAYERS_STAGE, '05-item', '06-poses', '04-frames'].includes(prepared.ctx.id) || prepared.aiDraft?.from !== 'document') throw new Error('이 실행은 새 작업본을 만들지 않습니다')
  await graphLock(prepared.asset, async () => {
    guard?.()
    await assertStageInputs(prepared)
    const next = prepared.ctx.id === TOUCH ? await withOldTouch(prepared.ctx, document, prepared.draft?.document) : document
    await replaceRunDraft(prepared, checkedEffectDrawing(prepared, next), runId, guard)
  })
}

export interface PixelStageOptions {
  pythonPath?: string
  signal?: AbortSignal
  progress?: (line: string, done: number | null, total: number | null) => void
  cleanupJudge?: CleanupJudge
  cleanupDiagnostic?: (error: unknown) => void
  tileRepair?: PixelDocument
  cleanupPreview?: { review: CleanupReview; request: RunCleanupPreviewRequest }
}

const runProcess = promisify(execFile)

function isCharacterPixelStage(ctx: StageContext): boolean {
  return ctx.id === PIXEL && ctx.asset.meta.kind === 'character' && ctx.asset.meta.method === 'pixel'
}

export async function designPng(ctx: StageContext, input: InputRef): Promise<Buffer> {
  const design = (await readPinned(ctx.asset, input)).document.layers.find((layer) => layer.kind === 'reference')
  if (!design) throw pixelFailure('확정한 디자인 판에 시안 PNG가 없습니다', undefined, {
    cause: 'design', result: '픽셀 변환을 시작하지 못했습니다.', reason: '확정한 판에 시안 PNG가 없습니다.',
    judgment: '읽을 원본이 없습니다.', next: '디자인 단계에서 시안 PNG를 확인하고 입력 판을 다시 골라 주세요.'
  })
  return ctx.asset.blobs.get(design.image)
}

export async function candidatePng(ctx: StageContext, candidateId: string) {
  const candidate = (await readCandidates(ctx.asset)).find(({ id }) => id === candidateId)
  if (!candidate) throw new Error('변환할 디자인 시안을 골라 주세요.')
  const png = await ctx.asset.blobs.get({ hash: candidate.blob, ext: 'png' })
  return { candidate, png }
}

function validTileColors(colors: unknown): colors is string[] {
  return Array.isArray(colors) && colors.length <= 64 &&
    colors.every((color) => typeof color === 'string' && /^#[\da-fA-F]{6}$/.test(color))
}

export async function previewTilePalette(
  target: StageTarget, version: number, logicalSize: PixelLogicalSize | undefined, additions: string[], options: PrepareStageOptions
): Promise<Extract<TilePalettePreview, { ok: true }>> {
  const ctx = await stageContext(target)
  const tile = await readTileRequest(ctx.asset)
  if (!tile || ctx.id !== PIXEL) throw new Error('타일의 픽셀 단계에서 팔레트를 미리 볼 수 있습니다.')
  // W95: 02 of a box wall composes in the material's own colours; its palette step is 03.
  if (tile.fit === 'box-wall' || tile.fit === 'box-door' || ctx.asset.meta.nativeTiles ||
      tile.settings.kind === 'material' || tile.settings.kind === 'tileset') return { ok: true, skipped: true }
  if (!validTileColors(additions)) throw new Error('팔레트에 넣을 색을 다시 골라 주세요.')
  refuseLogicalSize({ kind: 'stage', logicalSize })
  const design = new StageStore<PixelDocument>(ctx.asset, DESIGN)
  if (!Number.isSafeInteger(version) || !(await design.listVersions()).includes(version)) {
    throw new Error('미리 볼 디자인 확정 판을 골라 주세요.')
  }
  const input = versionRef(ctx.asset, await design.readVersion(version))
  const { defaults: { palette, maxColors } } = await readCharacterSpec(ctx.asset)
  const python = options.pythonPath ?? 'python3'
  const probe = await checkPython(python)
  if (!probe.ok) throw new CodedError(probe.error, probe.code)
  // W185: a wall sheet drawn on its piece frame keeps its own pixels; only one confirmed from a larger 시안 is fitted.
  if (pieceWallOf(tile.settings) && !await confirmedFrom(ctx.asset, sha256(await designPng(ctx, input)))) return { ok: true, skipped: true }
  const dir = await mkdtemp(join(tmpdir(), 'aixel-tile-palette-'))
  try {
    const source = await designPng(ctx, input)
    const { fixedPalette, requiredColors } = await prepareTilePixelInputs({ asset: ctx.asset, inputs: [input] }, tile, true, dir, palette)
    const kindSpec = tileStageSpec(tile.settings, await acceptedEdge(ctx.asset))
    await writeFile(join(dir, 'input.png'), source)
    await writeJsonAtomic(join(dir, 'input.json'), {
      palette: fixedPalette, requiredColors, maxColors, fit: tile.fit, kindSpec, logicalSize, paletteAdditions: additions
    })
    const { stdout } = await runProcess(python, [
      '-B', join(options.resourceRoot ?? process.cwd(), 'python', 'stage.py'), '--tile-palette', dir
    ], { timeout: 45_000 })
    const report = JSON.parse(stdout) as Omit<TilePaletteReview, 'ok' | 'before' | 'after' | 'tileSize'> | { skipped: true }
    if ('skipped' in report) return { ok: true, skipped: true }
    const [before, after] = await Promise.all(['before', 'after'].map(async (name) =>
      `data:image/png;base64,${(await readFile(join(dir, `${name}.png`))).toString('base64')}`))
    const settings = tile.settings
    const tileSize = settings.kind === 'door' ? settings.door.tileSize : settings.wall.tileSize
    return { ok: true, ...report, before, after, tileSize }
  } catch (error) {
    const detail = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
    throw detail ? new Error(detail, { cause: error }) : error
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * W75 size: a character measured by its 몸길이 (bodySize.ts) tells the pixel script the length; the script works out the
 * height from the picture's own proportions. Others send nothing more and are fitted by `characterHeight`, as before.
 */
function bodyLength(defaults: StageDefaults): { bodyLength?: number } {
  return defaults.bodySize?.measure === 'length' ? { bodyLength: defaults.bodySize.cells } : {}
}

function pixelFailure(reason: string, error?: unknown, report?: unknown): Error {
  const fields = report as Record<string, unknown> | undefined
  if (fields && (fields.cause === 'design' || fields.cause === 'size' || fields.cause === 'tool' || fields.cause === 'grid') &&
      typeof fields.result === 'string' && typeof fields.reason === 'string' &&
      typeof fields.judgment === 'string' && typeof fields.next === 'string') {
    const message = `결과 ${fields.result} · 원인 [${fields.cause}] ${fields.reason} · 판단 ${fields.judgment} · 다음 작업 ${fields.next}`
    const code = knownErrorCode(fields.code)
    return code ? new CodedError(message, code, { cause: error }) : new Error(message, { cause: error })
  }
  return new Error(`결과 픽셀 결과를 만들지 못했습니다. · 원인 [tool] ${reason} · 판단 확인할 변환 결과가 없습니다. · 다음 작업 Python 설정과 실행 기록을 확인하고 다시 실행해 주세요.`, { cause: error })
}

function characterPictureFit(ctx: StageContext): PictureFit | undefined {
  return isPortrait(ctx.asset.meta.composition) ? 'object' : undefined
}

interface GridCheckSettings extends PixelizationSize {
  stageId: string; maxColors: number; palette: string[] | null; widen: false; outline: 'darkest' | null; check: false
  fromDesign: false; fromScene: false; skip: ReturnType<typeof skipPatterns>; fit?: PictureFit; directHeight?: boolean; keepSpecks?: boolean
}

export function pixelizationSettings(ctx: StageContext, defaults: CharacterSpec['defaults'], size: PixelizationSize): GridCheckSettings {
  const { palette, maxColors } = defaults
  return {
    stageId: PIXEL, ...size, maxColors, palette, widen: false, outline: outlineRule(ctx.asset.meta),
    check: false, fromDesign: false, fromScene: false, skip: [],
    fit: characterPictureFit(ctx), directHeight: !isPortrait(ctx.asset.meta.composition)
  }
}

export function kindPixelizationSettings(ctx: StageContext, kind: NonNullable<Awaited<ReturnType<typeof readKindPixelization>>>): GridCheckSettings {
  const { defaults, fit, targetSize } = kind
  return {
    ...pixelizationSettings(ctx, defaults, { ...defaults.canvas, characterHeight: defaults.characterHeight }),
    fit, directHeight: undefined, keepSpecks: targetSize.kind === 'effect' || undefined
  }
}

/** The app's own checks (02) on a picture at the game's size. Nothing in it is changed. */
async function checkGridPicture(
  png: Buffer, settings: GridCheckSettings, dir: string, resourceRoot: string,
  python: string, options: PixelStageOptions, inputs: InputRef[] = []
) {
  await mkdir(dir, { recursive: true })
  await Promise.all([
    writeFile(join(dir, 'input.png'), png),
    writeJsonAtomic(join(dir, 'input.json'), { ...settings, inputs, cells: null, reason: null })
  ])
  await runPixelScript({ resourceRoot }, python, dir, options)
  const report = await readPixelReport(dir)
  const bytes = await readFile(join(dir, 'result.png')).catch((error: unknown) => {
    throw pixelFailure('픽셀 스크립트의 결과 PNG를 읽을 수 없습니다.', error)
  })
  const image = decodePng(bytes)
  validatePixelOutput(image, report.palette, settings.palette, settings, settings.maxColors)
  return { checks: report.checks, proposals: report.proposals, skipped: report.skipped ?? [] }
}

function validatePixelOutput(image: Rgba, palette: string[], inputPalette: string[] | null, canvas: PixelLogicalSize, maxColors: number, ownColours = false) {
  const colors = new Set(palette)
  if ((inputPalette && hashJson(palette) !== hashJson(inputPalette)) ||
      (!inputPalette && colors.size > maxColors) ||
      image.height !== canvas.height || image.width !== canvas.width) {
    throw pixelFailure('픽셀 결과의 캔버스 또는 팔레트가 설정과 다릅니다.')
  }
  // W95: a composed box wall keeps its material's colours until 03; the palette is only what 03 will map it to.
  if (ownColours) return 0
  const used = new Set<string>()
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color === null) continue
      if (!colors.has(color)) throw pixelFailure('픽셀 스크립트가 팔레트 밖 색 또는 반투명 칸을 만들었습니다.')
      used.add(color)
    }
  }
  return used.size
}

async function checkedKindPixelizationInput(prepared: PreparedStageRun) {
  const { ctx } = prepared
  if (ctx.id !== PIXEL || prepared.aiDraft?.from !== 'document') return null
  const { kindPixelization: taken } = await readPinned(ctx.asset, prepared.inputs[0])
  if (!taken) return null
  const kind = await readKindPixelization(ctx.asset)
  if (!kind || kind.settingsHash !== taken.settingsHash) {
    throw new Error('픽셀화 설정이 바뀌었습니다. 디자인에서 다시 픽셀화해 주세요.')
  }
  return { taken, kind }
}

/** W174: whether 03 정리 starts from a picture the AI painted on the grid: its colours and lone cells are meant. */
async function cleansDrawnPicture({ ctx, inputs, task }: PreparedStageRun): Promise<boolean> {
  if (ctx.id !== CLEAN || ctx.asset.meta.outline || (task.kind === 'redo' && task.redo.kind === 'painted')) return false
  const [design] = (await readPinned(ctx.asset, inputs[0])).inputs
  return !!design && design.stageId === DESIGN && !!(await readPinned(ctx.asset, design)).kindPixelization?.drawn
}

/** W185: refuses a wall or door design larger than its grid; one a confirmed 02 was already made from is read as before. */
async function checkDesignGrid({ ctx, inputs }: PreparedStageRun, settings: TileKindRequestFile['settings'], source: Buffer) {
  if (settings.kind !== 'wall' && settings.kind !== 'door') return null
  const { candidateId } = await readPinned(ctx.asset, inputs[0])
  const candidate = candidateId ? (await readCandidates(ctx.asset)).find(({ id }) => id === candidateId) : undefined
  const blob = sha256(source)
  const { width, height } = decodePng(source)
  const design = candidate?.blob === blob ? candidate : { tool: 'human', blob, width, height, runId: null }
  const redraw = await gridRedraw(ctx.asset, settings, design)
  if (redraw) throw pixelFailure(redraw.text, undefined, {
    cause: 'design', result: '벽 칸에 맞는 그림이 아닙니다.', reason: redraw.text,
    judgment: '큰 그림은 줄이지 않습니다.', next: `디자인 단계에서 「${redraw.label}」를 눌러 주세요.`
  })
  if (pieceWallOf(settings)) return { confirmed: await confirmedFrom(ctx.asset, blob) }
  return { confirmed: false, cell: await designCell(ctx.asset, settings, design) }
}

/** A material 시안 that is not on its cell grid: running again cannot help, so the screen offers another 시안. */
function materialDesignFailure(reason: string, error?: unknown): Error {
  return pixelFailure(reason, error, {
    cause: 'design', result: '재질 칸에 맞는 그림이 아닙니다.', reason,
    judgment: '큰 그림은 줄이지 않습니다.', next: '디자인 단계에서 다른 시안을 고르거나 다시 요청해 주세요.'
  })
}

function directMaterialPalette(prepared: PreparedStageRun, source: Buffer, { tileSize, variants }: { tileSize: number; variants: number }): string[] {
  try {
    return verifyDirectMaterial(prepared, decodePng(source), tileSize, variants)
  } catch (error) {
    throw materialDesignFailure((error instanceof Error ? error.message : String(error)).replaceAll('\n', ' '), error)
  }
}

export async function runPixelStage(prepared: PreparedStageRun, dir: string, options: PixelStageOptions = {}): Promise<PixelStageResult> {
  const { ctx } = prepared
  const baseDocument = options.tileRepair ?? prepared.baseDocument
  const asked = !!options.tileRepair || prepared.task.kind === 'check' && prepared.worker.type === 'app'
  if (asked && ctx.id === DIRECTIONS_STAGE) {
    await assertStageInputs(prepared)
    options.signal?.throwIfAborted()
    await writeDirectionCheckInputs(prepared, dir)
    return runDirectionCheck(prepared, dir, null, () => options.signal?.throwIfAborted(), options)
  }
  if (ctx.id === JOINTS || ctx.id === PARTS) {
    await assertStageInputs(prepared)
    options.signal?.throwIfAborted()
    return runRigStage(prepared, dir, options)
  }
  if (isDirectionParts(ctx.id)) return runDirectionParts(prepared, dir, options)
  if (KIND_JUDGED_STAGES.includes(ctx.id)) {
    await assertStageInputs(prepared)
    const tile = await readTileRequest(ctx.asset)
    if (tile && (ctx.def.kindPanel === tile.settings.kind || (tile.settings.kind === 'tileset' && ctx.id === MATERIAL_FINISH_STAGE))) return runTileFinishing(prepared, dir, options)
    if (tile && ctx.def.kindPanel === 'tile-motion') return runTileMotion(prepared, dir, options)
    return runKindFinishing(prepared, dir, options)
  }
  if (ctx.id === '04-frames' && prepared.aiDraft?.from === 'document' && prepared.aiDraft.document.frames.length === 1) {
    await assertStageInputs(prepared)
    return { document: prepared.aiDraft.document, checks: [], proposals: [] }
  }
  if ((!asked && ctx.id !== PIXEL && ctx.id !== CLEAN) || (asked && ctx.id !== TOUCH && !options.tileRepair) || !baseDocument) throw new Error('이 단계에는 픽셀 스크립트가 없습니다')
  await assertStageInputs(prepared)
  options.signal?.throwIfAborted()
  const python = options.pythonPath ?? prepared.pythonPath ?? 'python3'
  const probe = await checkPython(python)
  if (!probe.ok) throw pixelFailure(probe.error, new CodedError(probe.error, probe.code))
  options.signal?.throwIfAborted()
  const runDir = resolve(dir)
  if (options.cleanupPreview) {
    if (!isCleanupReviewStage(prepared)) throw new Error('이 실행의 정리 선택을 바꿀 수 없습니다.')
    return changeCleanupPreview(prepared, runDir, python, options.cleanupPreview, options)
  }
  await mkdir(runDir, { recursive: true })
  const fromDesign = !options.tileRepair && ctx.id === PIXEL && prepared.aiDraft?.from === 'document'
  const kindInput = options.tileRepair ? null : await checkedKindPixelizationInput(prepared)
  const kind = kindInput?.kind ?? (fromDesign ? await readKindPixelization(ctx.asset) : null)
  if (kindInput || kind || (fromDesign && isCharacterPixelStage(ctx))) {
    const { defaults } = kind ?? prepared.spec
    const taken = kindInput?.taken
    const picture = taken ? { bytes: await ctx.asset.blobs.get(taken.result), palette: taken.palette }
      : gridPicture(await designPng(ctx, prepared.inputs[0]), { ...defaults, floor: gridFloor(ctx.asset.meta, defaults.canvas) })
    const { bytes, palette } = picture
    const image = decodePng(bytes)
    if (kindInput) validatePixelization(image, kindInput.taken.targetSize, kindInput.kind.defaults.palette ?? palette)
    const checked = await checkGridPicture(bytes, {
      ...(kind ? kindPixelizationSettings(ctx, kind) : pixelizationSettings(ctx, defaults, { ...defaults.canvas, characterHeight: defaults.characterHeight })),
      palette, skip: skipPatterns(PIXEL, await readCheckSettings(ctx.asset), checkTrial())
    }, runDir, prepared.resourceRoot, python, options, prepared.inputs)
    await assertStageInputs(prepared)
    return {
      document: pixelDocument(image.width, image.height, palette, await ctx.asset.blobs.put(bytes, 'png')),
      checks: checked.checks, proposals: checked.proposals, skipped: checked.skipped
    }
  }
  const check = asked || await cleansDrawnPicture(prepared)
  const dither = new Set<number>()
  let source = fromDesign ? await designPng(ctx, prepared.inputs[0]) : encodePng(await body(ctx.asset, baseDocument, dither))
  const ditherCells = [...dither].map((i) => ({ x: i % baseDocument.width, y: Math.floor(i / baseDocument.width) }))
  const { characterHeight, maxColors, palette } = prepared.spec.defaults
  const tile = await readTileRequest(ctx.asset)
  const { requiredColors, fixedPalette } = await prepareTilePixelInputs(prepared, tile, fromDesign, runDir, palette)
  const directMaterial = fromDesign && tile?.settings.kind === 'material' &&
    (ctx.asset.meta.nativeTiles || (await pinnedDesign(ctx.asset, prepared.inputs[0]))?.directMaterial)
    ? tile.settings.material : undefined
  if (fromDesign && tile?.settings.kind === 'material' && !directMaterial) throw materialDesignFailure('디자인에서 한 칸 격자로 다시 그려 주세요.')
  if (fromDesign && tile?.settings.kind === 'tileset' && !ctx.asset.meta.nativeTiles) throw new Error(LEGACY_TILESET_REMAKE)
  const designGrid = fromDesign && tile ? await checkDesignGrid(prepared, tile.settings, source) : null
  const pieceWall = fromDesign && !designGrid?.confirmed ? pieceWallOf(tile?.settings) : null
  const choice = !directMaterial && !pieceWall && fromDesign && (prepared.task.kind === 'stage' || prepared.task.kind === 'redo') ? prepared.task.tilePalette : undefined
  const inputPalette = directMaterial
    ? directMaterialPalette(prepared, source, directMaterial)
    : pieceWall ? await verifyPieceWall(prepared, source, pieceWall)
    : fromDesign ? fixedPalette : baseDocument.palette
  const redo = prepared.task.kind === 'redo' ? prepared.task.redo : null
  const box = tile?.fit === 'box-wall'
  const boxLines = box && ctx.id === CLEAN && baseDocument.paletteLater === true
  const wallTone = box && fromDesign && (prepared.task.kind === 'stage' || prepared.task.kind === 'redo') ? prepared.task.wallTone : undefined
  const boxTexture = box && !fromDesign ? baseDocument.boxWallTexture : undefined
  const legacyDesign = boxLines && !boxTexture ? await cleanupReference(prepared) : undefined
  const boxMaterial = boxTexture ? await ctx.asset.blobs.get(boxTexture.material)
    : legacyDesign ? await designPng(ctx, legacyDesign) : undefined
  if (boxMaterial) await writeFile(join(runDir, 'box-material.png'), boxMaterial)
  if (boxTexture?.reference) {
    await writeFile(join(runDir, 'box-reference.png'), await ctx.asset.blobs.get(boxTexture.reference))
  }
  let boxMaterialTileSize: number | undefined
  const wall = tile?.settings.kind === 'wall' && isBoxWall(tile.settings.wall) ? tile.settings.wall : null
  const door = tile?.settings.kind === 'door' ? tile.settings.door : null
  const boxPiece = wall ?? door
  if (designGrid?.cell && boxPiece) {
    boxMaterialTileSize = designGrid.cell.known
    const material = designGrid.cell.material
    if (door && material && material.frames.length > 1) {
      const strip = decodePng(source)
      const leaf = blankImage(material.width, material.height)
      for (let y = 0; y < material.height; y++) {
        const row = y * strip.width * 4
        leaf.data.set(strip.data.subarray(row, row + material.width * 4), y * material.width * 4)
      }
      source = encodePng(leaf)
    }
  }
  await writeFile(join(runDir, 'input.png'), source)
  // The optional floor guides the foot colour. Finish reports any error reading that floor.
  const floor = boxLines && tile.settings.kind === 'wall'
    ? await (await import('./wallRoom')).wallFloor(ctx.asset, tile.settings).catch(() => null) : null
  if (floor) await writeFile(join(runDir, 'floor.png'), floor.png)
  const cleanupReview = isCleanupReviewStage(prepared) && !tile
  const skip = skipPatterns(ctx.id, await readCheckSettings(ctx.asset), checkTrial())
  const drawnHeight = !fromDesign && ctx.asset.meta.kind === 'character' ? await confirmedDrawnHeight(ctx.asset) : undefined
  const inputSpec = {
    stageId: ctx.id, width: baseDocument.width, height: baseDocument.height, characterHeight, ...bodyLength(prepared.spec.defaults), maxColors, widen: false, check,
    ...(drawnHeight !== undefined && drawnHeight > characterHeight && { drawnHeight }),
    palette: inputPalette, reviewedPalette: choice?.base, paletteAdditions: choice?.additions, outline: await drawnOutlineRule(ctx.asset),
    dither: ditherCells.length ? ditherCells.map(({ x, y }) => [x, y]) : undefined,
    logicalSize: fromDesign && (prepared.task.kind === 'stage' || prepared.task.kind === 'redo') ? prepared.task.logicalSize : undefined,
    fromDesign, nativeTileGrid: ctx.asset.meta.nativeTiles === true, directMaterial: !!directMaterial || !!pieceWall, fromScene: false, cells: redo?.kind === 'painted' ? redo.cells : null, reason: redo?.reason ?? null,
    ...(box && {
      wallTone, boxLines, boxFloor: !!floor, boxMaterial: !!boxMaterial, boxMaterialTileSize,
      boxMaterialScale: boxTexture?.scale, boxReference: !!boxTexture?.reference
    }),
    inputs: prepared.inputs, fit: tile?.fit ?? (await readKindRequest(ctx.asset))?.fit ?? characterPictureFit(ctx),
    skip,
    cleanupReview: cleanupReview && !check ? true : undefined,
    ...(tile && { kindSpec: tileStageSpec(tile.settings, await acceptedEdge(ctx.asset)), requiredColors }),
    ...(tile?.settings.kind === 'tileset' && { tileContactsPrepared: fromDesign || baseDocument.tileContactsPrepared === true })
  }
  await writeJsonAtomic(join(runDir, 'input.json'), inputSpec)
  const swatchPath = join(runDir, 'swatch.png')
  const cleanedCellsPath = join(runDir, 'cleaned-cells.json')
  if (ctx.id === CLEAN) await rm(cleanedCellsPath, { force: true })
  if (tile?.settings.kind === 'material' && fromDesign) await rm(swatchPath, { force: true })
  await runPixelScript(prepared, python, runDir, inputSpec.cleanupReview ? {
    ...options,
    progress: (_line, done, total) => options.progress?.(done === 1 ? '정리 후보를 찾았습니다' : '정리 후보를 찾는 중', done, total)
  } : options)
  if (cleanupReview) {
    const sourcePin: CleanupPlan['source'] = {
      inputPngHash: sha256(source), inputSpecHash: hashJson(inputSpec), documentHash: documentHash(baseDocument),
      inputs: prepared.inputs, from: redo?.kind === 'painted' || redo?.kind === 'reason' ? 'draft' : 'pinned',
      marked: inputSpec.cells, dither: ditherCells, settings: { outline: inputSpec.outline, skip }
    }
    if (check) {
      // W174: Python only checks a drawn grid. Both acceptance paths need a pinned review with no edits.
      const { checks, proposals, skipped } = await readPixelReport(runDir)
      const { width, height, palette } = baseDocument
      const plan: CleanupPlan = {
        schemaVersion: 1, width, height, palette, protected: '', manualGaps: '', outline: null, candidates: [],
        source: { ...sourcePin, reference: await cleanupReference(prepared) }
      }
      await assertStageInputs(prepared)
      await writeJsonAtomic(join(runDir, 'cleanup-plan.json'), plan)
      return { document: baseDocument, checks, proposals, skipped, cleanupReview: cleanupReviewStart(plan) }
    }
    try {
      return await startCleanupReview(prepared, runDir, python, source, sourcePin, options)
    } finally {
      await rm(cleanedCellsPath, { force: true })
    }
  }
  const report = await readPixelReport(runDir)
  const skipped = Array.isArray(report.skipped) ? report.skipped : []
  if (check) {
    // 다시 검사: the checks of the draft as it was sent, kept under its hash; the draft itself is not touched.
    if (!options.tileRepair) await graphLock(ctx.asset, () => saveStageArtifacts(ctx, baseDocument, { checks: report.checks, proposals: report.proposals, skipped }))
    return { document: baseDocument, checks: report.checks, proposals: report.proposals, skipped }
  }
  const bytes = await readFile(join(runDir, 'result.png')).catch((error: unknown) => {
    throw pixelFailure('픽셀 스크립트의 결과 PNG를 읽을 수 없습니다.', error)
  })
  const image = decodePng(bytes)
  const expectedPalette = choice ? [...new Set([...choice.base, ...choice.additions])] : inputPalette
  const composed = fromDesign && (tile?.fit === 'box-wall' || tile?.fit === 'box-door')
  validatePixelOutput(image, report.palette, expectedPalette, baseDocument, requiredColors.length ? 64 : maxColors, composed)
  if (redo?.kind === 'painted') {
    const marked = new Set(redo.cells.map(({ x, y }) => `${x},${y}`))
    const original = decodePng(source)
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (!marked.has(`${x},${y}`) && pixelAt(image, x, y) !== pixelAt(original, x, y)) {
          throw pixelFailure('픽셀 스크립트가 칠한 영역 밖을 바꿨습니다.')
        }
      }
    }
  }
  await assertStageInputs(prepared)
  const resultBlob = await ctx.asset.blobs.put(bytes, 'png')
  const document = pixelDocument(image.width, image.height, report.palette, resultBlob)
  if (box && fromDesign) {
    const scale = report.boxMaterialScale
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
      throw pixelFailure('벽 합성에 사용한 재질 배율을 읽을 수 없습니다.')
    }
    document.boxWallTexture = { scale, material: await ctx.asset.blobs.put(source, 'png') }
  } else if (boxTexture) {
    const quarter = tile?.settings.kind === 'wall' && tile.settings.wall.view === 'quarter'
    document.boxWallTexture = boxLines && quarter ? { ...boxTexture, reference: resultBlob } : boxTexture
  }
  if (inputSpec.tileContactsPrepared) document.tileContactsPrepared = true
  if (composed) document.paletteLater = true
  // A box wall pins no mortar: every cell of its atlas may be touched up (w95-box-wall.md 5-5).
  if (tile?.settings.kind === 'material' || (tile?.settings.kind === 'wall' && tile.fit !== 'box-wall')) {
    const pinned = baseDocument.tileMortar?.[baseDocument.frames[0].id]
    if (fromDesign || pinned) document.tileMortar = { f1: pinned ?? tileMortarCells(tile.settings, image) }
  }
  const layer = document.layers[0]
  if (ditherCells.length && layer.kind === 'pixel') {
    const original = decodePng(source)
    const marks = ditherCells.filter(({ x, y }) => x < image.width && y < image.height &&
      pixelAt(original, x, y) === pixelAt(image, x, y))
    if (marks.length) layer.cels.f1.dither = marks
  }
  if (tile?.settings.kind === 'material') {
    if (directMaterial) {
      document.layers.push(reference(DIRECT_MATERIAL, DIRECT_MATERIAL, await ctx.asset.blobs.put(source, 'png'), false))
    } else if (fromDesign && await exists(swatchPath)) {
      document.layers.push(reference('swatch', 'swatch', await ctx.asset.blobs.put(await readFile(swatchPath), 'png'), false))
    } else if (ctx.id === CLEAN) {
      document.layers.push(...baseDocument.layers.filter((layer) => layer.kind === 'reference' && CARRIED_REFERENCE_LAYERS.some(id => id === layer.id)))
    }
  }
  let cleanedCells = report.cleanedCells
  if (ctx.id === CLEAN && await exists(cleanedCellsPath)) {
    // The runner saves these positions in result.json. The script's file is only for the handoff.
    cleanedCells = await readJson(cleanedCellsPath).catch((error: unknown) => {
      throw pixelFailure('정리가 바꾼 칸의 위치를 읽을 수 없습니다.', error)
    })
    await rm(cleanedCellsPath, { force: true })
  }
  return { document, checks: report.checks, proposals: report.proposals, skipped, ...readCleanFields(report.cleaned, cleanedCells) }
}

export async function taskCleanupSettings(ctx: StageContext): Promise<CleanupPlan['source']['settings']> {
  return { outline: await drawnOutlineRule(ctx.asset), skip: skipPatterns(CLEAN, await readCheckSettings(ctx.asset), checkTrial()) }
}

/** Runs only the candidate calculation on the current pixel document. */
export async function planTaskCleanup(
  ctx: StageContext, document: PixelDocument, reference: InputRef, options: PrepareStageOptions
): Promise<CleanupPlan> {
  const defaults = (await readCharacterSpec(ctx.asset)).defaults
  const { characterHeight, maxColors } = defaults
  const settings = await taskCleanupSettings(ctx)
  const marks = new Set<number>()
  const png = encodePng(await body(ctx.asset, document, marks))
  const dither = [...marks].map((i) => ({ x: i % document.width, y: Math.floor(i / document.width) }))
  const spec = {
    stageId: CLEAN, width: document.width, height: document.height, characterHeight, ...bodyLength(defaults), maxColors,
    palette: document.palette, ...settings, fit: characterPictureFit(ctx), fromDesign: false, widen: false, check: false,
    cleanupReview: true, cells: null, inputs: [reference],
    ...(dither.length ? { dither: dither.map(({ x, y }) => [x, y]) } : {})
  }
  const python = options.pythonPath ?? 'python3'
  const probe = await checkPython(python)
  if (!probe.ok) throw pixelFailure(probe.error, new CodedError(probe.error, probe.code))
  const dir = await mkdtemp(join(tmpdir(), 'aixel-cleanup-'))
  try {
    await Promise.all([writeFile(join(dir, 'input.png'), png), writeJsonAtomic(join(dir, 'input.json'), spec)])
    await runPixelScript({ resourceRoot: options.resourceRoot ?? process.cwd() }, python, dir, {})
    const geometry = parseCleanupGeometry(await readJson(join(dir, 'cleanup-plan.json')))
    if (geometry.width !== document.width || geometry.height !== document.height || hashJson(geometry.palette) !== hashJson(document.palette)) {
      throw pixelFailure('정리 후보의 캔버스 또는 팔레트가 픽셀 작업본과 다릅니다.')
    }
    return { ...geometry, source: {
      inputPngHash: sha256(png), inputSpecHash: hashJson(spec), documentHash: documentHash(document),
      from: 'draft', inputs: [reference], reference, marked: null, dither, settings
    } }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function runPixelScript(prepared: Pick<PreparedStageRun, 'resourceRoot'>, python: string, dir: string, options: PixelStageOptions): Promise<void> {
  const failure = join(dir, 'failure.json')
  await rm(failure, { force: true })
  options.progress?.('픽셀 스크립트를 실행합니다', 0, 1)
  try {
    const { stdout } = await runProcess(python, ['-B', join(prepared.resourceRoot, 'python', 'stage.py'), dir], { cwd: dir, signal: options.signal })
    if (stdout.trim()) options.progress?.(stdout.trim().split('\n').at(-1)!, 1, 1)
  } catch (error) {
    options.signal?.throwIfAborted()
    const detail = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim().split('\n').at(-1) : null
    throw pixelFailure(detail || '픽셀 스크립트가 실패했습니다.', error, await readJson(failure).catch(() => undefined))
  }
}

export async function readPixelReport(dir: string): Promise<{
  palette: string[]; checks: StageCheck[]; proposals: Proposal[]; skipped?: SkippedCheck[]; cleaned?: unknown; cleanedCells?: unknown; fit?: unknown; boxMaterialScale?: unknown
}> {
  const report = await readJson(join(dir, 'checks.json')).catch((error: unknown) => {
    throw pixelFailure('픽셀 스크립트의 검사 결과를 읽을 수 없습니다.', error)
  }) as { palette: string[]; checks: StageCheck[]; proposals: Proposal[]; skipped?: SkippedCheck[]; cleaned?: unknown; cleanedCells?: unknown; fit?: unknown; boxMaterialScale?: unknown }
  if (!Array.isArray(report?.palette) || !report.palette.length || !report.palette.every(isHexColor) ||
    !Array.isArray(report.checks) || !Array.isArray(report.proposals)) {
    throw pixelFailure('픽셀 스크립트의 검사 결과를 읽을 수 없습니다.')
  }
  return report
}

function isCleanupReviewStage({ ctx, task }: PreparedStageRun): boolean {
  return ctx.id === CLEAN && ctx.asset.meta.kind === 'character' && ctx.asset.meta.method === 'pixel' && task.kind !== 'check'
}

async function assertCleanupInputs(prepared: PreparedStageRun, plan: CleanupPlan): Promise<void> {
  const { asset, ctx, draft, baseDocument } = prepared
  const current = await readDraft(ctx)
  const latestAsset = await openAsset(asset.lib, asset.meta.assetId)
  const settings = { outline: await drawnOutlineRule(latestAsset), skip: skipPatterns(ctx.id, await readCheckSettings(latestAsset), checkTrial()) }
  if (!baseDocument || documentHash(baseDocument) !== plan.source.documentHash ||
    hashJson(plan.source.inputs) !== hashJson(prepared.inputs) || hashJson(plan.source.settings) !== hashJson(settings) ||
    (current ? documentHash(current.document) : '') !== (draft ? documentHash(draft.document) : '') ||
    hashJson(current?.origin ?? null) !== hashJson(draft?.origin ?? null)) {
    throw new Error('정리 입력 판, 작업본 또는 검사 설정이 바뀌었습니다. 다시 실행해 주세요.')
  }
}

async function cleanupReference(prepared: PreparedStageRun): Promise<InputRef | undefined> {
  const pixel = prepared.inputs.find(({ stageId }) => stageId === PIXEL)
  if (!pixel) return undefined
  const { inputs } = await readPinned(prepared.asset, pixel)
  return inputs.find(({ stageId }) => stageId === DESIGN)
}

async function startCleanupReview(
  prepared: PreparedStageRun, dir: string, python: string, source: Buffer, pin: CleanupPlan['source'], options: PixelStageOptions
): Promise<PixelStageResult> {
  const planFile = join(dir, 'cleanup-plan.json')
  const reference = await cleanupReference(prepared).catch(() => undefined)
  const plan = { ...parseCleanupGeometry(await readJson(planFile)), source: { ...pin, ...(reference && { reference }) } }
  await writeJsonAtomic(planFile, plan)
  const choice = prepared.task.kind === 'redo' ? prepared.task.cleanupAi : undefined
  const initial = cleanupReviewStart(plan, choice)
  const original = decodePng(source)
  if (choice && plan.candidates.length && options.cleanupJudge) {
    options.progress?.('AI 판단을 받는 중', null, null)
    try {
      const picture = reference ? await designPng(prepared.ctx, reference).catch(() => undefined) : undefined
      const reviewed = await judgeCleanup(initial, original, join(dir, 'cleanup-ai'), options.cleanupJudge, picture, undefined, options.signal)
      options.signal?.throwIfAborted()
      if (!Object.keys(reviewed.selection.options).length) return cleanupResult(prepared, dir, original, reviewed)
      return await applyCleanupPreview(prepared, dir, python, source, reviewed, options)
    } catch (error) {
      options.signal?.throwIfAborted()
      options.cleanupDiagnostic?.(error)
    }
  }
  return cleanupResult(prepared, dir, original, initial)
}

async function changeCleanupPreview(
  prepared: PreparedStageRun, dir: string, python: string,
  { review, request }: NonNullable<PixelStageOptions['cleanupPreview']>, options: PixelStageOptions
): Promise<PixelStageResult> {
  if (request.previewRevision !== review.previewRevision) throw new Error('정리 미리보기가 바뀌었습니다. 다시 확인해 주세요.')
  await assertCleanupInputs(prepared, review.plan)
  const [source, plan] = await Promise.all([readFile(join(dir, 'input.png')), readJson(join(dir, 'cleanup-plan.json'))])
  assertCleanupPlan(plan, review)
  if (sha256(source) !== review.plan.source.inputPngHash) throw new Error('정리 원본이 바뀌었습니다. 다시 실행해 주세요.')
  const next = withCleanupSelection({ ...review, previewRevision: review.previewRevision + 1 }, request.overrides)
  const result = await applyCleanupPreview(prepared, dir, python, source, next, options)
  await assertCleanupInputs(prepared, review.plan)
  return result
}

async function applyCleanupPreview(
  prepared: PreparedStageRun, dir: string, python: string, source: Buffer, review: CleanupReview, options: PixelStageOptions
): Promise<PixelStageResult> {
  const spec = await readJson(join(dir, 'input.json'))
  if (hashJson(spec) !== review.plan.source.inputSpecHash) throw new Error('정리 설정 기록이 바뀌었습니다. 다시 실행해 주세요.')
  const temp = await mkdtemp(join(dir, '.cleanup-preview-'))
  try {
    await Promise.all([
      writeFile(join(temp, 'input.png'), source),
      writeJsonAtomic(join(temp, 'input.json'), spec),
      writeJsonAtomic(join(temp, 'cleanup-plan.json'), review.plan),
      writeJsonAtomic(join(temp, 'cleanup-selection.json'), review.selection)
    ])
    await runPixelScript(prepared, python, temp, options)
    await assertStageInputs(prepared)
    await assertCleanupInputs(prepared, review.plan)
    return await cleanupResult(prepared, temp, decodePng(source), review, async (image, dither) => {
      await Promise.all([
        writeFile(join(temp, 'input.png'), encodePng(image)),
        writeJsonAtomic(join(temp, 'input.json'), { ...asRecord(spec, '정리 설정 기록'), check: true, dither })
      ])
      await runPixelScript(prepared, python, temp, options)
      return readPixelReport(temp)
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function applyCleanupToLayers(
  asset: AssetHandle, base: PixelDocument, changes: Map<number, string | null>
): Promise<{ document: PixelDocument; erasedPixels: Set<number> }> {
  const frameId = base.frames[0].id
  const cells = [...changes].map(([i, after]) => ({ i, x: i % base.width, y: Math.floor(i / base.width), after, owner: -1 }))
  const original = await renderFrame(base, { blobs: asset.blobs }, frameId, BODY_KINDS, false, undefined, (index, image, x, y) => {
    for (const cell of cells) {
      const dx = cell.x - x, dy = cell.y - y
      if (dx >= 0 && dx < image.width && dy >= 0 && dy < image.height && pixelAt(image, dx, dy) !== null) cell.owner = index
    }
  })
  if (cells.some(({ owner }) => owner < 0)) throw pixelFailure('정리할 칸의 원래 레이어를 찾을 수 없습니다.')
  const layers = await Promise.all(base.layers.map(async (layer, index) => {
    const selected = cells.filter(({ owner }) => owner === index)
    if (!selected.length) return layer
    if (layer.kind === 'pixel') {
      const cel = layer.cels[frameId]
      const image = decodePng(await asset.blobs.get(cel.image))
      for (const { x, y, after } of selected) {
        const dx = x - cel.x, dy = y - cel.y
        const alphaAt = (dy * image.width + dx) * 4 + 3
        const alpha = image.data[alphaAt]
        setPixel(image, dx, dy, after)
        if (after !== null) image.data[alphaAt] = alpha
      }
      const ref = await asset.blobs.put(encodePng(image), 'png')
      return { ...layer, cels: { ...layer.cels, [frameId]: { ...cel, image: ref } } }
    }
    if (layer.kind === 'rig-part') {
      const overrides = new Map(currentCutCleanup(layer, frameId)?.cells.map((cell) => [cell.y * base.width + cell.x, cell]))
      // A per-cut patch keeps the shared rig shapes and all other cuts intact.
      for (const { x, y, after } of selected) {
        const i = y * base.width + x
        const prior = overrides.get(i)
        overrides.set(i, { x, y, before: prior ? prior.before : pixelAt(original, x, y), after })
      }
      const patch = { source: cutCleanupSource(layer, frameId), cells: [...overrides.values()] }
      return { ...layer, cutCleanup: { ...layer.cutCleanup, [frameId]: patch } }
    }
    throw pixelFailure('정리할 칸의 원래 레이어를 찾을 수 없습니다.')
  }))
  const erasedPixels = new Set(cells.filter(({ owner, after }) => after === null && base.layers[owner].kind === 'pixel').map(({ i }) => i))
  return { document: { ...base, layers }, erasedPixels }
}

async function cleanupResult(
  prepared: PreparedStageRun, dir: string, original: Rgba, review: CleanupReview,
  recheck?: (image: Rgba, dither: [number, number][]) => ReturnType<typeof readPixelReport>
): Promise<PixelStageResult> {
  const [report, bytes, cleanedCells] = await Promise.all([
    readPixelReport(dir), readFile(join(dir, 'result.png')), readJson(join(dir, 'cleaned-cells.json'))
  ])
  const image = decodePng(bytes)
  const { plan, selection } = review
  const base = prepared.baseDocument!
  if (image.width !== original.width || image.height !== original.height ||
    image.width !== plan.width || image.height !== plan.height ||
    hashJson(plan.palette) !== hashJson(base.palette) || hashJson(report.palette) !== hashJson(base.palette)) {
    throw pixelFailure('정리 결과의 캔버스 또는 팔레트가 입력과 다릅니다.')
  }
  const expected = new Map<number, string | null>()
  for (const candidate of plan.candidates) {
    const option = candidate.options.find(({ id }) => id === selection.options[candidate.id])
    if (!option) continue
    for (const { x, y, width } of cleanCellSpans(option.cells)) {
      for (let col = x; col < x + width; col++) expected.set(y * image.width + col, option.color)
    }
  }
  const palette = new Set(base.palette)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = y * image.width + x
      const before = pixelAt(original, x, y)
      const after = pixelAt(image, x, y)
      if ((before === null && after !== null) || (after !== null && !palette.has(after)) ||
        after !== (expected.has(i) ? expected.get(i) : before)) {
        throw pixelFailure('정리 결과가 고른 수정안이나 입력의 빈 칸과 다릅니다.')
      }
    }
  }
  await assertStageInputs(prepared)
  const fields = readCleanFields(report.cleaned, cleanedCells)
  let document = base
  let outputReport = report
  if (expected.size) {
    const applied = await applyCleanupToLayers(prepared.asset, base, expected)
    document = applied.document
    const dither = new Set<number>()
    const composite = await body(prepared.asset, document, dither)
    const differences = changedCells(image, composite)
    if (differences.length) {
      // Erasing a pixel cel can reveal an untouched layer below it. Check the picture the preview actually shows.
      if (!recheck || differences.some(({ x, y }) => !applied.erasedPixels.has(y * image.width + x) ||
        !palette.has(pixelAt(composite, x, y) ?? ''))) {
        throw pixelFailure('정리한 레이어를 합친 그림이 고른 수정안과 다릅니다.')
      }
      const marks: [number, number][] = [...dither].map((i) => [i % image.width, Math.floor(i / image.width)])
      outputReport = await recheck(composite, marks)
    }
  }
  const { checks, proposals, skipped } = outputReport
  return { document, checks, proposals, skipped, ...fields, cleanupReview: review }
}

export async function acceptPixelStage(prepared: PreparedStageRun, result: PixelStageResult, runId: string, guard?: () => void, cleanupToTouch?: true): Promise<void> {
  await graphLock(prepared.asset, async () => {
    guard?.()
    await assertStageInputs(prepared)
    // A motion pattern can be added after the first draft is accepted.
    const failure = isTileKind(prepared.asset.meta.kind) &&
      result.checks.find(({ id, level, ok }) => level === 'block' && !ok && id !== 'motion-pattern' && !takenPastCheck(prepared.ctx.id, id))
    if (failure) throw new Error(failure.text)
    await checkedKindPixelizationInput(prepared)
    const { ctx } = prepared
    if (result.cleanupReview) await assertCleanupInputs(prepared, result.cleanupReview.plan)
    if (cleanupToTouch) {
      if (!result.cleanupReview || !isCleanupReviewStage(prepared)) throw new Error('캐릭터 정리 결과만 손질로 받을 수 있습니다.')
      return acceptTaskCleanupRun(prepared.target, result.cleanupReview, result.document, guard)
    }
    const document = checkedEffectDrawing(prepared, result.document)
    await saveStageArtifacts(ctx, document, { checks: result.checks, proposals: result.proposals, kind: result.kind, skipped: result.skipped })
    await replaceRunDraft(prepared, document, runId, guard)
    if (ctx.id === PIXEL && prepared.aiDraft?.from === 'document' && !(await readKindRequest(ctx.asset)) && !(await readTileRequest(ctx.asset))) await recordCanvas(ctx, result.document)
  })
}

/** 02 can grow an automatic canvas, including one based on a game profile. */
function canWiden(spec: CharacterSpec): boolean {
  return !spec.defaults.personSize
}

/** Writes the canvas the accepted 02 result uses into the asset, keeping the size it was widened from. */
export async function recordCanvas(ctx: StageContext, document: PixelDocument): Promise<void> {
  const spec = await readCharacterSpec(ctx.asset)
  if (!canWiden(spec)) return
  const { canvas, widenedFrom } = spec.defaults
  const base = widenedFrom ?? canvas
  if (document.width === canvas.width && document.height === canvas.height) return
  const wide = document.width !== base.width || document.height !== base.height
  const { widenedFrom: _old, ...rest } = spec.defaults
  const defaults: CharacterSpec['defaults'] = wide ? { ...rest, canvas: { width: document.width, height: document.height }, widenedFrom: base } : { ...rest, canvas: base }
  await writeCharacterSpec(ctx.asset, { ...spec, defaults })
}

async function prepareTilePixelInputs(
  prepared: Pick<PreparedStageRun, 'asset' | 'inputs'>, tile: TileKindRequestFile | null,
  fromDesign: boolean, runDir: string, palette: StageDefaults['palette']
) {
  const design = tile?.settings.kind === 'tileset' && fromDesign ? await pinnedDesign(prepared.asset, prepared.inputs[0]) : undefined
  const drawn = Object.fromEntries(await Promise.all(Object.entries(design?.materials ?? {})
    .map(async ([side, hash]) => [side, drawnMaterialInput(await prepared.asset.blobs.get({ hash, ext: 'png' }))] as const)))
  const materials = tile?.settings.kind === 'tileset' && fromDesign ? { ...await tileMaterialPictures(prepared), ...drawn } : {}
  // W96: a door set composes at 02 from its pinned wall set's atlas, beside the leaf material in input.png.
  // Its wall set's floor (when chosen) goes beside it: the leaf and the lit lines are drawn apart from it.
  await rm(join(runDir, 'wall.png'), { force: true })
  await rm(join(runDir, 'floor.png'), { force: true })
  if (tile?.settings.kind === 'door') {
    const wall = await doorWall(prepared.asset, prepared, tile.settings)
    await writeFile(join(runDir, 'wall.png'), wall.png)
    if (wall.floor) await writeFile(join(runDir, 'floor.png'), wall.floor)
  }
  // M54: a design the app joined from two materials (or 경계 다듬기 redrew) gets its island and band, so 02 puts the
  // materials back outside the band. Any other confirmed design, an older hand-drawn one included, stays as drawn.
  await rm(join(runDir, 'island-base.png'), { force: true })
  await rm(join(runDir, 'island-band.png'), { force: true })
  await rm(join(runDir, 'island-corrections.json'), { force: true })
  await rm(join(runDir, 'materials'), { recursive: true, force: true })
  // W83 E2: after 받기 by a 경계 모양 the island and band follow the shape the pieces were received with.
  const edge = tile?.settings.kind === 'tileset' ? await acceptedEdge(prepared.asset) : null
  const island = tile?.settings.kind === 'tileset' && (design?.tool === 'compose' || design?.band || design?.materials)
    ? await composedIsland(prepared.asset.lib.root, tile.settings.tileset, await pinnedAssetInputs(prepared.asset, prepared),
      design.materials && Object.fromEntries(Object.entries(drawn).map(([side, { bytes }]) => [side, decodePng(bytes)])), edge, palette, prepared.asset.meta.nativeTiles) : null
  return writeTileFitInputs(runDir, tile?.settings.kind === 'tileset' ? tile.settings.tileset : null, materials, island, !!edge, palette, !!tile)
}

/**
 * The fit inputs 02 reads next to `input.json`: the materials, the joined island and its band, and the palette. The 16조각
 * 검사 (edgePieces `fitted`) writes the same, so what it passes the pixel run after 받기 passes too.
 */
export async function writeTileFitInputs(
  runDir: string, tileset: TilesetSettings | null, materials: Partial<Record<'upper' | 'lower', { bytes: Uint8Array; palette: string[] }>>,
  island: { image: Rgba; band: Uint8Array; corrections: unknown } | null, byShape: boolean, palette: StageDefaults['palette'], tile = true
): Promise<{ requiredColors: string[]; fixedPalette: StageDefaults['palette'] }> {
  // W83 E2: by a 경계 모양, the island's own colours (테두리, 장식) are the materials' too, so what 02 puts back outside
  // the band is in the palette; 「빈 곳」 below is a clear tile for 02's side test.
  const shapeColors = island && byShape ? edgeIslandColors(island.image) : []
  if (island && byShape && tileset?.lower.source === 'empty') materials.lower = emptyLowerMaterial(tileset)
  if (Object.keys(materials).length) {
    await mkdir(join(runDir, 'materials'))
    for (const [side, picture] of Object.entries(materials)) await writeFile(join(runDir, 'materials', `${side}.png`), picture.bytes)
  }
  if (island) {
    await writeFile(join(runDir, 'island-base.png'), encodePng(island.image))
    await writeJsonAtomic(join(runDir, 'island-corrections.json'), island.corrections)
    await writeFile(join(runDir, 'island-band.png'), encodePng(bandMaskImage(island.band, island.image.width, island.image.height)))
  }
  const colorsFromMaterials = Object.values(materials).flatMap(({ palette }) => palette)
  const requiredColors = [...new Set([...colorsFromMaterials, ...shapeColors])]
  const fixedPalette = palette && requiredColors.length ? [...new Set([...palette, ...requiredColors])] : palette
  if (!tile) return { requiredColors, fixedPalette }
  const problem = island && byShape ? edgePaletteProblem(palette, requiredColors) : (fixedPalette?.length ?? requiredColors.length) > 64 ? '프로필과 고른 재질의 색을 합치면 64색을 넘습니다.' : null
  if (problem) throw new Error(problem)
  return { requiredColors, fixedPalette }
}

/**
 * W83 E2fix2: 02's palette over a 경계 모양 island: the profile's colours, the materials' and the island's own (테두리,
 * 장식) together, 64 at most. The 장식 already give way (`tilesetComposed`); what is left over says what to change.
 */
export function edgePaletteProblem(palette: readonly string[] | null | undefined, required: readonly string[]): string | null {
  const own = new Set((palette ?? []).map((c) => c.toLowerCase()))
  const extra = new Set(required.map((c) => c.toLowerCase()).filter((c) => !own.has(c)))
  const total = own.size + extra.size
  if (total <= 64) return null
  return `색이 64색을 넘습니다: 프로필 팔레트 ${own.size}색에 재질과 테두리 색 ${extra.size}색을 더하면 ${total}색입니다. ` +
    '프로필 팔레트를 줄이거나, 색이 적은 재질을 고르거나, 경계 모양의 테두리 굵기를 0으로 해 주세요.'
}

/** W83 E2: the opaque colours of the island the app painted by a 경계 모양, in reading order. */
export function edgeIslandColors(image: Rgba): string[] {
  const seen = new Set<string>()
  for (let i = 0; i < image.width * image.height; i++) {
    if (image.data[i * 4 + 3] !== 255) continue
    seen.add(`#${[0, 1, 2].map((c) => image.data[i * 4 + c].toString(16).padStart(2, '0')).join('')}`)
  }
  return [...seen]
}

/** W83 E2: 「빈 곳」 as 02's `materials/lower.png`: a clear tile, no colours. */
export function emptyLowerMaterial(tileset: TilesetSettings): { bytes: Uint8Array; palette: string[] } {
  return { bytes: encodePng(blankImage(tileset.tileSize, tileset.tileSize)), palette: [] }
}

/** The 시안 a confirmed design was made from. */
async function pinnedDesign(asset: AssetHandle, design: InputRef) {
  const { candidateId } = await readPinned(asset, design)
  return candidateId ? (await readCandidates(asset)).find(({ id }) => id === candidateId) : undefined
}

export async function tileMaterialPictures(prepared: Pick<PreparedStageRun, 'asset' | 'inputs'>): Promise<Partial<Record<'upper' | 'lower', { bytes: Uint8Array; palette: string[] }>>> {
  const materials: Partial<Record<'upper' | 'lower', { bytes: Uint8Array; palette: string[] }>> = {}
  for (const pin of await pinnedAssetInputs(prepared.asset, prepared)) {
    if (pin.slot !== 'upper' && pin.slot !== 'lower') continue
    const { source, output } = await readAssetOutput(prepared.asset.lib.root, pin)
    if (output.shape !== 'picture') throw new Error('고른 재질 판에 첫 타일이 없습니다.')
    materials[pin.slot] = { bytes: await source.blobs.get(output.picture), palette: output.palette }
  }
  return materials
}

/** M54: the 경계 다듬기 rule under the request (the guide's 경계 다듬기 paragraph says the same). */
const BAND_RULE = '경계 다듬기: 붙인 시안은 앱이 두 재질을 섬 모양대로 합친 그림입니다. 마스크의 흰 칸(두 재질이 만나는 띠) 안만 두 재질이 한 지형처럼 자연스럽게 이어지게 다시 그립니다. 경계선 위치, 섬과 귀퉁이 모양은 그대로 두고, 검은 칸은 픽셀 하나도 바꾸지 않습니다. 시안과 같은 크기, 같은 블록 격자로 두 재질의 색만 씁니다.'

/** W83 E2: what the 16조각 request adds to 경계 다듬기 (the band is the 허용 띠 of the 경계 모양). */
const EDGE_RULE = '경계 모양: 시안의 경계선과 어두운 테두리는 사람이 정한 모양입니다. 흰 칸(허용 띠) 안에서만 풀잎이 삐져나오거나 작은 돌이 흩어지는 것 같은 그림 맛을 더하고, 경계선의 큰 굴곡과 테두리 흐름은 지킵니다. 흰 칸 안에 빈 칸(투명)을 남기지 않습니다.'
/** The same over 「빈 곳」: the lower side stays clear (the app keys a flat background out as clear). */
const EDGE_EMPTY_RULE = '경계 모양: 시안의 경계선과 어두운 테두리는 사람이 정한 모양이고, 아래쪽은 빈 곳(투명)입니다. 흰 칸(허용 띠) 안에서만 위 재질 가장자리에 풀잎이나 뿌리 같은 그림 맛을 더하고, 경계선의 큰 굴곡과 테두리 흐름은 지킵니다. 빈 곳에는 아무것도 그리지 않고 그림 바깥 여백과 같은 한 가지 색으로 비워 둡니다.'

/** A material's first tile repeated 2×2 and magnified to about 384px, so its pattern reads in the reference. */
function materialSwatch(bytes: Uint8Array): Buffer {
  const tile = decodePng(bytes)
  const swatch = blankImage(tile.width * 2, tile.height * 2)
  for (let y = 0; y < swatch.height; y++) {
    for (let x = 0; x < swatch.width; x++) {
      const from = ((y % tile.height) * tile.width + (x % tile.width)) * 4
      swatch.data.set(tile.data.subarray(from, from + 4), (y * swatch.width + x) * 4)
    }
  }
  return encodePng(magnify(swatch, Math.max(1, Math.round(384 / swatch.width))))
}

/** Codex calls the picture tool itself, so it does the waiting; the app keeps these calls out of the picture limit (`pictureRefusedBriefly`). */
const REFUSED_PICTURE_RULE = '예외로, 이미지 생성 호출이 HTTP 429(분당 한도)로 거절되면 응답의 「try again in」 시간만큼, 시간이 없으면 60초를 셸의 sleep으로 기다린 뒤 거절된 그 그림만 한 번 더 부릅니다. 두 번째도 거절되면 더 부르지 않습니다. 주간 한도나 사용량 소진처럼 2분 넘게 기다려야 하는 거절은 다시 부르지 않습니다.'

function boxWallSwatchVariants(wall: { view: string; variants?: number }): number {
  return wall.view === 'quarter' ? wall.variants ?? BOX_WALL_VARIANTS : BOX_WALL_VARIANTS
}

export async function prepareDesignRun(prepared: PreparedStageRun, dir: string): Promise<{
  count: number; draws: number; prompt: string; images: string[]; notice?: string
  direct?: true; command?: string[]; followUp?(): Promise<string | null>
}> {
  const { asset, design, spec } = prepared
  if (!design) throw new Error('이 실행에는 새 시안 요청이 없습니다')
  const dirPath = resolve(dir)
  const out = join(dirPath, 'out')
  await mkdir(out, { recursive: true })
  const tile = await readTileRequest(asset)
  const settings = tile?.settings
  if (settings?.kind === 'tileset' && !asset.meta.nativeTiles) throw new Error(LEGACY_TILESET_REMAKE)
  if (settings?.kind === 'tileset' && asset.meta.nativeTiles && tilesetJoinsMaterials(settings.tileset)) {
    return prepareNativeBoundary(prepared, dirPath, settings.tileset)
  }
  // A wall that starts from a material is drawn only to bring a 시안 too large for it onto its grid.
  const wall = settings?.kind === 'wall' && isBoxWall(settings.wall) && (settings.wall.material.source === 'words' || design.fromCandidate) ? settings.wall : null
  const pieces = pieceWallOf(settings)
  const door = settings?.kind === 'door' && (settings.door.leafWords || design.fromCandidate) ? settings.door : null
  const material = settings?.kind === 'material' ? settings.material : null
  const piece = wall ?? door ?? material ?? pieces
  if (piece) {
    const context: string[] = []
    const references: { name: string; file: string }[] = []
    const saveReference = async (name: string, filename: string, bytes: Uint8Array) => {
      const file = join(dirPath, filename)
      await writeFile(file, bytes)
      references.push({ name, file })
    }
    const redo = prepared.task.kind === 'redo' ? prepared.task.redo : null
    const variants = wall ? boxWallSwatchVariants(wall) : material?.variants ?? 1
    if (material && !asset.meta.nativeTiles) {
      for (const stageId of [MATERIAL_FINISH_STAGE, TOUCH, CLEAN, PIXEL, DESIGN]) {
        const version = await new StageStore<PixelDocument>(asset, stageId).latestVersion()
        if (!version) continue
        const document = version.document
        const base = await body(asset, document)
        const pictures = document.finish?.kind === 'material' ? document.finish.terrainPack?.pictures : undefined
        const inside = pictures?.filter(({ rule }) => rule.place === 'inside') ?? []
        const insidePiece = usedColors(base).size <= 1
          ? inside.find(({ rule }) => rule.place === 'inside' && !rule.depth) ?? inside[0]
          : undefined
        const filename = insidePiece ? 'confirmed-inside.png' : 'confirmed-material.png'
        const reference = insidePiece ? await asset.blobs.get(insidePiece.picture) : encodePng(base)
        await saveReference(insidePiece ? '확정한 AI 타일 속 조각' : '확정한 재질', filename, reference)
        context.push(`Use ${filename} as the reference for this material. Preserve the recognizable shapes, color family and lighting. Draw it afresh on the final grid without scaling.`)
        break
      }
    }
    const grid = pieces ? wallSlots(pieces) : { width: piece.tileSize * variants, height: piece.tileSize }
    if (design.fromCandidate) {
      const candidate = (await readCandidates(asset)).find(({ id }) => id === design.fromCandidate)
      if (!candidate) throw new Error('다시 그릴 시안이 없습니다')
      if (redo?.kind === 'painted' && (candidate.width !== grid.width || candidate.height !== grid.height)) {
        throw new Error('이전 시안의 격자가 칸 크기와 다릅니다. 칠한 곳만 고치기 대신 시안 전체를 다시 그려 주세요.')
      }
      await saveReference('이전 시안', 'source-candidate.png', await asset.blobs.get({ hash: candidate.blob, ext: 'png' }))
      context.push(candidate.width === grid.width && candidate.height === grid.height ? 'Use source-candidate.png as the earlier design reference.'
        : 'Use source-candidate.png as the design reference for its motif, colors and light. It is not on this grid: draw it again for this grid with forms simplified to fit, and do not paste or scale it.')
      if (redo?.kind === 'painted') {
        const mask = blankImage(grid.width, grid.height)
        for (const { x, y } of redo.cells) setPixel(mask, x, y, '#ffffff')
        await writeFile(join(dirPath, 'painted-mask.png'), encodePng(mask))
        context.push('Edit only the painted-mask.png white pixels. Preserve the original pixels outside the mask.')
      }
    }
    if (door && settings?.kind === 'door') {
      const reference = await doorWall(asset, prepared, settings)
      await saveReference('연결한 벽 세트', 'reference-wall.png', reference.png)
      context.push('Inspect reference-wall.png to match the wall set beside the leaf.')
    }
    for (const [index, { name, blob }] of spec.references.entries()) {
      const file = `reference-${index + 1}.png`
      await saveReference(name, file, await asset.blobs.get(blob))
      context.push(`${file}: ${name}`)
    }
    if (design.styleSnapshotId) {
      const style = await readAssetStyleSnapshot(asset, design.styleSnapshotId)
      if (!style) throw new Error('시안 요청의 화풍 사본을 읽을 수 없습니다.')
      context.push(styleDescription(style))
      for (const [index, { hash, name }] of style.representativeImages.entries()) {
        const file = `style-${index + 1}.png`
        await saveReference(name, file, await readAssetStyleImage(asset, style.snapshotId, hash))
        context.push(`${file}: ${name}`)
      }
    }
    await writeJsonAtomic(join(dirPath, 'design.json'), { ...design, references })
    const description = wall?.material.source === 'words' ? wall.material.description : door?.leafWords
    const request = [...new Set([description, prepared.prompt, redo?.reason].filter(Boolean))].join('\n')
    if (pieces) {
      const run = await preparePieceWall(prepared, dirPath, pieces, request, context)
      return { ...run, draws: design.count, images: references.slice(0, IMAGE_GEN_REFERENCE_LIMIT).map(({ file }) => file) }
    }
    const swatch = await prepareBoxSwatch(prepared, dirPath, { size: piece.tileSize, view: piece.view, leaf: !!door, material: !!material, variants, request, context })
    return { ...swatch, draws: design.count, images: references.slice(0, IMAGE_GEN_REFERENCE_LIMIT).map(({ file }) => file) }
  }
  const refs: { name: string; file: string }[] = []
  let styleRefs: typeof refs = []
  const addReference = async (name: string, filename: string, bytes: Uint8Array): Promise<void> => {
    const order = String(refs.length + 1).padStart(3, '0')
    const file = join(dirPath, `reference-auto-${order}-${filename}`)
    await writeFile(file, bytes)
    refs.push({ name, file })
  }
  for (const [index, { name, blob }] of spec.references.entries()) {
    const file = join(dirPath, `reference-${index + 1}.png`)
    await writeFile(file, await asset.blobs.get(blob))
    refs.push({ name, file })
  }
  const profileRefs = refs.slice()
  const viewLabel = (view: 'side' | 'top-down' | 'quarter') => ({ side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' })[view]
  const rules: string[] = []
  const sides = drawnSides(prepared, tile)
  const draws = design.count * (sides.length || 1)
  let request = prepared.prompt
  if (settings?.kind === 'material') {
    const { view, repeat } = settings.material
    rules.push(`${viewLabel(view)} · ${REPEAT_LABELS[repeat]} 반복`)
  } else if (settings?.kind === 'tileset' && sides.length) {
    request = [await drawnMaterialsPrompt(prepared, tile!, settings.tileset, sides), scenePrompt('tileset', prepared.spec.defaults)].filter(Boolean).join('\n')
    for (const [side, material] of Object.entries(await tileMaterialPictures(prepared))) {
      await addReference('옆에 놓일 재질(그리지 않고 색과 밀도만 맞춥니다)', `material-${side}.png`, materialSwatch(material.bytes))
    }
  } else if (settings?.kind === 'tileset') {
    const shape = settings.tileset
    rules.push(`${viewLabel(shape.view)} · 경계 타일 ${shape.layout}장`)
    if (shape.layout === 47) rules.push('섬 오른쪽에 위 재질 변형 견본을 4×4칸으로 그립니다.')
    // M54 경계 다듬기: the joined island stands in for the guide, so no blue and grey guide is sent with it.
    if (!design.band) await addReference('섬 본보기', 'tileset-ref.png', tilesetReferencePng(shape))
    const materials = await tileMaterialPictures(prepared)
    const palette = new Set([...(spec.defaults.palette ?? []), ...Object.values(materials).flatMap(({ palette }) => palette)])
    if (palette.size > 64) throw new Error('프로필과 고른 재질의 색을 합치면 64색을 넘습니다.')
    for (const side of ['upper', 'lower'] as const) {
      const label = side === 'upper' ? '위 재질' : '아래 재질'
      const choice = shape[side]
      const material = materials[side]
      if (choice.source === 'words') rules.push(`${label} · ${choice.description}`)
      if (material && design.band) await addReference(`${label} 무늬(첫 타일 2×2)`, `material-${side}.png`, materialSwatch(material.bytes))
      else if (material) await addReference(`${label} 첫 타일`, `material-${side}.png`, material.bytes)
    }
    if (design.band) rules.push(BAND_RULE)
    if (design.edge) rules.push(shape.lower.source === 'empty' ? EDGE_EMPTY_RULE : EDGE_RULE)
  } else if (settings?.kind === 'wall' && isBoxWall(settings.wall)) {
    throw new Error('확정 재질로 시작하는 벽입니다. 재질을 고르거나 요청 글로 새 벽을 만들어 주세요.')
  }
  for (const pin of prepared.inputs) {
    if (!isAssetInputRef(pin) || pin.slot !== 'design' || !pin.pick) continue
    const { source, output } = await readAssetOutput(asset.lib.root, pin)
    const { direction, frame } = pin.pick.design
    const picture = output.shape === 'picture-set' && output.set.directions.find(({ id }) => id === direction)?.frames[frame]
    if (!picture) throw new Error('고른 디자인 입력에 시작 그림이 없습니다.')
    await addReference('디자인 입력 시작 그림', 'design-input.png', await source.blobs.get(picture.blob))
  }
  if (design.styleSnapshotId) {
    const style = await readAssetStyleSnapshot(asset, design.styleSnapshotId)
    if (!style) throw new Error('시안 요청의 화풍 사본을 읽을 수 없습니다.')
    rules.push(styleDescription(style))
    if (style.representativeImages.length) rules.push(STYLE_REFERENCE_RULE)
    const start = refs.length
    for (const [index, { hash, name }] of style.representativeImages.entries()) {
      await addReference(`화풍 대표 그림 ${index + 1} · ${name}`, `style-${index + 1}.png`,
        await readAssetStyleImage(asset, style.snapshotId, hash))
    }
    styleRefs = refs.slice(start)
  }
  const painted = prepared.task.kind === 'redo' && prepared.task.redo.kind === 'painted'
  const composition = asset.meta.composition
  if (composition && (asset.meta.partRig === 'biped' || isPortrait(composition) || composition.face !== 'visible')) {
    rules.push(compositionRule(composition))
  }
  if (asset.meta.kind === 'character' && !painted && !isPortrait(composition)) {
    if (design.mannequinReference) {
      const plan = assetBodyPlan(asset.meta)
      if (!plan) throw new Error('마네킹 자세를 그릴 몸 틀이 없습니다.')
      await addReference('마네킹 자세', 'mannequin.png', drawPoseGuidePng(bodyPlanFor(plan), await characterView(asset)))
      rules.push(mannequinDesignRule(basename(refs[refs.length - 1].file), composition))
    } else {
      const camera = requestCamera(spec, asset.meta)
      const { initialPose, partRig, bodyPlan } = asset.meta
      const viewRule = partRig === 'biped' && DESIGN_VIEW_RULES[camera]
      if (viewRule) rules.push(viewRule)
      // A free-text revision replaces the preset, but an edited pose remains a guide unless the reason overrides it.
      if (!initialPose) rules.push(standardDesignPoseRule(camera, composition))
      else if (isArmPose(initialPose) || prepared.task.kind !== 'redo' || !prepared.task.redo.reason?.trim()) {
        rules.push(poseGuide(initialPose, camera, partRig, bodyPlan?.id, composition).prompt)
        if (camera === 'side' && partRig === 'biped' && initialPose === 't') {
          rules.push('몸은 정확히 옆으로 둡니다. 양옆으로 벌린 두 팔은 보는 쪽 앞뒤로 겹쳐 보일 수 있습니다. 팔을 둘 다 보이게 하려고 몸을 정면이나 비스듬히 돌리지 않습니다.')
        }
        if (initialPose === 'stride') rules.push('몸은 정확히 옆으로 둡니다.')
        // Only a pose the person dragged is attached: with a preset's guide the picture copied its square head and part colours (W107).
        if (isArmPose(initialPose)) {
          const ref = assetBodyPlan(asset.meta)
          if (!ref) throw new Error('팔 자세를 그릴 몸 틀이 없습니다.')
          const plan = bodyPlanFor(ref)
          const view = await characterView(asset)
          await addReference('끌어 정한 팔 자세', 'arm-pose.png', drawPoseGuidePng(plan, view, initialArmAngles(plan, view, initialPose)))
          rules.push(`${basename(refs[refs.length - 1].file)}의 시점과 팔 자세를 따릅니다. 가이드의 부위 색과 네모난 모양은 그림에 옮기지 않습니다.`)
          if (prepared.task.kind === 'redo' && prepared.task.redo.reason?.trim()) {
            rules.push('고칠 이유가 자세 변경을 요청하면 그 이유를 가이드보다 우선합니다.')
          }
        }
      }
    }
  }
  // W83 E2: 막힌 조각만 다시 요청 redraws an earlier result's painted cells (the 칠한 곳만 다시 path below), not the island.
  const paintedResult = design.edge && prepared.task.kind === 'redo' && prepared.task.redo.kind === 'painted'
  const island = design.band && !paintedResult && settings?.kind === 'tileset'
    ? await composedIsland(asset.lib.root, settings.tileset, prepared.inputs, undefined, design.edge ? await askedEdge(asset) : null, spec.defaults.palette) : null
  if (design.band && !paintedResult && !island) throw new Error('고른 두 재질 판을 읽지 못해 경계를 다듬을 수 없습니다')
  if (island && settings?.kind === 'tileset') {
    // The joined island and its band, magnified like the guide, as the 칠한 곳만 다시 pair (m54-design 4절 2).
    const scale = tilesetScale(settings.tileset)
    const { width, height } = island.image
    const file = join(dirPath, 'source-candidate.png')
    await writeFile(file, encodePng(magnify(island.image, scale)))
    refs.unshift({ file, name: `다시 그릴 시안 · ${island.names.upper}${wordJosa(island.names.upper, '과', '와')} ${island.names.lower}${wordJosa(island.names.lower, '을', '를')} 합친 섬` })
    const maskPath = join(dirPath, 'painted-mask.png')
    await writeFile(maskPath, encodePng(magnify(bandMaskImage(island.band, width, height), scale)))
    refs.push({ file: maskPath, name: '흰 칸은 두 재질이 만나는 경계 띠입니다. 흰 칸 안만 다시 그리고 검은 칸은 그대로 둡니다.' })
  } else if (design.fromCandidate) {
    const candidate = (await readCandidates(asset)).find(({ id }) => id === design.fromCandidate)
    if (!candidate) throw new Error('다시 그릴 시안이 없습니다')
    const before = await asset.blobs.get({ hash: candidate.blob, ext: 'png' })
    await writeFile(join(dirPath, 'source-candidate.png'), before)
    // A 시안 joined from drawn materials is 1:1 pixels: the AI sees it magnified, the result is put back at 1:1.
    const scale = sides.length || candidate.materials ? largeScale(candidate.width, candidate.height) : 1
    const file = join(dirPath, scale > 1 ? 'source-candidate-large.png' : 'source-candidate.png')
    if (scale > 1) await writeFile(file, encodePng(magnify(decodePng(before), scale)))
    refs.unshift({ file, name: sides.length ? `지난 시안 ${candidate.number}(재질과 색만 참고하고 섬 모양은 그리지 않습니다)` : `다시 그릴 시안 ${candidate.number}` })
    const redo = prepared.task.kind === 'redo' ? prepared.task.redo : null
    if (redo?.kind === 'painted') {
      const mask = blankImage(candidate.width, candidate.height)
      for (const { x, y } of redo.cells) setPixel(mask, x, y, '#ffffff')
      const maskPath = join(dirPath, 'painted-mask.png')
      await writeFile(maskPath, encodePng(magnify(mask, scale)))
      refs.push({ file: maskPath, name: '흰 칸은 수정 영역입니다. aixel은 표시 밖을 원본으로 되돌립니다.' })
      rules.push('흰 칸을 고치고 원본과 같은 구도와 가로세로 비율로 그립니다. 표시 밖이 달라져도 생성한 PNG를 그대로 저장합니다. aixel이 흰 칸만 가져오고 나머지는 원본으로 되돌립니다.')
    }
  }
  const promptFile = join(dirPath, 'prompt.txt')
  const sheet = await styleReferenceSheet(dirPath, styleRefs.map(({ file }) => file), refs.length - styleRefs.length)
  const candidates = sheet ? [...refs.filter((ref) => !styleRefs.includes(ref)), sheet] : refs
  const selected = new Set([
    ...candidates.filter((ref) => !profileRefs.includes(ref)),
    ...profileRefs
  ].slice(0, IMAGE_GEN_REFERENCE_LIMIT))
  const generationRefs = candidates.filter((ref) => selected.has(ref))
  const omitted = candidates.filter((ref) => !selected.has(ref))
  const notice = omitted.length
    ? `참고 그림 ${omitted.length}장 뺌 · 도구 한도`
    : undefined
  const references = generationRefs.length
    ? generationRefs.map(({ name, file }) => `${name} — ${file}`).join('\n')
    : '참조 없음: 요청 글만으로 그립니다.'
  // Keep the original style pictures available to Codex when they fit its attachment limit.
  const originals = refs.filter((ref) => selected.has(ref) || (sheet && selected.has(sheet) && styleRefs.includes(ref)))
  const attachments = originals.length <= IMAGE_GEN_REFERENCE_LIMIT + 1 ? originals : generationRefs
  const images = attachments.map(({ file }) => file)
  const twice = sides.length > 1 ? '위 재질과 아래 재질을 따로 그려 앱이 합칩니다. 그림이 두 배라 시간도 약 두 배 걸립니다.' : undefined
  const run = { count: design.count, draws, images, ...((notice || twice) && { notice: [notice, twice].filter(Boolean).join(' ') }) }
  const drawingPrompt = [request, rules.join('\n'), references].filter(Boolean).join('\n\n')
  await writeFile(promptFile, `${drawingPrompt}\n`)
  await writeJsonAtomic(join(dirPath, 'design.json'), {
    ...design, references: attachments,
    ...(sheet && { generationReferences: generationRefs }),
    ...(notice && { omittedReferences: omitted, notice })
  })
  const worker = prepared.worker
  const claude = worker.type === 'cli' && worker.choice.tool === 'claude'
  const tileBackground = tile !== null && candidateAlphaRule(tile.fit, 'codex') === 'some-opaque'
  const make = sides.length ? `재질 그림 ${draws}장을 만듭니다.` : `서로 다른 안 ${design.count}장을 만듭니다.`
  if (worker.type === 'cli' && worker.choice.tool === 'agy') {
    return { ...run, prompt: `${drawingPrompt}\n\n${make} 확정은 사람이 합니다.\n\n${agyDrawSteps(draws, generationRefs.map(({ file }) => file), tileBackground)}` }
  }
  if (claude) {
    await writeFile(join(dirPath, 'generation-references.txt'), generationRefs.map(({ file }) => `${basename(file)}\n`).join(''))
    const command = `셸에서 "${join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh')}" "${dirPath}" ${draws} 명령을 한 번 실행하세요.`
    return { ...run, prompt: `${drawingPrompt}\n\n${make} ${command}\n확정은 사람이 합니다.` }
  }
  const steps = [
    sides.length
      ? `1. 내장 이미지 생성 도구 image_gen을 ${draws}번 따로 호출합니다. 부를 때마다 "${promptFile}"에서 그 번호의 재질 글과 「공통」 글을 프롬프트로 쓰고${generationRefs.length ? ', 아래에 파일 경로가 적힌 참조 PNG만 도구에 전달하세요' : ' 한 장을 그립니다'}. 앞 그림이 끝난 뒤 다음 그림을 부릅니다.`
      : `1. 내장 이미지 생성 도구 image_gen을 호출합니다. "${promptFile}"의 전체 글을 프롬프트로 쓰고, ${generationRefs.length ? '아래에 파일 경로가 적힌 참조 PNG만 도구에 전달하세요. ' : ''}서로 다른 시안 ${design.count}장을 그립니다.`,
    '2. 도구가 돌려준 PNG 경로를 확인합니다. 생성 원본은 보통 CODEX_HOME 아래 generated_images에 저장됩니다.',
    painted
      ? `3. 생성한 PNG를 원본 크기 그대로 셸에서 복사해 "${out}/candidate-1.png"부터 candidate-${design.count}.png까지 각각 저장하고, 그 파일들이 있는지 확인합니다. 표시 밖이 달라도 저장합니다. aixel이 흰 칸만 가져오고 나머지는 원본으로 되돌립니다.`
      : tileBackground
      // M44: a tile kind's picture is opaque by its own guide, and its grid is judged and fixed by the app (02, 05).
      ? `3. 파일 보기 도구로 생성한 PNG를 열어 아래 지침의 바탕 규칙, 요청한 그림인지, 시점과 가로세로 비율을 확인합니다. 원본 PNG 크기로 거르지 않습니다. 경계나 칸이 참조와 조금 달라도 다시 그리지 말고 저장합니다. 칸 판정은 앱이 합니다. 만든 PNG를 모두 원본 크기 그대로 셸에서 복사해 "${out}/candidate-1.png"부터 candidate-${draws}.png까지 각각 저장하고, 그 파일들이 있는지 확인합니다.`
      : `3. 파일 보기 도구로 생성한 PNG를 열어 투명 배경, 요청한 그림인지, 요청한 시점과 가로세로 비율을 확인합니다. 원본 PNG 크기로 거르지 않습니다. 통과한 PNG만 원본 크기 그대로 셸에서 복사해 "${out}/candidate-1.png"부터 candidate-${design.count}.png까지 각각 저장하고, 그 파일들이 있는지 확인합니다.`,
    `4. 요청 장수를 채우려고 다시 그리지 않습니다. ${REFUSED_PICTURE_RULE} 모자라면 첫 줄에 이유를 적고, 저장한 파일을 알려 주세요. 도구 호출이나 저장에 실패하면 어느 단계에서 왜 막혔는지 마지막 답에 남깁니다.`
  ]
  return { ...run, prompt: [...steps, '', drawingPrompt].join('\n') }
}

async function prepareNativeBoundary(prepared: PreparedStageRun, dir: string, tileset: TilesetSettings) {
  const { asset, design, worker, pythonPath, resourceRoot, inputs, task, spec } = prepared
  if (!design?.band || !pythonPath || !drawsWithCode(worker)) {
    throw new Error('경계 다듬기에는 Python과 Codex 또는 Claude가 필요합니다.')
  }
  const island = await composedIsland(asset.lib.root, tileset, inputs, undefined,
    design.edge ? await askedEdge(asset) : null, spec.defaults.palette, true)
  if (!island) throw new Error('고른 두 재질의 확정 판을 읽지 못했습니다.')
  const { width, height } = island.image
  const redo = task.kind === 'redo' ? task.redo : null
  const mask = bandMaskImage(island.band, width, height)
  let source = island.image
  if (redo?.kind === 'painted') {
    const candidate = (await readCandidates(asset)).find(({ id }) => id === design.fromCandidate)
    if (!candidate) throw new Error('다시 그릴 시안이 없습니다.')
    source = decodePng(await asset.blobs.get({ hash: candidate.blob, ext: 'png' }))
    if (source.width !== width || source.height !== height) throw new Error('시안의 격자 크기가 다릅니다.')
    const marked = new Set(redo.cells.map(({ x, y }) => y * width + x))
    for (let i = 0; i < width * height; i++) if (!marked.has(i)) mask.data.fill(0, i * 4, i * 4 + 3)
  }
  const palette = spec.defaults.palette ?? island.materialColors
  await Promise.all([
    writeFile(join(dir, 'source-candidate.png'), encodePng(source)),
    writeFile(join(dir, 'painted-mask.png'), encodePng(mask)),
    writeJsonAtomic(join(dir, 'tile-band.json'), { width, height, count: design.count, palette })
  ])
  const command = lookCommand({ resourceRoot, pythonPath }, dir, 'tile_look', worker)
  const prompt = [
    `Draw directly on the ${width}×${height} pixel grid in draw.py using Pillow. Do not resize or use an image generator.`,
    'Start with source-candidate.png. Edit only pixels whose mask in painted-mask.png is white. Keep edited pixels opaque and use only the palette in tile-band.json for pixels you change.',
    'Follow the two materials and soften only their boundary while keeping the tile geometry and plain materials.',
    redo?.reason,
    `Write out/candidate-1.png through out/candidate-${design.count}.png. Run ${commandText(command)} and inspect the result in view/.`
  ].filter(Boolean).join('\n')
  await writeFile(join(dir, 'prompt.txt'), prompt)
  return { count: design.count, draws: design.count, prompt, images: [], direct: true as const, command }
}

export async function readDesignOutputs(
  prepared: PreparedStageRun, dir: string, onUnreadableDesign?: (file: string) => void
): Promise<{ file: string; note?: string; fromCandidate?: string; band?: true; directMaterial?: true; materials?: Partial<Record<'upper' | 'lower', Uint8Array>>; inputs: InputRef[] }[]> {
  const { design, task, worker } = prepared
  if (!design) throw new Error('이 실행에는 새 시안 요청이 없습니다')
  const runDir = resolve(dir)
  const out = join(runDir, 'out')
  const prompt = await readFile(join(runDir, 'prompt.txt'), 'utf8')
  const redo = task.kind === 'redo' ? task.redo : null
  const original = redo?.kind === 'painted' ? decodePng(await readFile(join(runDir, 'source-candidate.png'))) : null
  const names = await readdir(out)
  const files: Awaited<ReturnType<typeof readDesignOutputs>> = []
  const tile = await readTileRequest(prepared.asset)
  const settings = tile?.settings
  const material = settings?.kind === 'material' ? settings.material : null
  const leaf = settings?.kind === 'door' && !!(settings.door.leafWords || design.fromCandidate)
  const wall = settings?.kind === 'wall' && isBoxWall(settings.wall) && (settings.wall.material.source === 'words' || design.fromCandidate) ? settings.wall : null
  const pieces = pieceWallOf(settings)
  const variants = wall ? boxWallSwatchVariants(wall) : material?.variants ?? 1
  const boxSwatch = wall ? wall.tileSize : leaf && settings?.kind === 'door' ? settings.door.tileSize : material?.tileSize
  if (boxSwatch) await verifyBoxSwatches(prepared, runDir, boxSwatch, leaf, variants, !!material)
  if (pieces) await verifyPieceWalls(prepared, runDir, pieces)
  const boundary = design.band && prepared.asset.meta.nativeTiles && settings?.kind === 'tileset'
  const bandSource = boundary ? original ?? decodePng(await readFile(join(runDir, 'source-candidate.png'))) : null
  const bandMask = boundary ? decodePng(await readFile(join(runDir, 'painted-mask.png'))) : null
  const bandPalette = boundary ? new Set((await readJson(join(runDir, 'tile-band.json')) as { palette: string[] }).palette.map(color => color.toLowerCase())) : null
  const sides = drawnSides(prepared, tile)
  if (sides.length && tile?.settings.kind === 'tileset') {
    return (await joinDrawnMaterials(prepared, tile.settings.tileset, sides, runDir))
      .map((joined) => ({ ...joined, inputs: prepared.inputs, ...(design.fromCandidate ? { fromCandidate: design.fromCandidate } : {}) }))
  }
  for (let n = 1; n <= design.count; n++) {
    const stem = `candidate-${n}`
    const file = join(out, `${stem}.png`)
    if (!names.includes(`${stem}.png`) || !(await lstat(file)).isFile()) continue
    const bytes = await readFile(file)
    let image: Rgba
    try {
      image = decodePng(bytes)
    } catch (error) {
      if (!onUnreadableDesign) throw error
      onUnreadableDesign(`${stem}.png`)
      continue
    }
    if (bandSource && bandMask && bandPalette) {
      if (image.width !== bandSource.width || image.height !== bandSource.height) throw new Error('경계 시안의 격자 크기가 다릅니다.')
      const masked = { ...bandSource, data: bandSource.data.slice() }
      for (let i = 0; i < image.data.length; i += 4) {
        if (bandMask.data[i] !== 255) continue
        if (image.data.subarray(i, i + 4).every((channel, offset) => channel === bandSource.data[i + offset])) continue
        const color = pixelAt(image, i / 4 % image.width, Math.floor(i / 4 / image.width))
        if (!color || image.data[i + 3] !== 255 || !bandPalette.has(color)) throw new Error('경계의 흰 칸은 팔레트의 불투명한 색으로 그려 주세요.')
        masked.data.set(image.data.subarray(i, i + 4), i)
      }
      await writeFile(file, encodePng(masked))
    } else if (original && redo?.kind === 'painted') {
      // Allow one pixel of height rounding after scaling to the original width.
      const heightDifference = Math.abs(image.height * original.width - image.width * original.height)
      if (heightDifference > image.width) {
        throw new CodedError(PAINTED_SIZE_ERROR, 'painted-size')
      }
      const aligned = boxSwatch || pieces ? image : resize(image, original.width, original.height, true)
      const masked = { ...original, data: original.data.slice() }
      for (const { x, y } of redo.cells) {
        const i = (y * original.width + x) * 4
        masked.data.set(aligned.data.subarray(i, i + 4), i)
      }
      await writeFile(file, encodePng(masked))
    }
    const notePath = join(out, `${stem}.note.txt`)
    const note = await exists(notePath) && (await lstat(notePath)).isFile() ? (await readFile(notePath, 'utf8')).trim() : ''
    await writeJsonAtomic(join(out, `${stem}.json`), {
      tool: worker.type === 'cli' ? worker.choice.tool : worker.name,
      fromCandidate: design.fromCandidate, prompt: `${stem}.prompt.txt`, raw: `${stem}.png`, note: note || null
    })
    await writeFile(join(out, `${stem}.prompt.txt`), prompt, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    files.push({ file, inputs: prepared.inputs, ...(note ? { note } : {}), ...(design.fromCandidate ? { fromCandidate: design.fromCandidate } : {}), ...(design.band && { band: true as const }), ...(material && { directMaterial: true as const }) })
  }
  if (boxSwatch && original) await verifyBoxSwatches(prepared, runDir, boxSwatch, leaf, variants, !!material)
  if (pieces && original) await verifyPieceWalls(prepared, runDir, pieces)
  // The AI was asked once to mend a leaf too close to its wall. One still short is shown with why, before it is confirmed.
  const report = leaf ? await doorLeafReport(prepared, runDir, files.map(({ file }) => basename(file, '.png'))) : null
  for (const file of files) {
    const row = report?.leaves[basename(file.file, '.png')]
    if (row && !row.ok) file.note = [`색 차이가 모자라 마무리에서 막힙니다. ${row.text}`, file.note].filter(Boolean).join('\n')
  }
  return files
}
