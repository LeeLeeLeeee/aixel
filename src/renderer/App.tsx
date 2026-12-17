import { Activity, useCallback, useEffect, useRef, useState } from 'react'
import { forgetBackForm } from './library/libraryModel'
import { isLayerPaintStage, parseLayerPaintStage, TILE_MOTION_PAINT } from '../shared/layered/paint'
import { TILESET_MOTION_STAGE } from '../shared/tileKinds'
import type { CharacterTodo } from '../shared/characterTodos'
import type { LibraryResult, LibraryView } from '../shared/api'
import { isMotionStage } from '../shared/motions'
import { EFFECT_FRAMES_STAGE, ITEM_POSES_STAGE, PROP_LAYERS_STAGE } from '../shared/kinds'
import { StageSettingsProvider, useStageSettings } from './common/StageSettings'
import { Editor } from './editor/Editor'
import { editorFrom, editorReturnLabel, todoEditorStart, type EditorScreen, type EditorStageReturn, type LayerExitGuard, type MotionOrigin, type StageOrigin } from './editor/editorEntry'
import { PaintEditor } from './editor/PaintEditor'
import { SceneEditor } from './scene/SceneEditor'
import { MannequinEditor } from './mannequin/MannequinEditor'
import { PoseMotionEditor } from './mannequin/PoseMotionEditor'
import type { MannequinDocKind } from '../shared/mannequinLibrary'
import { MANNEQUIN_STAGE } from '../shared/mannequin'
import type { MethodEditorRegistry } from './editor/methodEditors'
import { Library, type LibTab, type OpenTarget, type SketchCharacterFields } from './library/Library'
import { allPictures, type DesignSelection } from './library/InputFields'
import { MotionScreen } from './stage/MotionScreen'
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
import { RunNavContext, type RunNav } from './common/RunsMenu'
import { ErrorNavigationContext, hasErrorDestination, type ErrorArrival, type ErrorNavigation } from './errors/errorNavigation'
import { ErrorVersionScreen } from './errors/ErrorVersionScreen'
import { PathEditor } from './effects/PathEditor'
import { onOpenPathEditor, pathEditorBack, type PathOpenRequest } from './effects/pathNav'
import { EffectSetNavContext, type EffectSetNav } from './effects/effectSetNav'
import { EffectSetScreen } from './effects/EffectSetScreen'
import { StartShapesScreen } from './effects/StartShapesScreen'
import type { OpenDelivery } from '../shared/openRequest'
import { CharacterWork, type CharacterWant } from './workspace/assets/CharacterWork'
import type { MotionMaking } from './workspace/assets/MotionSource'

/** W81 F: 자세 확인 on the character's work screen is the 부위 stage, 관절 its joints (모형 keeps its own screen). */
const PARTS_STAGE = '06-parts'
const JOINTS_STAGE = '05-joints'

/** M6a stages whose editor timeline sends 「고른 컷만 다시」 back to the stage's redo (06 자세, 이펙트 04 프레임). */
const CUT_REDO_STAGES: readonly string[] = [ITEM_POSES_STAGE, EFFECT_FRAMES_STAGE]

const METHOD_EDITORS: MethodEditorRegistry = new Map([['paint', PaintEditor], ['3d', SceneEditor]])

type LibraryScreen = {
  kind: 'library'
  fromRender?: { root: string; design: DesignSelection }
  fromBody?: { root: string; fields: SketchCharacterFields }
  sketchId?: string
  /** W66 (U2): the tab the library opens on (a palette editor goes back to 팔레트). */
  tab?: LibTab
}

type Screen =
  | LibraryScreen
  /** `old`: W81 F, the old screen even when 「새 작업 화면」 draws the character's work screen. */
  /** `fromLibrary` (W81 F): opened from the library's row, so the character's work screen goes back to where it was left. */
  | (StageOrigin & { fromBatch?: boolean; old?: boolean; fromLibrary?: boolean; errorArrival?: ErrorArrival; errorVersionId?: string })
  /** `making` (W87): back from the motion editor to the 새 동작 place it was opened from. */
  | (MotionOrigin & { old?: boolean; making?: MotionMaking })
  | EditorScreen
  | { kind: 'mannequinDoc'; docKind: MannequinDocKind; id: string; from?: { assetId: string; making?: MotionMaking } }
  /** `from`: opened from a character's 06 (M12d), so 「뒤로」 goes back there. */
  | { kind: 'bodyPlan'; id: string; from?: { assetId: string; stageId: string; classic?: boolean; fromTask?: string } }
  /** M26 「라이브러리 › 팔레트 › 이름」. */
  | { kind: 'palette'; id: string }
  /** M33e 경로 그리기. `back`: 연 화면(붙이거나 「돌아가기」를 누르면 그리로). */
  | { kind: 'path'; request: PathOpenRequest; back: Screen; /** M36a: each open request from the game gets its own editor. */ openId?: number }
  /** M33c 스킬 그림 묶음과 시작 모양 관리. */
  | { kind: 'effectSet'; setId: string }
  | { kind: 'startShapes' }

export function App(): React.JSX.Element {
  return <StageSettingsProvider><Screens /></StageSettingsProvider>
}

function Screens(): React.JSX.Element {
  const [result, setResult] = useState<LibraryResult | null>(null)
  const [screen, setScreen] = useState<Screen>({ kind: 'library' })
  const layerExitGuard = useRef<LayerExitGuard | null>(null)
  const navigate = useCallback((open: () => void): boolean => {
    if (layerExitGuard.current) return layerExitGuard.current(open)
    open()
    return true
  }, [])
  // U2 (27): the top bar's run list opens a run's stage, or its motion on the motion screen.
  const runNav: RunNav = {
    open: ({ target: { assetId, stageId } }) => navigate(() => setScreen(isMotionStage(stageId) ? { kind: 'motion', assetId, stageId } : { kind: 'stage', assetId, stageId, note: null })),
    openSketch: (sketchId) => navigate(() => setScreen((current) => current.kind === 'library' ? { ...current, sketchId } : { kind: 'library', sketchId })),
    nameOf: (assetId) => result?.ok ? result.library.assets.find((a) => a.assetId === assetId)?.name ?? assetId : assetId,
    current: screen.kind === 'stage' || screen.kind === 'motion' ? { assetId: screen.assetId, stageId: screen.stageId } : null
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
  // M36a 「aixel에서 열기」: game-workbench asks for a screen; the window takes the request on start and when told.
  const [openNote, setOpenNote] = useState<string | null>(null)
  /** The path editor's unsaved drawing lives only in its state: an open request asks before it goes (M36a review). */
  const pathDirty = useRef(false)
  const { settings } = useStageSettings()
  const errorNav: ErrorNavigation = {
    canOpen: (destination) => result?.ok === true && hasErrorDestination(result.library, destination, settings?.workspace === true),
    open: ({ assetId, stageId, send, versionId }, errorArrival) => {
      if (!stageId || pathDirty.current) return false
      const errorVersionId = send || errorArrival ? undefined : versionId
      return navigate(() => setScreen(!send && errorVersionId === undefined && isMotionStage(stageId) ? { kind: 'motion', assetId, stageId }
        : { kind: 'stage', assetId, stageId, note: null, send, errorArrival, errorVersionId }))
    },
    arrival: screen.kind === 'stage' && 'errorArrival' in screen ? screen.errorArrival : undefined,
    clearArrival: () => setScreen((current) => current.kind === 'stage' ? { ...current, errorArrival: undefined } : current)
  }
  const openSeq = useRef(0)
  const [asking, setAsking] = useState<OpenDelivery | null>(null)
  const go = async (delivery: OpenDelivery): Promise<void> => {
    setAsking(null)
    const switched = await window.aixelOpen.useLibrary(delivery.request.library)
    if (switched) return setOpenNote(switched)
    const next = await window.aixel.currentLibrary()
    const opened = await openedScreen(delivery, next, ++openSeq.current)
    setOpenNote(opened.note)
    if (!opened.screen) return
    setResult(next)
    setScreen(opened.screen)
  }
  useEffect(() => {
    // Taking clears the request in main, so a taken one is always shown (even after StrictMode's first cleanup in dev).
    // A request that cannot be opened leaves the screen as it is.
    const take = (): void => {
      void window.aixelOpen.takeOpenRequest().then((delivery) => {
        if (!delivery) return
        if (delivery.error) return setOpenNote(delivery.error)
        if (pathDirty.current) return setAsking(delivery)
        if (!navigate(() => void go(delivery))) setOpenNote('레이어 그림을 처리하는 중입니다. 끝난 뒤 다시 열어 주세요.')
      })
    }
    const off = window.aixelOpen.onOpenRequest(take)
    take()
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps -- go only uses setters and refs
  }, [navigate])
  return (
    <RunNavContext.Provider value={runNav}>
      <EffectSetNavContext.Provider value={effectSetNav}>
        <ErrorNavigationContext.Provider value={errorNav}>
          <ScreenOf result={result} setResult={setResult} screen={screen} setScreen={setScreen} pathDirty={pathDirty} layerExitGuard={layerExitGuard} />
        </ErrorNavigationContext.Provider>
        {asking ? <div className="open-note" role="alertdialog" aria-label="그리던 경로 · 저장 전">저장 전 경로 1개
          <button type="button" className="btn btn-sm" onClick={() => void go(asking)}>버리고 열기</button>
          <button type="button" className="btn btn-sm" onClick={() => setAsking(null)}>계속 그리기</button></div>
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
async function openedScreen({ request }: OpenDelivery, result: LibraryResult, openId: number): Promise<{ screen: Screen | null; note: string | null }> {
  const library: Screen = { kind: 'library' }
  if (!result.ok) return { screen: null, note: `라이브러리 열기 실패${result.error ? ` · ${result.error}` : ''}` }
  const root = result.library.root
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
        const stageId = assetStatus(stages.stages, [])?.openStageId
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
  const stageId = (stages.ok ? assetStatus(stages.stages, []) : null)?.openStageId ?? null
  if (stageId === EFFECT_VALUES_STAGE) return { screen: { kind: 'editor', assetId, stageId }, note: null }
  if (stageId) return { screen: { kind: 'stage', assetId, stageId, note: null }, note: null }
  return { screen: { kind: 'editor', assetId, stageId: null }, note: null }
}

function ScreenOf({ result, setResult, screen, setScreen, pathDirty, layerExitGuard }: {
  result: LibraryResult | null
  setResult: (result: LibraryResult | null) => void
  screen: Screen
  setScreen: (screen: Screen) => void
  pathDirty: { current: boolean }
  layerExitGuard: { current: LayerExitGuard | null }
}): React.JSX.Element {
  const [poseGuideReturn, setPoseGuideReturn] = useState<PoseGuideReturn | null>(null)
  // W81: 「새 작업 화면」 in 설정 draws the editor in the common work screen.
  const workspace = useStageSettings().settings?.workspace === true
  const library = result?.ok ? result.library : null
  const root = library?.root ?? null
  const refresh = useProfileRefresh(root)
  // 끝 확인 2: only the newest read of the library is shown. An older read answering later (one started before a
  // stage was confirmed) would put back old rows, such as 0 motions on an older 기준 그림 right after 부위 was confirmed.
  const reads = useRef(0)
  const readLibrary = useCallback((): void => {
    const seq = ++reads.current
    void window.aixel.currentLibrary().then((reply) => {
      if (seq === reads.current) setResult(reply)
    })
  }, [setResult])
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
    readLibrary()
  }
  const toLibraryTab = (tab: LibTab): void => {
    setScreen({ kind: 'library', tab })
    readLibrary()
  }
  const open = (t: OpenTarget, fromLibrary?: boolean): void => {
    if (t.stageId === EFFECT_VALUES_STAGE) return setScreen({
      kind: 'editor', assetId: t.assetId, stageId: t.stageId, note: t.note
    })
    if (t.stageId) return setScreen({ kind: 'stage', assetId: t.assetId, stageId: t.stageId, note: t.note ?? null, ...(fromLibrary ? { fromLibrary } : {}) })
    if (!library) return
    // The row did not know its stages yet: ask, then open the stage screen, or the editor for an asset without stages.
    void window.aixelStages.listStages({ root: library.root, assetId: t.assetId }).then((r) => {
      const status = r.ok ? assetStatus(r.stages, []) : null
      if (status?.openStageId) open({ ...t, stageId: status.openStageId }, fromLibrary)
      else setScreen({ kind: 'editor', assetId: t.assetId, stageId: null })
    })
  }
  const openTodo = (assetId: string, { stageId, focus }: CharacterTodo, classic?: boolean, back?: MotionOrigin, fromTask?: string, fromBatch?: boolean): void => {
    const start = todoEditorStart(focus)
    const stage: StageOrigin & { fromBatch?: boolean } = {
      kind: 'stage', assetId, stageId, note: null, todoFocus: focus, classic, fromTask: classic ? fromTask : undefined, fromBatch
    }
    if (start) {
      const returnTo = back ?? (fromBatch ? stage : undefined)
      setScreen(returnTo ? editorFrom(returnTo, stageId, { start }) : { kind: 'editor', assetId, stageId, start, classic, fromTask: stage.fromTask })
    } else if (isMotionStage(stageId)) {
      // A repeat click is a new request to open and focus the motion's controls.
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
    return <PathEditor key={`${library.root}|${screen.openId ?? ''}|${JSON.stringify(request)}`} root={library.root} {...request}
      onDirty={(dirty) => { pathDirty.current = dirty }} onClose={() => setScreen(back)}
      onAttached={async (attached) => {
        if (attached.target.kind === 'valueLayer' && attached.target.assetId === null) {
          forgetBackForm()
          readLibrary()
          const request = attached.target.newEffect?.request
          const note = request ? await startRequestedValueCandidates(library.root, attached.ownerId, request) : undefined
          open({ assetId: attached.ownerId, stageId: EFFECT_VALUES_STAGE, note })
        } else if (request.target) setScreen(back)
      }} />
  }
  if (library && screen.kind === 'effectSet') {
    const { setId } = screen
    // [편집] opens the effect's own screen; its 「라이브러리」 comes back to this set.
    const edit = (assetId: string): void => {
      void window.aixelStages.listStages({ root: library.root, assetId }).then((r) => {
        const status = r.ok ? assetStatus(r.stages, []) : null
        if (status) setScreen({ kind: 'stage', assetId, stageId: status.openStageId, note: null, fromSet: setId })
      })
    }
    return <EffectSetScreen key={setId} root={library.root} setId={setId} onBack={toLibrary} onEdit={edit} onOpenSet={(id) => setScreen({ kind: 'effectSet', setId: id })} />
  }
  if (library && screen.kind === 'startShapes') {
    return <StartShapesScreen root={library.root} onBack={toLibrary} />
  }
  if (library && screen.kind === 'palette') {
    return <PaletteEditor key={screen.id} root={library.root} paletteId={screen.id} assets={library.assets} onBack={() => toLibraryTab('palettes')} onLibrary={toLibrary} />
  }
  if (library && screen.kind === 'bodyPlan') {
    const from = screen.from
    return <BodyPlanEditor key={screen.id} root={library.root} id={screen.id} onChanged={bodies.reload}
      onBack={() => { bodies.reload(); if (from) setScreen({ kind: 'stage', ...from, note: null }); else toLibrary() }}
      onSketch={(sketchId) => { bodies.reload(); setScreen({ kind: 'library', sketchId }) }}
      onNewCharacter={(fields) => setScreen({ kind: 'library', fromBody: { root: library.root, fields } })}
      onUsed={(assetId, message) => setScreen({ kind: 'stage', assetId, stageId: MANNEQUIN_STAGE, note: message })} />
  }
  if (library && screen.kind === 'mannequinDoc') {
    // M11d-2: opened from a character's 「동작 고르기」, the editor shows that character's 모형 and goes back there.
    const from = screen.from
    const toPicker = from ? () => setScreen({ kind: 'motion', assetId: from.assetId, stageId: null, making: from.making }) : toLibrary
    // W70d 32, 33: the way back says the character, and 「라이브러리」 goes to the library.
    const fromCharacter = from ? {
      name: nameOf(from.assetId),
      crumbs: [{ label: '라이브러리', onClick: toLibrary }, { label: nameOf(from.assetId), onClick: () => open({ assetId: from.assetId, stageId: null }) }, { label: '동작', onClick: toPicker }]
    } : undefined
    return <PoseMotionEditor key={`${screen.docKind}/${screen.id}`} root={library.root} kind={screen.docKind} id={screen.id} previewAssetId={from?.assetId}
      from={fromCharacter} onBack={toPicker} />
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
      // 리뷰 6: from the 모형 stage screen or the motion screen, the 모형's own stage opens the 자세 확인 task screen.
      onPoseTask={() => setScreen({ kind: 'stage', assetId, stageId: MANNEQUIN_STAGE, note: null })}
      onNextStage={(nextStageId) => setScreen({ kind: 'stage', assetId, stageId: nextStageId, note: null,
        ...(fromClassic ? { classic: true, fromTask } : {}) })}
      onMotions={() => setScreen({ kind: 'motion', assetId, stageId: null })} note={screen.note ?? null}
      onOpenBody={(id) => setScreen({ kind: 'bodyPlan', id })} onPlansChanged={bodies.reload} />
    const MethodEditor = METHOD_EDITORS.get(screen.method ?? '')
    if (MethodEditor && stageId) return <MethodEditor target={{ root: library.root, assetId, stageId }} workScreen={workspace && !fromClassic}
      onOpenStage={screen.method === 'paint' ? (id) => setScreen({ kind: 'stage', assetId, stageId: id, note: null }) : undefined}
      onBack={toLibrary} onStage={returnToOrigin ?? (() => setScreen({ kind: 'stage', assetId, stageId, note: null }))} />
    const motionStageId = stageId && isMotionStage(stageId) ? stageId : null
    const motion = (frameIds?: string[]): void => setScreen({
      kind: 'motion', assetId, stageId: motionStageId, frameIds,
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
        onRedoCuts={motionStageId ? motion : stageId && CUT_REDO_STAGES.includes(stageId) ? (cuts) => setScreen({ kind: 'stage', assetId, stageId, note: null, cuts, classic: screen.classic, fromTask: screen.fromTask }) : undefined}
        start={screen.start}
        workspace={workspace}
        // Another stage from 「하는 일」 keeps where the editor came from: a skill set, or the library's batch results kept behind.
        onOpenStage={(next) => setScreen({ kind: 'stage', assetId, stageId: next, note: null,
          ...(back?.kind === 'stage' ? { fromSet: back.fromSet, fromBatch: 'fromBatch' in back && back.fromBatch === true } : {}) })}
      />
    )
  }
  const libraryScreen = screen.kind === 'library' ? screen : undefined
  const libraryPane = <Library result={result} onResult={setResult} onOpen={(t) => open(t, true)}
    onOpenDesign={({ assetId, stageId }) => {
      if (stageId) setScreen({ kind: 'stage', assetId, stageId, note: null, fromBatch: true })
    }}
    onOpenDoc={(docKind, id) => setScreen({ kind: 'mannequinDoc', docKind, id })}
    initialDesign={libraryScreen?.fromRender?.root === library?.root ? libraryScreen?.fromRender?.design : undefined}
    initialBody={libraryScreen?.fromBody?.root === library?.root ? libraryScreen?.fromBody?.fields : undefined}
    sketchId={libraryScreen?.sketchId} initialTab={libraryScreen?.tab} onSketch={(sketchId) => setScreen({ ...libraryScreen, kind: 'library', sketchId })}
    bodies={bodies.list} onOpenBody={(id) => setScreen({ kind: 'bodyPlan', id })} onBodiesChanged={bodies.reload}
    onOpenPalette={(id) => setScreen({ kind: 'palette', id })} />
  if (library && screen.kind === 'stage' && 'errorVersionId' in screen && screen.errorVersionId !== undefined) {
    const { assetId, stageId, errorVersionId } = screen
    return <ErrorVersionScreen key={JSON.stringify([library.root, assetId, stageId, errorVersionId])}
      root={library.root} assetId={assetId} assetName={nameOf(assetId)} stageId={stageId} versionId={errorVersionId}
      onLibrary={toLibrary} onWork={() => open({ assetId, stageId })} />
  }
  // W81 F: with 「새 작업 화면」, a character's 자세 확인, its motions and 게임에 보내기 open on the character's work screen.
  const want = workspace && library ? characterWant(screen, library.assets) : null
  if (library && want && (screen.kind === 'stage' || screen.kind === 'motion')) {
    const { assetId } = screen
    // W87: a cut redo asked from elsewhere (its frameIds) opens the character's work screen again with those cuts asked.
    const redo = screen.kind === 'motion' && screen.frameIds ? `/redo${screen.redo ?? 0}` : ''
    return <CharacterWork key={`${assetId}/${want.kind}/${want.kind === 'motion' ? want.stageId : ''}${redo}`} root={library.root} assetId={assetId} want={want}
      onLibrary={toLibrary}
      onOld={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null, old: true })}
      onOpenDoc={(id, making) => setScreen({ kind: 'mannequinDoc', docKind: 'motion', id, from: { assetId, making } })}
      onOldMotion={(stageId) => setScreen({ kind: 'motion', assetId, stageId, old: true })}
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
        setPoseGuideReturn(cut)
        setScreen({ kind: 'stage', assetId, stageId: '06-parts', note: null, old: true })
      }} />
  }
  const editor = library && screen.kind === 'editor' ? renderEditor(screen, library) : null
  // Keep the originating screen's cut, part and comparison state while the editor is open.
  const origin = screen.kind === 'editor' ? screen.back : screen
  if (library && origin?.kind === 'motion') {
    const screen = origin
    const { assetId, stageId, frameIds } = screen
    return <><Activity key={screen.redo ?? 0} mode={editor ? 'hidden' : 'visible'}>
      <MotionScreen
        key={assetId}
        root={library.root}
        assetId={assetId}
        assetName={nameOf(assetId)}
        isCharacter={library.assets.find((asset) => asset.assetId === assetId)?.kind === 'character'}
        stageId={stageId}
        frameIds={frameIds}
        todoFocus={screen.todoFocus}
        onTodo={(todo) => openTodo(assetId, todo, undefined, screen)}
        onLibrary={toLibrary}
        // p2b 3: back to the stage the library row would open (the last confirmed stage, 부위 for a finished character), not 손질.
        onBase={() => open({ assetId, stageId: null })}
        // W81 F2 리뷰 7: inside the old motion screen (opened from the work screen) its own moves stay on it.
        onOpen={(stageId) => setScreen({ kind: 'motion', assetId, stageId, ...('old' in screen && screen.old ? { old: true } : {}) })}
        onEditor={(stageId, start) => setScreen(editorFrom(screen, stageId, { start }))}
        // W74: the motion screen sends a person to a stage's own controls, so a task stage opens as its stage screen.
        // 리뷰 6: with a way back to the task of that stage.
        onStage={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null, classic: true, fromTask: stageId })}
        onOpenDoc={(id) => setScreen({ kind: 'mannequinDoc', docKind: 'motion', id, from: { assetId } })}
        onTask={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null })}
        onSend={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null, send: true })}
      />
    </Activity>{editor}</>
  }
  if (library && origin?.kind === 'stage') {
    const screen = origin
    const { assetId } = screen
    const returnStage = screen.classic ? screen.fromTask : undefined
    const fromBatch = 'fromBatch' in screen && screen.fromBatch === true
    return <>{fromBatch ? <div key="library" className="batch-library-return" hidden>{libraryPane}</div> : null}
    <PoseGuideReturnContext.Provider value={poseGuideReturn}><Activity mode={editor ? 'hidden' : 'visible'}>
      <StageScreen
        root={library.root}
        assetId={assetId}
        assetName={nameOf(assetId)}
        stageId={screen.stageId}
        note={screen.note}
        cuts={screen.cuts}
        todoFocus={screen.todoFocus}
        onTodo={(todo, classic) => openTodo(assetId, todo, classic ?? screen.classic, undefined, screen.classic ? screen.fromTask : screen.stageId, fromBatch)}
        onLibrary={screen.fromSet ? () => setScreen({ kind: 'effectSet', setId: screen.fromSet! }) : toLibrary}
        onStage={(stageId, note, todoFocus) => setScreen({ kind: 'stage', assetId, stageId, note: note ?? null, todoFocus, fromSet: screen.fromSet, classic: screen.classic, fromTask: screen.fromTask, fromBatch })}
        classic={screen.classic}
        // B7: a stage screen opened from a task screen keeps where to go back to (only task screens open it as 「단계 화면」).
        onClassic={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null, fromSet: screen.fromSet, classic: true, fromTask: screen.classic ? screen.fromTask : screen.stageId, fromBatch })}
        taskBack={returnStage ? {
          stageId: returnStage,
          onClick: () => setScreen({ kind: 'stage', assetId, stageId: returnStage, note: null, fromBatch })
        } : undefined}
        sending={screen.send}
        onSend={() => setScreen({ kind: 'stage', assetId, stageId: screen.stageId, note: null, send: true, fromBatch })}
        onOpenAsset={(target) => {
          readLibrary()
          open(target)
        }}
        onCreateFromRender={({ version, set, cut }) => setScreen({
          kind: 'library',
          fromRender: {
            root: library.root,
            design: { set, choice: { slot: 'design', assetId: version.assetId, name: nameOf(version.assetId), version, pick: allPictures(set, cut) } }
          }
        })}
        // W74: the editor goes back to the screen it was opened from (a stage screen opened from 「더 보기」 stays one).
        onEditor={(stageId, method, note, start, fromTask) => setScreen(fromTask || fromBatch || isLayerPaintStage(stageId) || stageId === JOINTS_STAGE
          ? editorFrom(screen, stageId, { method, note, start })
          : { kind: 'editor', assetId, stageId, method, note, start, classic: screen.classic, fromTask: screen.fromTask })}
        onMotions={() => setScreen({ kind: 'motion', assetId, stageId: null })}
        // B7 review 4: back from the 몸 틀 editor to the same stage screen, with its way back to the task.
        onOpenBody={(id, stageId) => setScreen({ kind: 'bodyPlan', id, from: { assetId, stageId, classic: screen.classic, fromTask: screen.fromTask } })}
      />
    </Activity>{editor}</PoseGuideReturnContext.Provider></>
  }
  if (editor) return editor
  return <><div key="library" className="batch-library-return">{libraryPane}</div></>
}

/** W81 F: what the character's work screen opens for this screen, or null for the screen as it is. */
function characterWant(screen: Screen, assets: readonly { assetId: string; kind?: string }[]): CharacterWant | null {
  if (screen.kind !== 'stage' && screen.kind !== 'motion') return null
  if (screen.old || assets.find(({ assetId }) => assetId === screen.assetId)?.kind !== 'character') return null
  // W87: 컷 다시 요청(frameIds) also opens here, on the character's own cut redo (no longer the old motion screen).
  if (screen.kind === 'motion' && screen.making) return { kind: 'new', making: screen.making }
  if (screen.kind === 'motion') return { kind: 'motion', stageId: screen.stageId, ...(screen.frameIds?.length && { frameIds: screen.frameIds }) }
  if (screen.classic || screen.fromBatch || screen.fromSet) return null
  if (screen.send) return { kind: 'send' }
  // 리뷰 8: 자세 확인 is the 부위 stage, 관절 (W81 F2b) its joints; 모형 opens on its own screen.
  if (screen.stageId === JOINTS_STAGE) return { kind: 'joints' }
  return screen.stageId === PARTS_STAGE ? { kind: 'pose', resume: !!screen.fromLibrary } : null
}
