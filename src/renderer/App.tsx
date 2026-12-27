import { colorVariantLabel } from '../shared/colorVariant'
import { ColorVariantDialog, ColorVariantTaskContext } from './library/ColorVariantDialog'
import { Activity, useCallback, useEffect, useRef, useState } from 'react'
import { forgetBackForm, keepForm, keptForm, losesText, withoutPlan } from './library/libraryModel'
import { isLayerPaintStage, parseLayerPaintStage, TILE_MOTION_PAINT } from '../shared/layered/paint'
import { TILESET_MOTION_STAGE } from '../shared/tileKinds'
import type { CharacterTodo } from '../shared/characterTodos'
import type { PixelConfirmNext } from '../shared/characterTasks'
import type { LibraryResult, LibraryView } from '../shared/api'
import { isMotionStage } from '../shared/motions'
import { EFFECT_FRAMES_STAGE, ITEM_POSES_STAGE, PROP_LAYERS_STAGE } from '../shared/kinds'
import { StageSettingsProvider } from './common/StageSettings'
import { Editor } from './editor/Editor'
import { editorFrom, editorReturnLabel, todoEditorStart, type EditorScreen, type EditorStageReturn, type LayerExitGuard, type MotionOrigin, type StageOrigin } from './editor/editorEntry'
import { PaintEditor } from './editor/PaintEditor'
import { SceneEditor } from './scene/SceneEditor'
import { MannequinEditor } from './mannequin/MannequinEditor'
import { MotionBoard, type MotionBoardSettings } from './mannequin/MotionBoard'
import { PoseMotionEditor } from './mannequin/PoseMotionEditor'
import type { MannequinDocKind } from '../shared/mannequinLibrary'
import { LAYERS_STAGE } from '../shared/characterLayers'
import { MANNEQUIN_STAGE } from '../shared/mannequin'
import type { MethodEditorRegistry } from './editor/methodEditors'
import { Library, useStageViews, type LibTab, type OpenTarget, type TaskOrder, type LibraryList, type PortraitFields, type SketchCharacterFields } from './library/Library'
import { LibraryEditorExitContext, LibraryEditorMenuContext, type LibraryEditorLeave } from './library/LibraryEditorFrame'
import { allPictures, type DesignSelection } from './library/InputFields'
import { StageScreen } from './stage/StageScreen'
import { PoseGuideReturnContext, type PoseGuideReturn } from './stage/tasks/PoseTask'
import { motionButtonFor } from './stage/stageModel'
import { assetStatus } from './stage/words'
import { EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import { ValueEditor } from './effects/ValueEditor'
import { startRequestedValueCandidates } from './effects/startRequestedValueCandidates'
import { useProfileRefresh } from './useFocus'
import { BodyPlanEditor } from './library/BodyPlanEditor'
import { PaletteEditor } from './library/PaletteEditor'
import { useBodyPlans } from './library/bodyPlans'
import { RunNavContext, useMotionActions, type RunNav } from './common/RunsMenu'
import { ErrorNavigationContext, hasErrorDestination, type ErrorArrival, type ErrorNavigation } from './errors/errorNavigation'
import { ErrorVersionScreen } from './errors/ErrorVersionScreen'
import { PathEditor } from './effects/PathEditor'
import { onOpenPathEditor, pathEditorBack, type PathOpenRequest } from './effects/pathNav'
import { EffectSetNavContext, type EffectSetNav } from './effects/effectSetNav'
import { EffectSetScreen } from './effects/EffectSetScreen'
import { StartShapesScreen } from './effects/StartShapesScreen'
import { OptionLabNavContext } from './lab/optionLabNav'
import { FaceWork } from './workspace/face/FaceWork'
import { OptionLabScreen } from './lab/OptionLabScreen'
import type { NewAssetRequest, OpenRequest } from '../shared/openRequest'
import { rememberSentGame } from './stage/useSendGameName'
import { CharacterWork, type CharacterWant } from './workspace/assets/CharacterWork'

/** W81 F: 자세 확인 on the character's work screen is the 부위 stage, 관절 its joints (모형 keeps its own screen). */
const PARTS_STAGE = '06-parts'
const JOINTS_STAGE = '05-joints'

/** M6a stages whose editor timeline sends 「고른 컷만 다시」 back to the stage's redo (06 자세, 이펙트 04 프레임). */
const CUT_REDO_STAGES: readonly string[] = [ITEM_POSES_STAGE, EFFECT_FRAMES_STAGE]

const METHOD_EDITORS: MethodEditorRegistry = new Map([['paint', PaintEditor], ['3d', SceneEditor]])

type LibraryScreen = {
  kind: 'library'
  fromRender?: { root: string; design: DesignSelection }
  fromPortrait?: { root: string; fields: PortraitFields }
  fromBody?: { root: string; fields: SketchCharacterFields }
  /** W96: 「이 벽에 맞는 문틀 벌 만들기」: 새 에셋 opens as 문틀 벌 with this wall set picked. */
  fromTileset?: { root: string; remake: import('./library/TileFields').TilesetRemake }
  fromWall?: { root: string; assetId: string }
  /** W208: game-planner's 「aixel에서 만들기」: 새 에셋 opens filled in. */
  fromPlan?: NewAssetRequest
  sketchId?: string
  sketchVisit?: number
  /** W66 (U2): the tab the library opens on (a palette editor goes back to 팔레트). */
  tab?: LibTab
  showList?: boolean
}

type Screen =
  | LibraryScreen
  /** `old`: W81 F, the old screen even when 「새 작업 화면」 draws the character's work screen. */
  /** `fromLibrary` (W81 F): opened from the library's row, so the character's work screen goes back to where it was left. */
  | (StageOrigin & { sendBack?: Screen; confirmOld?: boolean; old?: boolean; fromLibrary?: boolean; runVisit?: number; errorArrival?: ErrorArrival; errorVersionId?: string })
  | (MotionOrigin & { runVisit?: number; showResult?: boolean })
  | EditorScreen
  | { kind: 'motionBoard'; settings?: MotionBoardSettings }
  | { kind: 'mannequinDoc'; docKind: MannequinDocKind; id: string; fromBoard?: MotionBoardSettings }
  /** `from`: opened from a character's 06 (M12d), so 「뒤로」 goes back there. */
  | { kind: 'bodyPlan'; id: string; attachTo?: string; from?: { assetId: string; stageId: string; classic?: boolean; fromTask?: string; afterTouch?: PixelConfirmNext } }
  /** M26 「라이브러리 › 팔레트 › 이름」. */
  | { kind: 'palette'; id: string }
  /** M33e 경로 그리기. `back`: 연 화면(붙이거나 「돌아가기」를 누르면 그리로). */
  | { kind: 'path'; request: PathOpenRequest; back: Screen; /** M36a: each open request from the game gets its own editor. */ openId?: number }
  /** M33c 스킬 그림 묶음과 시작 모양 관리. */
  | { kind: 'effectSet'; setId: string }
  | { kind: 'startShapes' }
  /** W108 옵션 확인, opened from the settings. */
  | { kind: 'optionLab' }
  /** W245 표정. */
  | { kind: 'faces'; assetId: string }

export function App(): React.JSX.Element {
  return <StageSettingsProvider><Screens /></StageSettingsProvider>
}

function Screens(): React.JSX.Element {
  const [result, setResult] = useState<LibraryResult | null>(null)
  const reads = useRef(0)
  const [screen, setScreen] = useState<Screen>({ kind: 'library' })
  const [workPlace, setWorkPlace] = useState<{ entry: Screen; current: RunNav['current'] } | null>(null)
  const onWorkPlace = useCallback((current: RunNav['current']) => setWorkPlace({ entry: screen, current }), [screen])
  const layerExitGuard = useRef<LayerExitGuard | null>(null)
  const libraryEditorExit = useRef<LibraryEditorLeave | null>(null)
  const navigate = useCallback((open: () => void): boolean => {
    if (layerExitGuard.current) return layerExitGuard.current(open)
    if (libraryEditorExit.current) return libraryEditorExit.current(open)
    open()
    return true
  }, [])
  // U2 (27): the top bar's run list opens a run's stage, or its motion on the motion screen.
  const actions = useMotionActions(result?.ok ? result.library.root : null)
  const runNav: RunNav = {
    actions,
    open: ({ target: { assetId, stageId }, showResult, blockCandidate }) => navigate(() => setScreen((current) => {
      const runVisit = (current.kind === 'motion' || current.kind === 'stage' ? current.runVisit ?? 0 : 0) + 1
      if (isMotionStage(stageId)) return { kind: 'motion', assetId, stageId, showResult, runVisit }
      return { kind: 'stage', assetId, stageId, note: null, ...(blockCandidate && { afterTouch: 'blocks', runVisit }) }
    })),
    openSketch: (sketchId) => navigate(() => setScreen((current) => current.kind === 'library'
      ? { ...current, sketchId, sketchVisit: (current.sketchVisit ?? 0) + 1 }
      : { kind: 'library', sketchId, sketchVisit: 1 })),
    nameOf: (assetId) => result?.ok ? result.library.assets.find((a) => a.assetId === assetId)?.name ?? assetId : assetId,
    current: workPlace?.entry === screen ? workPlace.current
      : screen.kind === 'stage' || screen.kind === 'motion' ? { assetId: screen.assetId, stageId: screen.stageId } : null
  }
  // M33e: 값 편집기, 프레임 요청 칸, 묶음 날아감 칸이 `openPathEditor`로 경로 그리기를 엽니다.
  useEffect(() => onOpenPathEditor((request) => {
    navigate(() => setScreen((back) => {
      const origin = back.kind === 'editor' && isLayerPaintStage(back.stageId) ? back.back ?? { kind: 'library' as const } : back
      return { kind: 'path', request, back: pathEditorBack(origin, request) }
    }))
  }), [navigate])
  const effectSetNav: EffectSetNav = {
    openSet: (setId) => navigate(() => setScreen({ kind: 'effectSet', setId })),
    openStartShapes: () => navigate(() => setScreen({ kind: 'startShapes' }))
  }
  const openOptionLab = (): void => { navigate(() => setScreen({ kind: 'optionLab' })) }
  // M36a 「aixel에서 열기」: game-workbench asks for a screen; the window takes the request on start and when told.
  const [openNote, setOpenNote] = useState<string | null>(null)
  /** The path editor's unsaved drawing lives only in its state: an open request asks before it goes (M36a review). */
  const pathDirty = useRef(false)
  const making = useRef(false)
  const errorNav: ErrorNavigation = {
    canOpen: (destination) => result?.ok === true && hasErrorDestination(result.library, destination),
    open: ({ assetId, stageId, send, versionId }, errorArrival, onOpened) => {
      if (!stageId) return false
      const errorVersionId = send || errorArrival ? undefined : versionId
      return navigate(() => {
        onOpened?.()
        setScreen(!send && errorVersionId === undefined && isMotionStage(stageId) ? { kind: 'motion', assetId, stageId }
          : { kind: 'stage', assetId, stageId, note: null, send, errorArrival, errorVersionId })
      })
    },
    arrival: screen.kind === 'stage' && 'errorArrival' in screen ? screen.errorArrival : undefined,
    clearArrival: () => setScreen((current) => current.kind === 'stage' ? { ...current, errorArrival: undefined } : current)
  }
  const openSeq = useRef(0)
  const takes = useRef(0)
  const librarySwitch = useRef(Promise.resolve())
  const [asking, setAsking] = useState<{ request: OpenRequest; id: number; path: boolean } | null>(null)
  const openConfirm = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = openConfirm.current
    if (asking && dialog && !dialog.open) dialog.showModal()
  }, [asking])
  const go = async ({ request, id }: { request: OpenRequest; id: number }): Promise<void> => {
    if (id !== openSeq.current) return
    setAsking(null)
    reads.current += 1
    // Read the library we just selected before another request can switch it.
    const selected = librarySwitch.current.then(async () => {
      if (id !== openSeq.current) return null
      const error = await window.aixelOpen.useLibrary(request.library)
      if (id !== openSeq.current) return null
      return error ? { error } : { library: await window.aixel.currentLibrary() }
    })
    librarySwitch.current = selected.then(() => {}, () => {})
    try {
      const reply = await selected
      if (!reply || id !== openSeq.current) return
      if (reply.error) return setOpenNote(reply.error)
      const next = reply.library
      if (!next) return
      const opened = await openedScreen(request, next, id)
      if (id !== openSeq.current) return
      setOpenNote(opened.note)
      if (!opened.screen) return
      if (opened.screen.kind === 'path' || request.screen === 'new-asset') forgetBackForm()
      if (next.ok && request.screen === 'asset' && request.assetId && request.sendTo) {
        rememberSentGame(next.library.root, request.assetId, request.sendTo)
      }
      reads.current += 1
      setResult(next)
      setScreen(opened.screen)
    } catch (error) {
      if (id === openSeq.current) setOpenNote(`라이브러리 열기 실패 · ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  useEffect(() => {
    // Taking clears the request in main, so a taken one is always shown (even after StrictMode's first cleanup in dev).
    // A request that cannot be opened leaves the screen as it is.
    const take = (): void => {
      const id = ++takes.current
      void window.aixelOpen.takeOpenRequest().then((delivery) => {
        if (!delivery || id < openSeq.current) return
        openSeq.current = id
        setAsking(null)
        const { request } = delivery
        if (!request) return setOpenNote(delivery.error)
        const planned = request.screen === 'new-asset'
        if (planned && making.current) return setOpenNote('에셋 만드는 중 · 끝난 뒤 다시 열어 주세요.')
        if (pathDirty.current || (planned && losesText(keptForm(request.library).drafts, request))) return setAsking({ request, id, path: pathDirty.current })
        if (!navigate(() => void go({ request, id })) && layerExitGuard.current) setOpenNote('레이어 그림을 처리하는 중입니다. 끝난 뒤 다시 열어 주세요.')
      })
    }
    const off = window.aixelOpen.onOpenRequest(take)
    take()
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps -- go only uses setters and refs
  }, [navigate])
  const activeLibrary = result?.ok ? result.library : null
  const taskAsset = 'assetId' in screen ? activeLibrary?.assets.find(asset => asset.assetId === screen.assetId) : null
  const [variantAsset, setVariantAsset] = useState<{ root: string; assetId: string } | null>(null)
  const variantTask = taskAsset?.colorVariant && activeLibrary ? {
    id: 'color-variant',
    label: colorVariantLabel(taskAsset.colorVariant),
    disabledWhy: taskAsset.colorVariant === 'unconfirmed' ? '확정 그림이 필요합니다.' : null,
    run: () => setVariantAsset({ root: activeLibrary.root, assetId: taskAsset.assetId })
  } : null
  return (
    <RunNavContext.Provider value={runNav}>
      <EffectSetNavContext.Provider value={effectSetNav}>
        <ErrorNavigationContext.Provider value={errorNav}>
          <LibraryEditorExitContext.Provider value={libraryEditorExit}>
            <OptionLabNavContext.Provider value={result?.ok ? openOptionLab : null}>
            <ColorVariantTaskContext.Provider value={variantTask}>
            <ScreenOf result={result} setResult={setResult} reads={reads} screen={screen} setScreen={setScreen} onWorkPlace={onWorkPlace} pathDirty={pathDirty} making={making} layerExitGuard={layerExitGuard}
              onLost={(error) => setOpenNote(`떠난 화면의 편집 저장 안 됨 · ${error}`)} />
            {variantAsset && <ColorVariantDialog target={variantAsset} onClose={() => setVariantAsset(null)} onMade={() => {
              setVariantAsset(null)
              const seq = ++reads.current
              void window.aixel.currentLibrary().then(reply => { if (seq === reads.current) setResult(reply) })
            }} />}
            </ColorVariantTaskContext.Provider>
            </OptionLabNavContext.Provider>
          </LibraryEditorExitContext.Provider>
        </ErrorNavigationContext.Provider>
        {asking ? <dialog ref={openConfirm} className="card open-request-confirm" role="alertdialog"
          aria-label={asking.path ? '그리던 경로 · 저장 전' : '적던 새 에셋'} onCancel={(event) => { event.preventDefault(); setAsking(null) }}>
          <p>{asking.path ? '저장 전 경로 1개' : '새 에셋에 적던 이름과 요청 글이 바뀝니다'}</p>
          <div>
            <button type="button" className="btn" onClick={() => void go(asking)}>버리고 열기</button>
            <button type="button" className="btn" autoFocus onClick={() => setAsking(null)}>{asking.path ? '계속 그리기' : '계속 적기'}</button>
          </div>
        </dialog>
          : openNote && <p className="open-note" role="status">{openNote}
            <button type="button" className="btn btn-sm" onClick={() => setOpenNote(null)}>닫기</button></p>}
      </EffectSetNavContext.Provider>
    </RunNavContext.Provider>
  )
}

/**
 * The screen an open request asks for (shared/openRequest.ts), and what to say when it cannot be shown as asked.
 * `screen: null`: it could not be opened; the window stays where it is.
 */
async function openedScreen(request: OpenRequest, result: LibraryResult, openId: number): Promise<{ screen: Screen | null; note: string | null }> {
  const library: Screen = { kind: 'library', showList: true }
  if (!result.ok) return { screen: null, note: `라이브러리 열기 실패${result.error ? ` · ${result.error}` : ''}` }
  const root = result.library.root
  if (request.screen === 'new-asset') return { screen: { kind: 'library', fromPlan: request }, note: null }
  if (request.screen === 'path') return { screen: { kind: 'path', request: {}, back: library, openId }, note: null }
  const assetId = request.assetId ?? ''
  const row = result.library.assets.find((asset) => asset.assetId === assetId)
  if (!row) return { screen: null, note: '에셋을 찾을 수 없음' }
  if (request.screen === 'motions') {
    try {
      const stages = await window.aixelStages.listStages({ root, assetId })
      if (!stages.ok) return { screen: null, note: `${row.name} · 동작 열기 실패 · ${stages.error}` }
      const { why } = motionButtonFor(stages.stages, new Map(stages.stages.map(({ def }) => [def.id, def.label])))
      if (why) {
        const stageId = assetStatus(stages.stages, [], [], undefined, [], row.wholeMotions)?.openStageId
        return { screen: stageId ? { kind: 'stage', assetId, stageId, note: null } : null, note: why }
      }
      const list = await window.aixelMotions.list({ root, assetId })
      const named = list.motions.filter((motion) => motion.name === request.motion)
      const found = named.find((motion) => !motion.direction) ?? named[0]
      const note = request.motion && !found ? `「${request.motion}」 동작 없음` : null
      return { screen: { kind: 'motion', assetId, stageId: found?.stageId ?? null }, note }
    } catch (e) {
      return { screen: null, note: `${row.name} · 동작 열기 실패 · ${e instanceof Error ? e.message : String(e)}` }
    }
  }
  // Like a library row: the stage to work on now; an effect with values opens its value editor.
  const stages = await window.aixelStages.listStages({ root, assetId })
  const stageId = (stages.ok ? assetStatus(stages.stages, [], [], undefined, [], row.wholeMotions) : null)?.openStageId ?? null
  if (stageId === EFFECT_VALUES_STAGE) return { screen: { kind: 'editor', assetId, stageId }, note: null }
  if (stageId) return { screen: { kind: 'stage', assetId, stageId, note: null }, note: null }
  return { screen: { kind: 'editor', assetId, stageId: null }, note: null }
}

function ScreenOf({ result, setResult, reads, screen, setScreen, onWorkPlace, pathDirty, making, layerExitGuard, onLost }: {
  result: LibraryResult | null
  setResult: (result: LibraryResult | null) => void
  reads: { current: number }
  screen: Screen
  setScreen: React.Dispatch<React.SetStateAction<Screen>>
  onWorkPlace: (current: RunNav['current']) => void
  pathDirty: { current: boolean }
  making: { current: boolean }
  onLost: (error: string) => void
  layerExitGuard: { current: LayerExitGuard | null }
}): React.JSX.Element {
  const [libraryList, setLibraryList] = useState<LibraryList | null>(null)
  const [taskOrder, setTaskOrder] = useState<TaskOrder | null>(null)
  const [poseGuideReturn, setPoseGuideReturn] = useState<PoseGuideReturn | null>(null)
  const library = result?.ok ? result.library : null
  const root = library?.root ?? null
  const refresh = useProfileRefresh(root)
  // 끝 확인 2: only the newest read of the library is shown. An older read answering later (one started before a
  // stage was confirmed) would put back old rows, such as 0 motions on an older 기준 그림 right after 부위 was confirmed.
  const [checking, setChecking] = useState(0)
  const [changing, setChanging] = useState<{ seq: number; ids: Set<string> }>()
  const stageViews = useStageViews(library, screen.kind === 'library' && !checking, changing?.seq === reads.current ? changing.ids : undefined)
  const keyboardTarget = useRef<string | null>(null)
  const stageVisit = useRef(0)
  const readLibrary = useCallback((returning = false): void => {
    const seq = ++reads.current
    setChecking((pending) => returning || pending ? seq : 0)
    void window.aixel.currentLibrary((ids) => {
      if (seq === reads.current) setChanging({ seq, ids: new Set(ids) })
    }).then((reply) => {
      setChecking((pending) => pending === seq ? 0 : pending)
      if (seq !== reads.current) return
      setChanging(undefined)
      setResult(reply)
    })
  }, [reads, setResult])
  useEffect(() => {
    readLibrary()
    return () => { reads.current += 1 }
  }, [refresh, readLibrary])
  useEffect(() => {
    if (!root) return
    window.aixelStageSetup.watchProfiles(root)
    return () => window.aixelStageSetup.watchProfiles(null)
  }, [root])

  // M11b: the library's body plans are registered before a screen reads a character's or document's plan.
  const bodies = useBodyPlans(root, refresh)
  const toLibrary = (): void => {
    setScreen({ kind: 'library' })
    readLibrary(true)
  }
  const toLibraryTab = (tab: LibTab): void => {
    setScreen({ kind: 'library', tab })
    readLibrary(true)
  }
  const editorMenu = (child: React.JSX.Element, tab?: LibTab): React.JSX.Element => (
    <LibraryEditorMenuContext.Provider value={{ name: library?.name, count: library ? library.assets.length + library.effectSets.length : undefined, tab, onTab: (tab) => {
      setScreen({ kind: 'library', tab, showList: true })
      readLibrary(true)
    } }}>
      {child}
    </LibraryEditorMenuContext.Provider>
  )
  // W144: `open` may wait for the asset's stages. Its late answer is dropped once the person opened or went to something else.
  const opens = useRef(0)
  const dropOpen = useCallback((): void => { opens.current += 1 }, [])
  useEffect(dropOpen, [dropOpen, screen, root])
  const open = (t: OpenTarget, fromLibrary?: boolean): void => {
    if (t.stageId === EFFECT_VALUES_STAGE) return setScreen({
      kind: 'editor', assetId: t.assetId, stageId: t.stageId, note: t.note
    })
    if (t.stageId && isMotionStage(t.stageId)) return setScreen({ kind: 'motion', assetId: t.assetId, stageId: t.stageId })
    if (t.stageId) return setScreen({ kind: 'stage', assetId: t.assetId, stageId: t.stageId, note: t.note ?? null,
      fromLibrary, materialRedoReason: t.materialRedoReason })
    if (!library) return
    // The row did not know its stages yet: ask, then open the stage screen, or the editor for an asset without stages.
    const asked = ++opens.current
    void window.aixelStages.listStages({ root: library.root, assetId: t.assetId }).then((r) => {
      if (asked !== opens.current) return
      const status = r.ok ? assetStatus(r.stages, []) : null
      if (status?.openStageId) open({ ...t, stageId: status.openStageId }, fromLibrary)
      else setScreen({ kind: 'editor', assetId: t.assetId, stageId: null })
    })
  }
  const openTodo = (assetId: string, { stageId, focus, runId }: CharacterTodo, classic?: boolean, fromTask?: string, fromBatch?: boolean, mapped = false): void => {
    const start = todoEditorStart(focus)
    const inspect = mapped && !isMotionStage(stageId) && stageId !== '01-design' &&
      (focus.kind === 'status' || focus.kind === 'check' && !!focus.recheck)
    const stage: StageOrigin = {
      kind: 'stage', assetId, stageId, note: null, todoFocus: focus, todoRunId: mapped ? runId : undefined,
      classic, inspect, fromTask: classic || inspect ? fromTask : undefined, fromBatch, mapStage: mapped
    }
    if (start) {
      const returnTo: MotionOrigin | StageOrigin | undefined = isMotionStage(stageId)
        ? { kind: 'motion', assetId, stageId } : fromBatch ? stage : undefined
      setScreen(returnTo ? editorFrom(returnTo, stageId, { start }) : { kind: 'editor', assetId, stageId, start, classic, fromTask: stage.fromTask })
    } else if (isMotionStage(stageId)) {
      setScreen({ kind: 'motion', assetId, stageId, todoFocus: { ...focus } })
    } else {
      setScreen(stage)
    }
  }
  // The asset name, from the library list; an asset made a moment ago is listed after the next read.
  const nameOf = (assetId: string): string => library?.assets.find((a) => a.assetId === assetId)?.name ?? '새 에셋'

  if (library && screen.kind !== 'library' && !bodies.list) {
    return <main className="page lib-main"><p className="hint">{bodies.error ? `몸 틀 읽기 실패 · ${bodies.error}` : '몸 틀 읽는 중'}</p></main>
  }
  if (library && screen.kind === 'path') {
    const { request, back } = screen
    // Keyed by library and open request too: a request from another game never shows (or saves) this drawing (M36a review).
    return editorMenu(<PathEditor key={`${library.root}|${screen.openId ?? ''}|${JSON.stringify(request)}`} root={library.root} {...request}
      onDirty={(dirty) => { pathDirty.current = dirty }} onClose={() => setScreen(back)}
      onAttached={async (attached) => {
        if (attached.target.kind === 'valueLayer' && attached.target.assetId === null) {
          forgetBackForm()
          const plan = attached.target.newEffect?.plannedAs
          const kept = keptForm(library.root)
          if (plan) keepForm(library.root, { ...kept, drafts: withoutPlan(kept.drafts, plan) })
          readLibrary()
          const request = attached.target.newEffect?.request
          const note = request ? await startRequestedValueCandidates(library.root, attached.ownerId, request) : undefined
          open({ assetId: attached.ownerId, stageId: EFFECT_VALUES_STAGE, note })
        } else if (request.target) setScreen(back)
      }} />, back.kind === 'library' && back.tab === 'cleanup' ? 'cleanup' : 'assets')
  }
  if (library && screen.kind === 'effectSet') {
    const { setId } = screen
    // [편집] opens the effect's own screen; its 「라이브러리」 comes back to this set.
    const edit = (assetId: string): void => {
      const asked = ++opens.current
      void window.aixelStages.listStages({ root: library.root, assetId }).then((r) => {
        if (asked !== opens.current) return
        const status = r.ok ? assetStatus(r.stages, []) : null
        if (status) setScreen({ kind: 'stage', assetId, stageId: status.openStageId, note: null, fromSet: setId })
      })
    }
    return editorMenu(<EffectSetScreen key={setId} root={library.root} setId={setId} onBack={toLibrary} onEdit={edit} onMoved={dropOpen} onOpenSet={(id) => setScreen({ kind: 'effectSet', setId: id })} />, 'assets')
  }
  if (library && screen.kind === 'faces') return <FaceWork key={`${library.root}/${screen.assetId}`} root={library.root} assetId={screen.assetId} assetName={nameOf(screen.assetId)}
    onLibrary={toLibrary} onStage={(stageId) => setScreen({ kind: 'stage', assetId: screen.assetId, stageId, note: null })}
    onSendDetails={(confirmOld) => setScreen({ kind: 'stage', assetId: screen.assetId, stageId: '04-touch', note: null, send: true, sendBack: screen, confirmOld })} />
  if (library && screen.kind === 'optionLab') return <OptionLabScreen root={library.root} onBack={toLibrary} />
  if (library && screen.kind === 'startShapes') {
    return editorMenu(<StartShapesScreen root={library.root} onBack={toLibrary} />, 'assets')
  }
  if (library && screen.kind === 'palette') {
    return editorMenu(<PaletteEditor key={screen.id} root={library.root} paletteId={screen.id} onBack={() => toLibraryTab('palettes')} onLibrary={toLibrary} />, 'palettes')
  }
  if (library && screen.kind === 'bodyPlan') {
    const from = screen.from
    const editor = <BodyPlanEditor key={screen.id} root={library.root} id={screen.id} onChanged={bodies.reload}
      attachTo={screen.attachTo}
      libraryBack={from ? undefined : toLibrary}
      onBack={() => { bodies.reload(); if (from) setScreen({ kind: 'stage', ...from, note: null }); else toLibraryTab('bodies') }}
      onSketch={(sketchId) => { bodies.reload(); setScreen({ kind: 'library', sketchId }) }}
      onNewCharacter={(fields) => setScreen({ kind: 'library', fromBody: { root: library.root, fields } })}
      onUsed={(assetId, message) => setScreen({ kind: 'stage', assetId, stageId: MANNEQUIN_STAGE, note: message })} />
    return from ? editor : editorMenu(editor, 'bodies')
  }
  if (library && screen.kind === 'motionBoard') {
    return editorMenu(<MotionBoard key={library.root} root={library.root} bodies={bodies.list} initial={screen.settings}
      onLibrary={toLibrary} onBack={() => toLibraryTab('motions')}
      onEdit={(settings) => setScreen({ kind: 'mannequinDoc', docKind: 'motion', id: settings.motion, fromBoard: settings })} />, 'motions')
  }
  if (library && screen.kind === 'mannequinDoc') {
    const fromBoard = screen.fromBoard
    const toPicker = fromBoard ? () => setScreen({ kind: 'motionBoard', settings: fromBoard }) : () => toLibraryTab('motions')
    return editorMenu(<PoseMotionEditor key={`${screen.docKind}/${screen.id}`} root={library.root} kind={screen.docKind} id={screen.id} previewAssetId={fromBoard?.model || undefined}
      backLabel={fromBoard ? '동작 관리' : undefined} onBack={toPicker} libraryBack={toLibrary} />, 'motions')
  }
  if (library && (screen.kind === 'editor' || screen.kind === 'stage') && screen.stageId === EFFECT_VALUES_STAGE) {
    const { assetId, stageId, note } = screen
    const fromSet = screen.kind === 'stage' ? screen.fromSet : undefined
    return <ValueEditor key={assetId} target={{ root: library.root, assetId, stageId }}
      note={note} onBack={fromSet ? () => setScreen({ kind: 'effectSet', setId: fromSet }) : toLibrary}
      onStage={null} onOpen={(id) => open({ assetId: id, stageId })} />
  }
  const renderEditor = (screen: EditorScreen, library: LibraryView): React.JSX.Element => {
    const { assetId, stageId, back } = screen
    const returnToOrigin = back ? (request?: EditorStageReturn) => {
      if (request?.recutGuides && back.kind === 'stage' && !back.classic) {
        let pending = true
        const cut: PoseGuideReturn = {
          root: library.root, assetId,
          consume: () => {
            if (!pending) return false
            pending = false
            setPoseGuideReturn((current) => current === cut ? null : current)
            return true
          }
        }
        setPoseGuideReturn(cut)
      }
      setScreen(back)
    } : undefined
    // From 자세 확인 the head goes back to the task; 「단계 화면으로」 then means the 모형 stage screen.
    const fromTask = screen.fromTask ?? (back?.kind === 'stage' && !back.classic ? back.stageId : back?.kind === 'stage' ? back.fromTask : undefined)
    // B7 review 3: opened from an old stage screen, the next stage opens as one too and keeps the way back to the task.
    const fromClassic = screen.classic || (back?.kind === 'stage' && back.classic)
    if (stageId === MANNEQUIN_STAGE) return <MannequinEditor target={{ root: library.root, assetId, stageId }}
      onBack={toLibrary} onStage={() => setScreen({ kind: 'stage', assetId, stageId, note: null, classic: screen.classic || back?.kind === 'stage', fromTask })}
      onTask={back?.kind === 'stage' ? returnToOrigin : undefined}
      taskLabel={back?.kind === 'stage' && back.afterTouch === 'blocks' ? '모형 칸으로' : undefined}
      // 리뷰 6: from the 모형 stage screen or the motion screen, the 모형's own stage opens the 자세 확인 task screen.
      onPoseTask={() => setScreen({ kind: 'stage', assetId, stageId: MANNEQUIN_STAGE, note: null })}
      onNextStage={(nextStageId) => setScreen({ kind: 'stage', assetId, stageId: nextStageId, note: null,
        ...(fromClassic ? { classic: true, fromTask } : {}) })}
      onMotions={() => setScreen({ kind: 'motion', assetId, stageId: null })} note={screen.note ?? null}
      onOpenBody={(id) => setScreen({ kind: 'bodyPlan', id })} onPlansChanged={bodies.reload} />
    const MethodEditor = METHOD_EDITORS.get(screen.method ?? '')
    if (MethodEditor && stageId) return <MethodEditor target={{ root: library.root, assetId, stageId }} workScreen={!fromClassic}
      onOpenStage={screen.method === 'paint' ? (id) => setScreen({ kind: 'stage', assetId, stageId: id, note: null }) : undefined}
      onBack={toLibrary} onStage={returnToOrigin ?? (() => setScreen({ kind: 'stage', assetId, stageId, note: null, classic: fromClassic, fromTask }))} />
    const motionStageId = stageId && isMotionStage(stageId) ? stageId : null
    const motion = (frameIds?: string[], currentCut?: boolean): void => setScreen({
      kind: 'motion', assetId, stageId: motionStageId, frameIds, currentCut,
      redo: frameIds ? (back?.kind === 'motion' ? back.redo ?? 0 : 0) + 1 : undefined
    })
    // M37f: a layer picture opened from 레이어 편집 goes back there (its scratch stage has no stage screen).
    const paintStage = isLayerPaintStage(stageId)
    // M41: 06 움직임's pattern and mask go back to 06.
    const paintBack = parseLayerPaintStage(stageId)?.layerId === TILE_MOTION_PAINT ? TILESET_MOTION_STAGE : PROP_LAYERS_STAGE
    const paintOrigin: StageOrigin = back?.kind === 'stage' ? back : {
      kind: 'stage', assetId, stageId: paintBack, note: null, classic: screen.classic, fromTask: screen.fromTask
    }
    // A stage id always goes to the editor (05, 06, 07 open their own draft); no id opens 04.
    return (
      <Editor
        target={{ root: library.root, assetId, ...(stageId ? { stageId } : {}) }}
        onBack={toLibrary}
        onStage={returnToOrigin ?? (motionStageId ? () => motion() : paintStage ? () => setScreen(paintOrigin)
          : stageId ? () => setScreen({ kind: 'stage', assetId, stageId, note: null, classic: screen.classic, fromTask: screen.fromTask }) : null)}
        returnLabel={editorReturnLabel(back, !!motionStageId)}
        onLayerPainted={(message) => setScreen({ ...paintOrigin, note: message })}
        layerExitGuard={layerExitGuard}
        onLost={onLost}
        onRedoCuts={motionStageId ? motion : stageId && CUT_REDO_STAGES.includes(stageId) ? (cuts) => setScreen({ kind: 'stage', assetId, stageId, note: null, cuts, classic: screen.classic, fromTask: screen.fromTask }) : undefined}
        start={screen.start}
        // Another stage from 「하는 일」 keeps where the editor came from: a skill set, or the library's batch results kept behind.
        onOpenStage={(next) => setScreen({ kind: 'stage', assetId, stageId: next, note: null,
          ...(back?.kind === 'stage' ? { fromSet: back.fromSet, fromBatch: back.fromBatch } : {}) })}
      />
    )
  }
  const libraryScreen = screen.kind === 'library' ? screen : undefined
  // Keep the originating screen's cut, part and comparison state while the editor is open.
  const origin = screen.kind === 'editor' ? screen.back : screen
  const fromBatch = origin?.kind === 'stage' && origin.fromBatch === true
  const materialRedoReason = origin?.kind === 'stage' ? origin.materialRedoReason : undefined
  const libraryPane = <Library stageViews={stageViews} hidden={!!materialRedoReason} result={result} onResult={setResult} onOpen={(t) => open(t, true)} onMoved={dropOpen}
    onOpenDesign={({ assetId, stageId }) => {
      if (stageId) setScreen({ kind: 'stage', assetId, stageId, note: null, fromBatch: true })
    }}
    onMotionBoard={() => setScreen({ kind: 'motionBoard' })}
    onOpenDoc={(docKind, id) => setScreen({ kind: 'mannequinDoc', docKind, id })}
    initialDesign={libraryScreen?.fromRender?.root === library?.root ? libraryScreen?.fromRender?.design : undefined}
    initialPortrait={libraryScreen?.fromPortrait?.root === library?.root ? libraryScreen?.fromPortrait?.fields : undefined}
    initialBody={libraryScreen?.fromBody?.root === library?.root ? libraryScreen?.fromBody?.fields : undefined}
    initialTileset={libraryScreen?.fromTileset?.root === library?.root ? libraryScreen?.fromTileset?.remake : undefined}
    initialPlanned={libraryScreen?.fromPlan} onMaking={(busy) => { making.current = busy }}
    initialDoorWall={libraryScreen?.fromWall?.root === library?.root ? libraryScreen?.fromWall?.assetId : undefined}
    sketchId={libraryScreen?.sketchId} sketchVisit={libraryScreen?.sketchVisit} initialTab={libraryScreen?.tab} showList={libraryScreen?.showList} onSketch={(sketchId) => setScreen((current) => current.kind === 'library' ? { ...current, sketchId } : current)}
    bodies={bodies.list} onOpenBody={(id) => setScreen({ kind: 'bodyPlan', id })} onBodiesChanged={bodies.reload}
    onOpenPalette={(id) => setScreen({ kind: 'palette', id })}
    onOpenCleanupPath={(request) => setScreen({ kind: 'path', request, back: { kind: 'library', tab: 'cleanup', showList: true } })}
    list={libraryList} setList={setLibraryList} taskOrder={taskOrder} setTaskOrder={setTaskOrder} />
  if (library && screen.kind === 'stage' && 'errorVersionId' in screen && screen.errorVersionId !== undefined) {
    const { assetId, stageId, errorVersionId } = screen
    return <ErrorVersionScreen key={JSON.stringify([library.root, assetId, stageId, errorVersionId])}
      root={library.root} assetId={assetId} assetName={nameOf(assetId)} stageId={stageId} versionId={errorVersionId}
      onLibrary={toLibrary} onWork={() => open({ assetId, stageId })} />
  }
  const retainedLibrary = fromBatch || materialRedoReason
    ? <div key="library" className="batch-library-return" hidden>{libraryPane}</div> : null
  const want = library ? characterWant(screen, library.assets) : null
  const work = (want: CharacterWant, children?: React.ReactNode): React.ReactNode => {
    if (!library || (screen.kind !== 'stage' && screen.kind !== 'motion' && screen.kind !== 'editor')) return children
    const { assetId } = screen
    // W87: a cut redo asked from elsewhere (its frameIds) opens the character's work screen again with those cuts asked.
    const redo = screen.kind === 'motion' && screen.frameIds ? `/redo${screen.redo ?? 0}` : ''
    // The old pose task hosts both the model and the editor it opens. Keep its selection while switching between them.
    const source = screen.kind === 'editor' && origin?.kind === 'stage' ? characterWant(origin, library.assets) : null
    const workKind = source?.kind === 'blocks' && source.fromModel ? source.kind : want.kind
    const runVisit = screen.kind === 'motion' || screen.kind === 'stage' ? screen.runVisit ?? 0 : 0
    return <CharacterWork assetName={nameOf(assetId)}
      checkFocus={screen.kind === 'stage' && screen.todoFocus?.kind === 'check' ? screen.todoFocus : undefined}
      onTodo={(todo, mapped, fromStage) => {
        const go = (): void => {
          stageVisit.current++
          openTodo(assetId, todo, !mapped && todo.focus.kind !== 'check', fromStage, fromBatch, mapped)
        }
        if (layerExitGuard.current) return layerExitGuard.current(go)
        go()
      }} keyboardTarget={keyboardTarget} key={`${library.root}/${assetId}/${workKind}/${want.kind === 'motion' ? want.stageId : stageVisit.current}${redo}/${runVisit}`} root={library.root} assetId={assetId} want={want}
      onLibrary={toLibrary}
      onPortrait={(fields) => {
        const go = (): void => setScreen({ kind: 'library', fromPortrait: { root: library.root, fields } })
        if (layerExitGuard.current) return layerExitGuard.current(go)
        go()
      }}
      onWorkPlace={onWorkPlace}
      onModel={() => {
        stageVisit.current++
        setScreen(editorFrom({ kind: 'stage', assetId, stageId: PARTS_STAGE, note: null, afterTouch: 'blocks', fromBatch }, MANNEQUIN_STAGE))
      }}
      onBodyCopy={(id) => setScreen({ kind: 'bodyPlan', id, attachTo: assetId, from: { assetId, stageId: '04-touch' } })}
      onBody={(id, stageId) => setScreen({ kind: 'bodyPlan', id, from: { assetId, stageId: PARTS_STAGE, afterTouch: stageId === PARTS_STAGE ? 'pose' : 'blocks' } })}
      onEditBody={(stageId, method, note, start) => {
        stageVisit.current++
        setScreen(editorFrom({ kind: 'stage', assetId, stageId: PARTS_STAGE, note: null, afterTouch: 'pose', fromBatch },
          stageId, { method, note, start }))
      }}
      onSendDetails={(confirmOld) => {
        stageVisit.current++
        setScreen({ kind: 'stage', assetId, stageId: PARTS_STAGE, note: null, send: true, sendBack: screen, confirmOld, fromBatch })
      }}
      onInspect={(stageId, fromTask) => {
        stageVisit.current++
        setScreen({ kind: 'stage', assetId, stageId, note: null, inspect: true, fromTask, fromBatch })
      }}
      onStage={(stageId) => {
        stageVisit.current++
        setScreen({ kind: 'stage', assetId, stageId, note: null, fromBatch, mapStage: true })
      }}
      onOld={(stageId) => {
        stageVisit.current++
        setScreen({ kind: 'stage', assetId, stageId, note: null, old: true, fromBatch })
      }}
      onRecut={() => {
        let pending = true
        const cut: PoseGuideReturn = {
          root: library.root, assetId,
          consume: () => {
            if (!pending) return false
            pending = false
            setPoseGuideReturn((current) => current === cut ? null : current)
            return true
          }
        }
        stageVisit.current++
        setPoseGuideReturn(cut)
        setScreen({ kind: 'stage', assetId, stageId: '06-parts', note: null, old: true, fromBatch })
      }}>{children}</CharacterWork>
  }
  if (want && want.kind !== 'stage' && !(want.kind === 'blocks' && want.fromModel)) return <>{retainedLibrary}{work(want)}</>
  const editor = library && screen.kind === 'editor' ? renderEditor(screen, library) : null
  const sendDetails = screen.kind === 'stage' ? screen : null
  if (library && origin?.kind === 'stage') {
    const screen = origin
    const { assetId } = screen
    const sendBack = sendDetails?.sendBack
    const returnStage = screen.classic || screen.inspect ? screen.fromTask : undefined
    const content = <PoseGuideReturnContext.Provider value={poseGuideReturn}><Activity mode={editor ? 'hidden' : 'visible'}>
      <StageScreen
        root={library.root}
        assetId={assetId}
        assetName={nameOf(assetId)}
        stageId={screen.stageId}
        note={screen.note}
        materialRedoReason={materialRedoReason}
        cuts={screen.cuts}
        todoFocus={screen.todoFocus}
        todoRunId={screen.todoRunId}
        onTodo={(todo, classic) => openTodo(assetId, todo, classic ?? screen.classic, screen.classic ? screen.fromTask : screen.stageId, fromBatch)}
        onLibrary={screen.fromSet ? () => setScreen({ kind: 'effectSet', setId: screen.fromSet! }) : toLibrary}
        onStage={(stageId, note, todoFocus) => setScreen({ kind: 'stage', assetId, stageId, note: note ?? null, todoFocus, fromSet: screen.fromSet, classic: screen.classic, fromTask: screen.fromTask, fromBatch, materialRedoReason })}
        onPixelConfirmed={screen.fromSet ? undefined : (afterTouch) => setScreen((current) => current === screen
          ? { kind: 'stage', assetId, stageId: PARTS_STAGE, note: null, afterTouch, fromBatch }
          : current)}
        inspect={screen.inspect}
        classic={screen.classic}
        // B7: a stage screen opened from a task screen keeps where to go back to (only task screens open it as 「단계 화면」).
        onClassic={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null, fromSet: screen.fromSet, classic: true, fromTask: screen.classic ? screen.fromTask : screen.stageId, fromBatch, materialRedoReason })}
        onWorkspace={(stageId, note) => setScreen({ kind: 'stage', assetId, stageId, note: note ?? null, fromSet: screen.fromSet, fromBatch, materialRedoReason })}
        taskBack={returnStage ? {
          stageId: returnStage,
          onClick: () => {
            if (screen.inspect) stageVisit.current++
            setScreen({ kind: 'stage', assetId, stageId: returnStage, note: null, fromBatch, mapStage: screen.inspect })
          }
        } : undefined}
        sending={screen.send}
        confirmOld={sendDetails?.confirmOld}
        onSendBack={sendBack ? () => setScreen(sendBack) : undefined}
        onFixOld={(stageId) => setScreen({ kind: 'motion', assetId, stageId })}
        onSend={(confirmOld) => {
          if (screen.send) return
          setScreen({ kind: 'stage', assetId, stageId: screen.stageId, note: null, send: true, sendBack: screen, confirmOld: confirmOld === true, fromBatch })
        }}
        onOpenAsset={(target) => {
          readLibrary()
          open(target)
        }}
        onRemakeTileset={(remake) => setScreen({ kind: 'library', fromTileset: { root: library.root, remake } })}
        onCreateDoorSet={() => setScreen({ kind: 'library', fromWall: { root: library.root, assetId } })}
        onCreateFromRender={({ version, set, cut }) => setScreen({
          kind: 'library',
          fromRender: {
            root: library.root,
            design: { set, choice: { slot: 'design', assetId: version.assetId, name: nameOf(version.assetId), version, pick: allPictures(set, cut) } }
          }
        })}
        // W74: the editor goes back to the screen it was opened from (a stage screen opened from 「더 보기」 stays one).
        onEditor={(stageId, method, note, start, fromTask) => setScreen(fromTask || fromBatch || materialRedoReason || isLayerPaintStage(stageId) || stageId === JOINTS_STAGE
          ? editorFrom(screen, stageId, { method, note, start })
          : { kind: 'editor', assetId, stageId, method, note, start, classic: screen.classic, fromTask: screen.fromTask })}
        onMotions={() => setScreen({ kind: 'motion', assetId, stageId: null })}
        onFaces={() => setScreen({ kind: 'faces', assetId })}
        // B7 review 4: back from the 몸 틀 editor to the same stage screen, with its way back to the task.
        onOpenBody={(id, stageId) => setScreen({ kind: 'bodyPlan', id, from: { assetId, stageId, classic: screen.classic, fromTask: screen.fromTask } })}
      />
    </Activity>{editor}</PoseGuideReturnContext.Provider>
    return <>{retainedLibrary}{want ? work(want, content) : content}</>
  }
  if (editor) return want ? <>{work(want, editor)}</> : editor
  return <><div key="library" className="batch-library-return">{libraryPane}</div></>
}

/** W81 F: what the character's work screen opens for this screen, or null for the screen as it is. */
function characterWant(screen: Screen, assets: readonly { assetId: string; kind?: string; pngOnly?: true }[]): CharacterWant | null {
  // W87: 컷 다시 요청(frameIds) also opens here, on the character's own cut redo (no longer the old motion screen).
  if (screen.kind === 'motion') return { kind: 'motion', stageId: screen.stageId, frameIds: screen.frameIds, currentCut: screen.currentCut, todoFocus: screen.todoFocus, showResult: screen.showResult }
  if (screen.kind !== 'stage' && screen.kind !== 'editor') return null
  const asset = assets.find(({ assetId }) => assetId === screen.assetId)
  if (asset?.kind !== 'character' || asset.pngOnly) return null
  if (!screen.stageId) return null
  const stage: CharacterWant = { kind: 'stage', stageId: screen.kind === 'stage' && screen.send ? 'send' : screen.stageId }
  if (screen.kind === 'editor' || screen.old || screen.classic || screen.inspect || screen.fromSet || screen.send) return stage
  // A waiting cut candidate can make a dynamic motion the library row's next stage.
  if (screen.fromLibrary && isMotionStage(screen.stageId)) return { kind: 'motion', stageId: screen.stageId }
  if (screen.afterTouch === 'blocks') return { kind: 'blocks' }
  if (screen.afterTouch === 'pose') return { kind: 'pose', resume: false }
  if (screen.fromBatch && !screen.mapStage) return stage
  // 리뷰 8: 자세 확인 is the 부위 stage, 관절 (W81 F2b) its joints; 모형 opens on its own screen.
  if (screen.stageId === MANNEQUIN_STAGE) return { kind: 'blocks', fromModel: true }
  if (screen.stageId === JOINTS_STAGE) return { kind: 'joints' }
  if (screen.stageId === LAYERS_STAGE) return { kind: 'layers' }
  return screen.stageId === PARTS_STAGE ? { kind: 'pose', resume: !!screen.fromLibrary } : stage
}
