import { DesignReferenceButton, useDesignReference } from '../../common/DesignReference'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorResult, EditorView } from '../../../shared/editor'
import { DEFAULT_PREVIEW, type EffectCutMarks, type EffectFramesView, type EffectPreview, type StageCharacter, type StageMotion, type StageTileset } from '../../../shared/effectStage'
import type { PathRef } from '../../../shared/effects/paths'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../../shared/kinds'
import type { RunChoice, RunView } from '../../../shared/runs'
import type { StageResult, StageView } from '../../../shared/stages'
import { IconButton } from '../../common/IconButton'
import { RunChoiceFields, saveTool, useRunChoice } from '../../common/RunChoice'
import { EffectSendDialog } from '../../effects/EffectSendDialog'
import { PathPicker } from '../../effects/PathCard'
import { openPathEditor } from '../../effects/pathNav'
import { cutStartMs, seamOrder } from '../../effects/previewScene'
import { usePreview } from '../../layers/EffectLayerStage'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { RUN_END_WORDS } from '../runEndWords'
import type { WorkspaceCheck } from '../contract'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, useTimelinePlayback } from '../timeline/playback'
import type { TimelineColumn, TimelineCommand } from '../timeline/types'
import { EffectFinishCanvas, EffectFinishFields, LoopSwitch, loopCells, type EffectFinishValue } from './EffectFinish'
import { CutCountHandle } from './CutCountHandle'
import { EffectFloor, FloorPicker } from './EffectFloor'
import { useFinishQueue } from '../assets/useFinishQueue'
import { heroLabel, useGameScene } from '../../library/GameScene'
import { sizeJumps, useCutSizes } from './cutSizes'
import { EffectPreviewCanvas, EffectWorkspaceCanvas, type PriorComparison } from './EffectWorkspaceCanvas'
import { fitZoom, useArea } from '../../common/pictureZoom'
import { RoleLayersDialog } from './RoleLayersDialog'
import { useEffectWorkspaceRuns } from './useEffectWorkspaceRuns'
import { useEffectTiming } from './useEffectTiming'
import './d4.css'
import './effectsWorkspace.css'

type Cut = EffectFramesView['frames'][number]
type Interval = { left: Cut; right: Cut; targets: Cut[] }
const EMPTY_CUTS: Cut[] = []
const COLOR = '#ffffff'
const active = (run?: RunView) => run?.state === 'queued' || run?.state === 'running'
const waiting = (run?: RunView) => run?.state === 'done' && run.decision === 'waiting'
const cutDrawing = (cut: Cut) => cut.blank ? '빈 컷' : cut.visibleDrawing ? '그림' : '미리보기에 숨겨진 그림'

/** Stands in for the values while there are none to change (the queue is locked then). */
const NO_FINISH: EffectFinishValue = { kind: 'effect', anchor: { x: 0, y: 0 }, loop: false }

export function EffectsWorkspace({ root, assetId, assetName, stageId, note, onLibrary, onStage, onClassic, onOpenAsset,
  framesStage, finishStage, runs, applyStage }: {
  root: string
  assetId: string
  assetName: string
  stageId: string
  note: string | null
  onLibrary(): void
  onStage(stageId: string): void
  onClassic?: (stageId: string) => void
  onOpenAsset?: (target: { assetId: string; stageId: string; note?: string }) => void
  framesStage: StageView
  finishStage: StageView
  runs: RunView[]
  applyStage(result: StageResult, stageId: string): void
}): React.JSX.Element {
  const target = useMemo(() => ({ root, assetId, stageId: EFFECT_FRAMES_STAGE }), [root, assetId])
  const reference = useDesignReference(target)
  const workFrames = framesStage.kindPanel?.effectFrames
  const workCuts = workFrames?.frames ?? EMPTY_CUTS
  const hash = framesStage.draft?.documentHash
  const [opened, setOpened] = useState(false)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<EditorView | null>(null)
  const [message, setMessage] = useState(note ?? '')
  const [cutId, setCutId] = useState('')
  const [showReferenceRow, setShowReferenceRow] = useState(false)
  const [paintLayerId, setPaintLayerId] = useState<string | null>(null)
  const [characterVisible, setShowCharacter] = useState<boolean>()
  const [board, setBoard] = useState(false)
  const [manualTiming, setManualTiming] = useState(false)
  const [hit, setHit] = useState(false)
  const [characters, setCharacters] = useState<StageCharacter[]>([])
  const [tilesets, setTilesets] = useState<StageTileset[]>([])
  const [loadedCharacter, setLoadedCharacter] = useState<{ assetId: string; stageId: string; name: string; motion: StageMotion } | null>(null)
  const [preview, savePreview, previewProblem] = usePreview(root, assetId)
  const [before, setBefore] = useState(false)
  const [after, setAfter] = useState(false)
  const [opacity, setOpacity] = useState(35)
  const [zoom, setZoom] = useState<number | null>(null)
  const { ref: canvasArea, area } = useArea<HTMLDivElement>()
  const [tool, setTool] = useState<'pen' | 'erase'>('pen')
  const [color, setColor] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [seam, setSeam] = useState(false)
  const [seamGhost, setSeamGhost] = useState(true)
  const [priorVersion, setPriorVersion] = useState<number | null>(null)
  const [priorMode, setPriorMode] = useState<PriorComparison['mode']>('slide')
  const [priorOpacity, setPriorOpacity] = useState(50)
  const [request, setRequest] = useState<{ interval: Interval; cuts: Cut[]; hash: string } | null>(null)
  const [adding, setAdding] = useState<{ count: number; hash: string } | null>(null)
  const [wholeRequest, setWholeRequest] = useState<{ hash: string | null } | null>(null)
  const [sending, setSending] = useState<{ gameId?: string } | null>(null)
  const [pickingPath, setPickingPath] = useState(false)
  const [splitting, setSplitting] = useState<{ cuts: Cut[]; hash: string } | null>(null)
  const [editing, setEditing] = useState(false)
  const [checkStarting, setCheckStarting] = useState(false)
  const [finishRefused, setFinishRefused] = useState<string | null>(null)
  const editingRef = useRef(false)
  const run = useEffectWorkspaceRuns({ target, frames: framesStage, finish: finishStage, runs, applyStage, note: setMessage })
  const cutActive = active(run.cutRun)
  const cutWaiting = waiting(run.cutRun)
  const redo = run.cutRun?.task.kind === 'redo' ? run.cutRun.task.redo : null
  const whole = redo?.kind === 'restart'
  const partial = redo?.kind === 'cuts' && (redo.between || redo.extendFrom !== undefined) ? redo : null
  const drawingView = run.result?.effectDrawing?.view
  const frames = workFrames ?? drawingView
  const cuts = drawingView && drawingView.frames.length > workCuts.length
    ? [...workCuts, ...drawingView.frames.slice(workCuts.length).map((cut) => ({ ...cut, preview: '', blank: true, visibleDrawing: false, key: false, locked: false }))]
    : workCuts
  const drawingCandidates = drawingView?.frames.flatMap((cut, index) => {
    const current = workCuts[index]
    const moved = current?.id !== cut.id && workCuts.some(({ id }) => id === cut.id)
    const changed = !current || cut.preview !== current.preview || cut.durationMs !== current.durationMs || moved
    return changed || run.result?.effectDrawing?.initial
      ? [{ id: cuts[index].id, preview: cut.preview, visibleDrawing: cut.visibleDrawing }] : []
  }) ?? []
  const reviewIds = drawingView ? Object.fromEntries(drawingCandidates.map(({ id, preview }) => [id, preview])) : run.result?.effectPreviews
  const blankCandidates = new Set(drawingCandidates.filter(({ visibleDrawing }) => !visibleDrawing).map(({ id }) => id))
  const removed = (index: number) => !!drawingView && index >= drawingView.frames.length
  // Creating a draft here would replace the empty starting point of a classic run.
  const preserveEmpty = !hash && (cutActive || cutWaiting)
  const selectedIndex = Math.max(0, cuts.findIndex(({ id }) => id === cutId))
  const current = cuts[selectedIndex]
  const selected = current?.id
  const paintLayers = view?.layers.filter(({ kind, visible, lockedWhy }) => (kind === 'pixel' || kind === 'fx') && visible && !lockedWhy) ?? []
  const paintLayer = paintLayers.find(({ id }) => id === paintLayerId) ?? paintLayers[0]
  const layerRows = paintLayers.length > 1
    ? paintLayers.map((layer) => ({ id: `layer:${layer.id}`, name: layer.name, layerId: layer.id, previews: layer.cutPreviews ?? {} }))
    : [{ id: 'effect', name: paintLayer?.kind === 'fx' ? paintLayer.name : '그림 이펙트', layerId: paintLayer?.id, previews: null }]
  const rowId = showReferenceRow ? 'character' : layerRows.find(({ layerId }) => layerId === paintLayer?.id)?.id ?? 'effect'
  const ink = color ?? view?.palette[0] ?? COLOR
  // One picture fills the empty canvas. A blank cut stands between its two key cuts, and 마무리 shows the hit beside it.
  const across = current?.blank ? 3 : stageId === EFFECT_FINISH_STAGE ? 2 : 1
  const fit = frames ? Math.max(1, Math.min(12, Math.floor(area ? fitZoom(frames, { width: area.width / across - 48, height: area.height - 48 }) : 240 / Math.max(frames.width, frames.height)))) : 1
  const finishStep = stageId === EFFECT_FINISH_STAGE
  const scene = useGameScene(root, frames?.gameId ?? null, assetId)
  const inScene = (finishStep || manualTiming || !!run.result?.effectDrawing?.timing) && !board && !!scene.snapshot
  const showCharacter = characterVisible ?? inScene
  const scale = zoom ?? (inScene ? Math.min(3, fit) : fit)
  const zoomBy = (delta: number) => setZoom((previous) => Math.min(32, Math.max(1, (previous ?? scale) + Math.sign(delta))))
  useEffect(() => {
    if (preserveEmpty) return
    let live = true
    void (async () => {
      try {
        const result = await window.aixelStages.prepareEffectWorkspace(target)
        if (!live) return
        applyStage(result, target.stageId)
        if (!result.ok) throw new Error(result.error)
        const editor = await window.aixelEditor.openEditor(target)
        if (!live) return
        if (!editor.ok) throw new Error(editor.error)
        setView(editor.view)
        setOpened(true)
      } catch (error) {
        if (live) setMessage(String(error instanceof Error ? error.message : error))
      } finally {
        if (live) setLoading(false)
      }
    })()
    const off = window.aixelEditor.onEditorChanged(({ target: changed, result }) => {
      if (live && changed.root === target.root && changed.assetId === target.assetId &&
        changed.stageId === (target.stageId ?? '04-touch')) setView(result.view)
    })
    return () => { live = false; off() }
  }, [target, applyStage, preserveEmpty])

  const viewFrame = view?.frameId
  const viewHash = view?.docHash
  const workSelected = workCuts.some(({ id }) => id === selected) ? selected : undefined
  useEffect(() => {
    if (editing || !opened || !workSelected || (viewFrame === workSelected && viewHash === hash)) return
    let live = true
    void window.aixelEditor.editorAct(target, { type: 'selectFrame', frameId: workSelected }).then((result) => {
      if (!live) return
      if (result.view) setView((old) => old?.docHash === result.view?.docHash && old?.frameId === result.view?.frameId ? old : result.view)
      if (!result.ok) setMessage(result.error)
    }).catch((error: unknown) => { if (live) setMessage(String(error)) })
    return () => { live = false }
  }, [editing, opened, workSelected, hash, viewFrame, viewHash, target])

  useEffect(() => {
    let live = true
    void window.aixelEffectStage.scene(root, assetId).then((scene) => {
      if (!live || !scene.ok) return
      setCharacters(scene.value.characters)
      setTilesets(scene.value.tilesets)
    })
      .catch((error: unknown) => { if (live) setMessage(String(error)) })
    return () => { live = false }
  }, [root, assetId])
  // W85: 「캐릭터 참고」의 공격자는 preview.json의 것, 없거나 사라졌으면 동작이 있는 첫 캐릭터의 첫 동작.
  const attacker = preview?.attacker
  const source = characters.find((item) => item.assetId === attacker?.assetId && item.motions.some(({ stageId }) => stageId === attacker.motion))
  const fallback = inScene ? undefined : characters.find((item) => item.motions.length)
  // Waits for preview.json, so the saved attacker is the first one read.
  const sourceId = preview ? source?.assetId ?? fallback?.assetId : undefined
  const sourceStage = preview ? source ? attacker?.motion : fallback?.motions[0]?.stageId : undefined
  const character = loadedCharacter?.assetId === sourceId && loadedCharacter?.stageId === sourceStage ? loadedCharacter : null
  function saveScene(patch: Partial<EffectPreview>) {
    if (!preview) return
    const selectedAttacker = sourceId && sourceStage ? { assetId: sourceId, motion: sourceStage } : preview.attacker
    savePreview({ ...preview, attacker: selectedAttacker, ...patch })
  }
  useEffect(() => {
    const from = characters.find((item) => item.assetId === sourceId)
    if (!from || !sourceStage) return
    let live = true
    void window.aixelEffectStage.motion(root, from.assetId, sourceStage).then((motion) => {
      if (live && motion.ok) setLoadedCharacter({ assetId: from.assetId, stageId: sourceStage, name: from.name, motion: motion.value })
    }).catch((error: unknown) => { if (live) setMessage(String(error)) })
    return () => { live = false }
  }, [root, characters, sourceId, sourceStage])

  async function edit(action: () => Promise<StageResult | EditorResult>) {
    if (editingRef.current || run.editingBlocked) return '작업 중입니다.'
    editingRef.current = true
    setEditing(true)
    try {
      const result = await action()
      if (!result.ok) throw new Error(result.error)
      if ('view' in result) setView(result.view)
      const stage = 'stage' in result ? result : await window.aixelStages.readStage(target)
      if (!stage.ok) throw new Error(stage.error)
      applyStage(stage, target.stageId)
      setMessage(result.message ?? '')
      return null
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error)
      setMessage(problem)
      return problem
    } finally {
      editingRef.current = false
      setEditing(false)
    }
  }

  // 마무리: 기준점과 반복. They are dragged or pressed here once the finish has run on these frames.
  const finishTarget = { ...target, stageId: EFFECT_FINISH_STAGE }
  const finishDraft = finishStage.draft
  const finishValue = finishStep && finishDraft && finishStage.kindPanel?.finish?.kind === 'effect' && !finishStage.upstream.length
    && framesStage.draft?.matchesLatest ? finishStage.kindPanel.finish : null
  const finishChecking = checkStarting || runs.some((item) => item.target.stageId === EFFECT_FINISH_STAGE && item.task.kind === 'check' && active(item))
  const finishUnchecked = !!finishValue && !finishDraft?.matchesLatest && !!finishStage.checks?.checks.some(({ id, ok }) => id === 'finish-run' && !ok)
  const finishWhy = run.editingBlocked || editing ? '작업 중입니다.' : null
  async function checkFinish(hash: string) {
    setCheckStarting(true)
    try {
      const reply = await window.aixelRuns.startRun({
        target: finishTarget, task: { kind: 'check', question: '바꾼 기준점과 반복을 다시 검사합니다' },
        worker: { type: 'app', job: 'script', name: '마무리 검사' }, seenDraftHash: hash
      })
      if (!reply.ok) setMessage(reply.error)
    } finally {
      setCheckStarting(false)
    }
  }
  const writeFinish = async (job: (hash: string) => Promise<StageResult>): Promise<boolean> => {
    const problem = finishDraft ? await edit(() => job(finishDraft.documentHash)) : null
    setFinishRefused(problem)
    return !!finishDraft && !problem
  }
  // Changes made while one is being saved wait behind it, and the last one is checked.
  const finishQueue = useFinishQueue(finishValue ?? NO_FINISH, {
    locked: !finishValue || run.editingBlocked, busy: editing, undoable: !!finishStage.kindPanel?.lastFinishEdit,
    save: (next) => writeFinish((hash) => window.aixelStages.setFinish(finishTarget, next, hash)),
    undo: () => writeFinish((hash) => window.aixelStages.undoFinish(finishTarget, hash)),
    settled: () => { if (finishUnchecked && finishDraft) void checkFinish(finishDraft.documentHash) }
  })
  const toggleLoop = () => {
    finishQueue.change({ ...finishQueue.value, loop: !finishQueue.value.loop })
  }

  const finishActive = active(run.finishRun)
  const finishWaiting = waiting(run.finishRun)
  const finishFailed = !!run.finishError || run.finishRun?.state === 'failed'
  const cutFailed = run.cutRun?.state === 'failed'
  const cutCanceled = run.cutRun?.state === 'canceled'
  const retryReason = redo?.kind === 'reason' && run.cutRun?.worker.type === 'cli'
  const candidateBlocked = cutWaiting ? run.result?.effectDrawing?.blockedWhy ?? run.result?.pixelClashBlockedWhy : undefined
  const blocked = run.editingBlocked || editing || !opened || !hash
  // 가장 최근 확정 판과 비교: 그 판에 같은 컷이 있을 때만, 보는 동안은 읽기만. 재생하면 두 판이 같은 컷으로 함께 넘어간다.
  const latestFrames = frames?.latest
  const previousVersion = latestFrames && latestFrames.width === frames?.width && latestFrames.height === frames.height ? latestFrames : null
  const previousFrame = previousVersion?.frames.find(({ id }) => id === selected)
  const comparing = !!previousVersion && previousVersion.version === priorVersion && !!previousFrame && !seam
    && !(selected && reviewIds?.[selected])
  const readOnly = blocked || playing || seam || comparing || cutActive || cutWaiting
  const cutSizes = useCutSizes(cuts, finishValue ? frames?.width : undefined)
  const bottom = Math.max(0, ...(cutSizes ?? []).map((size) => size?.bottom ?? 0))
  const jumps = finishValue && cutSizes ? sizeJumps(cutSizes, finishQueue.value.loop) : null
  const columns: TimelineColumn[] = cuts.map((cut, index) => ({
    id: cut.id, label: `컷 ${index + 1}${removed(index) ? ' · 삭제 예정' : ''}`, durationMs: cut.durationMs, keyCut: cut.key,
    candidate: !partial && !!reviewIds?.[cut.id],
    warn: jumps?.get(index),
    note: [jumps?.has(index) && '앞 컷과 그림 크기가 갑자기 달라짐', cut.locked && '잠김', blankCandidates.has(cut.id) ? '빈 후보' : !cut.visibleDrawing && cutDrawing(cut)].filter(Boolean).join(' · '),
    durationEdit: cut.locked && !cut.pictureOnly ? undefined : { minMs: 20, maxMs: 60000 }
  }))
  const spans = timelineSpans(columns)
  const order = seam ? seamOrder(cuts.length) : cuts.map((_, index) => index)
  const playSpans = timelineSpans(order.map((index) => columns[index]))
  const play = useTimelinePlayback({
    startMs: 0, endMs: cuts.length > 1 ? playSpans.at(-1)?.endMs ?? 0 : 0,
    selectedMs: seam ? 0 : spans[selectedIndex]?.startMs,
    playing, setPlaying, repeat: (finishValue ? finishQueue.value : frames)?.loop ?? false,
    speedControl: {
      speed: preview?.timelineSpeed ?? preview?.speed ?? 1,
      setSpeed: (speed) => saveScene({ speed: speed === 2 ? 1 : speed, timelineSpeed: speed === 2 ? 2 : undefined })
    }
  })
  const playIndex = timelineFrameIndex(playSpans, play.sceneMs)
  const shownIndex = play.playing ? order[playIndex] ?? selectedIndex : seam ? cuts.length - 1 : selectedIndex
  const shown = cuts[shownIndex]
  const sceneMs = play.playing && playSpans[playIndex] ? spans[shownIndex].startMs + play.sceneMs - playSpans[playIndex].startMs
    : spans[shownIndex]?.startMs ?? 0
  const keyIndices = cuts.flatMap((cut, index) => cut.key ? [index] : [])
  const intervals = keyIndices.slice(1).map((right, index) => ({ left: keyIndices[index], right }))
    .filter(({ left, right }) => cuts[left].visibleDrawing && cuts[right].visibleDrawing && cuts.slice(left + 1, right).some((cut) => !cut.locked))
  const pair = intervals.find(({ left, right }) => left < selectedIndex && selectedIndex < right)
    ?? intervals.find(({ left }) => left === selectedIndex) ?? intervals.find(({ right }) => right === selectedIndex)
  const interval = pair ? { left: cuts[pair.left], right: cuts[pair.right], targets: cuts.slice(pair.left + 1, pair.right).filter(({ locked }) => !locked) } : null
  const cutRunLabel = whole ? '전체 컷' : partial?.extendFrom !== undefined ? '추가 컷' : partial?.between ? '사이 컷' : '컷'
  const lastDrawn = cuts.findLast((cut) => cut.visibleDrawing)
  const leftKey = cuts.find(({ id }) => id === partial?.between?.leftId)
  const rightKey = cuts.find(({ id }) => id === partial?.between?.rightId)
  const keys: [Cut, Cut] | undefined = leftKey && rightKey ? [leftKey, rightKey] : undefined
  const candidate = !comparing && shown ? reviewIds?.[shown.id] : undefined
  const checks: WorkspaceCheck[] = workCuts.flatMap((cut, index) => cut.blank && !reviewIds?.[cut.id] ? [{
    id: cut.id, level: 'warn', label: '그림이 없는 컷', where: `컷 ${index + 1}`, spot: { frameId: cut.id }
  }] : [])
  const mark = (which: keyof EffectCutMarks) => {
    if (current && hash && !readOnly) void edit(() => window.aixelStages.setEffectCutMark(target, current.id, which, !current[which], hash))
  }
  const turnWhy = readOnly || !current ? '컷을 고칠 수 없습니다.' : current.locked ? '잠긴 컷입니다.'
    : !cuts[selectedIndex - 1]?.visibleDrawing ? '앞 컷에 그림이 필요합니다.'
      : frames?.width !== frames?.height ? '가로와 세로가 같은 그림만 돌립니다.' : null
  const select = (id: string) => { setPlaying(false); setSeam(false); setCutId(id) }
  function onTimeline(command: TimelineCommand) {
    if (command.type === 'selectCell' && command.rowId === 'loop') return toggleLoop()
    if (command.type === 'selectRow' || (command.type === 'selectCell' && command.rowId !== 'floor')) {
      const reference = command.rowId === 'character'
      setShowReferenceRow(reference)
      if (reference) setShowCharacter(true)
      else setPaintLayerId(layerRows.find(({ id }) => id === command.rowId)?.layerId ?? null)
    }
    if (command.type === 'selectCut' || command.type === 'selectCell') select(command.cutId)
    if (command.type === 'setRowVisible') setShowCharacter(command.visible)
    if (command.type === 'setCutDuration' && !readOnly) {
      void edit(() => window.aixelStages.setCutDurations(target, { [command.cutId]: command.durationMs }, command.expectedHash))
    }
  }

  const previousCut = cuts[selectedIndex - 1] ?? (play.repeat && cuts.length > 1 ? cuts.at(-1) : undefined)
  const nextCut = cuts[selectedIndex + 1] ?? (play.repeat && cuts.length > 1 ? cuts[0] : undefined)
  const prior: PriorComparison | undefined = comparing ? { version: previousVersion.version, mode: priorMode, opacity: priorOpacity,
    picture: previousVersion.frames.find(({ id }) => id === shown?.id)?.preview ?? null } : undefined
  const countCheck = framesStage.checks?.checks.find(({ id }) => id === 'frame-count')
  const requestedCount = Number(countCheck?.amount?.match(/^\d+\/(\d+)장$/)?.[1])
  const cutEditBlocked = readOnly || !cuts.length ? '컷을 고칠 수 없습니다.' : null
  const addBlankBlocked = cutEditBlocked ?? (!Number.isFinite(requestedCount) ? '요청한 컷 수를 확인한 뒤 더할 수 있습니다.'
    : cuts.length >= requestedCount ? '컷을 더 요청하려면 마지막 컷 뒤의 「컷 수 바꾸기」를 끄세요.' : null)
  const onionBlocked = play.playing ? '재생 중에는 컷을 겹치지 않습니다.' : seam ? '이음새 보는 중입니다.' : candidate || prior ? '판을 비교하는 중입니다.' : null
  const ghosts = onionBlocked ? [] : [
    { cut: previousCut, on: before }, { cut: nextCut, on: after }
  ].flatMap(({ cut, on }) => cut && on ? [{ preview: cut.preview, opacity }] : [])
  const motion = showCharacter ? character?.motion : undefined
  const startCut = Math.min(preview?.startCut ?? 1, character?.motion.frames.length ?? 1)
  const facing = preview?.facing ?? 'right'
  const flip = !!motion && facing === 'left'
  const characterMs = motion ? cutStartMs(motion.frames.map(({ durationMs }) => durationMs), startCut) + sceneMs : sceneMs
  const characterChoices = characters.flatMap((item) => item.motions.map((stage) => ({ assetId: item.assetId, stageId: stage.stageId, label: `${item.name} · ${stage.name}` })))
  const characterNote = inScene && !source ? heroLabel(scene.scene) : character ? [character.name, `시작 컷 ${startCut}`, facing === 'left' ? '왼쪽' : '오른쪽'].join(' · ') : '동작 없음'
  const editable = current && view && view.frameId === current.id && view.docHash === hash && !current.locked && !readOnly
  const floor = preview?.floor ?? DEFAULT_PREVIEW.floor
  const floorTiles = floor.kind === 'tileset' ? tilesets.find(({ assetId: id }) => id === floor.assetId) : undefined
  const finishVersion = finishStage.versions.at(-1)
  const guideTarget = { kind: 'frameGuide', assetId, name: assetName } as const
  async function attachGuide(ref: PathRef): Promise<void> {
    const problem = await edit(async () => {
      const attached = await window.aixelEffectPath.attach(root, ref, guideTarget)
      if (!attached.ok) throw new Error(attached.error)
      const editor = await window.aixelEditor.openEditor(target)
      return editor.ok ? { ...editor, message: '경로를 밑그림으로 붙였습니다.' } : editor
    })
    if (problem) throw new Error(problem)
    setPickingPath(false)
  }
  const undo = finishValue ? { id: 'undo', label: '되돌리기',
    disabledWhy: run.editingBlocked ? finishWhy : finishQueue.undoWhy, run: finishQueue.undo } : { id: 'undo', label: '되돌리기', disabledWhy: readOnly || !view?.canUndo ? '되돌릴 편집이 없습니다.' : null,
    run: () => void edit(() => window.aixelEditor.editorUndo(target)) }
  const redoEdit = { id: 'redo', label: '다시 하기', disabledWhy: finishValue || readOnly || !view?.canRedo ? '다시 할 편집이 없습니다.' : null,
    run: () => void edit(() => window.aixelEditor.editorRedo(target)) }
  const cutStatus = current ? [`컷 ${selectedIndex + 1}`, current.key && '키컷', current.locked ? '잠김' : '풀림', !current.visibleDrawing && cutDrawing(current)].filter(Boolean).join(' · ') : ''
  const cutEnd = cutWaiting ? !partial && (candidateBlocked ? 'checkStopped' : reviewIds ? 'waiting' : null)
    : !partial && cutFailed ? 'failed' : !partial && cutCanceled ? 'canceled' : null
  const status = cutEnd ? RUN_END_WORDS[cutEnd] : play.playing ? `재생 중 · 컷 ${shownIndex + 1}` : finishStep && run.staleFinish ? '이전 마무리 결과' : finishStep && run.complete ? '마무리 완료' : finishStep && finishFailed ? '마무리 실패' : finishStep && (finishActive || finishWaiting) ? '마무리 중'
    : cutWaiting ? partial ? `${cutRunLabel} 후보 확인` : '후보 읽는 중' : cutActive ? `${cutRunLabel} 그리는 중` : cutFailed ? `${cutRunLabel} 요청 실패`
      : loading ? '작업본 읽는 중' : prior ? `${prior.version}판과 비교 · 읽기만` : cutStatus || '그림 손질'
  const failures = finishFailed ? run.finishError ?? run.finishRun?.failure?.reason : cutFailed ? run.cutRun?.failure?.reason : null
  const finishBlocked = !opened || !cuts.length ? '첫 컷을 먼저 받아 주세요.'
    : cutActive || cutWaiting ? `${cutRunLabel} 요청을 먼저 마쳐 주세요.` : editing || run.busy || finishActive ? '작업 중입니다.' : null
  async function openSend() {
    try {
      const result = await window.aixelExport.gameInfo({ root, assetId })
      if (!result.ok) throw new Error(result.error)
      setSending({ gameId: result.info.gameId })
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }

  const staleFinish = run.staleFinish
  const openWhole = () => { setMessage(''); setWholeRequest({ hash: hash ?? null }) }
  const proposal = cutWaiting && !partial && !candidateBlocked ? run.result?.effectDrawing : undefined
  const timing = proposal?.timing
  const review = timing ? drawingView : manualTiming && !finishStep && !cutWaiting && !cutActive ? workFrames : undefined
  const timeUI = useEffectTiming({
    frames: review, timing, baseline: review?.frames.map((_, i) => workCuts[i]?.durationMs ?? proposal?.uniformMs ?? 100) ?? [],
    motion: character?.motion, startCut, flip, floor, tileset: floorTiles, scene: inScene ? scene.scene : undefined,
    zoom: zoom ?? (inScene ? 3 : Math.min(fit, 6)), hash, disabled: timing ? run.busy : readOnly, onCommand: onTimeline, onNote: setMessage
  })
  const characterControls = <>
        <select className="input input-sm fx-ref-select" aria-label="공격자" disabled={!preview || !characterChoices.length}
          value={sourceId && sourceStage ? `${sourceId}/${sourceStage}` : ''} onChange={(event) => {
            const choice = characterChoices.find(({ assetId: id, stageId }) => `${id}/${stageId}` === event.currentTarget.value)
            if (preview && choice) saveScene({ attacker: { assetId: choice.assetId, motion: choice.stageId }, startCut: 1 })
          }}>
          {sourceId && sourceStage ? null : <option value="">{inScene ? heroLabel(scene.scene) : '동작 없음'}</option>}
          {characterChoices.map(({ assetId: id, stageId, label }) => <option key={`${id}/${stageId}`} value={`${id}/${stageId}`}>{label}</option>)}
        </select>
        <select className="input input-sm" aria-label="시작 컷" disabled={!preview || !character} value={startCut}
          onChange={(event) => saveScene({ startCut: Number(event.currentTarget.value) })}>
          {Array.from({ length: character?.motion.frames.length ?? 1 }, (_, index) => <option key={index} value={index + 1}>시작 컷 {index + 1}</option>)}
        </select>
        <div className="fx-facing" role="group" aria-label="보는 쪽">
          {(['right', 'left'] as const).map((side) => <button key={side} type="button" aria-pressed={facing === side} disabled={!preview}
            onClick={() => saveScene({ facing: side })}>{side === 'right' ? '오른쪽' : '왼쪽'}</button>)}
        </div>
      </>
  const next = cutWaiting && !partial ? candidateBlocked && run.cutRun
    ? { id: 'fixCuts', label: '고치기', disabledWhy: run.busy ? '작업 중입니다.' : null, run: () => void run.discard(run.cutRun!) }
    : { id: 'takeCuts', label: timing ? '제안 받기' : '받기', disabledWhy: run.busy || !reviewIds ? '후보를 읽는 중입니다.' : null, run: () => void run.take(timeUI?.times) }
    : (whole || retryReason) && (cutFailed || cutCanceled) && !run.complete && !finishActive && !finishWaiting
      ? { id: 'retryCuts', label: '다시 요청', disabledWhy: editing || run.busy ? '작업 중입니다.' : null,
        run: whole ? openWhole : () => void run.retry(run.cutRun!) }
    : staleFinish ? { id: 'discardFinish', label: '마무리 결과 버리기',
    disabledWhy: run.busy ? '작업 중입니다.' : null, run: () => void run.discard(staleFinish) }
    : finishUnchecked && finishDraft ? { id: 'checkFinish', label: finishChecking ? '검사 중' : '다시 검사',
      disabledWhy: finishChecking ? '바꾼 값을 검사하는 중입니다.' : finishWhy, run: () => void checkFinish(finishDraft.documentHash) }
    : run.complete && finishVersion ? { id: 'send', label: '게임에 보내기', run: openSend }
      : { id: 'finish', label: finishFailed ? '마무리 다시' : finishWaiting ? '마무리 받기' : '마무리', disabledWhy: finishBlocked, run: () => { onStage(EFFECT_FINISH_STAGE); run.startFinish() } }
  const summaryCells = Object.fromEntries(cuts.map((cut, index) => [cut.id,
    <span>{[cut.locked && '잠김', removed(index) ? '삭제 예정' : blankCandidates.has(cut.id) ? '빈 후보'
      : partial && reviewIds?.[cut.id] ? '후보 있음' : cutDrawing(cut)].filter(Boolean).join(' · ')}</span>]))
  const showFinish = !!finishValue && !candidate && !prior && !seam && !cutActive && !cutWaiting
  const drawWhy = timeUI ? '시간 조정 중' : prior ? '비교 중 · 읽기만' : showFinish ? '프레임에서 그립니다' : null
  const crumbs = [{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]
  return <WorkspaceFrame showCanvasBackground root={root} crumbs={crumbs} editMenu={[undo, redoEdit]} task={finishStep ? '마무리' : '프레임'}
    viewMenu={[{ id: 'zoomActual', label: '게임과 같은 도트 비율', on: scale === 1, run: () => setZoom(1) }, { id: 'zoomFit', label: '화면에 맞추기', on: zoom === null, run: () => setZoom(null) },
      ...(onClassic ? [{ id: 'classic', label: '단계 화면으로 열기', run: () => onClassic(stageId) }] : [])]}
    tasks={[{ tasks: [
      { id: 'first', label: '픽셀 (첫 컷)', status: opened ? '끝' : '남음', open: () => onStage('02-pixel') },
      { id: 'frames', label: '프레임', status: finishStep ? '끝' : '지금', current: !finishStep, open: () => onStage(EFFECT_FRAMES_STAGE) },
      { id: 'finish', label: '마무리', status: run.complete ? '끝' : '남음', current: finishStep, open: () => onStage(EFFECT_FINISH_STAGE) }
    ] }]}
    state={status} next={next} measureTools
    bar={<>
      {!finishStep && !cutWaiting && !cutActive && workCuts.length > 0 && <button type="button" className="ws-btn" disabled={playing || seam || comparing}
        onClick={() => { timeUI?.pause(); setManualTiming(!manualTiming) }}>{manualTiming ? '그림' : '컷 시간'}</button>}
      {timeUI ? <>{characterControls}{timeUI.bar}
        {scene.snapshot && <button className="ws-btn" type="button" onClick={() => { setBoard(!board); setZoom(null) }}>{inScene ? '그림판' : '장면에서 보기'}</button>}
      </> : <>
      {/* 한 자리, 세 가지: 「캐릭터 참고」 줄을 고르면 그 줄의 장면(공격자 · 시작 컷 · 보는 쪽), 비교 중이면 비교 방식, 아니면 고른 컷의 조작. */}
      <div className="fx-slot">{showReferenceRow ? characterControls : prior ? <>
        <div className="fx-choice" role="group" aria-label="비교 방식">
          {(['slide', 'overlay'] as const).map((mode) => <button key={mode} type="button" aria-pressed={priorMode === mode}
            onClick={() => setPriorMode(mode)}>{mode === 'slide' ? '밀어 보기' : '겹쳐 보기'}</button>)}
        </div>
        <label className="fx-opacity">투명도 <input type="range" min={0} max={100} value={priorOpacity} disabled={priorMode === 'slide'}
          onChange={(event) => setPriorOpacity(event.target.valueAsNumber)} /> <span>{priorOpacity}%</span></label>
      </> : <>
        <IconButton icon="key" label={current?.key ? '키컷 해제' : '키컷 표시'} pressed={!!current?.key}
          disabledWhy={readOnly || !current ? '컷을 고칠 수 없습니다.' : null} onClick={() => mark('key')} />
        <IconButton icon={current?.locked ? 'lock' : 'unlock'} label={current?.locked ? '잠금 해제' : '잠금'} pressed={!!current?.locked}
          disabledWhy={readOnly || !current ? '컷을 고칠 수 없습니다.' : null} onClick={() => mark('locked')} />
        <IconButton icon="wand" label="사이 컷 요청" disabledWhy={!interval ? '그림이 있는 두 키컷과 사이 컷이 필요합니다.' : readOnly ? '컷을 고칠 수 없습니다.' : null}
          onClick={() => { if (interval && hash) setRequest({ interval, cuts, hash }) }} />
        <IconButton icon="seam" label="이음새 보기" toggle={seam}
          disabledWhy={!frames?.loop || cuts.length < 2 ? '반복하는 컷이 두 개 이상 필요합니다.' : null}
          onClick={() => { setPlaying(false); setSeam(!seam) }} />
        <IconButton icon="overlay" label="첫 컷 겹쳐 보기" toggle={seam && seamGhost}
          disabledWhy={!seam ? '이음새 볼 때만 겹칩니다.' : null} onClick={() => setSeamGhost(!seamGhost)} />
        <label className="fx-opacity">겹친 컷 투명도 <input type="range" min={5} max={95} value={opacity} disabled={!!onionBlocked}
          onChange={(event) => setOpacity(event.target.valueAsNumber)} /> <span>{opacity}%</span></label>
      </>}</div>
      {previousVersion && previousFrame ?
        <select className="input input-sm fx-prior-select" aria-label="이전 판 비교" value={prior ? previousVersion.version : ''}
          disabled={seam || !!reviewIds?.[previousFrame.id]}
          onChange={(event) => {
            setPriorVersion(event.currentTarget.value ? Number(event.currentTarget.value) : null)
            setShowReferenceRow(false)
          }}>
          <option value="">{prior ? '비교 끄기' : '이전 판 비교'}</option>
          <option value={previousVersion.version}>{previousVersion.version}판과 비교</option>
        </select>
        : current ? <span className="fx-prior-status" role="status">이전 컷 없음</span> : null}
      {cutActive && run.cutRun ? <button type="button" className="ws-btn" disabled={run.busy}
        onClick={() => void run.cancel(run.cutRun!)}>그만두기</button> : null}
      {!finishStep ? <button type="button" className="ws-btn" disabled={readOnly}
        onClick={() => setPickingPath(true)}>경로 고르기</button> : null}
      {onOpenAsset && workCuts.some(({ visibleDrawing }) => visibleDrawing) ? <button type="button" className="ws-btn" disabled={readOnly} aria-haspopup="dialog"
        onClick={() => { if (hash) setSplitting({ cuts: workCuts, hash }) }}>역할별로 나누기</button> : null}
      {!cutActive && !cutWaiting && workCuts[0]?.visibleDrawing && workCuts.slice(1).every(({ blank }) => blank)
        ? <button type="button" className="ws-btn" disabled={readOnly} onClick={openWhole}>전체 컷 요청</button> : null}
      </>}
      {cutWaiting && run.cutRun ? <div className="fx-candidate-actions">
        {partial ? <button type="button" className="ws-btn" disabled={run.busy || !run.result || !!candidateBlocked} title={candidateBlocked}
          onClick={() => void run.take()}>후보 받기</button> : null}
        <button type="button" className="ws-btn" disabled={run.busy}
          onClick={() => void run.discard(run.cutRun!)}>{partial ? '후보 버리기' : '버리기'}</button>
      </div> : null}
    </>}
    tools={<>
      <DesignReferenceButton control={reference} />
      <IconButton icon="pencil" label="연필" tip="right" pressed={tool === 'pen' && !drawWhy} disabledWhy={drawWhy} onClick={() => setTool('pen')} />
      <IconButton icon="eraser" label="지우개" tip="right" pressed={tool === 'erase' && !drawWhy} disabledWhy={drawWhy} onClick={() => setTool('erase')} />
      <IconButton icon="pivot" label="앞 컷을 90° 돌려 넣기" tip="right" note="AI 없이 바로 넣습니다." disabledWhy={turnWhy}
        onClick={() => { if (current && hash) void edit(() => window.aixelStages.turnEffectCut(target, current.id, hash)) }} />
      <IconButton icon="zoom_in" label="확대" tip="right" onClick={() => zoomBy(1)} />
      <IconButton icon="zoom_out" label="축소" tip="right" onClick={() => zoomBy(-1)} />
    </>}
    canvas={timeUI ? timeUI.canvas : partial?.extendFrom && reviewIds ? <div className="fx-preview fx-added-cuts">
      {partial.frameIds.map((id, index) => <figure key={id}>
        <img src={reviewIds[id]} alt="" /><figcaption>컷 {cuts.length + index + 1} 후보</figcaption>
      </figure>)}
    </div> : frames && shown && showFinish && finishValue ?
      <EffectFinishCanvas preview={{ frames, current: shown, zoom: scale, seam: false, character: motion, time: characterMs, flip, ghosts }} finish={finishQueue.value}
        floor={{ onArea: canvasArea, floor, tileset: floorTiles }} scene={scene} inScene={inScene} hit={inScene && hit} showHero={showCharacter && !motion}
        onBoard={(next) => { setBoard(next); setZoom(null) }}
        locked={finishQueue.locked || play.playing} character={character?.motion ?? null} characterName={character?.name ?? null}
        onAnchor={(anchor, byKey) => finishQueue.change({ ...finishQueue.value, anchor }, byKey)} />
      : frames && shown ? <EffectFloor onArea={canvasArea} floor={floor} tileset={floorTiles} zoom={scale} groundY={frames.anchor.y}>
      {play.playing || seam || candidate || prior || !view || view.frameId !== shown.id || view.docHash !== hash ?
      <EffectPreviewCanvas frames={frames} current={shown} zoom={scale} candidate={candidate} prior={prior} keys={keys} seam={seam && seamGhost && !play.playing} character={motion} time={characterMs} flip={flip} ghosts={ghosts} />
      : <EffectWorkspaceCanvas reference={reference} key={`${shown.id}:${paintLayer?.id ?? ''}`} view={view} layer={paintLayer} zoom={scale} zoomBy={zoomBy} tool={tool} color={ink}
        paint={editable ? (layerId, cells) => void edit(() => window.aixelEditor.editorAct(target, {
          type: 'cells', layerId, cells, frameId: shown.id, effectWorkspaceHash: hash
        })) : null} ghosts={ghosts} character={motion ? { motion, time: characterMs } : undefined} flip={flip} light={floor.kind === 'light'} anchor={frames.anchor} />}</EffectFloor>
      : <p className="fx-empty">{preserveEmpty ? '전체 컷 요청 중' : loading ? '작업본을 읽는 중입니다.' : '첫 컷을 받은 뒤 여기에서 프레임을 손질합니다.'}</p>}
    right={timeUI || showFinish ? 'list' : 'palette'}
    palette={timeUI ? timeUI.palette : proposal?.timing === null ? <p>컷 시간 제안이 없거나 기준을 벗어나 요청한 시간을 썼습니다.</p> : showFinish && finishValue && frames ? <EffectFinishFields width={frames.width} height={frames.height} finish={finishQueue.value}
        hit={inScene && hit} onHit={setHit} preview={shown?.preview} scene={inScene ? scene.scene : undefined} bottom={bottom} locked={finishQueue.locked || play.playing}
        onFit={() => finishQueue.change({ ...finishQueue.value, anchor: { ...finishQueue.value.anchor, y: bottom } }, false)} />
      : view ? <div className="fx-palette">{view.palette.map((swatch) => (
      <button type="button" key={swatch} className="ws-swatch" aria-label={swatch} aria-pressed={swatch === ink}
        style={{ backgroundColor: swatch }} onClick={() => setColor(swatch)} />
    ))}</div> : null}
    timeline={timeUI?.timeline ?? <WorkspaceTimeline axis={{ kind: 'columns', columns, columnWidth: 150 }} selection={{ cutId: selected ?? null, rowId }} draftHash={readOnly ? undefined : hash}
      playback={{ ...play, sceneMs }} onCommand={onTimeline} headAction={<>
        <IconButton icon="onion_prev" label="앞 컷 겹치기" tip="above" toggle={before && !onionBlocked && !!previousCut}
          disabledWhy={onionBlocked ?? (previousCut ? null : '앞 컷 없음')} onClick={() => setBefore(!before)} />
        <IconButton icon="onion_next" label="뒤 컷 겹치기" tip="above" toggle={after && !onionBlocked && !!nextCut}
          disabledWhy={onionBlocked ?? (nextCut ? null : '뒤 컷 없음')} onClick={() => setAfter(!after)} />
        <IconButton icon="layer_add" label="+ 레이어" tip="above" disabledWhy={readOnly ? '레이어를 고칠 수 없습니다.' : null}
          onClick={() => void edit(async () => {
            const result = await window.aixelEditor.editorAct(target, { type: 'addLayer', kind: 'fx', name: 'fx.이펙트' })
            if (result.ok && result.addedLayerId) {
              setShowReferenceRow(false)
              setPaintLayerId(result.addedLayerId)
            }
            return result
          })} />
      </>} columnsEnd={<span className="fx-cut-add">
        <IconButton icon="plus" label="+ 컷" tip="above" disabledWhy={addBlankBlocked}
          onClick={() => void edit(async () => {
            const result = await window.aixelEditor.editorAct(target, { type: 'addFrame', after: cuts[cuts.length - 1].id })
            if (result.ok) select(result.view.frameId)
            return result
          })} />
      </span>} edge={(columnWidth) => cuts.length ? <CutCountHandle cuts={cuts} columnWidth={columnWidth} hasReference={!!lastDrawn} disabledWhy={cutEditBlocked} onNote={setMessage}
        onCount={(count) => {
          setMessage('')
          if (!hash) return
          if (count > cuts.length) setAdding({ count, hash })
          else void edit(() => window.aixelStages.shrinkEffectCuts(target, count, hash))
        }} /> : null} rows={[
        ...layerRows.map(({ id, name, previews }) => ({ id, name, cells: previews
          ? Object.fromEntries(Object.entries(previews).map(([cutId, src]) => [cutId, <img src={src} alt="" />]))
          : summaryCells })),
        ...finishValue ? [{ id: 'loop', name: '반복', control: <LoopSwitch loop={finishQueue.value.loop} disabled={finishQueue.locked} onLoop={toggleLoop} />,
          cells: loopCells(cuts.map(({ id }) => id), finishQueue.value.loop) }] : [],
        { id: 'character', name: '캐릭터 참고', visible: showCharacter, note: characterNote },
        { id: 'floor', name: '바닥', control: <FloorPicker floor={floor} tilesets={tilesets} disabled={!preview} onFloor={(next) => { if (inScene) setBoard(true); saveScene({ floor: next }) }} /> }
      ]} />}
    checks={checks} onCheck={(check) => { if (check.spot?.frameId) select(check.spot.frameId) }} undo={undo} redo={redoEdit}
    note={staleFinish ? '마무리를 실행한 뒤 확정한 프레임 판이 바뀌었습니다.' : (finishValue && finishRefused) || failures || candidateBlocked || previewProblem || message} info={frames && shown ? `${frames.width} × ${frames.height} · ${scale}배 · 컷 ${shownIndex + 1} · ${shown.durationMs}ms` : ''}>
    {pickingPath ? <PathPicker root={root} use="effectShape" onClose={() => setPickingPath(false)}
      onPick={attachGuide}
      onEdit={(open) => openPathEditor({ open, target: guideTarget })}
      onNew={(use) => openPathEditor({ use, target: guideTarget })} /> : null}
    {splitting && onOpenAsset ? <RoleLayersDialog root={root} assetId={assetId} assetName={assetName} cuts={splitting.cuts} draftHash={splitting.hash}
      onClose={() => setSplitting(null)} onMade={onOpenAsset} /> : null}
    {wholeRequest ? <WholeCutsDialog busy={run.busy} message={message} onClose={() => setWholeRequest(null)}
      onRequest={async (reason, choice) => {
        if (await run.request({ kind: 'restart', reason: reason || null }, choice, wholeRequest.hash)) setWholeRequest(null)
      }} /> : null}
    {request ? <BetweenDialog interval={request.interval} cuts={request.cuts} selected={selected} busy={run.busy} onClose={() => setRequest(null)}
      onRequest={async (ids, reason, choice) => {
        const started = await run.request({ kind: 'cuts', reason, frameIds: ids, overwriteHand: true,
          between: { leftId: request.interval.left.id, rightId: request.interval.right.id } }, choice, request.hash)
        if (started) { select(ids[0]); setRequest(null) }
      }} /> : null}
    {adding ? <AddCutsDialog count={adding.count - cuts.length} busy={editing || run.busy} message={message}
      onClose={() => setAdding(null)} onSubmit={async (reason, choice) => {
        setMessage('')
        if (!lastDrawn) return
        const frameIds = Array.from({ length: adding.count - cuts.length }, () => crypto.randomUUID())
        if (await run.request({ kind: 'cuts', reason, frameIds, extendFrom: lastDrawn.id }, choice, adding.hash)) setAdding(null)
      }} /> : null}
    {sending && run.complete && finishVersion ? <EffectSendDialog root={root} title={assetName}
      summary={`${cuts.length}컷 · ${frames?.loop ? '한 바퀴' : '재생 시간'} ${spans.at(-1)?.endMs ?? 0}ms`}
      defaultGameId={sending.gameId} entries={[{ assetId, version: finishVersion.version }]} onClose={() => setSending(null)}
      onEdit={() => { setSending(null); onStage(EFFECT_FRAMES_STAGE) }} /> : null}
  </WorkspaceFrame>
}

function WholeCutsDialog({ busy, message, onClose, onRequest }: {
  busy: boolean
  message: string
  onClose(): void
  onRequest(reason: string, choice: RunChoice): Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pick = useRunChoice()
  const [reason, setReason] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog className="fx-between" ref={dialog} aria-label="전체 컷 요청" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy || pick.why) return
      saveTool(pick.choice.tool)
      void onRequest(reason.trim(), pick.choice)
    }}>
      <h2>전체 컷 요청</h2>
      <label>그림 요청 <textarea value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} /></label>
      <RunChoiceFields pick={pick} />
      {message ? <span role="status">{message}</span> : null}
      <div className="fx-dialog-actions">
        <button type="button" className="ws-btn" disabled={busy} onClick={onClose}>닫기</button>
        <button type="submit" className="ws-btn" disabled={busy || !!pick.why} title={pick.why ?? undefined}>그리기 요청</button>
      </div>
    </form>
  </dialog>
}

function BetweenDialog({ interval, cuts, selected, busy, onClose, onRequest }: {
  interval: Interval
  cuts: Cut[]
  selected?: string
  busy: boolean
  onClose(): void
  onRequest(ids: string[], reason: string, choice: ReturnType<typeof useRunChoice>['choice']): Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pick = useRunChoice()
  const [ids, setIds] = useState(() => {
    const selectedCut = interval.targets.find(({ id }) => id === selected)
    return selectedCut && !selectedCut.blank ? [selectedCut.id] : interval.targets.filter(({ blank }) => blank).map(({ id }) => id)
  })
  const [reason, setReason] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog className="fx-between" ref={dialog} aria-label="사이 컷 요청" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy || pick.why || !ids.length) return
      saveTool(pick.choice.tool)
      void onRequest(interval.targets.filter(({ id }) => ids.includes(id)).map(({ id }) => id),
        reason.trim() || '앞뒤 키컷이 자연스럽게 이어지도록 사이 컷을 그려 주세요.',
        pick.choice)
    }}>
      <h2>사이 컷 요청</h2>
      <fieldset disabled={busy}>
        <legend>받을 컷</legend>
        {interval.targets.map((cut) => <label key={cut.id}>
          <input type="checkbox" checked={ids.includes(cut.id)} onChange={(event) => {
            setIds(event.target.checked ? [...ids, cut.id] : ids.filter((id) => id !== cut.id))
          }} /> 컷 {cuts.indexOf(cut) + 1} · {cut.blank ? '빈 컷' : '다시 그리기'}
        </label>)}
      </fieldset>
      <label>그림 요청 <textarea value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} /></label>
      <RunChoiceFields pick={pick} />
      <div className="fx-dialog-actions">
        <button type="button" className="ws-btn" disabled={busy} onClick={onClose}>닫기</button>
        <button type="submit" className="ws-btn" disabled={busy || !ids.length || !!pick.why} title={pick.why ?? undefined}>그리기 요청</button>
      </div>
    </form>
  </dialog>
}

function AddCutsDialog({ count, busy, message, onClose, onSubmit }: {
  count: number
  busy: boolean
  message: string
  onClose(): void
  onSubmit(reason: string, choice: RunChoice): Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pick = useRunChoice()
  const [reason, setReason] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog className="fx-between" ref={dialog} aria-label="추가 컷 요청" onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy || pick.why) return
      saveTool(pick.choice.tool)
      void onSubmit(reason.trim() || '마지막으로 그린 컷에 자연스럽게 이어지는 새 컷을 그려 주세요.', pick.choice)
    }}>
      <h2>추가 컷 요청</h2>
      <span>뒤에 추가할 {count}컷의 그림을 요청합니다.</span>
      <label>그림 요청 <textarea value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} /></label>
      <RunChoiceFields pick={pick} />
      {message ? <span role="status">{message}</span> : null}
      <div className="fx-dialog-actions">
        <button type="button" className="ws-btn" disabled={busy} onClick={onClose}>닫기</button>
        <button type="submit" className="ws-btn" disabled={busy || !!pick.why} title={pick.why ?? undefined}>그리기 요청</button>
      </div>
    </form>
  </dialog>
}
